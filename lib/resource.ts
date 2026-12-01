/**
 * A small cache for things read from the API: one slot per thing fetched,
 * shared by every screen that reads it, refreshed when it goes stale.
 *
 * Used by lib/store.ts (the book, branches, lines) and lib/directory.ts
 * (staff). Kept apart so neither has to import the other for it.
 */

"use client";

import { useSyncExternalStore } from "react";

export type Loadable<T> =
  | { status: "loading"; data?: T }
  | { status: "ready"; data: T }
  | { status: "error"; error: string; data?: T };

const STALE_AFTER_MS = 30_000;

/**
 * One cached resource. Snapshots are replaced, never mutated, so
 * useSyncExternalStore sees every change.
 */
export function resource<T>(fetcher: () => Promise<T>) {
  let slot: Loadable<T> = { status: "loading" };
  let inFlight: Promise<void> | null = null;
  /** 0 = never fetched, or invalidated. */
  let fetchedAt = 0;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((fn) => fn());

  const set = (next: Loadable<T>) => {
    slot = next;
    emit();
  };

  function load(): Promise<void> {
    if (inFlight) return inFlight;
    fetchedAt = Date.now();
    /* Keep showing what we have while refreshing; only a first load blanks. */
    if (slot.status === "error") set({ status: "loading", data: slot.data });
    inFlight = fetcher()
      .then((data) => set({ status: "ready", data }))
      .catch((e: Error) => set({ status: "error", error: e.message, data: slot.data }))
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  /* A screen opening on data older than this fetches it again behind the
     figures already shown. */
  function subscribe(fn: () => void) {
    const first = listeners.size === 0;
    listeners.add(fn);
    if (fetchedAt === 0 || (first && Date.now() - fetchedAt > STALE_AFTER_MS)) load();
    return () => {
      listeners.delete(fn);
    };
  }

  return {
    load,
    subscribe,
    get: () => slot,
    hasListeners: () => listeners.size > 0,
    /** Replace the data in place, e.g. from a save's answer. */
    update(fn: (data: T) => T) {
      if (slot.data !== undefined) set({ status: "ready", data: fn(slot.data) });
    },
    /** Next reader fetches again; current readers refresh now. */
    invalidate() {
      fetchedAt = 0;
      if (listeners.size > 0) load();
    },
  };
}

export type Resource<T> = ReturnType<typeof resource<T>>;

const SERVER_LOADING = { status: "loading" } as const;

export function useResource<T>(r: Resource<T>): Loadable<T> {
  return useSyncExternalStore(r.subscribe, r.get, () => SERVER_LOADING);
}

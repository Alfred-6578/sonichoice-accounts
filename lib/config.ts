/**
 * Settings the server hands out before sign-in — above all, what day it is.
 *
 * "Today" decides which days are missing and which months are closed, so it
 * comes from the server's Lagos calendar, not the device clock: a phone set to
 * the wrong date must not reopen a closed month or flag tomorrow as overdue.
 * Until the first answer arrives (or if the server cannot be reached) the
 * device's date stands in, which is right on almost every device.
 */

"use client";

import { useSyncExternalStore } from "react";
import { todayKey } from "./accounting";
import { api } from "./api";

export type AppConfig = {
  /** YYYY-MM-DD in Africa/Lagos. */
  today: string;
  timezone: string;
  currency: string;
  editGraceDays: number;
  minPasswordLength: number;
  /** True only on a demo server. Sent by the API; nothing here reads it. */
  demo: boolean;
  inventoryUrl: string;
};

let config: AppConfig | null = null;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function load() {
  if (inFlight) return inFlight;
  inFlight = api<AppConfig>("GET", "/config")
    .then((next) => {
      config = next;
      listeners.forEach((fn) => fn());
    })
    .catch(() => {
      // Keep whatever we had; the device date covers the gap.
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/* A tab left open overnight would otherwise keep yesterday's date. */
function onVisible() {
  if (document.visibilityState === "visible") load();
}

function subscribe(fn: () => void) {
  if (listeners.size === 0) {
    document.addEventListener("visibilitychange", onVisible);
    if (!config) load();
  }
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) document.removeEventListener("visibilitychange", onVisible);
  };
}

/** The server's config, or null until it has answered. */
export function useConfig(): AppConfig | null {
  return useSyncExternalStore(subscribe, () => config, () => null);
}

/** Resolves once the server has answered (or failed to), for code that needs
 *  the server's date before it can ask for anything. */
export const configReady = (): Promise<void> => (config ? Promise.resolve() : load());

/** Today as YYYY-MM-DD by the server's calendar, for code outside React. */
export const today = () => config?.today || todayKey();

/** Today as YYYY-MM-DD by the server's calendar. */
export function useToday(): string {
  return useSyncExternalStore(subscribe, today, today);
}

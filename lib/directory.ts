/**
 * Who can sign in, what they may do, and which branches exist.
 *
 * Signing in, signing out, "who am I" and your own profile go to the
 * accounts API: the session is an HttpOnly cookie the server sets, and the
 * permissions come from the server too, and so does the staff list.
 *
 * Branches are data, read and changed through lib/store.ts. One rule matters:
 * a branch's id never changes once created, because every entry and salary in
 * the book is filed under it. Renaming changes the label only, and a branch is
 * archived rather than deleted so its months still add up.
 */

"use client";

import { useSyncExternalStore } from "react";
import { Ledger, monthKey, salaryKey, workingDays, entryKey } from "./accounting";
import { ApiError, Outcome, api, attempt, onSignedOut } from "./api";
import { Loadable, resource, useResource } from "./resource";

/* ── types ─────────────────────────────────────────────────────────────── */

export type Role = "admin" | "accountant" | "viewer";

/** A person as the API describes them. */
export type User = {
  id: string;
  name: string;
  /** Sign-in name. Stored lower-case. */
  email: string;
  role: Role;
  /** Switched-off accounts keep their name on entries they made. */
  active: boolean;
  createdAt: string;
  updatedAt?: string;
  lastSignInAt?: string | null;
  daysWrittenUp?: number;
  /** What the server will let them do. Only GET /me and sign-in carry it. */
  permissions?: Permission[];
};


export type Branch = {
  /** Permanent. Entries are keyed by it. */
  id: string;
  /** In full, e.g. "Enugu Head Office". */
  name: string;
  /** On tabs and table headers, e.g. "Enugu". */
  short: string;
  /** Archived branches leave Enter day but stay in the months they have figures for. */
  active: boolean;
  /** This month so far, for the Branches screen. */
  summary?: { month: string; revenue: number; daysWrittenUp: number; daysDue: number };
};

export type Result = { ok: true } | { ok: false; error: string };

/** The server's minimum (`minPasswordLength` in /config); it checks again. */
export const MIN_PASSWORD = 8;
const fail = (error: string): Result => ({ ok: false, error });
const OK: Result = { ok: true };

/* ── roles ─────────────────────────────────────────────────────────────── */

export const ROLES: { id: Role; label: string; description: string }[] = [
  {
    id: "admin",
    label: "Admin",
    description: "Everything an accountant can do, plus staff, branches and expense lines.",
  },
  {
    id: "accountant",
    label: "Accountant",
    description: "Writes up days and salary. Reads every book.",
  },
  {
    id: "viewer",
    label: "Viewer",
    description: "Reads the books and downloads reports. Cannot change figures.",
  },
];

export const roleLabel = (role: Role) => ROLES.find((r) => r.id === role)?.label || role;

export type Permission = "edit-book" | "manage-staff" | "manage-branches" | "manage-categories";

/* The server's grants, for staff rows that carry no `permissions` of their
   own. The signed-in user always has the server's list. */
const GRANTS: Record<Role, Permission[]> = {
  admin: ["edit-book", "manage-staff", "manage-branches", "manage-categories"],
  accountant: ["edit-book"],
  viewer: [],
};

export const can = (user: User | null | undefined, permission: Permission) =>
  !!user && user.active && (user.permissions ?? GRANTS[user.role]).includes(permission);

/* ── the staff list (admins only) ──────────────────────────────────────── */

/* Everyone, switched off included: Staff lists them, and only the server
   can say who exists. Only fetched once an admin opens Staff. */
const usersResource = resource(async () => {
  const raw = await api<{ items: User[] }>("GET", "/users?status=all");
  return raw.items;
});

export function useUsers(): Loadable<User[]> {
  return useResource(usersResource);
}

export const reloadUsers = () => usersResource.load();

/* ── the session ───────────────────────────────────────────────────────── */

/* `undefined` until GET /me has answered, then the signed-in person or null.
   `unreachable` is set when the server could not be asked at all, so the
   shell can offer a retry instead of bouncing a signed-in clerk to sign-in. */
let me: User | null | undefined = undefined;
let unreachable = false;
let loading: Promise<void> | null = null;
const sessionListeners = new Set<() => void>();
const emit = () => sessionListeners.forEach((fn) => fn());

const endListeners = new Set<() => void>();

/** Called whenever a session ends, so the store can drop the book it holds. */
export function onSessionEnd(fn: () => void) {
  endListeners.add(fn);
}

function setMe(next: User | null) {
  const ended = me && !next;
  me = next;
  unreachable = false;
  if (ended) {
    usersResource.invalidate();
    endListeners.forEach((fn) => fn());
  }
  emit();
}

/** Asks the server who is signed in. Safe to call often; calls share. */
export function refreshSession(): Promise<void> {
  if (loading) return loading;
  loading = api<User>("GET", "/me")
    .then(setMe)
    .catch((e) => {
      if (e instanceof ApiError && (e.code === "unauthenticated" || e.code === "account_disabled"))
        setMe(null);
      else {
        unreachable = true;
        emit();
      }
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/* Any call answered "signed out" (expired, switched off, password reset by
   an admin) ends the session here too, and the shell sends them to sign in. */
if (typeof window !== "undefined") onSignedOut(() => me && setMe(null));

/* Back to a tab after a while: an admin may have changed their role. */
function onVisible() {
  if (document.visibilityState === "visible" && me) refreshSession();
}

function subscribeSession(fn: () => void) {
  if (sessionListeners.size === 0) {
    document.addEventListener("visibilitychange", onVisible);
    if (me === undefined) refreshSession();
  }
  sessionListeners.add(fn);
  return () => {
    sessionListeners.delete(fn);
    if (sessionListeners.size === 0) document.removeEventListener("visibilitychange", onVisible);
  };
}

/**
 * `undefined` while the server is being asked, `null` when nobody is signed
 * in — the shell waits on the first and sends the second to /login.
 */
export function useCurrentUser(): User | null | undefined {
  return useSyncExternalStore(subscribeSession, () => me, () => undefined);
}

/** True when the server could not be reached to ask who is signed in. */
export function useSessionUnreachable(): boolean {
  return useSyncExternalStore(subscribeSession, () => unreachable, () => false);
}

function currentUser(): User | null {
  return me ?? null;
}

/** For the store: checked on every write, whatever the screen allowed. */
export const currentUserCan = (permission: Permission) => can(currentUser(), permission);

/* ── signing in ────────────────────────────────────────────────────────── */

const normalEmail = (email: string) => email.trim().toLowerCase();
const looksLikeEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export async function signIn(email: string, password: string): Promise<Result> {
  const result = await attempt<User>("POST", "/auth/login", {
    email: normalEmail(email),
    password,
  });
  if (!result.ok) return fail(result.error);
  setMe(result.data);
  return OK;
}

/* Signing out on purpose lands on a clean sign-in page; a session that simply
   ran out (another tab, a switched-off account) is sent back to where it was. */
let deliberateSignOut = false;

export async function signOut() {
  deliberateSignOut = true;
  /* Signed out here whatever the server says: a dropped connection must not
     leave someone stuck signed in on a shared office computer. The cookie
     expires on its own if the call never arrived. */
  await attempt("POST", "/auth/logout");
  setMe(null);
}

/** True once after signOut(), so the shell knows not to remember the page. */
export function consumeDeliberateSignOut() {
  const was = deliberateSignOut;
  deliberateSignOut = false;
  return was;
}

/* ── your own account ──────────────────────────────────────────────────── */

/* The browser checks the obvious mistakes first so the answer is instant;
   the server checks everything again and has the last word. */

export async function updateProfile(changes: { name: string; email: string }): Promise<Result> {
  if (!currentUser()) return fail("You are signed out.");
  const name = changes.name.trim();
  const email = normalEmail(changes.email);
  if (!name) return fail("Your name can't be empty.");
  if (!looksLikeEmail(email)) return fail("That doesn't look like an email address.");
  const result = await attempt<User>("PATCH", "/me", { name, email });
  if (!result.ok) return fail(result.error);
  /* PATCH /me answers without permissions; keep the ones we have. */
  setMe({ ...me, ...result.data, permissions: result.data.permissions ?? me?.permissions });
  return OK;
}

/** Signs the person out of every other device too (the server does that). */
export async function changePassword(current: string, next: string): Promise<Result> {
  if (!currentUser()) return fail("You are signed out.");
  if (next.length < MIN_PASSWORD)
    return fail(`The new password needs at least ${MIN_PASSWORD} characters.`);
  const result = await attempt("POST", "/me/password", {
    currentPassword: current,
    newPassword: next,
  });
  return result.ok ? OK : fail(result.error);
}

/* Earlier builds kept the whole book, staff and a sign-in in this browser.
   Nothing reads them any more; remove them so a demo book can't linger on a
   shared office computer. */
if (typeof window !== "undefined") {
  try {
    for (const key of [
      "sonichoice.accounting.v1",
      "sonichoice.accounts.users.v1",
      "sonichoice.accounts.branches.v1",
      "sonichoice.accounts.session.v1",
    ])
      window.localStorage.removeItem(key);
  } catch {
    /* Storage blocked (private window): nothing there to clean. */
  }
}

/** Signs every other browser out and keeps this one. */
export async function signOutOtherDevices(): Promise<Result> {
  if (!currentUser()) return fail("You are signed out.");
  const result = await attempt("POST", "/auth/logout-others");
  return result.ok ? OK : fail(result.error);
}

/* ── staff (admins only) ───────────────────────────────────────────────── */

/* The server enforces the rules that keep the book manageable (never
   switch off yourself, always one active admin) and words the refusal; these
   functions check only what can be told without asking. */

function requireAdmin(): Result | null {
  return can(currentUser(), "manage-staff") ? null : fail("Only an admin can change staff.");
}

/** After any change: re-read the list, and yourself if it was you. */
async function afterStaffChange<T>(result: Outcome<T>, id?: string): Promise<Result> {
  if (!result.ok) return fail(result.error);
  await usersResource.load();
  if (id && id === me?.id) await refreshSession();
  return OK;
}

export async function addUser(input: {
  name: string;
  email: string;
  role: Role;
  password: string;
}): Promise<Result> {
  const denied = requireAdmin();
  if (denied) return denied;
  const name = input.name.trim();
  const email = normalEmail(input.email);
  if (!name) return fail("Give their full name.");
  if (!looksLikeEmail(email)) return fail("That doesn't look like an email address.");
  if (input.password.length < MIN_PASSWORD)
    return fail(`The first password needs at least ${MIN_PASSWORD} characters.`);
  return afterStaffChange(
    await attempt("POST", "/users", { name, email, role: input.role, password: input.password })
  );
}

export async function setRole(id: string, role: Role): Promise<Result> {
  const denied = requireAdmin();
  if (denied) return denied;
  return afterStaffChange(await attempt("PATCH", `/users/${id}`, { role }), id);
}

/** Switching someone off signs them out everywhere at once (the server does it). */
export async function setUserActive(id: string, active: boolean): Promise<Result> {
  const denied = requireAdmin();
  if (denied) return denied;
  if (!active && me?.id === id) return fail("You can't switch off your own account.");
  return afterStaffChange(
    await attempt("POST", `/users/${id}/${active ? "activate" : "deactivate"}`),
    id
  );
}

/** Signs that person out everywhere; they use the new password next time. */
export async function resetPassword(id: string, password: string): Promise<Result> {
  const denied = requireAdmin();
  if (denied) return denied;
  if (password.length < MIN_PASSWORD)
    return fail(`The new password needs at least ${MIN_PASSWORD} characters.`);
  const result = await attempt("POST", `/users/${id}/password`, { password });
  return result.ok ? OK : fail(result.error);
}

/* ── branches in the books ─────────────────────────────────────────────── */

/** Whether a branch has anything written against it in a month. */
export function hasFigures(ledger: Ledger, branchId: string, year: number, month: number) {
  return (
    !!ledger.salaries[salaryKey(monthKey(year, month), branchId)] ||
    workingDays(year, month).some((d) => ledger.entries[entryKey(branchId, d)])
  );
}

/**
 * The branches a month's books should show: every open branch, plus any
 * archived one that has figures that month — so archiving a branch never
 * makes an old month's totals change.
 */
export function branchesForMonth(
  all: Branch[],
  ledger: Ledger,
  year: number,
  month: number
): Branch[] {
  return all.filter((b) => b.active || hasFigures(ledger, b.id, year, month));
}

export const branchShort = (all: Branch[], id: string) =>
  all.find((b) => b.id === id)?.short || id;



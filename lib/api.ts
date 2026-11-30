/**
 * The one door to the accounts API. Every screen-facing function in store.ts
 * and directory.ts goes through `api` or `attempt`, never `fetch` directly.
 *
 * Calls go to /api/v1 on this app's own origin; next.config.ts passes them to
 * the API server. See the API doc for the endpoints themselves.
 */

export const API_BASE = "/api/v1";

/** Stable error codes from the API. Branch on these, never on `message`. */
export type ApiErrorCode =
  | "invalid_request"
  | "unauthenticated"
  | "invalid_credentials"
  | "account_disabled"
  | "forbidden"
  | "not_found"
  | "version_conflict"
  | "duplicate_email"
  | "duplicate_name"
  | "last_admin"
  | "last_open_branch"
  | "last_open_expense_line"
  | "unsupported_media_type"
  | "validation_failed"
  | "sunday_not_allowed"
  | "empty_entry"
  | "note_required"
  | "archived_category"
  | "password_too_short"
  | "wrong_password"
  | "cannot_deactivate_self"
  | "kind_immutable"
  | "invalid_order"
  | "month_locked"
  | "rate_limited"
  | "server_error"
  /* Ours, for when the server could not be reached at all. */
  | "network_error";

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  /** The input to highlight, e.g. "notes.others". */
  readonly field?: string;
  readonly details: Record<string, unknown>;

  constructor(
    status: number,
    error: { code?: string; message?: string; field?: string; details?: Record<string, unknown> } = {}
  ) {
    /* The API's sentences are written to be shown as they are. */
    super(error.message || "Something went wrong on our side. Try again in a moment.");
    this.status = status;
    this.code = (error.code as ApiErrorCode) || "server_error";
    this.field = error.field;
    this.details = error.details || {};
  }
}

/* A signed-out answer from any call means the session has gone (expired,
   switched off, password reset by an admin). directory.ts listens so the
   shell can send the person back to sign in. */
const signedOutListeners = new Set<() => void>();
export function onSignedOut(fn: () => void) {
  signedOutListeners.add(fn);
  return () => {
    signedOutListeners.delete(fn);
  };
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Throws ApiError on any failure, including no connection. */
export async function api<T>(method: Method, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method,
      credentials: "include",
      cache: "no-store",
      headers: {
        // The API's CSRF check: every non-GET must carry it.
        "X-Requested-With": "sonichoice-accounts",
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, {
      code: "network_error",
      message: "Couldn't reach the server. Check your connection and try again.",
    });
  }

  if (res.status === 204) return null as T;
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const error = new ApiError(res.status, json?.error);
    if (error.code === "unauthenticated") signedOutListeners.forEach((fn) => fn());
    throw error;
  }
  return json as T;
}

/** What screens get back from a write: the sentence to show, plus where. */
export type Outcome<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: string; code: ApiErrorCode; field?: string; details: Record<string, unknown> };

/** `api` for screens: never throws, so a form can show the message as it is. */
export async function attempt<T>(method: Method, path: string, body?: unknown): Promise<Outcome<T>> {
  try {
    return { ok: true, data: await api<T>(method, path, body) };
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    return { ok: false, error: e.message, code: e.code, field: e.field, details: e.details };
  }
}

/** Query strings without the `undefined`s. */
export function query(params: Record<string, string | number | undefined | null>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
}

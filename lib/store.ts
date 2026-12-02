/**
 * Where the book lives: the accounts API, read a month at a time.
 *
 * Every screen reads through the hooks here and every write goes through the
 * functions here; nothing above this file calls the API for the book. A month
 * comes back from GET /months/{m}/ledger in exactly the Ledger shape the
 * aggregates in lib/accounting.ts take, so the sums every screen shows are
 * worked out the same way they always were.
 *
 * Months are cached while the tab is open, refreshed when a screen first asks
 * for them and whenever the tab comes back into view — two clerks write the
 * same book, and a figure on screen should not be an hour old. A save updates
 * the cached month from the server's answer, so the screen shows what the
 * server kept, not what was typed.
 *
 * The browser still checks the obvious things before a write (closed month,
 * no permission, a missing note) so the answer is instant, but the server
 * checks everything again and has the last word.
 */

"use client";

import {
  Category,
  CategoryKind,
  Entry,
  Ledger,
  dateKey,
  emptyLedger,
  isLocked,
  monthKey,
} from "./accounting";
import { Outcome, api, attempt, query } from "./api";
import { Loadable, Resource, resource, useResource } from "./resource";
import { configReady, today } from "./config";
import { Branch, Result, currentUserCan, onSessionEnd } from "./directory";

/* ── the shapes the API sends ──────────────────────────────────────────── */

type ApiCategory = {
  id: string;
  label: string;
  kind: CategoryKind;
  hint: string | null;
  reconcilesWith: string | null;
  requiresNote: boolean;
  archived: boolean;
  position: number;
};

type ApiEntry = {
  branchId: string;
  date: string;
  revenue: number;
  amounts: Record<string, number>;
  notes?: Record<string, string> | null;
  /* The month ledger sends the name; the single-day calls send {id, name}. */
  recordedBy?: string | { id: string; name: string } | null;
  recordedAt?: string | null;
  version?: number | null;
  recorded?: boolean;
};

type ApiBranch = {
  id: string;
  name: string;
  short: string;
  active: boolean;
  summary?: { month: string; revenue: number; daysWrittenUp: number; daysDue: number };
};

type ApiLedger = {
  month: string;
  categories: ApiCategory[];
  entries: Record<string, ApiEntry>;
  salaries: Record<string, number>;
  editable: boolean;
  editableUntil: string;
  lockReason: string | null;
};

/* The model keeps optional fields absent rather than null, so `c.hint &&`
   and `!c.archived` read the same as they always have. */
const toCategory = (c: ApiCategory): Category => ({
  id: c.id,
  label: c.label,
  kind: c.kind,
  ...(c.hint && { hint: c.hint }),
  ...(c.reconcilesWith && { reconcilesWith: c.reconcilesWith }),
  ...(c.requiresNote && { requiresNote: true }),
  ...(c.archived && { archived: true }),
});

const toEntry = (e: ApiEntry): Entry => ({
  branchId: e.branchId,
  date: e.date,
  revenue: e.revenue,
  amounts: e.amounts || {},
  notes: e.notes || {},
  recordedBy: typeof e.recordedBy === "string" ? e.recordedBy : e.recordedBy?.name,
  recordedAt: e.recordedAt || undefined,
  version: e.version ?? undefined,
});

const toBranch = (b: ApiBranch): Branch => ({
  id: b.id,
  name: b.name,
  short: b.short,
  active: b.active,
  ...(b.summary && { summary: b.summary }),
});

/* ── a month of the book ───────────────────────────────────────────────── */

export type MonthBook = {
  ledger: Ledger;
  /** The server's view of the month lock, for this person. */
  editable: boolean;
  editableUntil: string;
  lockReason: string | null;
};

const months = new Map<string, Resource<MonthBook>>();

function monthResource(key: string): Resource<MonthBook> {
  let r = months.get(key);
  if (!r) {
    r = resource(async () => {
      const raw = await api<ApiLedger>("GET", `/months/${key}/ledger`);
      return {
        ledger: {
          categories: raw.categories.map(toCategory),
          entries: Object.fromEntries(
            Object.entries(raw.entries).map(([k, e]) => [k, toEntry(e)])
          ),
          salaries: raw.salaries,
        },
        editable: raw.editable,
        editableUntil: raw.editableUntil,
        lockReason: raw.lockReason,
      };
    });
    months.set(key, r);
  }
  return r;
}

/**
 * One month of the book. `month` is 0-based, as everywhere in the model.
 *
 * Not ready until the branch list is too: every month view lays its figures
 * out by branch, and the two requests race each other.
 */
export function useMonthBook(year: number, month: number): Loadable<MonthBook> {
  const book = useResource(monthResource(monthKey(year, month)));
  const branches = useResource(branchesResource);
  if (branches.status === "ready" || !book.data) return book;
  return branches.status === "error"
    ? { status: "error", error: branches.error }
    : { status: "loading" };
}

const EMPTY_LEDGER = emptyLedger();

/**
 * Just the ledger, empty until it arrives — for the parts of a screen that
 * only render once the screen itself has waited on useMonthBook.
 */
export function useLedger(year: number, month: number): Ledger {
  return useMonthBook(year, month).data?.ledger ?? EMPTY_LEDGER;
}

/** The month a YYYY-MM-DD date falls in. */
export const useMonthBookOf = (date: string) =>
  useMonthBook(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1);

/** Fetch a month again, e.g. the Retry on a failed load. */
export function reloadMonth(year: number, month: number) {
  if (branchesResource.get().status === "error") branchesResource.load();
  return monthResource(monthKey(year, month)).load();
}

/* ── one day, read straight from the server ────────────────────────────── */

/** A day as GET /entries/{branch}/{date} describes it. */
export type Day = {
  /** Absent when nobody has written the day up. */
  entry?: Entry;
  /** The server's word on whether this person can change this day. */
  editable: boolean;
  editableUntil: string;
  lockReason: "sunday" | "month_locked" | "no_permission" | null;
};

type ApiDay = ApiEntry & {
  recorded: boolean;
  editable: boolean;
  editableUntil: string;
  lockReason: Day["lockReason"];
};

const days = new Map<string, Resource<Day>>();
const dayKey = (branchId: string, date: string) => `${branchId}|${date}`;

function dayResource(branchId: string, date: string): Resource<Day> {
  const key = dayKey(branchId, date);
  let r = days.get(key);
  if (!r) {
    r = resource(async () => {
      const raw = await api<ApiDay>("GET", `/entries/${branchId}/${date}`);
      return {
        entry: raw.recorded ? toEntry({ ...raw, branchId, date }) : undefined,
        editable: raw.editable,
        editableUntil: raw.editableUntil,
        lockReason: raw.lockReason,
      };
    });
    days.set(key, r);
  }
  return r;
}

/**
 * One day, fetched when the form opens it. The month ledger can be half a
 * minute old; the form needs the day's current version and the server's own
 * answer on whether it can be changed (Sunday, closed month, no permission).
 */
export const useDay = (branchId: string, date: string): Loadable<Day> =>
  useResource(dayResource(branchId, date));

export const reloadDay = (branchId: string, date: string) => dayResource(branchId, date).load();

/** After a change that reshapes every month (a line renamed or archived). */
function invalidateAllMonths() {
  for (const [key, r] of months) {
    if (r.hasListeners()) r.invalidate();
    else months.delete(key);
  }
}

/* ── branches and expense lines ────────────────────────────────────────── */

const branchesResource = resource(async () => {
  /* Archived ones too: old months still show a closed branch's figures. The
     summary is this month so far, for the cards on the Branches screen — by
     the server's date, which may be a different month from the device's. */
  await configReady();
  const month = today().slice(0, 7);
  const raw = await api<{ items: ApiBranch[] }>(
    "GET",
    `/branches?status=all&summaryMonth=${month}`
  );
  return raw.items.map(toBranch);
});

const categoriesResource = resource(async () => {
  const raw = await api<{ items: ApiCategory[] }>("GET", "/categories?status=all");
  return raw.items.map(toCategory);
});

const EMPTY_BRANCHES: Branch[] = [];

/** Every branch, open and archived, in the order they were opened. */
export function useBranches(): Branch[] {
  return useResource(branchesResource).data ?? EMPTY_BRANCHES;
}

/** The same, but undefined until the first answer — for screens that must wait. */
export function useBranchesLoaded(): Loadable<Branch[]> {
  return useResource(branchesResource);
}

export const reloadBranches = () => branchesResource.load();
export const reloadCategories = () => categoriesResource.load();

/** The chart of accounts, in form order, archived lines included. */
export function useCategories(): Loadable<Category[]> {
  return useResource(categoriesResource);
}

/* ── keeping it fresh ──────────────────────────────────────────────────── */

/* Back on the tab: someone else may have written up a day meanwhile. */
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    for (const r of [...months.values(), ...days.values(), branchesResource, categoriesResource])
      if (r.hasListeners()) r.load();
  });
}

/* Signing out must not leave one person's book in memory for the next. */
function forgetBook() {
  months.clear();
  days.clear();
  branchesResource.invalidate();
  categoriesResource.invalidate();
}
if (typeof window !== "undefined") onSessionEnd(forgetBook);

/* ── writing the book ──────────────────────────────────────────────────── */

const fail = (error: string): Result => ({ ok: false, error });
const OK: Result = { ok: true };

/** What a save tells the screen beyond ok / not ok. */
export type SaveOutcome =
  | { ok: true }
  | {
      ok: false;
      error: string;
      /** Someone saved this day first; the cache now holds their version. */
      conflict?: boolean;
      /** Which input to point at, e.g. "notes.others". */
      field?: string;
    };

/** Keeps the month ledger and the single-day cache in step with the server. */
function putEntryInCache(entry: Entry) {
  const r = months.get(entry.date.slice(0, 7));
  r?.update((book) => ({
    ...book,
    ledger: {
      ...book.ledger,
      entries: { ...book.ledger.entries, [`${entry.branchId}|${entry.date}`]: entry },
    },
  }));
  days.get(dayKey(entry.branchId, entry.date))?.update((day) => ({ ...day, entry }));
}

function dropEntryFromCache(branchId: string, date: string) {
  months.get(date.slice(0, 7))?.update((book) => {
    const entries = { ...book.ledger.entries };
    delete entries[`${branchId}|${date}`];
    return { ...book, ledger: { ...book.ledger, entries } };
  });
  days.get(dayKey(branchId, date))?.update((day) => ({ ...day, entry: undefined }));
}

/** What a refused save or clear means for the caches, and for the screen. */
function refused(
  result: Extract<Outcome<unknown>, { ok: false }>,
  branchId: string,
  date: string
): SaveOutcome {
  if (result.code === "version_conflict") {
    /* The other person's day is in the answer: take it, so the form shows it. */
    const current = result.details.current as (ApiEntry & { recorded?: boolean }) | undefined;
    if (current && current.recorded !== false) putEntryInCache(toEntry({ ...current, branchId, date }));
    else if (current) dropEntryFromCache(branchId, date);
    else {
      monthResource(date.slice(0, 7)).invalidate();
      dayResource(branchId, date).invalidate();
    }
    return { ok: false, error: result.error, conflict: true };
  }
  /* The month closed while the form was open: fetch the lock state again. */
  if (result.code === "month_locked") {
    monthResource(date.slice(0, 7)).invalidate();
    dayResource(branchId, date).invalidate();
  }
  return { ok: false, error: result.error, field: result.field };
}

/**
 * Saves a whole day (the server replaces, it does not merge). `version` is
 * the one the day had when it was loaded; the server refuses the save if
 * someone has saved it since, and the cache then takes their figures so the
 * screen can show them.
 */
export async function saveEntry(entry: Entry): Promise<SaveOutcome> {
  if (isLocked(entry.date, today())) return fail("This month is closed.");
  if (!currentUserCan("edit-book")) return fail("Your account can't change the book.");

  /* Notes only travel with the lines that have an amount. */
  const notes = Object.fromEntries(
    Object.entries(entry.notes || {}).filter(([id, text]) => entry.amounts[id] && text.trim())
  );
  const result: Outcome<ApiEntry> = await attempt("PUT", `/entries/${entry.branchId}/${entry.date}`, {
    revenue: entry.revenue,
    amounts: entry.amounts,
    notes,
    version: entry.version ?? null,
  });

  if (result.ok) {
    putEntryInCache(toEntry(result.data));
    return { ok: true };
  }
  return refused(result, entry.branchId, entry.date);
}

/** Empties a written-up day. `version` is the one the screen is showing. */
export async function clearEntry(
  branchId: string,
  date: string,
  version: number | undefined
): Promise<SaveOutcome> {
  if (isLocked(date, today())) return fail("This month is closed.");
  if (!currentUserCan("edit-book")) return fail("Your account can't change the book.");
  const result = await attempt(
    "DELETE",
    `/entries/${branchId}/${date}${query({ version })}`
  );
  if (result.ok) {
    dropEntryFromCache(branchId, date);
    return { ok: true };
  }
  return refused(result, branchId, date);
}

/** `month` is YYYY-MM. Send 0 to clear. */
export async function saveSalary(month: string, branchId: string, amount: number): Promise<Result> {
  const [y, m] = month.split("-").map(Number);
  if (isLocked(dateKey(y, m - 1, 1), today())) return fail("This month is closed.");
  if (!currentUserCan("edit-book")) return fail("Your account can't change the book.");

  const result = await attempt<{ amount: number }>("PUT", `/salaries/${month}/${branchId}`, {
    amount,
  });
  if (!result.ok) {
    if (result.code === "month_locked") monthResource(month).invalidate();
    return fail(result.error);
  }
  months.get(month)?.update((book) => ({
    ...book,
    ledger: {
      ...book.ledger,
      salaries: { ...book.ledger.salaries, [`${month}|${branchId}`]: result.data?.amount ?? amount },
    },
  }));
  return OK;
}

/* ── the chart of accounts (admins only) ─────────────────────────────── */

export type CategoryInput = {
  label: string;
  hint?: string;
  reconcilesWith?: string;
  requiresNote?: boolean;
};

function clean(input: CategoryInput) {
  return {
    label: input.label.trim(),
    hint: input.hint?.trim() || null,
    reconcilesWith: input.reconcilesWith?.trim() || null,
    requiresNote: !!input.requiresNote,
  };
}

/** Any change to the lines: re-read them, and the months that list them. */
async function afterLineChange<T>(result: Outcome<T>): Promise<Result> {
  if (!result.ok) return fail(result.error);
  await categoriesResource.load();
  invalidateAllMonths();
  return OK;
}

/** New lines go at the foot of their own group, so cash movements stay last. */
export async function addCategory(input: CategoryInput & { kind: CategoryKind }): Promise<Result> {
  if (!currentUserCan("manage-categories")) return fail("Only an admin can add lines.");
  const fields = clean(input);
  if (!fields.label) return fail("Give the line a name.");
  return afterLineChange(await attempt("POST", "/categories", { ...fields, kind: input.kind }));
}

/** Relabels the line everywhere, closed months included — the figures do not move. */
export async function updateCategory(id: string, input: CategoryInput): Promise<Result> {
  if (!currentUserCan("manage-categories")) return fail("Only an admin can change lines.");
  const fields = clean(input);
  if (!fields.label) return fail("The line needs a name.");
  return afterLineChange(await attempt("PATCH", `/categories/${id}`, fields));
}

/** One place up or down, within its own group. */
export async function moveCategory(id: string, by: -1 | 1): Promise<Result> {
  if (!currentUserCan("manage-categories")) return fail("Only an admin can reorder lines.");
  return afterLineChange(
    await attempt("POST", `/categories/${id}/move`, { direction: by === -1 ? "up" : "down" })
  );
}

export async function setCategoryArchived(id: string, archived: boolean): Promise<Result> {
  if (!currentUserCan("manage-categories")) return fail("Only an admin can archive lines.");
  return afterLineChange(
    await attempt("POST", `/categories/${id}/${archived ? "archive" : "reopen"}`)
  );
}

/* ── branches (admins only) ────────────────────────────────────────────── */

async function afterBranchChange<T>(result: Outcome<T>): Promise<Result> {
  if (!result.ok) return fail(result.error);
  await branchesResource.load();
  return OK;
}

export async function addBranch(input: { name: string; short: string }): Promise<Result> {
  if (!currentUserCan("manage-branches")) return fail("Only an admin can add branches.");
  const name = input.name.trim();
  const short = input.short.trim() || name;
  if (!name) return fail("Give the branch a name.");
  return afterBranchChange(await attempt("POST", "/branches", { name, short }));
}

/** The id never changes — every entry is filed under it — only the names. */
export async function renameBranch(
  id: string,
  input: { name: string; short: string }
): Promise<Result> {
  if (!currentUserCan("manage-branches")) return fail("Only an admin can rename branches.");
  const name = input.name.trim();
  const short = input.short.trim();
  if (!name || !short) return fail("Both names are needed.");
  return afterBranchChange(await attempt("PATCH", `/branches/${id}`, { name, short }));
}

export async function setBranchActive(id: string, active: boolean): Promise<Result> {
  if (!currentUserCan("manage-branches")) return fail("Only an admin can archive branches.");
  return afterBranchChange(
    await attempt("POST", `/branches/${id}/${active ? "reopen" : "archive"}`)
  );
}

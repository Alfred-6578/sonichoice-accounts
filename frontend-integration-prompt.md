# Prompt for Claude Code: connect Sonichoice Accounts to the live API

Copy everything below the line into Claude Code, run from the root of the accounts frontend repo.

---

You are working in the Sonichoice Accounts frontend (Next.js App Router, deployed on Vercel at https://sonichoice-accounts.vercel.app). Today the app is a demo: every piece of data lives in the browser's localStorage, sign-in checks a SHA-256 hash stored in the browser, and the November 2026 sample month is generated on the client. A real backend now exists and is live. Your job is to replace the localStorage data layer with the API, end to end, without changing how the app looks or behaves for the people using it.

Work in this order and keep me posted after each phase: (1) read the code and write a short plan, (2) API client and auth, (3) the book (entries, salaries, months), (4) setup screens (staff, branches, categories, profile), (5) remove the demo, (6) verify. Do not start a later phase until the earlier one builds and works. Make small, reviewable commits on a new branch (`feat/live-api`). Do not push or deploy unless I ask.

## 1. First, read the code

Before changing anything, find and read:
- Every module that reads or writes these localStorage keys: `sonichoice.accounting.v1` (categories, entries, salaries), `sonichoice.accounts.users.v1` (staff), `sonichoice.accounts.branches.v1` (branches), `sonichoice.accounts.session.v1` (who is signed in). They are small stores built on `useSyncExternalStore` with `read`, `write`, `use` functions, plus action functions that return `{ ok: true }` or `{ ok: false, error: "<sentence>" }`.
- The demo generator (the seeded November 2026 month, the three demo users, password `sonichoice123`), the SHA-256 salt/hash helpers, and the sign-in function.
- `lib/accounting.ts` (or wherever the week blocks, lock rule, day totals and month totals live). Keep this file: the screens still use it for display maths.
- Every screen: Overview `/`, Enter day `/entry`, Day book `/daybook`, Monthly sheet `/monthly`, Reports `/reports`, Staff `/staff`, Branches `/branches`, Categories `/settings`, Profile `/profile`, Sign in `/login`.

Then write me a plan: which files change, how the stores become API-backed, and anything in this prompt that doesn't match the code.

## 2. The API contract

Base URL: `https://accounts-api.sonichoicelogistics.com/api/v1`

### Rules for every request
- **Session:** `POST /auth/login` sets an HttpOnly cookie `sc_session` (7 days max, 12 hours idle). JavaScript never sees it. Every request must use `credentials: 'include'`.
- **CSRF header:** every request that is not a GET must send `X-Requested-With: sonichoice-accounts`, or it gets 403.
- **JSON only:** bodies are `application/json` (else 415), max 100 KB.
- **Shapes:** a list is `{ "items": [...] }`; a single thing is the object; creates return 201; actions with nothing to return give 204.
- **Money** is whole naira as integers (0 to 1,000,000,000). **Dates** are `YYYY-MM-DD`, **months** `YYYY-MM`, Lagos calendar.
- **Errors** always look like `{ "error": { "code": "...", "message": "...", "field": "...", "details": {} } }`. `message` is the exact sentence the current UI shows; display it as is. Branch on `code`, never on `message`. `field` names the input to highlight (for example `notes.others`, `amounts.fuel`, `email`).

### How the browser reaches the API (decide this first)
Use a Next.js rewrite so the browser calls the API on the frontend's own origin. This makes the session cookie first-party, which matters because Safari and iOS block third-party cookies; a direct cross-site call from vercel.app to sonichoicelogistics.com will fail to stay signed in on iPhones.

```js
// next.config.(js|ts)
async rewrites() {
  return [{ source: '/api/v1/:path*', destination: 'https://accounts-api.sonichoicelogistics.com/api/v1/:path*' }];
}
```

Then the client's base URL is just `/api/v1`. Read it from `process.env.NEXT_PUBLIC_API_URL ?? '/api/v1'` so it can be pointed elsewhere. Tell me in your summary that this is in place, because the backend team must then (a) remove the temporary cross-origin settings `FRONTEND_ORIGIN` and `COOKIE_SAMESITE`, and (b) raise `TRUST_PROXY` so sign-in rate limits see each person's IP instead of Vercel's.

### Endpoints

Permissions come from `GET /me` → `permissions`: `edit-book`, `manage-staff`, `manage-branches`, `manage-categories`. Admin has all four, accountant has `edit-book`, viewer has none. Check permissions, never role names.

**System (public)**
- `GET /health` → `{ status, database, version }`.
- `GET /config` → `{ today, timezone, currency, editGraceDays, minPasswordLength, demo, inventoryUrl }`. Use `today` (server's Lagos date) instead of the device clock for "today", the default month and the lock rule.

**Sign-in**
- `POST /auth/login` `{ email, password }` → 200 with the same object as `GET /me`. Errors: 401 `invalid_credentials`, 403 `account_disabled`, 429 `rate_limited`, 400 `invalid_request` (empty fields).
- `POST /auth/logout` → 204. `POST /auth/logout-others` → 204 (keeps this browser signed in).

**You**
- `GET /me` → `{ id, name, email, role, active, createdAt, updatedAt, lastSignInAt, daysWrittenUp, permissions[] }`. 401 means signed out.
- `PATCH /me` `{ name?, email? }` → the user. Errors: 409 `duplicate_email`, 422 `validation_failed`.
- `POST /me/password` `{ currentPassword, newPassword }` → 204, ends your other sessions. Errors: 422 `wrong_password`, 422 `password_too_short`. The "type it twice" check stays in the browser.

**The book**
- `GET /entries/{branchId}/{date}` → always 200:
  `{ branchId, date, weekday, week, recorded, revenue, amounts: {lineId: n}, notes: {lineId: text}, recordedBy: {id, name} | null, recordedAt | null, version | null, totals: { operating, cashMovement, dayTotal, balance }, lineIds: [], editable, editableUntil, lockReason }`.
  A day not written up has `recorded: false`, zeros, `version: null`. `lineIds` is the lines to show that day in order (open lines plus archived lines that hold figures). `lockReason` is `"sunday" | "month_locked" | "no_permission" | null`.
- `PUT /entries/{branchId}/{date}` `{ revenue, amounts, notes, version }` → 201 first save, 200 after; returns the saved day with the new `version`. It replaces the whole day. Send the `version` you loaded (or an `If-Match` header). Errors: 409 `version_conflict` with `details.current` = the other person's saved day; 422 `sunday_not_allowed`, `empty_entry`, `note_required` (field `notes.<lineId>`), `archived_category` (field `amounts.<lineId>`), `validation_failed`; 423 `month_locked` with `details.editableUntil`; 404 `not_found`; 403 `forbidden`.
- `DELETE /entries/{branchId}/{date}?version={n}` → 204, clears a day. Same 409 and 423 rules.
- `GET /entries?from&to&branchId&recordedBy` → `{ items: [day...] }`, range at most 93 days, `branchId` may repeat.
- `GET /salaries?month=YYYY-MM` → `{ month, editable, editableUntil, lockReason, items: [{ branchId, amount, updatedBy, updatedAt }] }`.
- `PUT /salaries/{month}/{branchId}` `{ amount }` → the salary row. 0 clears it. 423 when locked.
- `GET /months/{month}` → `{ month, label, today, workingDays[], weeks: [{ week, from, to, days }], editable, editableUntil, locked }`.
- `GET /months/{month}/ledger` → one month in exactly the shape the app keeps in `sonichoice.accounting.v1`:
  `{ month, categories: [{ id, label, kind, hint, reconcilesWith, requiresNote, archived, position }], branches: [{ id, name, short, active, ... }], entries: { "branchId|date": { branchId, date, revenue, amounts, notes, recordedBy: "<name>", recordedAt, version } }, salaries: { "month|branchId": amount }, editable, editableUntil, lockReason }`.
  Only salaries above 0 are included. This is the main read for Overview, Day book, Monthly sheet and Reports.

**Staff** (`manage-staff`)
- `GET /users?status=active|inactive|all&role=&q=` → `{ items: [{ id, name, email, role, active, createdAt, updatedAt, lastSignInAt, daysWrittenUp }], counts: { admin, accountant, viewer, active, total } }`, already in screen order.
- `POST /users` `{ name, email, role, password }` → 201. Errors: 409 `duplicate_email`, 422 `password_too_short`, `validation_failed`.
- `GET /users/{id}`; `PATCH /users/{id}` `{ role?, name?, email? }` (409 `last_admin`, `duplicate_email`).
- `POST /users/{id}/deactivate` and `/activate` → the user; switching off signs them out everywhere. Errors: 422 `cannot_deactivate_self`, 409 `last_admin`.
- `POST /users/{id}/password` `{ password }` → 204, signs that person out.

**Branches**
- `GET /branches?status=active|archived|all&summaryMonth=YYYY-MM` → items `{ id, name, short, active, createdAt, updatedAt, summary?: { month, revenue, daysWrittenUp, daysDue } }`. Any signed-in user.
- `GET /branches/{id}`.
- `POST /branches` `{ name, short? }` → 201 (`manage-branches`). The id is a slug of the short name and never changes. 409 `duplicate_name`.
- `PATCH /branches/{id}` `{ name, short }` (both required).
- `POST /branches/{id}/archive` and `/reopen` → the branch. 409 `last_open_branch`.

**Expense lines**
- `GET /categories?status=all|open|archived` → items in form order (expenses first, then cash movements). `kind` is `expense` or `cash-movement`.
- `GET /categories/{id}`.
- `POST /categories` `{ label, kind, hint?, reconcilesWith?, requiresNote? }` → 201, added at the foot of its group (`manage-categories`). 409 `duplicate_name`.
- `PATCH /categories/{id}` `{ label?, hint?, reconcilesWith?, requiresNote? }`; `""` or null clears a hint. Sending a different `kind` gives 422 `kind_immutable`.
- `POST /categories/{id}/move` `{ direction: "up" | "down" }` → the whole list. Swaps with the nearest line of the same kind.
- `PUT /categories/order` `{ ids: [...] }` → the whole list. Every id once, expenses first, else 422 `invalid_order`.
- `POST /categories/{id}/archive` and `/reopen` → the line. 409 `last_open_expense_line`.

**Not built yet** (keep computing these on the client from the ledger): `GET /months/{m}/overview`, `/daybook`, `/monthly-sheet`, `/branch-totals`, CSV exports, `GET /branches/{b}/days`, `GET /entries/{b}/{d}/history`, `GET /audit`, `POST /admin/import/local-book`. Leave a `TODO(api)` comment where each would plug in.

## 3. What to build

### API client
Create one module (for example `lib/api.ts`) that every call goes through:
- `api<T>(method, path, body?)` with `credentials: 'include'`, the `X-Requested-With` header on non-GET, JSON body, returns `null` on 204, throws an `ApiError { status, code, message, field, details }` otherwise.
- On any 401 `unauthenticated` from a non-auth call: clear the signed-in user in memory and send them to `/login` (keep the page they were on as `?next=`).
- Typed helpers per resource (`auth.login`, `me.get`, `entries.get/save/clear`, `months.ledger`, `salaries.set`, `users.*`, `branches.*`, `categories.*`) with TypeScript types matching the shapes above.

### Keep the UI, change what sits behind it
The fastest safe path is to keep each store's public interface (the hooks and action functions the screens call) and change only the inside:
- Reads: the store holds what the API returned, in memory only. On first use it fetches; `use()` keeps working through `useSyncExternalStore`. Show the existing empty or loading state while fetching; no flashing of demo data.
- Actions: become `async` and still resolve to `{ ok: true }` or `{ ok: false, error: message, field? }` so the screens' existing error display works. Update every caller to `await` them and to disable the button while the request is in flight.
- After a successful write, update the in-memory store from the server's response (or refetch the affected month), never from what the form assumed.
- Do not write any book, staff or branch data to localStorage any more.

### Sign-in and session
- Sign in form → `POST /auth/login`. Show the API message on failure. On success go to `?next=` or `/`.
- On app load call `GET /me`; the signed-in user and their `permissions` come from there. Replace every local permission check with `permissions.includes(...)`.
- Sign out → `POST /auth/logout`, then `/login`. "Sign out other devices", if the profile has room for it → `POST /auth/logout-others`.
- Delete the SHA-256 hashing, salts and every client-side password comparison.

### The book
- Month data: fetch `GET /months/{month}/ledger` for the month on screen (and the months Reports needs). Cache per month in memory. Overview, Day book, Monthly sheet and Reports keep using `lib/accounting.ts` on that data. Use `editable`, `editableUntil`, `lockReason` from the server for every lock message and disabled state.
- Enter day: load the day with `GET /entries/{b}/{d}` (keep its `version`). Save with `PUT` sending `version`. Map errors:
  - `version_conflict`: show the message, put `details.current` into the form (their figures and their new version) so the person can redo their change.
  - `note_required`, `archived_category`, `validation_failed`: highlight the input named in `field`.
  - `month_locked`, `sunday_not_allowed`: show the message and switch the form to read-only.
  - "Save & next" only moves on after a successful save.
  - If the UI has, or needs, a way to clear a written-up day, use `DELETE` with the version.
- Salary (Monthly sheet): `PUT /salaries/{month}/{branchId}` on blur or save, as the UI does today; 0 clears it.
- "Today", the default month and the "first missing day" use `GET /config` → `today`, not `new Date()`.

### Setup screens
- Staff: list from `GET /users?status=all` (use its `counts`), add, change role, switch off/on, reset password, each mapped to its endpoint. After adding someone, refetch the list (the server makes the id).
- Branches: `GET /branches?status=all&summaryMonth=<month on screen>` for the cards; add, rename, archive, reopen.
- Categories: add, edit, Up/Down (`/move`), drag reorder if it exists (`/categories/order`), archive, reopen. After any change, use the list the server returns.
- Profile: `PATCH /me` for name/email, `POST /me/password` for the password.

### Remove the demo
- The "Demo build, try a role" panel on the sign-in screen and anything that fills the email/password for a demo user.
- "Reset to the sample month" and "Reset staff and branches to the demo set" on Categories, and the demo data generator, the seeded users and the sample-month code (keep any pure maths that other code still imports).
- On first load after this ships, remove the old localStorage keys (`sonichoice.accounting.v1`, `sonichoice.accounts.users.v1`, `sonichoice.accounts.branches.v1`, `sonichoice.accounts.session.v1`) so stale demo data can't leak back in.

## 4. Verify before you hand it back
Run the type check, lint and build, and fix everything. Then test in the browser against the live API, using accounts I give you at runtime (never put a password in code, tests, commits or logs). Production data is real: create clearly named test records only where asked, and undo what you change (clear test days, set salaries back to 0, rename things back).

Checklist:
- Sign in works, wrong password shows "That email and password don't match an account.", reload keeps you signed in, sign out returns to /login, a 401 anywhere sends you to /login.
- An accountant can write up days and salaries but sees no Staff/Branches/Categories edit controls; a viewer can read everything and change nothing; every refusal shows the server's sentence.
- Enter day: create, edit, a day in a closed month shows the lock message with the right date, a Sunday can't be picked, "Others" without a note shows the note error on the note field, totals match the server's `totals`.
- Two tabs editing the same day: the second save shows the conflict message and loads the first tab's figures.
- Overview, Day book, Monthly sheet and Reports show the same figures as before for the same data, and switch months correctly.
- Staff, Branches, Categories and Profile actions all persist across a hard reload (proof they reached the server).
- Nothing about the book, staff, branches or session is left in localStorage (check DevTools → Application).
- Works in Safari / on an iPhone (the cookie must survive), which depends on the rewrite in section 2.

When you finish, give me: what changed (by file), the commits, anything in this prompt that turned out wrong, the `TODO(api)` list, and what the backend team must change on their side (the rewrite settings above).

# Errors people can act on, step 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every error that answers a person is saved in cleaned form, Jason can open what really happened from the error itself or from an Errors page, and saving a new note or reminder twice makes one.

**Architecture:** One new table, `user_errors`: a row per problem, per person, per day, that counts up. The server writes it after the answer has gone; the browser only says which code was read, on which page. An admin-only lookup and the Errors page read it, and nothing else does. New notes and reminders carry a key made in the browser, unique per person in the database, so a repeat finds the first one.

**Tech Stack:** Next.js 16.4 (App Router), React 19.3, TypeScript, Tailwind v4, Drizzle on Neon (production) and PGlite (local), sonner, `node:test` through `tsx`, `scripts/smoke-*.ts`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-29-error-experience-design.md`: "What only an admin sees", "What is saved" and "Step 2". What step 1 left is in `2026-12-29-error-experience-step-1-decisions.md`.

## Global Constraints

- A failure's code travels beside its words and is never on screen. The Errors page and Details are the only places that show one, to an admin.
- The real error is never sent to the browser with the message. `canOpenAdmin` only decides whether the Details line is drawn; the server checks again when it is opened.
- Saving a record can't slow, change or break the answer. If it fails it is dropped. If the database is refusing queries it isn't tried.
- Not saved: background jobs (`job.…`), best-effort warnings, form mistakes, rate limits, being offline, out of Orbit credits, no AI key.
- Words are saved without inserted values. The real error is cleaned and at most 500 characters.
- A retry never writes old over new.
- An error pop-up is one row: icon, words, button on one center line. Under the pricing buttons the error and its full-width Tell Jason are centered. Details goes under that, never into the row.
- Voice: "Couldn’t", curly apostrophes, no closing period, no "!". `scripts/smoke-toast-copy.ts` enforces it.
- Page JavaScript stays under 400 KB, 200 KB for marketing pages. Details loads on demand, for admins only.
- Do not export a `maxDuration` that no other route has: production allows 12 functions and is at the cap.
- `src/lib/report-error.ts` must not gain an import that reaches `@/db` or `next/server`: nearly every page loads it, and `next/server` alone keeps the `tsx` scripts from exiting.
- Read the guide in `node_modules/next/dist/docs/` before writing anything Next.js.
- 44px touch targets, light and dark, reduced motion, tokens only for color.
- The repository is public: no real names, addresses or error texts from production in tests, commits or the pull request.
- Every new smoke is added to `MANIFEST` in `scripts/run-smoke.ts`; one that reads `src/` also needs `node scripts/list-source-readers.mjs --update`.
- Every task is reviewed before the next one starts. The pull request isn't merged unless Jason says so.

## Review Focus

1. One person's name, in no quotes, inside an error Orbit throws itself ("No contact named Ada"): cleaning can't see that it is a name, so it must not be in the message at all (Task 3).
2. The browser says what was read before the server has saved the error. It must still be marked as seen (Task 6).
3. Two people meet the same uncaught error, which Next.js gives the same code. Each gets a row of their own, and the total isn't counted twice (Task 6).
4. Something that isn't an error is thrown (`undefined`, a string, an object), or one with a message of a million characters (Task 3).
5. A save fails, the person changes the text and saves again, then presses Try again on the old card. The changed text stays: the old card is gone by then (Task 12).
6. Someone whose account is deleted still has an old tab open that reports an error. No row is made for them (Task 6).

## What Jason decided (December 31)

- Pull request 847 is brought up to date on its own branch and he merges it by itself.
- The privacy page change comes with a new terms version, so every account sees the notice once.
- Every task is built by a fresh helper and reviewed before the next one starts.

## Decisions that differ from the design, or fill it in

- **An entry in `analytics-routes.ts` isn't needed.** Admin pages are left out of that list on purpose. The guard is that the page sits under the admin layout (`smoke-admin-analytics`), which it will.
- **Notes and reminders get a new `save_key` column.** `interactions.external_id` looks reusable, but two activity counts read "has an `external_id`" as "not written by hand" (`src/lib/activity.ts:57`, `src/lib/admin-trends.ts:528`), so notes saved that way would drop out of them.
- **The browser sends the page's address and the server keeps its pattern.** The list of patterns is on the server only.
- **An uncaught error starts as "someone we don't know".** When the browser says who read it, that one occurrence moves to the person, so counts add up.
- **The data export leaves out the real error, the place and the codes.** Otherwise anyone could read a real error by downloading their data.

## Files

| File | Job |
|---|---|
| `src/db/schema.ts`, `src/db/index.ts` | `user_errors`; `save_key` on `interactions` and `reminders` |
| `src/lib/user-errors/clean.ts` (new) | Cleaning and grouping. No database |
| `src/lib/user-errors/hook.ts` (new) | How `report-error.ts` reaches the saver without importing it |
| `src/lib/user-errors/install.ts` (new) | Puts the saver in place when the server starts |
| `src/lib/user-errors/save.ts` (new) | Writes the table |
| `src/lib/user-errors/read.ts` (new) | Reads it: Details, the Errors page, the tab's number |
| `src/lib/report-error.ts`, `src/lib/api/route-error.ts`, `src/lib/request-errors.ts` | Hand errors to the saver |
| `src/app/api/p/v/route.ts`, `src/lib/client-events.ts` | What the person read |
| `src/app/api/admin/error-details/route.ts` (new) | Answers Details, for an admin only |
| `src/lib/admin-viewer.ts` (new) | Browser: whether to draw the Details line |
| `src/components/admin/error-details.tsx` (new) | The Details line, loaded on demand |
| `src/app/(clerk)/(admin)/admin/health/errors/` (new) | The Errors page |
| `src/lib/save-key.ts` (new) | One key per thing being saved |

## Before starting

`npm ci --ignore-scripts --engine-strict=false` from this worktree's root. Never link the main checkout's `node_modules`. No `.env`: the app runs in demo mode on its own local database, where the demo account counts as an admin on `next dev`. One unit test: `node --import tsx --test <file>`. One smoke: `npx tsx scripts/run-smoke.ts --only <name>`. Set `TEMP` and `TMP` to a folder of this session's own first.

---

### Task 1: Pull request 847

**Files:** on its own branch, `claude/privacy-error-redaction`, in a separate worktree. Modify `src/lib/report-error.ts`, `src/lib/sentry-scrub.ts`, `src/lib/db-error-redact.ts`, `scripts/smoke-error-redaction.ts`.

**Interfaces:**
- Produces: `redactQueryParams(text: string): string` and `redactDbError(err: unknown): unknown` in `src/lib/db-error-redact.ts`.

- [ ] Merge `origin/main` into the branch. In both conflicts keep main's version and add only what main lacks: `redactDbError` in `reportError`, `redactQueryParams` in `scrubText`, and the scrub of nested extras.
- [ ] Failing test: an error whose `cause` is a failed query comes back with that query's values gone. Today only the outer error is looked at.
- [ ] Make `redactDbError` walk up to five causes, copying and never changing the original.
- [ ] Find out why smoke shards 3 and 4 failed there, and fix it if it is this change.
- [ ] Push, wait for its checks, and tell Jason it is ready. He merges it.
- [ ] Merge the result into this branch. If Jason hasn't merged it yet, merge the branch itself and go on.

### Task 2: The table and its life

**Files:**
- Modify: `src/db/schema.ts`, `src/db/index.ts`, `scripts/setup-db.ts`, `scripts/schema-ddl.lock.json`, `src/lib/event-prune.ts`, `src/app/api/imports/process-stalled/route.ts:268`, `src/lib/user-data.ts:656-670`
- Test: `scripts/smoke-user-errors.ts` (new), `scripts/smoke-purge.ts`

**Interfaces:**
- Produces: `userErrors` in `schema.ts`; `interactions.saveKey`, `reminders.saveKey` (`text("save_key")`).

```sql
CREATE TABLE IF NOT EXISTS user_errors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL DEFAULT '',      -- '' while the account isn't known
  day date NOT NULL,                     -- UTC
  problem text NOT NULL,                 -- problemKey(place, cause)
  place text NOT NULL,
  page text,
  words text,
  cause text NOT NULL,
  fixable boolean NOT NULL DEFAULT false,
  seen boolean NOT NULL DEFAULT false,
  count integer NOT NULL DEFAULT 1,
  codes text[] NOT NULL DEFAULT '{}',    -- newest first, five at most
  created_at timestamptz NOT NULL DEFAULT now(),
  last_at timestamptz NOT NULL DEFAULT now()
);
-- user_errors_day_uidx UNIQUE (user_id, day, problem); user_errors_created_idx (created_at); user_errors_last_idx (last_at)
-- interactions_user_save_key_uidx and reminders_user_save_key_uidx: UNIQUE (user_id, save_key) WHERE save_key IS NOT NULL
```

(The comments stay out of the DDL template, which allows none.)

- [ ] Failing smoke: a row 31 days old goes in the cleanup and one 29 days old stays; deleting an account's activity removes its rows and leaves another person's; the data export of an account has `words`, `page`, `count` and the dates, and has none of `cause`, `place`, `codes`, `problem`.
- [ ] Add the table and columns. Take the next free `SCHEMA_VERSION`: 268 today (main is 265, open branches hold 266 and 267). Check every remote branch again right before pushing.
- [ ] `npx tsx scripts/smoke-schema-ddl.ts --update`, then run `smoke-schema-ddl`, `smoke-user-errors`, `smoke-purge`, `smoke-purge-selective`, `smoke-export-limit`. All pass.
- [ ] Commit.

### Task 3: Cleaning and grouping

**Files:**
- Create: `src/lib/user-errors/clean.ts`, `src/lib/user-errors/clean.test.ts`
- Modify: whichever `new Error(…)` calls the audit below finds

**Interfaces:**
- Consumes: `redactDbError`, `scrubText`, `splitReference`.
- Produces: `cleanCause(err: unknown): string`, `plainWords(words: string): string`, `problemKey(place: string, cause: string): string`.

`cleanCause` gives `Name: message`, then ` ← Name: message` for up to three causes, each redacted, scrubbed, with quoted values hidden and whitespace collapsed; a failed query keeps 120 characters of its SQL so the driver's reason still fits; 500 characters in all. A quoted value becomes `“…”`, unless it is an identifier: letters, digits, dots and underscores with at least one underscore, or directly after `column`, `relation`, `constraint`, `table`, `index`, `property`, `reading`, `module` or `function`. Straight, curly and back quotes all count; an apostrophe inside a word is not a quote. `plainWords` does the same to words, drops a stored "(ref …)", and stops at 200. `problemKey` is the first 16 hex characters of the SHA-256 of the place and the cause with ids, hex runs of 8 or more and numbers replaced by `#`.

- [ ] Failing tests:
  - An error with a note, a name and an email in it, both in quotes and as a failed query's values, keeps none of the three. The same for `plainWords("Couldn’t send to “Ada Lovelace”")` → `Couldn’t send to “…”`.
  - `Cannot read properties of undefined (reading 'fullName')` stays whole; so does `violates unique constraint "contacts_user_email_uidx"`.
  - `Couldn't reach it, and it isn't there` stays whole.
  - Same key for `Contact 1f0c…-… not found after 3 tries` and the same with another id and number; a different key for another place, and for another message.
  - `undefined`, `null`, `"text"`, `{ code: 5 }`, an `Error` with no message, and one with a million characters all give 1 to 500 characters, in under 100 ms together.
- [ ] Implement, tests pass.
- [ ] Audit the 124 `new Error(` calls in `src` that insert a value. An id, a status, a count or a fixed word may stay. A person's content (name, title, file name, address, note, search) comes out of the message. List what changed in the decisions file.
- [ ] Commit.

### Task 4: Errors the server knows about

**Files:**
- Create: `src/lib/user-errors/hook.ts`, `src/lib/user-errors/install.ts`, `src/lib/user-errors/save.ts`
- Modify: `src/lib/report-error.ts`, `src/lib/request-errors.ts`, `src/instrumentation.ts`, `src/lib/checkout-failure.ts:22`, and the callers listed below
- Test: `src/lib/report-error.test.ts`, `scripts/smoke-user-errors.ts`, `scripts/smoke-report-error.ts`

**Interfaces:**
- Produces, in `hook.ts` (imports nothing; the saver is kept on `globalThis` under `Symbol.for("orbit.user-errors")`):

```ts
export type ErrorToSave = {
  err: unknown; code: string; place: string; userId: string | null;
  /** What the person read; null when only the browser knows. */
  words: string | null;
  fixable: boolean;
};
export function setErrorSaver(save: ((e: ErrorToSave) => void) | null): void;
/** Does nothing when no saver is set, for a `job.` place, or when the saver throws. */
export function saveError(e: ErrorToSave): void;
```

- `install.ts`: `installErrorSaver(): void`. Its saver calls `after()` in the same tick and imports `save.ts` inside it; outside a request it runs on its own.
- `save.ts`: `saveUserError(e: ErrorToSave): Promise<void>`. One upsert on `(user_id, day, problem)`: count up, newest words and cause, `last_at`, code to the front of `codes`.
- `ReportContext` gains `words?: string` and `fixable?: boolean`. `reportError` saves when `words` is given, before the once-a-minute limit on warnings, and never when `isNeonRefusal(err)`. `reportedFailure` passes the words it returns.

- [ ] Failing tests: `reportedFailure` on a fault hands the saver the code it returns, the words, the place and the account; a plain `reportError`, `reportAndContinue`, a `job.` place, a rate limit, a `UserFacingError` and a refused database hand it nothing; a second warning within a minute is still saved; a saver that throws changes nothing about the answer. In the smoke: the same problem three times in a day is one row with count 3 and three codes, seven times keeps the last five codes, the next day is a new row, another person is another row.
- [ ] Implement. `src/instrumentation.ts` installs the saver in `register()`, only when `NEXT_RUNTIME === "nodejs"` and by dynamic import, so the edge bundle stays as it is.
- [ ] `reportRequestError` saves an uncaught error under its digest with no account and no words, and waits for it, for three seconds at most. Skipped: no digest, the database outage, the edge runtime, and routes only machines call (`/api/webhooks`, `/api/v1`, `/api/mcp`, `/api/cron`, `/api/ops`, `/api/jobs` and those in `src/lib/schedules.ts`). Place is `routeType:routePath`. The Slack part keeps working as it does.
- [ ] Pass the words where code reports and then answers the person itself: `checkout-failure.ts:22`, `billing.ts:284`, `apple.ts:169`, `billing-portal.ts:53`, `contact-message-submit.ts:84,109,120`, `subscription-management.ts:146,185,252,284,310`, `radar/invites.ts:259`, and the ones among the other direct callers that do the same.
- [ ] Point the comments in `error-events.ts`, `request-errors.ts` and `schema.ts` to the new table.
- [ ] Run the tests, plus `smoke-server-graph` and `smoke-instrumentation`: neither page graph nor edge bundle grew. Commit.

### Task 5: Errors the person can fix

**Files:**
- Modify: `src/lib/report-error.ts`, `src/lib/api/route-error.ts`, `src/lib/errors.ts` (`aiProviderError`, `asActionResult`), `src/actions/notion.ts:108`, `src/lib/cloud-notes/extract.ts:65-69`, `src/actions/capture-drive.ts:91-98`, `src/actions/drive.ts:52`, and the others that turn a refusal from outside into words
- Test: `src/lib/errors.test.ts`, `src/lib/report-error.test.ts`, `scripts/smoke-route-errors.ts` or the smoke that covers `routeError`

**Interfaces:**
- `asActionResult(fn, where?: string)`. With `where`, a `UserFacingError` that has a cause is saved.
- An AI error for a refused key or an empty balance carries a cause of `provider + HTTP status + the provider's short error code`, never its text.

- [ ] Failing tests: a `UserFacingError` with a cause is saved as fixable and comes back with a code; one without a cause is neither, and its answer is the same as today; a refused AI key and an empty provider balance are saved as fixable; no AI key, an AI rate limit, offline and out of Orbit credits are not saved; a `ReauthRequiredError` is saved as fixable; a provider's answer that quotes a person's note appears nowhere in the saved cause; `routeError` adds the code to a 400 that has a cause.
- [ ] Implement, and attach the cause where a connected service, an AI provider or a file refused. A check Orbit makes itself, such as "that doc is too long", gets none.
- [ ] Run, commit.

### Task 6: What the person read

**Files:**
- Modify: `src/lib/client-events.ts`, `src/app/api/p/v/route.ts`, `src/lib/user-errors/save.ts`, `src/components/ui/error-card.tsx`, `src/lib/error-card.ts` (`Problem.record`), `src/lib/toast.tsx` (`OrbitErrorData.record`), `src/components/error-fallback.tsx`, `src/app/global-error.tsx`, and the pop-ups that insert a name or a file
- Test: `scripts/smoke-user-errors.ts`, `src/lib/plain-words.test.ts` (new), the smoke that covers `/api/p/v`

**Interfaces:**
- `sendErrorRead(read: { code: string; words: string }): void` in `client-events.ts`. Sends `{ kind: "read", id, code, words, path }` once per showing, by the same beacon as today.
- `saveErrorRead(read: { code: string; words: string; page: string; userId: string | null }): Promise<boolean>` in `save.ts`. False when no row has that code in the last day.
- `Problem.record?: string`: the plain version of words that hold a name or a file.

What `saveErrorRead` does with the row it finds:
- The person's own row: seen, and the page.
- A row with no account, and the reader is signed in: one occurrence moves to a row of theirs with the same day, problem, place and cause, marked as seen.
- A row with no account, and the reader is signed out: seen, and the page.
- Another person's row: nothing.
- Words are used only where the row has none, through `plainWords`.
- A row for an account is made only if that account still has its settings row.

- [ ] Failing smoke tests for each line above, and: two people reading the same digest get a row each and the total is 2; a made-up code stores nothing; a report that comes before the save is found on the second look; the stored page is `/contacts/[id]`, never the address.
- [ ] Implement. In the route, `read` is handled after the origin check and the limit but before the analytics switches: turning analytics off must not turn this off. It answers 204 at once and looks a second time after two seconds, in `after()`.
- [ ] Call it when a card with a code is drawn and when a later failure brings a new code, when a page error is shown (not during the quiet retry), and from `global-error`.
- [ ] Give the pop-ups that insert a name, a file or an address a `record` ("Couldn’t send to a contact"). A test fails for any `toast.error` or `toast.failure` with an inserted value and no `record`, apart from a list of those that insert only a number, a size or a limit.
- [ ] Run, check that the shared page JavaScript grew by less than 0.5 KB, commit.

### Task 7: Details, on the server

**Files:**
- Create: `src/lib/user-errors/read.ts`, `src/app/api/admin/error-details/route.ts`, `scripts/smoke-error-details.ts`

**Interfaces:**
- `GET /api/admin/error-details?code=…` → `{ found: true; details: ErrorDetails } | { found: false }`, `Cache-Control: private, no-store`.

```ts
export type ErrorDetails = {
  cause: string; place: string; page: string | null; words: string | null; fixable: boolean;
  /** Over 30 days, for this problem. `people` counts accounts; those not known count as none. */
  times: number; people: number; yours: number; firstAt: string; lastAt: string;
};
export function errorDetails(code: string, viewer: string): Promise<ErrorDetails | null>;
```

- [ ] Failing guard: the route answers 404, with a body that is the same each time and says nothing about the code, for a signed-out visitor, a normal account, and an admin with the "view as a user" cookie, each asking for a code that exists. An admin gets the record. A code that isn't there answers `{ found: false }` to an admin.
- [ ] Implement as `src/app/api/admin/export/route.ts` does it (`requireAdminUserId`), plus `isViewingAsUser`. No `maxDuration`.
- [ ] Run with `smoke-admin-gate`. Commit.

### Task 8: Details, on the error

**Files:**
- Create: `src/lib/admin-viewer.ts`, `src/components/admin/error-details.tsx`
- Modify: `src/components/ui/error-card.tsx`, `src/lib/toast.tsx`, `src/components/error-fallback.tsx`, `src/lib/error-ref.ts`, `src/lib/errors.ts`, `src/lib/app-pulse-store.ts`, the admin layout and its `error.tsx`, `src/actions/billing.ts`, `src/lib/checkout-failure.ts`, `src/components/pricing/subscription-checkout-button.tsx`, `src/components/credits/buy-pack-button.tsx`
- Test: `scripts/smoke-error-toast.ts`, `scripts/smoke-error-screen.ts`, `src/lib/error-card.test.ts`

**Interfaces:**
- `setAdminViewer(on: boolean): void`, `useAdminViewer(): boolean` in `admin-viewer.ts`. Set from the pulse's `canOpenAdmin`, and by the admin layout.
- `ErrorDetails({ code, words, thrown, onToggle }: { code: string | null; words: string; thrown: string | null; onToggle?: (open: boolean) => void })`.
- `CheckoutResult`'s failure gains `admin?: true`; `InlineError` gains `admin?: boolean`.

Closed, it is one quiet line under the card's row: a chevron, "Details", and "Only admins see this". Open, in this order: what really happened; the place and page; "3 other people, 12 times in 30 days" or "Only you, once"; Copy, and Open in Errors (`/admin/health/errors?code=…`). No record: "No record of this one. The browser says: …" with the error's own name and message, which `friendlyError` holds beside the words in this browser's memory only, as it does the code.

- [ ] Failing tests: not drawn, and its code not requested, for a normal viewer; drawn closed for an admin; opening it asks the server once; `{ found: false }`, a 404 and no connection each say so instead of spinning; a pop-up with Details open stays until it is closed; the row above doesn't move when the line is there; the button and the words are still on one center line.
- [ ] Implement with `lazy`, falling back to nothing if the download fails. Screen readers aren't told about the line: it is outside the card's live region.
- [ ] Look at it, light and dark, at 390px and 1280px: a pop-up, a pricing error, a page error. Commit.

### Task 9: The Errors page

**Files:**
- Create: `src/app/(clerk)/(admin)/admin/health/errors/page.tsx`, `loading.tsx`, and a client part for the search box and the switch if a plain form won't do
- Modify: `src/lib/user-errors/read.ts`, `src/components/admin/admin-tabs.tsx:62`, `admin/health/_ops/data.ts`, `admin/health/_ops/ops-shell.tsx`
- Test: `scripts/smoke-admin-errors.ts` (new), `scripts/smoke-admin-render.ts`, `scripts/smoke-admin-redirects.ts`

**Interfaces:**

```ts
export type ProblemRow = {
  problem: string; words: string | null; page: string | null; place: string; cause: string; fixable: boolean;
  /** Named as the feedback console names a sender, most recent first. */
  people: { userId: string; name: string; times: number; lastAt: Date }[];
  times: number; lastAt: Date; codes: string[];
  /** Tell Jason messages sent with one of these codes. */
  told: { feedbackId: string; subject: string | null; at: Date }[];
};
export function listProblems(opts: { search?: string; unseen?: boolean; code?: string }): Promise<ProblemRow[]>;
/** Problems seen in the last 24 hours that the person couldn't fix. */
export function countRecentProblems(): Promise<number>;
```

- [ ] Failing smoke: three people with one problem are one row, newest first; the row says one name "and 2 others"; two problems on one page are two rows; search finds by words, page, cause, place, name and email; `%` and `_` in a search are plain characters; unseen problems are left out until asked for; `code` finds an unseen one too; a fixable problem is listed and not counted; one from 25 hours ago is listed and not counted; a Tell Jason message with a matching code comes with its row; 100 rows at most.
- [ ] Implement. Tab "Errors" between Systems and AI & data. The same number goes on the tab and in the banner ("2 errors people saw"), as the shell's comment asks. A failed read shows the page with a note, not an error screen.
- [ ] The page also says: "When the database is down, nothing can be saved here. Those errors are in Sentry." Empty: "Nobody has seen an error in the last 30 days."
- [ ] The "Failures that used to vanish" panel stays as it is. Read-only: no button that changes anything.
- [ ] Look at it on `next dev` with made-up rows, light and dark, phone and desktop. Commit.

### Task 10: The failures that say nothing

**Files:** the 62 places where a server catch returns words or nothing without a report.

- [ ] List them with a script kept out of the repo. Go through each by hand. It either reports with its words, or goes in the decisions file as harmless with the reason (a malformed body's 400, a scheduled route's own answer, an API envelope).
- [ ] `src/actions/chat-actions.ts:187` and `:223` return an error's own message to the person today. They get Orbit's words and a report.
- [ ] A test for each that now answers differently. Commit.

### Task 11: A repeated note or reminder makes one

**Files:**
- Modify: `src/lib/contact-writes.ts:1628`, `src/lib/reminder-writes.ts:103`, `src/actions/contacts.ts:969`, `src/actions/reminders.ts:345`, `src/actions/chat-cards.ts:165`, `src/actions/capture.ts:203`, and the input schemas
- Test: `scripts/smoke-save-key.ts` (new)

**Interfaces:**
- `LogInteractionInput` and `CreateReminderInput` gain `saveKey?: string`; the actions take a UUID and nothing else. `logChatMeetingNotes(eventId, notes, saveKey?)` uses `key:contactId` for each guest. `confirmBulkCapture`'s batch gains `again?: boolean`.

- [ ] Failing smoke: the same key twice gives one row and the same id back, for a note and a reminder; the second time there is no second activity entry, no moved follow-up date and nothing taken from the daily reminder limit, even when that limit is reached; two at the same moment give one row; the same key for two people gives each their own; no key works as today; a note with a key still counts as written by hand in the activity counts; meeting notes for three guests, sent twice, are three rows.
- [ ] Implement: look first, before the limit; on a unique clash read the row that won.
- [ ] `confirmBulkCapture` with `again` returns the batch already saved for the same text and contact in the last hour. Its notes and reminders already can't double; its batch could.
- [ ] Run, commit.

### Task 12: Try again on new notes and reminders

**Files:**
- Create: `src/lib/save-key.ts`, `src/lib/save-key.test.ts`
- Modify: `src/components/contacts/log-interaction-sheet.tsx`, `src/components/reminders/reminder-form-dialog.tsx`, `src/components/chat/cards/contact-quick-actions.tsx`, `src/components/chat/cards/thing-cards.tsx:209`, `src/components/imports/import-history.tsx:622`, `src/components/layout/command-palette-dialog.tsx:308`, `src/lib/toast.tsx` (`runToastAction` takes a key)
- Test: `e2e/13-errors.spec.ts`, `scripts/smoke-toast-actions.ts`

**Interfaces:**
- `createSaveKey(): { for(content: unknown): string; done(): void }`. The same key while the content is the same, a new one when it changes or after `done()`.

- [ ] Failing tests: the key rules above; in the browser, a reminder whose save lands but whose answer is lost shows Try again, one press closes the form and says it is set, and the list has one; the same for a note; changing the text and saving again takes the old card down; closing the form while the card is up, then Try again, still saves what was written.
- [ ] Implement. Try again sends the same content and the same key. In the log sheet, a failure while reading the notes starts over, and one while saving sends the same reviewed result again, so the AI isn't paid twice.
- [ ] New contacts keep Tell Jason. So does everything that sends or charges.
- [ ] Run, commit.

### Task 13: The words around it, and a last look

**Files:** `src/app/(site)/(docs)/privacy/page.tsx`, `src/lib/legal.ts`, `scripts/legal-pages.lock.json`, `src/components/capture/cloud-notes-picker.tsx`, `docs/brand.md`, `docs/superpowers/plans/2026-12-31-error-experience-step-2-decisions.md` (new)

- [ ] Privacy page, retention paragraph, after "error records after 30": "An error record holds the message you saw, the page you were on and the technical cause, never your notes." Under the operator's access: "through the in-app feedback button" becomes "through the in-app feedback button or Tell Jason", and "Error records, as described above, with the account they happened to" joins the list of what the operator sees.
- [ ] A new date and a new terms version. Then `npx tsx scripts/smoke-legal-pages.ts --update` and run it.
- [ ] The cloud notes picker (`:382`) shows a stored provider error through `storedWords` and Orbit's own words, not as it came.
- [ ] `docs/brand.md`: two lines on `record` and Details.
- [ ] Full check, split into parts run side by side: types, lint, unit tests, the smoke suite in shards, a production build, the page size limits, import cycles, the browser tests for errors, reminders and contacts.
- [ ] By eye, light and dark, phone and desktop: a pop-up, a page error and a pricing error with Details closed, open and without a record; the Errors page empty, with rows, and with one open; a note and a reminder that fail once and then save.
- [ ] A review of the whole branch, then the pull request. Not merged.
- [ ] Jason checks the Errors page once it is live, since the real console can't be opened locally.

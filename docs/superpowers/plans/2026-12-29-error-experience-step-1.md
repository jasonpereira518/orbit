# Errors people can act on, step 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every error a person sees is two plain lines with one right button (the fix, Try again, or a one-press Tell Jason), in the Quiet cards look, with no codes in the words.

**Architecture:** The words and the code part ways at the source: `friendlyError` and `reportedFailure` return clean words, and the code travels beside them. A small state machine with no React in it (`src/lib/error-card.ts`) decides what a card says and which button it has; the pop-up, checkout and the whole-page screen all draw from it. Tell Jason posts to its own route, so it works on any page for anyone signed in.

**Tech Stack:** Next.js 16.4 (App Router), React 19.3, TypeScript, Tailwind v4, sonner 2.0.8, `node:test` through `tsx`, the repo's `scripts/smoke-*.ts`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-29-error-experience-design.md`. This plan covers only "Step 1" under "Order of work". Steps 2 to 4 get their own plans.

## Global Constraints

- Read the guide in `node_modules/next/dist/docs/` for anything Next.js before writing it. For error screens: `01-app/03-api-reference/03-file-conventions/error.md`.
- Never in the words: codes, vendor internals, setting names, "server", "endpoint", "invalid". Naming a service the person connected is fine.
- Voice: "Couldn’t", curly apostrophes, no "failed", no closing period, no "!". `scripts/smoke-toast-copy.ts` enforces it.
- AI failure messages keep their trigger words ("API key", "rate limit", "timed out", "out of credit", "model"). Don't reword `AI_FAILURE_COPY`.
- Try again only on edits, finishing, snoozing and rescheduling a reminder, and loading. Never on anything that creates, sends, charges or uses AI credits.
- Success, info, warning and plain pop-ups don't change.
- Colors from tokens only. Red (`--destructive`) is the dot and form fields. `--warning` isn't used. No art in pop-ups.
- Page JavaScript stays under 400 KB (200 KB for marketing pages). Nothing here may statically import the feedback panel or a server action into `src/lib/toast.tsx`.
- 44px touch targets (the `tap-target` class), light and dark, reduced motion respected.
- No new table and no schema change in this step. No Details line for admins (step 2).
- Stay in shared parts. The only page-level edits are the ones a task names.
- Every new smoke script is registered in `scripts/run-smoke.ts`; one that reads `src/` also needs `node scripts/list-source-readers.mjs --update`.
- Commits go on `claude/error-experience`. No push and no pull request until Jason asks.

## Review Focus

1. Someone closes the card while Try again is still running, and it fails again. They should still be told: the card comes back saying "Still couldn’t …" (Task 5).
2. A save fails, the person saves again and that works, then they press Try again on the old card. The old save must not overwrite the new one: starting a new save removes the old card (Task 7).
3. A double press on Try again or Tell Jason sends one request, not two (Task 4).
4. Messages stored before this ships (the bell's local storage, old import and capture rows) still end in "(ref …)". They show clean (Tasks 2 and 6).
5. A code from an earlier error must not be attached to a later one that happens to use the same words (Task 1).

## Before starting

This worktree has no `node_modules`. From its root run `npm ci --ignore-scripts --engine-strict=false` (never link the main checkout's copy). There is no `.env`: the app runs in demo mode on a local database. Stop any `next dev` here before a build or a smoke that writes.

Run one unit test with `node --import tsx --test <file>` and one smoke with `npx tsx scripts/<name>.ts`.

## Files

| File | Job |
|---|---|
| `src/lib/error-ref.ts` (new) | Browser only: holds a code beside its words until the card takes it |
| `src/lib/errors.ts` | Clean words; `UserFacingError` options; `splitReference`, `storedWords`, `splitWords`, `aiFixFor` |
| `src/lib/report-error.ts`, `src/lib/action-failure.ts` | Return words and code apart |
| `src/lib/problem-report.ts` (new) | Shape of a Tell Jason report, and the feedback it becomes |
| `src/lib/feedback-submit.ts` (new) | The body of `submitFeedback`, shared by the panel and the route |
| `src/app/api/feedback/problem/route.ts` (new) | Receives a Tell Jason |
| `src/lib/tell-jason.ts` (new) | Sends one from the browser |
| `src/lib/error-card.ts` (new) | What a card says, which button, and what a press does |
| `src/components/ui/error-card.tsx` (new) | Draws it: in a pop-up, and inline for checkout |
| `src/lib/toast.tsx`, `src/components/ui/sonner.tsx`, `src/app/theme.css` | The pop-up |
| `src/lib/kept-notifications.ts`, `src/components/notifications/notifications-panel-body.tsx` | The bell |
| `src/lib/quiet-retry.ts` (new) | One quiet retry before a whole-page error shows |
| `src/components/error-fallback.tsx`, `src/app/global-error.tsx` | The whole page |

---

### Task 1: Words without codes

**Files:**
- Create: `src/lib/error-ref.ts`, `src/lib/error-ref.test.ts`
- Modify: `src/lib/errors.ts`, `src/lib/report-error.ts:158-171`, `src/lib/import-errors.ts:168-177`
- Test: `src/lib/errors.test.ts`, `src/lib/report-error.test.ts:107-112`, `scripts/smoke-report-error.ts:58-60,85,113-117`

**Interfaces:**
- Produces:
  - `rememberRef(words: string, ref: string, now?: number): void` and `takeRef(words: string, now?: number): string | null` in `error-ref.ts`
  - `new UserFacingError(message: string, options?: { cause?: unknown; ref?: string | null })`, with a readonly `ref: string | null`
  - `type ActionResult<T> = { ok: true; value: T } | { ok: false; error: string; ref?: string | null }`
  - `splitReference(message: string | null | undefined): { message: string; ref: string | null }`, moved to `errors.ts` and re-exported from `import-errors.ts`
  - `storedWords(message: string | null | undefined): string | null` in `errors.ts`
  - `splitWords(words: string): { title: string; detail: string | null }` in `errors.ts`: splits at the first " — " and capitalises the second part
  - `reportedFailure(...)` keeps its signature; `error` is now clean

- [ ] **Step 1: Write the failing tests**

```ts
// error-ref.test.ts: env = installBrowser() from "@/lib/test-support/external-store-harness"
it("hands a code over once", () => {
  rememberRef("Couldn’t save that", "a1b2c3d4");
  assert.equal(takeRef("Couldn’t save that"), "a1b2c3d4");
  assert.equal(takeRef("Couldn’t save that"), null);
});
it("forgets a code nobody took within 5 seconds", () => {
  rememberRef("Couldn’t save that", "old", 0);
  assert.equal(takeRef("Couldn’t save that", 5_001), null);
});
it("keeps nothing on the server", () => {
  env.restore(); // no window
  rememberRef("Couldn’t save that", "a1b2c3d4");
  assert.equal(takeRef("Couldn’t save that"), null);
});

// errors.test.ts, with window stubbed; `digested` is built as in smoke-report-error.ts:113
assert.equal(friendlyError(digested, "Couldn’t save that"), "Couldn’t save that");
assert.equal(takeRef("Couldn’t save that"), "517068523");
friendlyError(digested, "Couldn’t save that"); friendlyError(new Error("boom"), "Couldn’t save that");
assert.equal(takeRef("Couldn’t save that"), null); // the second error has no code, so it must not borrow the first one's
friendlyError(new UserFacingError("Try later", { ref: "a1b2c3d4" }), "x");
assert.equal(takeRef("Try later"), "a1b2c3d4");
assert.equal(storedWords("Couldn’t read that file (ref a1b2c3d4)"), "Couldn’t read that file");
assert.equal(storedWords(null), null);
assert.deepEqual(splitWords("Couldn’t save that — try again?"), { title: "Couldn’t save that", detail: "Try again?" });
assert.deepEqual(splitWords("Up to 3 files"), { title: "Up to 3 files", detail: null });
assert.deepEqual(splitWords("A — b — c"), { title: "A", detail: "B — c" });
const cause = new Error("401");
assert.equal(new UserFacingError("Reconnect Google", { cause }).cause, cause);
assert.deepEqual(
  await asActionResult(async () => { throw new UserFacingError("Try later", { ref: "a1b2c3d4" }); }),
  { ok: false, error: "Try later", ref: "a1b2c3d4" });

// report-error.test.ts, replacing "puts the reference in the message"
assert.equal(out.error, "Could not save");
assert.match(out.ref ?? "", /^[0-9a-f]{8}$/);
```

Change the four expectations in `smoke-report-error.ts` the same way: the message equals the fallback, and the code is in `ref`.

- [ ] **Step 2: Run them.** `node --import tsx --test src/lib/error-ref.test.ts src/lib/errors.test.ts src/lib/report-error.test.ts` → FAIL (`error-ref` not found, words still contain the code).
- [ ] **Step 3: Implement.** `error-ref.ts` is a module `Map` that does nothing when `typeof window === "undefined"`. In `friendlyError`'s digest branch, call `rememberRef(fallback, digest)` and return `fallback`. A `UserFacingError` with a `ref` is remembered the same way, under its own message. Whenever `friendlyError` returns words for an error with no code, it drops any code still held for those words (`takeRef(words)`). `reportedFailure` returns `{ error: message, ref }`. `asActionResult` adds `ref` only when the error has one. `withReference` stays, for stored rows only; say so in its comment.
- [ ] **Step 4: Run them again**, plus `npx tsx scripts/smoke-report-error.ts`, `smoke-friendly-error.ts` and `smoke-import-errors.ts` → PASS.
- [ ] **Step 5: Commit** `feat(errors): keep codes out of the words`.

---

### Task 2: Pass the code along

**Files:**
- Modify: `src/lib/action-failure.ts` and its callers in `src/actions/{calendar-prep,calendar,capture-jobs,capture,chat-imports,chat,events,ignored-people,imports,linkedin-connections,linkedin-export-files,meetings,outreach,scan}.ts`
- Modify: `src/lib/apple.ts:170`, `src/lib/contact-message-submit.ts:88,118,128`, `src/app/api/chat/route.ts:556`, `src/app/api/scan/[token]/pages/route.ts:143`
- Modify, in the browser: the files in Step 5
- Modify, writing stored rows: `src/lib/capture-job-runner.ts:261,389`, `src/app/api/capture/jobs/route.ts:285-292`
- Modify, reading stored rows: `src/lib/capture-history.ts:133`, `src/lib/capture-jobs.ts:107`, `src/lib/notification-panel.ts:405`, `src/lib/scan-handoff.ts:275`
- Test: `src/lib/action-failure.test.ts` (new; import `../../scripts/smoke/_env` first, as `kept-notifications.test.ts` does)

**Interfaces:**
- Consumes: Task 1.
- Produces: `type ActionFailure = { error: string; ref: string | null }` and `actionFailure(err, fallback, where, extra?): Promise<ActionFailure>`. Actions spread it: `return { ok: false, ...(await actionFailure(…)) }`.

- [ ] **Step 1: Write the failing test**

```ts
const out = await actionFailure(new Error("kaboom"), "Couldn’t load the meeting", "calendar.get-meeting-prep");
assert.equal(out.error, "Couldn’t load the meeting");
assert.match(out.ref ?? "", /^[0-9a-f]{8}$/);
assert.deepEqual(await actionFailure(new UserFacingError("Pick a file first"), "x", "t"), { error: "Pick a file first", ref: null });
assert.deepEqual(await actionFailure(new UserFacingError("Try later", { ref: "a1b2c3d4" }), "x", "t"), { error: "Try later", ref: "a1b2c3d4" });
```

- [ ] **Step 2: Run it** → FAIL (a string comes back).
- [ ] **Step 3: Change `actionFailure`, then fix every caller `npm run typecheck` reports.**
  - The three `failure()` helpers and `linkedInExportErrorMessage` return `ActionFailure` themselves, and local `Refusal` types gain `ref?: string | null`.
  - `calendar.ts:105` and the digest in `meetings.ts:433` need only words: use `.error`.
  - `apple.ts` throws `new UserFacingError(UNREACHABLE_MESSAGE, { ref })`. So that its code isn't lost on the way out, `reportedFailure` returns the `ref` a `UserFacingError` already carries (still without reporting it again), and null when it has none.
  - `contact-message-submit.ts` returns `ref` beside `message`.
  - The chat stream's error event and the scan route's JSON gain `ref`.
- [ ] **Step 4: Stored rows.** Capture rows have no column for a code, so writers store `withReference(failure.error, failure.ref)`, as imports already do, and the four readers return `storedWords(row.error)`. This also cleans rows written before this ships.
- [ ] **Step 5: Browser code that carries a failure onward** keeps the code beside the words:
  - `throw new UserFacingError(res.error)` where `res` came from one of the actions above becomes `throw new UserFacingError(res.error, { ref: res.ref })`: `components/capture/capture-flow.tsx:575`, `components/imports/{chat-messages-import,contacts-file-import,linkedin-connections-import,linkedin-messages-import}.tsx`, `lib/import-job-runner.ts`, `lib/imports/linkedin-connections-client.ts`, `lib/imports/use-import-queue.ts`. Where the action never sends a `ref`, leave the line alone.
  - `lib/research-client.ts:20` reads the route's JSON, which already has `ref`.
  - `lib/chat-stream-client.ts:199`: `onError(message: string, ref?: string | null)`. The two pop-ups in `chat-panel.tsx` that show only that message (1477, 1687) call `rememberRef(message, ref)` first when there is one.
- [ ] **Step 6: Run** the new test and `npm run typecheck` together → PASS. `git grep -n "withReference(" -- src` lists only `errors.ts`, `import-engine.ts`, `capture-job-runner.ts`, `api/capture/jobs/route.ts` and `actions/billing.ts` (Task 9 removes the last).
- [ ] **Step 7: Commit** `feat(errors): actions and routes carry the code beside the words`.

---

### Task 3: One-press Tell Jason

**Files:**
- Create: `src/lib/problem-report.ts`, `src/lib/problem-report.test.ts`, `src/lib/feedback-submit.ts`, `src/app/api/feedback/problem/route.ts`, `src/lib/tell-jason.ts`, `src/lib/tell-jason.test.ts`
- Modify: `src/actions/feedback.ts:59-187`

**Interfaces:**
- Produces:
  - `problemReportSchema`: strict zod object, `words` (1 to 500 characters), `page` (up to `MAX_PATH`), `ref` (optional, up to 64)
  - `problemSubmission(report: ProblemReport): FeedbackSubmissionInput`
  - `submitFeedbackFor(userId: string, input: FeedbackSubmissionInput, extra?: { errorRef: string | null }): Promise<FeedbackSubmitResult>`
  - `tellJason(problem: { words: string; ref?: string | null }): Promise<TellResult>`, where `type TellResult = { sent: true } | { sent: false; message: string | null }`

- [ ] **Step 1: Write the failing tests**

```ts
// problem-report.test.ts
const sub = problemSubmission({ words: "Couldn’t save that — try again?", page: "/contacts/42", ref: "a1b2c3d4" });
assert.equal(sub.subject, "Couldn’t save that");
assert.equal(sub.text, "Pressed Tell Jason on this error: “Couldn’t save that — try again?”");
assert.equal(sub.category, "bug");
assert.equal(sub.path, "/contacts/42");
assert.ok(!JSON.stringify(sub).includes("a1b2c3d4")); // the sender can read this thread later
assert.equal(problemReportSchema.safeParse({ words: "", page: "/" }).success, false);
assert.ok(!PUBLIC_ROUTES.some((r) => String(r).startsWith("/api/feedback"))); // signed-out is refused

// tell-jason.test.ts, with fetch and window.location stubbed
// ok            → { sent: true }; one POST to /api/feedback/problem with { words, page, ref }
// 429 + message → { sent: false, message: "<the limiter's words>" }
// 401, 500 or a rejected fetch → { sent: false, message: null }
// 900 characters of words → 500 are sent
```

- [ ] **Step 2: Run them** → FAIL (modules not found).
- [ ] **Step 3: Move the body of `submitFeedback`** (everything after `requireUserId`) into `submitFeedbackFor` unchanged, with `errorRef` added to `context` when `extra` is given. The admin feedback page already lists every `context` entry, so Jason sees the code there. `submitFeedback` keeps its shape check and sign-in, then calls it.
- [ ] **Step 4: Write the route.** `sameOriginGuard` first, as `scripts/smoke-origin-checks.ts` requires of every route that writes; then sign-in (`authErrorResponse(err, "Sign in to tell Jason")`), then the schema (400), then `submitFeedbackFor`. Answer 200 `{ ok: true }`, 429 or 422 with `{ message }`, and `routeError` for anything thrown. Don't export `maxDuration`: each distinct value uses one of the 12 functions Vercel allows, and Orbit is at the cap.
  `tell-jason.ts` is on every page through the pop-up, so it imports only types from `problem-report.ts`. A value import would ship zod to every page. It cuts `words` to 500 characters and `page` (`location.pathname`, never the query) to `MAX_PATH` itself, and gives up after 15 seconds (`AbortSignal.timeout`), so a card never says "Sending…" for good.
- [ ] **Step 5: Run** the new tests, `npx tsx scripts/smoke-feedback-submit.ts`, `smoke-action-input-public-account.ts` and `smoke-origin-checks.ts` → PASS.
- [ ] **Step 6: Commit** `feat(feedback): Tell Jason in one press, from any page`.

---

### Task 4: What a card says and does

**Files:**
- Create: `src/lib/error-card.ts`, `src/lib/error-card.test.ts`
- Modify: `src/lib/errors.ts` (add `aiFixFor`)

**Interfaces:**
- Consumes: `tellJason`, `takeRef`, `friendlyError`, `splitWords`.
- Produces:

```ts
export type Problem = {
  words: string;
  /** The caller's own second line. When given, `words` is not split. */
  detail?: string;
  ref?: string | null;
  /** The caller's own button. */
  fix?: { label: string; onPress: (event?: unknown) => void };
  /** Do it again: resolves when it worked, rejects when it didn't. */
  retry?: () => Promise<void>;
  /** false: never offer Tell Jason. */
  report?: boolean;
};
export type CardButton =
  | { kind: "fix"; label: string; href?: string }
  | { kind: "retry"; label: string }  // "Try again"
  | { kind: "tell"; label: string };  // "Tell Jason"
export type CardView = {
  phase: "shown" | "trying" | "still" | "sending" | "sent" | "unsent" | "done";
  title: string;
  detail: string | null;
  button: CardButton | null;
};
export type ErrorCard = {
  /** What the card is about now, words and detail without a code. */
  readonly problem: Problem;
  view(): CardView;                      // same object until something changes
  subscribe(listener: () => void): () => void;
  press(event?: unknown): Promise<void>; // ignored while trying or sending
};
export function createErrorCard(problem: Problem, send?: typeof tellJason): ErrorCard;
```

  - In `errors.ts`: `aiFixFor(words: string): "ai-settings" | "plan" | null`, by exact match only

- [ ] **Step 1: Write the failing tests**

```ts
// which button. `button(p)` is createErrorCard(p).view().button
assert.equal(button({ words: "Couldn’t open that" })?.kind, "tell");
assert.equal(button({ words: "Couldn’t open that", report: false }), null);
assert.equal(button({ words: "Couldn’t open that", retry })?.kind, "retry");
assert.equal(button({ words: OFFLINE_MESSAGE, retry }), null);
assert.equal(button({ words: DATABASE_OUTAGE_MESSAGE }), null); // it couldn't be saved either
assert.deepEqual(button({ words: MISSING_AI_API_KEY_MESSAGE }), { kind: "fix", label: "Open AI settings", href: "/settings#settings-ai" });
assert.equal(button({ words: "OpenAI didn’t accept your API key — check it in Settings" })?.label, "Open AI settings");
assert.equal(button({ words: "OpenAI says your account is out of credit — top up with them, then try again" })?.label, "Open AI settings");
assert.deepEqual(button({ words: MANAGED_LIMIT_MESSAGES.free }), { kind: "fix", label: "See plans and credits", href: "/settings#settings-plan" });
assert.equal(button({ words: "Couldn’t create that API key" })?.kind, "tell"); // Orbit's own API keys, not AI
assert.equal(button({ words: TIMEOUT_MESSAGE, retry })?.kind, "retry");
assert.equal(button({ words: TIMEOUT_MESSAGE })?.kind, "tell");

// a stored message nobody cleaned
const old = createErrorCard({ words: "Couldn’t read that file (ref a1b2c3d4)" });
assert.equal(old.view().title, "Couldn’t read that file"); // and pressing Tell Jason sends those words, with ref "a1b2c3d4"

// a second line that only says "try again" goes, but only beside a Try again button
assert.equal(createErrorCard({ words: "Couldn’t save that — try again?", retry }).view().detail, null);
assert.equal(createErrorCard({ words: TIMEOUT_MESSAGE, retry }).view().detail, null);
assert.equal(createErrorCard({ words: "Couldn’t save that — try again?" }).view().detail, "Try again?");

// Try again works → "done". Fails again → still, with Tell Jason
await card.press();
assert.deepEqual(card.view(), { phase: "still", title: "Still couldn’t save that", detail: "Jason can look into it", button: { kind: "tell", label: "Tell Jason" } });
// "That note didn’t save" → "That note still didn’t save"; anything else → "That still didn’t work"
// Fails again because the connection dropped → the offline words, no button
// Fails again with a new code → that code is the one sent

// Tell Jason
// sent → "Jason knows" / "He’ll see what went wrong, so there’s nothing to explain", no button
// not sent → "That didn’t send" / the limiter's words, or "Try again in a moment"; button stays "tell"
// what is sent: the words the person read, `${words} — ${detail}` when the caller gave a detail, and the ref
// two presses without waiting → send called once, retry called once
```

- [ ] **Step 2: Run them** → FAIL.
- [ ] **Step 3: Implement.** The card takes any "(ref …)" off its words first (`splitReference`) and uses that code when it wasn't given one, so a stored message nobody cleaned still can't show it or send it in the text. Order for the first view: the caller's `fix`; offline or outage (none); `aiFixFor`; `retry`; Tell Jason unless `report` is false; none. "Only says try again" is `/^(please )?try (that |it )?again( in a (moment|minute|little while))?\??$/i`. After a failed retry, run the error through `friendlyError(err, problem.words)`: the same words, or a timeout, give the "still" view; any other words give the first view for those words, without `retry`. `aiFixFor` returns `"plan"` for `MANAGED_LIMIT_MESSAGES.free`, `.orbit` and `.max`, and `"ai-settings"` for the rest of `AI_ACCESS_MESSAGES` except `MANAGED_PROVIDER_FAILURE_MESSAGE` (Orbit's own AI didn't answer: not the person's to fix), `AI_KEY_REJECTED_MESSAGE`, and each provider label's `auth`, `quota` and `model_unavailable` message.
- [ ] **Step 4: Run them** → PASS.
- [ ] **Step 5: Commit** `feat(errors): one place decides an error's words and button`.

---

### Task 5: The pop-up

**Files:**
- Create: `src/components/ui/error-card.tsx`, `scripts/smoke-error-toast.ts` (tier `pure`)
- Modify: `src/lib/toast.tsx`, `src/components/ui/sonner.tsx`, `src/app/theme.css:3322-3360`
- Modify: the 27 components that show a failure from Task 2's actions with `toast.error(x.error …)`. The guard in Step 1 names them.

**Interfaces:**
- Consumes: Task 4.
- Produces:
  - `type OrbitErrorData = OrbitToastData & { report?: boolean; ref?: string | null; retry?: () => Promise<void> }`, taken by `toast.error(message, data?)`
  - `toast.failure(result: { error: string; ref?: string | null }, data?: OrbitErrorData)`
  - `<ErrorCardBody card={card} onLayoutChange={fn} onClose={fn} />` and `<InlineError problem={problem} signedIn className />`

- [ ] **Step 1: Write the failing checks.** `smoke-error-toast.ts` records sonner calls as `smoke-toast-actions.ts` does, and reads the card from the title element's props:

```ts
toast.error("Couldn’t save that — try again?");
check("no sonner action; the card has the button", last().data.action === undefined && card().view().button?.kind === "tell");
check("ten seconds", last().data.duration === 10_000);
toast.failure({ error: "Couldn’t load the meeting", ref: "a1b2c3d4" });
check("the code rides along", card().problem.ref === "a1b2c3d4");
toast.error(friendlyError(digested, "Couldn’t open that"));
check("…and from a thrown error too", card().problem.ref === "517068523");
toast.error(OFFLINE_MESSAGE); toast.error(OFFLINE_MESSAGE, { retry });
check("one offline card", lastTwoIds().every((id) => id === "orbit-offline"));
// retry pending → re-sent with the same id, duration Infinity
// retry fails   → same id, phase "still", duration 10_000
// retry works   → sonner dismiss(id)
// closed by hand (call its onDismiss) while trying, then fails → sent again, phase "still"
// closed by hand while sending, then sent → not sent again
// two errors with the same words, each with its own retry → two cards
// a caller's { label, onClick } action → the card's fix button; pressing it calls onClick, then closes
```

  And in `smoke-toast-copy.ts`: read `toast.failure(` calls too, and fail on `toast.error(<name>.error` in any component importing one of Task 2's action files.

- [ ] **Step 2: Run both** → FAIL; the guard lists 27 files.
- [ ] **Step 3: Draw the card.** `ErrorCardBody` reads `card` with `useSyncExternalStore` and renders the title, detail and one button. The title keeps the "See more" from `toast.tsx`; the detail uses `ExpandableText` at 3 lines.
  - The button is one `<button>` through every phase, so focus stays on it. While busy it is `aria-disabled` with a spinner and says "Trying…" or "Sending…", inside `aria-live="off"`. A fix with `href` is a `next/link`.
  - Fix and Try again use the solid style, Tell Jason the outlined one: 32px tall, plus `tap-target`.
  - Tell Jason shows only when `useFeedbackAvailable()` is true (inside the app) or `signedIn` is passed. In phase "unsent" inside the app it reads "Write to Jason" and calls `reportProblem(words)`.
- [ ] **Step 4: Send it.** `toast.error` with a string builds the card and passes `ErrorCardBody` as sonner's title; `withReport` goes. `ref` is `data.ref` when the caller gave one, null included, and `takeRef(message)` otherwise. `toast.failure` always gives one (`result.ref ?? null`), so a returned failure with no code can't pick up a thrown one's. A caller's `description` becomes the card's `detail`, and its `icon` still goes to sonner's icon slot. On each change of phase, send again with the same id: `Infinity` while trying or sending, 4 seconds once sent, 10 seconds otherwise. Changing the duration is what restarts sonner's timer. Offline words always use the id `orbit-offline`. A message or description that isn't a string, or an `action` that isn't `{ label, onClick }`, goes to sonner as today. Repeats of the same words still update the card that is up, except when there is a `retry` (as with an `action` today): two reminders can fail with the same words, and merging them would lose one's Try again.
- [ ] **Step 5: Style it,** errors only, under `li.orbit-toast[data-type="error"]`: no left rail; 14px padding; a 32px icon square, radius 10, neutral background; an 8px `--destructive` dot on its top right corner; title 14/20 medium; detail 13/19 muted; button 10px below. The default icon becomes `CircleAlertIcon`. Update the comment on the rail, which says errors have one.
- [ ] **Step 6: Swap the listed call sites** to `toast.failure(x)`, keeping any second argument. Where the line has a fallback, use `toast.failure({ error: x.error ?? "…", ref: x.ref })`.
- [ ] **Step 7: Run** `smoke-error-toast`, `smoke-toast-copy`, `smoke-toast-actions`, `smoke-toast-dedupe`, `smoke-page-shell` and `npm run typecheck` → PASS.
- [ ] **Step 8: Commit** `feat(errors): quiet cards for error pop-ups`.

---

### Task 6: The bell

**Files:**
- Modify: `src/lib/toast.tsx` (`withKeep`), `src/lib/kept-notifications.ts`, `src/components/notifications/notifications-panel-body.tsx:549-597`
- Test: `src/lib/kept-notifications.test.ts`, `scripts/smoke-error-toast.ts`

**Interfaces:**
- Produces: `KeptNotification` gains `href?: string`.

- [ ] **Step 1: Write the failing tests**

```ts
// kept-notifications.test.ts: seed an old entry { id: "coded", tone: "error", title: "Couldn’t save that — try again? (ref a1b2c3d4)", at: now }
const coded = store.getSnapshot().find((e) => e.id === "coded");
assert.equal(coded?.title, "Couldn’t save that");
assert.equal(coded?.description, "Try again?");

// smoke-error-toast.ts
// timed out                       → filed: the card's current title and detail
// closed by hand                  → not filed
// timed out after "Jason knows"   → not filed
// timed out with Try again        → filed with "Tell Jason", never "Try again"
// timed out with Open AI settings → filed with that label and href "/settings#settings-ai"
```

- [ ] **Step 2: Run them** → FAIL.
- [ ] **Step 3: Implement.** Errors record in `onAutoClose` only; pop-ups filed for having an action keep today's behavior. An error closed by hand no longer flies toward the bell as it leaves, since nothing is filed: in `theme.css`, a card being hovered or holding focus takes the plain exit (a hovered pop-up never times out). Entries read from storage with tone "error" go through `splitReference`, then `splitWords`. Tell Jason from the bell calls `tellJason`, then shows `toast.success("Jason knows")`, or the "That didn’t send" card with `keep: false`. `KeptRow` renders a link when there is an `href`, so it still works after a reload.
- [ ] **Step 4: Run them** → PASS.
- [ ] **Step 5: Commit** `feat(errors): the bell keeps only errors that left by themselves`.

---

### Task 7: Try again on reminders and contact edits

**Files:**
- Modify: `src/lib/toast.tsx` (`runToastAction`, new `runEdit`), `src/components/reminders/reminder-done-snooze.tsx`, `src/components/reminders/reminders-stage.tsx:418-435`
- Modify in `src/components/contacts/`: `contact-name.tsx`, `editable-fact-list.tsx`, `contact-follow-up-section.tsx` (`saveCadence` only), `contact-next-steps.tsx`, `contact-profile-overview.tsx:275-290`, `constellation-pin-button.tsx`, `interaction-detail-sheet.tsx` (`saveEdit`, `toggleItem`), `contact-reminders-section.tsx`, `contact-timeline.tsx` (`move`)
- Test: `scripts/smoke-toast-actions.ts`

**Interfaces:**
- Produces:
  - `runEdit(opts: { key: string; save: () => Promise<void>; failure: string; onFailure?: () => void }): Promise<boolean>`
  - `runToastAction` gains `afterRetry?: (result: T) => void`

- [ ] **Step 1: Write the failing checks**

```ts
// runToastAction with `offline` set, run rejects once → the card offers Try again
//   press, run works → success pop-up with Undo, refresh called, afterRetry called, card dismissed
//   press, run fails → "Still couldn’t mark that done"
//   press, connection drops → queued, "You’re offline — this will sync when you reconnect", card dismissed
// runToastAction without `offline` → Tell Jason, never Try again
// runEdit fails → onFailure called, card has Try again; press → save called a second time
// runEdit whose save throws a UserFacingError → no Try again (the same words would come back)
// runEdit fails under key "contact:1:name", then again under the same key → the first card is dismissed before save runs
// …and if that first card was still trying, and then fails → it is not sent again
// the save fails, the person types more, Try again works → the editor stays open with what they typed
```

- [ ] **Step 2: Run it** → FAIL.
- [ ] **Step 3: Implement.** An `offline` intent already means "safe to send twice", so `runToastAction` offers Try again exactly when one is given; its key is `reminder:${offline.subject}`. Open cards are kept in a map from key to the pop-up's id, and starting a save under a key dismisses the card there. The key can't be the id itself: sonner drops a pop-up sent again under an id it dismissed less than 200ms before, and a save can fail faster than that. The contact saves listed above move into `runEdit`:
  - `runEdit` shows a pencil icon. `runToastAction` shows a bell when it has an `offline` intent, since only reminders have one.
  - A card dismissed because a newer save took its key is finished: if its own Try again is still running and then fails, it does not come back.
  - Their optimistic update goes inside `save`, so a retry shows it again. Their rollback goes in `onFailure`.
  - A retry can finish after the person has moved on. When it works, it closes an editor only if that editor still holds exactly what was saved, for the same reminder or interaction, and it never loads another interaction's details over the open one. Otherwise what they typed since would be lost. The success pop-up and `router.refresh()` still happen.
  - Pressing a card's button while a dialog or sheet is open works, and doesn't close the dialog or lose what is typed in it.
  - Keys: `contact:<id>:<name | field | cadence | kind | pin | order:<day>>`, `interaction:<id>`, `action-item:<id>`, `reminder:<id>:note`.
  - `contact-profile-overview` throws when `!res.ok` instead of toasting twice.
  - Both reminder call sites that emit `reminder.done` for the guided tour pass it as `afterRetry` too.
  - Leave alone: `contact-form.tsx` (its Save button is still there, with the error beside it), `scheduleDays` and `scheduleDate` (they create reminders), `resummarize` (AI) and every delete.
- [ ] **Step 4: Run** it, `smoke-connectivity`, `smoke-toast-copy` and the typecheck → PASS.
- [ ] **Step 5: Commit** `feat(errors): Try again on reminders and contact edits`.

---

### Task 8: A whole page that didn't load

**Files:**
- Create: `src/lib/quiet-retry.ts`, `src/lib/quiet-retry.test.ts`
- Modify: `src/components/error-fallback.tsx`, `src/app/global-error.tsx`, `src/app/(clerk)/(app)/error.tsx`, `src/app/(clerk)/(app)/(main)/graph/error.tsx`

**Interfaces:**
- Consumes: `createErrorCard` (for its Tell Jason only).
- Produces:
  - `quietRetryDue(key: string, now?: number): boolean`, `markQuietRetry(key: string, now?: number): void`
  - `useQuietRetry(error: Error & { digest?: string }, retry: () => void, opts: { key: string; skip: boolean }): { waiting: boolean; tried: boolean }`
  - `ErrorFallback` gains `reassure?: boolean`

- [ ] **Step 1: Write the failing test**

```ts
assert.equal(quietRetryDue("boundary.app:/contacts", 0), true);
markQuietRetry("boundary.app:/contacts", 0);
assert.equal(quietRetryDue("boundary.app:/contacts", 59_999), false); // once, never a loop
assert.equal(quietRetryDue("boundary.app:/reminders", 1), true);
assert.equal(quietRetryDue("boundary.app:/contacts", 60_001), true);
```

- [ ] **Step 2: Run it** → FAIL.
- [ ] **Step 3: Implement the retry.** After 1 second the hook marks the key and calls `retry` once. Mark when the timer fires, not when it is set, or React's double effects in development use up the turn. `waiting` ends when a new error arrives, or after 10 seconds if nothing has happened. It is skipped when offline, during an outage, and for an error that isn't a failed load: no `digest`, and `errorKindOf(error)` isn't `"chunk_load"`. Next loads the document again when a retry's answer isn't page data, so: check the connection first and retry only if it is there; never retry while a meeting is in flight or a voice call is on (the two signed-in `error.tsx` files say so); leave a note in sessionStorage until the retry is answered, and a document that finds one makes no quiet retry. An error that answers a retry never starts another. `global-error.tsx` retries only a failure with a digest. While waiting, the page is an empty `min-h-[50dvh]` block with `aria-busy`. Report to Sentry on the first failure as now; call `reportErrorShown` and move focus only once the screen shows, and once per failure, also when the retry's answer comes after the 10 seconds.
- [ ] **Step 4: The screen.** For an ordinary failure:
  - Heading "This page didn’t load". No line above it, and no "Reference".
  - Text: "Orbit already tried twice." only when `tried`, then "Your contacts and notes are safe." with `reassure`, otherwise "You can try again or head back." Only the two signed-in `error.tsx` files pass `reassure`.
  - Buttons as now, but Tell Jason sends in one press, and "Jason knows" (`role="status"`) takes its place.
  - Offline and outage keep their words.
  - `global-error.tsx`: same heading, text and quiet retry in its own inline styles; Try again and a plain link "Back to the homepage" to `/`; no reference and no Tell Jason, because nothing there knows who is signed in.
- [ ] **Step 5: Run** the test, `smoke-report-error` (it checks both files load Sentry lazily), `smoke-page-shell` and the typecheck → PASS.
- [ ] **Step 6: Commit** `feat(errors): one quiet retry, then a plainer page error`.

---

### Task 9: Checkout

**Files:**
- Create: `src/lib/checkout-failure.ts`, `scripts/smoke-checkout-failure.ts` (tier `pglite`: a failure is also written to `error_events`)
- Modify: `src/actions/billing.ts:45-76,140,188`, `src/components/pricing/subscription-checkout-button.tsx`, `src/components/credits/buy-pack-button.tsx`

**Interfaces:**
- Consumes: `InlineError` (Task 5).
- Produces, in `checkout-failure.ts`: `type CheckoutResult = { url: string } | { error: string; problem?: { ref: string } }` and `checkoutFailed(err: unknown, userId: string, what: string): Promise<CheckoutResult>`, moved out of the action file so a test can call it. `problem` is set only when Orbit is at fault. Reaching that point needs a sign-in, so it also means Tell Jason can be offered. Step 2 adds the admin flag here.

- [ ] **Step 1: Write the failing test**

```ts
const res = await checkoutFailed(new Error("Stripe returned no checkout URL"), "demo-user", "pro");
assert.equal(res.error, "Checkout didn’t open — you haven’t been charged. This one’s on us");
assert.match(res.problem.ref, /^[0-9a-f]{8}$/);
// the new error_events row's context.ref is the same code
```

- [ ] **Step 2: Run it** → FAIL.
- [ ] **Step 3: Implement.** Both places where the session has no `url` return `checkoutFailed(new Error("Stripe returned no checkout URL"), …)`, so that is reported too. Refusals ("Checkout isn’t open yet", "You have Orbit Lifetime", plan limits) keep returning `error` alone. Both buttons show `<InlineError signedIn>` when `problem` is set, and today's text otherwise. On the dark pricing card pass colors through `className`. `buy-pack-button`'s own `catch` fallback becomes "Checkout didn’t open — try again".
- [ ] **Step 4: Run it** and the typecheck → PASS. `withReference` is gone from `billing.ts`.
- [ ] **Step 5: Commit** `feat(billing): a failed checkout says you weren't charged`.

---

### Task 10: Plain words, and a guard to keep them

**Files:**
- Modify: `scripts/smoke-toast-copy.ts`, `scripts/smoke-import-history-render.ts`, `src/components/imports/import-history.tsx:375,501-505`, `docs/brand.md`, and the files in the table

- [ ] **Step 1: Write the failing guards.** Add to `RULES`, for `toast.*`, `UserFacingError` and `TOAST_COPY` text, and for `error:` and `message:` strings returned from `src/actions/**`:

```ts
["a code in the words", (t) => /\(ref\b|\bReference\b/.test(t)],
["a technical word", (t) => /\b(server|endpoint|deployment|payload|hex|invalid)\b/i.test(t)],
["a setting name", (t) => /\b[A-Z]{2,}_[A-Z_]+\b/.test(t)],
```

  Skip `src/components/admin/`, `src/actions/admin*`, `src/lib/api/` and `src/app/api/v1/`. `smoke-import-history-render.ts` already has a message ending in "(ref ab12cd34)" (line 82): render `ImportDetailBody` with it and check the result contains neither "Reference" nor "ab12cd34".

- [ ] **Step 2: Run both** → FAIL, listing the lines below.
- [ ] **Step 3: Replace the words**

| Where | Now says |
|---|---|
| `actions/notion.ts:62` | Notion isn’t ready to connect yet — it needs setting up on Orbit’s side |
| `actions/events.ts:309,322,327`, `actions/outreach.ts:462,490` | That change didn’t save — reload the page and try again |
| `actions/webhook-endpoints.ts:150`, `lib/webhooks/rotate.ts:26`, `lib/webhooks/dispatch.ts:381` | Couldn’t find that webhook — reload the page |
| `lib/radar/plays.ts:82,173` | That’s no longer here — reload the page |
| `lib/deepgram.ts:99` | Transcription isn’t available right now |
| `components/events/theme-palette-picker.tsx:39` | That color code doesn’t look right — use six letters or numbers, like #6366f1 |

  `EventPageError` also reaches people as "That page returned 500." Two callers match on that text, so leave the error alone and translate where it is shown or kept to be shown (`actions/events.ts:416,920`, `lib/events/enrich.ts:156`): `eventPageWords(err: EventPageError): string`, beside the class in `src/lib/events/guarded-fetch.ts` and passed on by `fetch-page.ts` as the class is, gives "That page didn’t open — check the link and try again" for `http_error`, "That page is too big to read" for `too_large`, and `err.message` otherwise. If the guard lists anything else, reword it the same way: what didn't happen, then what to do.

- [ ] **Step 4: Remove import history's "Reference … — quote this if you ask us about it"** and the `ref` it used.
- [ ] **Step 5: Add "## Errors" to `docs/brand.md`** after "Forms", as bullets: the three-row button rule from the spec; two lines split at " — "; what never appears in the words; `toast.failure(result)` for returned failures, `runEdit` for saves that are safe to repeat, and `retry` never on anything that creates, sends or charges; red is only the dot.
- [ ] **Step 6: Run** both guards and `node scripts/list-source-readers.mjs --update` → PASS.
- [ ] **Step 7: Commit** `feat(errors): plain words everywhere, with a guard`.

---

### Task 12: Room on the pages (run before Task 11)

The error code is on every page. After Task 10 `/settings` is at 409 KB, `/capture` at 403 and `/dashboard` at 402 of a 400 KB limit (`scripts/check-bundle-budget.mjs`); before this work `/settings` was at 398, and after Task 5 the three were at 403, 398 and 397. The limit is meant to go down, so this makes room instead of raising it.

What may load later: anything that only matters after a press, and pictures. What may not: the words of a pop-up or an error screen, Try again, and the way home. They have to be there when a download can't be made.

**Files:**
- Modify: `src/components/settings/data-settings.tsx`, `delete-data-dialog.tsx`, `delete-account-dialog.tsx`; `src/components/error-fallback.tsx`, `src/components/ui/toast-content.tsx`, `src/lib/error-card.ts` as Step 3 needs

- [ ] **Step 1: Measure.** `npm run build`, then `node scripts/dev/bundle-report.mjs --json <file>`; note `app_js_gz_kb` for `/settings`, `/capture`, `/dashboard`, `/` and `/pricing`.
- [ ] **Step 2: Load the two delete dialogs when they are first opened**, with `next/dynamic` and `ssr: false`, the way `note-batch-result.tsx` loads its dialog. The buttons that open them stay on the page as they are, with the same words and look. The first press opens the dialog, focus goes into it and comes back to the button, and reopening starts empty as today. What the dialogs do, and the typed confirmation, don't change.
- [ ] **Step 3: Trim what every page carries.** `ErrorFallback` is in a page's first load twice (the root `error.tsx` and the app's), so what it holds counts double: load its Tell Jason part when the screen shows. Load what a pop-up needs only once Tell Jason is pressed (`tell-jason.ts`, `feedback-report.ts`) at the press. Then look for the next largest piece that only matters after a press.
- [ ] **Step 4: Measure again.** Expected: no app page over 398 KB, the marketing pages no heavier than before this task (`/` 191, `/pricing` 184, `/interest` 159), and `check-bundle-budget.mjs` exits 0.
- [ ] **Step 5: Run** the smokes that read these files, the typecheck and eslint on them → PASS.
- [ ] **Step 6: Commit** `perf(settings): load the delete dialogs when they are opened` and `perf(errors): load Tell Jason when it is needed`.

---

### Task 11: See it work

**Files:**
- Create: `e2e/13-errors.spec.ts`

- [ ] **Step 1: Write the browser test**, using `ensureOnboarded` and `createContact` from `e2e/helpers.ts`. Fail server actions by answering their POST (the one with a `next-action` header) with a 500 through `page.route`:
  - A cadence change fails once: "Couldn’t save that cadence" with Try again; press it; "Keeping in touch" appears and the card goes.
  - It fails twice: "Still couldn’t save that cadence" with Tell Jason; press it; "Jason knows"; the report is listed at `/settings#your-feedback`.
  - No card's text matches `/\(ref|Reference/`.
- [ ] **Step 2: Run it** with `npx playwright test e2e/13-errors.spec.ts` → PASS.
- [ ] **Step 3: Look at it** in the demo app, light and dark, at 375px and desktop: the three cards from the drawing "A · Quiet cards", a card behind another, long text with See more, the bell's Missed list, checkout on `/pricing`, the whole-page error, and offline. Tab to a card's button and press it with the keyboard. Send Jason screenshots.
- [ ] **Step 4: Run the full checks.** `npm run typecheck`, `npm run lint` and `npm run test:unit` can run at the same time. Then `npm test` alone (its scripts are flaky on a busy machine), and `npm run build` with `npm run perf:bundle` alone. Expected: all pass; no app page over 400 KB, no marketing page over 200 KB. If `/settings` goes over, load `ErrorCardBody` on demand before raising any limit.
- [ ] **Step 5: Commit** `test(errors): a failed save, retried and reported, in the browser`.

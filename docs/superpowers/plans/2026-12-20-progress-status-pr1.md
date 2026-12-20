# Progress and Status PR 1: One Set of Words, One Job Card

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every long job in Orbit uses the same words and the same job card in the corner and
the bell. A finished job never vanishes on its own, and no progress bar fakes progress.

**Architecture:** Three new pure pieces:
- `job-copy.ts`: the vocabulary.
- `job-view.ts`: the one shape every surface renders, plus an adapter from today's in-tab
  `BackgroundJob`.
- `job-card.tsx`: shared by the corner widget and the bell.

The in-tab store stops auto-removing finished jobs (only silent jobs still self-remove). The
corner shows at most 3 cards and hides capture jobs while you're on /capture. A wording sweep
and the removal of the two timer-faked bars finish the PR. No schema change.

**Tech Stack:** Next.js (App Router, see AGENTS.md), React, motion/react, Tailwind v4,
`node:test` unit tests (`npm run test:unit`), and `tsx` smoke scripts (`scripts/run-smoke.ts`).

**Spec:** `docs/superpowers/specs/2026-12-20-progress-status-design.md`. This plan is PR 1 of
§7's build order. PRs 2–5 each get their own plan, written from fresh main after the previous
one merges.

**Scope note (controller's call):** spec §7 puts all three card densities in PR 1. This PR
builds `corner` and `bell` only. The `page` density needs real stages to show anything, so it
lands in PR 2 with them.

## Global Constraints

- **Branch:** work on `feat/progress-status` in the worktree
  `C:\JASON\College\Projects\orbit\.claude\worktrees\progress-status`, cut from `origin/main`
  29341f7ea. Run `git branch --show-current` immediately before every commit.
- **Commit messages** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Next.js:** this Next.js version differs from training data. Before touching a component,
  read the relevant guide in `node_modules/next/dist/docs/`.
- **No schema change in this PR.**
- **Motion:** use house tokens (`EASE_HOUSE`, `DUR` from `src/lib/motion.ts`) and the ONE
  reduced-motion mechanism (global clamp + `MotionConfig reducedMotion="user"`). Never add a
  per-animation reduced-motion branch.
- **Moment 19's corner animations stay as they are** (merged #823): `job-fold`,
  `action-done-in`, the swipe-away, and `layout`.
- **Lint ratchet:** per-rule warning counts may not rise. Prefer lazy `useState`,
  render-time previous values or `useEffectEvent` over set-state-in-effect.
- **The corner column:** `--orbit-job-stack-height` is published by the widget's
  ResizeObserver. Keep it working when the widget's content changes.
- **The vocabulary (spec §3), verbatim:**
  - Verbs: Uploading (bytes moving) · Transcribing (audio or images becoming text) · Reading
    (notes or docs being read for people, **only this**) · Finding people · Checking your
    contacts · Importing · Saving · Refreshing.
  - Failure: "Couldn’t <verb> …" with Try again.
  - Stop: "Stopped", grey.
  - Never "failed" in user-facing job copy.
  - Curly apostrophes (’), and no trailing period in toasts or job lines.
- **Anti-goal:** no fill on a bar whose total isn't known. No pulsing one-third placeholder
  bar and no timer-paced bar.

## Review Focus

1. **Finished jobs now stay, so the corner can pile up.** Expected: at most 3 cards, then one
   line "N more in the bell". A swiped-away job doesn't count toward the 3. Owned by Task 3.
2. **A job with a known total but nothing done yet** shows "0 of N" with an empty bar, not a
   spinner-only card. Owned by Task 3.
3. **Silent jobs (avatar backfill) must stay silent.** They never show in the corner, and
   they still remove themselves from the bell 6 s after finishing, so the bell doesn't fill
   with them. Owned by Task 2.
4. **Stopping a scan or upload reads "Stopped" in grey,** not a red failure. Owned by Task 4.
5. **A very long label** (a 120-character file name) stays on one truncated line in both
   densities and never pushes the Stop or Dismiss button out. Owned by Task 3.

---

### Task 1: The vocabulary (`job-copy.ts`) and its guard

**Files:**
- Create: `src/lib/jobs/job-copy.ts`
- Create: `src/lib/jobs/job-copy.test.ts`
- Create: `scripts/smoke-job-copy.ts`
- Modify: `scripts/run-smoke.ts` (register `"smoke-job-copy": "pure"` beside `"smoke-toast-copy"`)

**Interfaces:**
- Produces:
  ```ts
  export type JobPhase = "running" | "needs-you" | "done" | "failed" | "stopped";
  export const STOPPED = "Stopped";
  export const STOPPING = "Stopping…";
  /** "Couldn’t read your notes": `phrase` is the verb phrase without "Couldn’t". */
  export function couldnt(phrase: string): string;
  /** The one-line headline every job card shows. Never contains "failed" or "— done". */
  export function jobHeadline(j: {
    label: string; phase: JobPhase; resultMessage?: string; error?: string; stopping?: boolean;
  }): string;
  /** "3 of 120" for known totals, null when total is null/0. Uses toLocaleString. */
  export function countsLine(done: number, total: number | null): string | null;
  ```
- **`jobHeadline` rules:**
  - running → `stopping ? STOPPING : label`
  - needs-you or done → `resultMessage ?? label`
  - failed → `error ?? couldnt("finish " + lowerFirst(label))`
  - stopped → `resultMessage ?? STOPPED`

- [ ] **Step 1: Write the failing unit test** `src/lib/jobs/job-copy.test.ts` (node:test,
  `describe("jobHeadline")`):
  ```ts
  assert.equal(jobHeadline({ label: "Importing contacts", phase: "running" }), "Importing contacts");
  assert.equal(jobHeadline({ label: "Importing contacts", phase: "running", stopping: true }), "Stopping…");
  assert.equal(jobHeadline({ label: "Reading your notes", phase: "needs-you", resultMessage: "3 people ready to review" }), "3 people ready to review");
  assert.equal(jobHeadline({ label: "Importing contacts", phase: "failed" }), "Couldn’t finish importing contacts");
  assert.equal(jobHeadline({ label: "Importing contacts", phase: "failed", error: "Couldn’t reach LinkedIn" }), "Couldn’t reach LinkedIn");
  assert.equal(jobHeadline({ label: "Reading 3 pages", phase: "stopped" }), "Stopped");
  for (const phase of ["running", "needs-you", "done", "failed", "stopped"] as const) {
    const h = jobHeadline({ label: "Saving 2 contacts", phase });
    assert.ok(!/failed|— done/i.test(h), h);
  }
  assert.equal(couldnt("read your notes"), "Couldn’t read your notes");
  assert.equal(countsLine(3, 120), "3 of 120");
  assert.equal(countsLine(1200, 4000), "1,200 of 4,000");
  assert.equal(countsLine(0, null), null);
  assert.equal(countsLine(0, 0), null);
  ```

- [ ] **Step 2: Run it and confirm it fails.**
  Run: `node --import tsx --test src/lib/jobs/job-copy.test.ts`
  Expected: FAIL, module not found.

- [ ] **Step 3: Implement `src/lib/jobs/job-copy.ts`** to the rules above. It is a pure
  module with no imports beyond types. A header comment lists the vocabulary from Global
  Constraints, so future call sites find it.

- [ ] **Step 4: Write `scripts/smoke-job-copy.ts`** (pure tier, `check()` pattern as in
  `scripts/smoke-toast-copy.ts`). It reads these source files as text and fails on a
  forbidden pattern, except on lines matching the allowlist.
  - **Files:**
    - every `.ts`/`.tsx` under `src/components/capture/`, `src/components/imports/`,
      `src/components/jobs/`, `src/lib/capture/`
    - `src/components/notifications/notifications-panel-body.tsx`
    - `src/components/chat/bulk-notes-panel.tsx`
    - `src/components/contacts/refresh-contacts-button.tsx`
    - `src/components/graph/network-graph.tsx`
    - `src/components/settings/use-recruiter-scan.ts`
    - `src/lib/import-job-runner.ts`
  - **Forbidden** (string literals and template literals only, not comments: skip lines whose
    trimmed text starts with `//` or `*`):
    - `/\$\{[^}]+\} failed`/`
    - `/— done`/`
    - `/["'`]Failed["'`]/`
    - `/Didn’t finish/`
    - `/Parsing…/`
    - `/Reading (file|contacts|messages|chats|that folder)/`
    - `/Reading \$\{[^}]*\.done\}\//` (the Drive "Reading 3/5" counter)
    - `/uploading:\s*["']Reading/`
  - **Allowlist** (exact substrings): `"Reading imported messages with AI"`,
    `` `Reading ${status.emailAddress}` ``.
  - **Must exist:** `src/lib/jobs/job-copy.ts` exports `jobHeadline` (a text check).

- [ ] **Step 5: Run the smoke and confirm it fails on today's code.**
  Run: `npx tsx scripts/smoke-job-copy.ts`
  Expected: FAIL. It lists the current offenders: `global-job-progress-bar.tsx` (`— done`,
  ` failed`), `notifications-panel-body.tsx`, `notes-library-upload.tsx`,
  `drive-capture-button.tsx`, `import-queue-card.tsx`, `import-history.tsx`, the four import
  BusyHints, `bulk-notes-panel.tsx` "Parsing…". Keep the list in the report: it is Task 4's
  worklist. The smoke stays red until Task 4. Commit it with Task 1 and say so in the commit
  body.

- [ ] **Step 6: Run the unit test and register the smoke.**
  - Run: `node --import tsx --test src/lib/jobs/job-copy.test.ts` → PASS.
  - Add `"smoke-job-copy": "pure"` to `scripts/run-smoke.ts`'s manifest, so an unregistered
    script doesn't fail the whole suite.
  - Run `npx tsx scripts/run-smoke.ts --list` and confirm it lists the script.

- [ ] **Step 7: Commit:** `feat(jobs): one vocabulary for job progress and status (smoke red until the sweep)`.

---

### Task 2: The job shape and a sticky in-tab store

**Files:**
- Create: `src/lib/jobs/job-view.ts`
- Create: `src/lib/jobs/job-view.test.ts`
- Modify: `src/lib/background-jobs.ts`
- Modify: `src/lib/background-jobs.test.ts`
- Modify: `src/components/contacts/avatar-backfill.tsx` (sets `ephemeral: true`)
- Modify: `src/components/capture/capture-job-watcher.tsx` (sets `href`)

**Interfaces:**
- Consumes: `JobPhase` (Task 1).
- Produces, in `src/lib/jobs/job-view.ts` (spec §1's contract; fields later PRs fill are
  declared now and left unset here):
  ```ts
  export type JobKind = "capture" | "capture-group" | "import" | "radar" | "recruiter-scan" | "contacts-refresh" | "constellation-refresh" | "client";
  export type JobView = {
    id: string; kind: JobKind; title: string; phase: JobPhase;
    step?: { index: number; count: number; label: string };
    counts?: { done: number; total: number | null };
    detail?: string; etaSeconds?: number | null;
    startedAt: string; finishedAt?: string; href?: string;
    outcome?: { added: number; updated: number; followUps: number; planets: string[] };
    canStop: boolean; canUndo: boolean; stopping?: boolean;
    inCorner: boolean; inBell: boolean; attended: boolean;
  };
  export function fromBackgroundJob(job: BackgroundJob): JobView;
  ```
- **`fromBackgroundJob` rules:**
  - `id`, `title` = `jobHeadline(...)` (Task 1), `kind` = `"client"`.
  - `phase`:
    - running → running
    - completed → `"needs-you"` when `job.kind === "capture-extract"`, otherwise `"done"`
    - failed → failed
    - cancelled → stopped
  - `counts` = `{ done, total: total > 0 ? total : null }`, or undefined when
    `done === 0 && total === 0`.
  - `detail` = `imported != null ? \`${imported.toLocaleString()} ${importedLabel ?? "imported"}\` : undefined`
  - `href` = `job.href`.
  - `canStop` = `!!job.onCancel`.
  - `inCorner` = `!job.hiddenFromWidget && !job.ephemeral`.
  - `inBell` = true, `attended` = true, `canUndo` = false.
- **`BackgroundJob` gains** `href?: string` and `ephemeral?: boolean`.
- **`finishBackgroundJob`** schedules the 6 s auto-remove **only when `ephemeral`**. Every
  other finished job stays until `dismissBackgroundJob`.

- [ ] **Step 1: Write the failing tests.**
  - In `src/lib/jobs/job-view.test.ts`, one case per mapping rule above, including:
    ```ts
    assert.equal(fromBackgroundJob({ ...base, kind: "capture-extract", status: "completed", resultMessage: "3 people ready to review" }).phase, "needs-you");
    assert.equal(fromBackgroundJob({ ...base, status: "cancelled" }).phase, "stopped");
    assert.deepEqual(fromBackgroundJob({ ...base, done: 0, total: 0 }).counts, undefined);
    assert.deepEqual(fromBackgroundJob({ ...base, done: 0, total: 50 }).counts, { done: 0, total: 50 });
    assert.equal(fromBackgroundJob({ ...base, ephemeral: true }).inCorner, false);
    assert.equal(fromBackgroundJob({ ...base, hiddenFromWidget: true }).inCorner, false);
    ```
  - In `src/lib/background-jobs.test.ts`, replace the existing auto-remove expectation with
    two cases. Use `mock.timers` from node:test, or the file's existing timer approach.
    ```ts
    // a finished job stays after 10 s
    // an ephemeral finished job is gone after 6 s
    ```

- [ ] **Step 2: Run them and confirm they fail.**
  Run: `node --import tsx --test src/lib/jobs/job-view.test.ts src/lib/background-jobs.test.ts`
  Expected: FAIL. The module is missing, and finished jobs are still removed.

- [ ] **Step 3: Implement** `job-view.ts` and the `background-jobs.ts` change.
  - `avatar-backfill.tsx` passes `ephemeral: true` to `startBackgroundJob`.
  - `capture-job-watcher.tsx` passes `href: \`/capture?job=${job.id}\`` on both the extract
    job and the save job.

- [ ] **Step 4: Run the unit tests and typecheck.**
  Run: `node --import tsx --test src/lib/jobs/job-view.test.ts src/lib/background-jobs.test.ts && npm run typecheck`
  Expected: PASS, exit 0.

- [ ] **Step 5: Commit:** `feat(jobs): one job shape; finished jobs stay until dismissed`.

---

### Task 3: The shared job card in the corner and the bell

**Files:**
- Create: `src/components/jobs/job-card.tsx`
- Create: `scripts/smoke-job-card-render.ts` (pure tier, registered in `run-smoke.ts`)
- Modify: `src/components/jobs/global-job-progress-bar.tsx`. Its `JobRow` keeps the motion
  wrapper, swipe, `job-fold` and `action-done-in`, and renders `JobCard` inside.
- Modify: `src/components/notifications/notifications-panel-body.tsx`. Its `JobRow` (around
  line 598) keeps `ROW`/`IconDisc`/`RowBubble` and renders `JobCard` inside.

**Interfaces:**
- Consumes: `JobView`, `fromBackgroundJob` (Task 2); `jobHeadline`, `countsLine` (Task 1).
- Produces:
  ```ts
  export function JobStatusIcon(props: { phase: JobPhase; size?: "sm" | "md" }): React.JSX.Element;
  export function JobBar(props: { job: JobView; label: string }): React.JSX.Element | null;
  export function JobCard(props: {
    job: JobView; density: "corner" | "bell";
    etaLabel?: string | null; onStop?: () => void; onDismiss?: () => void; onOpen?: () => void;
  }): React.JSX.Element;
  export const CORNER_MAX = 3;
  export function cornerJobs(jobs: JobView[], pathname: string): { shown: JobView[]; more: number };
  ```
- **`JobStatusIcon`:**
  - running → `Loader2` spinning, primary.
  - needs-you or done → `SuccessCheck` (corner) / `CheckCircle2` (bell), primary.
  - failed → `XCircle`, destructive.
  - stopped → `XCircle`, `text-muted-foreground`.
- **`JobBar` returns null unless the job is running.**
  - With `counts.total` known: a determinate bar, `role="progressbar"`, `aria-valuenow` = pct.
  - With `counts.total` null: no bar at all, just the step or detail text. The old
    `w-1/3 animate-pulse` placeholder is deleted.
- **`JobCard` content:**
  - The headline (`job.title`) on one truncated line.
  - When running: `JobBar`, plus a line built from `countsLine` + ` · ${pct}%` + ` · ${etaLabel}`
    when known, or else `job.detail ?? job.step?.label`.
  - `detail` on its own line when present.
  - A Stop button when `job.canStop && phase === "running"`, labelled `Stop ${title}`.
  - A Dismiss button when `phase !== "running"`, labelled `Dismiss ${title}`.
  - When `job.href` exists and the phase is needs-you or done, the headline is a link
    (`next/link`) that calls `onOpen` on click.
- **`cornerJobs` rules:**
  - Keep `inCorner` jobs.
  - Drop jobs whose id starts with `capture-extract-` or `capture-save-` while `pathname`
    starts with `/capture` (the page shows them).
  - Sort running first, then newest `startedAt`.
  - `shown` = the first `CORNER_MAX`; `more` = the rest's length.
- **`GlobalJobProgressBar` changes:**
  - Map with `fromBackgroundJob`, then apply `cornerJobs(…, usePathname())`.
  - When `more > 0`, render one quiet row after the cards: `${more} more in the bell`
    (`text-xs text-muted-foreground`, inside the same stack so `--orbit-job-stack-height`
    counts it).
  - `onOpen` = `dismissBackgroundJob(job.id)`.
  - Swipe-away still calls `hideBackgroundJobFromWidget` and toasts `Moved to notifications`
    (unchanged).

- [ ] **Step 1: Write the failing render smoke** `scripts/smoke-job-card-render.ts`, following
  the pattern in `scripts/smoke-import-history-render.ts`
  (`import "./lib/css-modules-stub"`, `renderToStaticMarkup`, `check()`):
  ```ts
  const unknown = html({ ...running, counts: undefined, detail: "2 people so far" });
  check("unknown total: no progressbar", !unknown.includes('role="progressbar"'));
  check("unknown total: no pulsing placeholder", !unknown.includes("animate-pulse"));
  check("unknown total: says what it is doing", unknown.includes("2 people so far"));
  const zero = html({ ...running, counts: { done: 0, total: 50 } });
  check("known total at 0: empty bar shown", zero.includes('role="progressbar"') && zero.includes('aria-valuenow="0"'));
  check("known total at 0: 0 of 50", zero.includes("0 of 50"));
  const stopped = html({ ...running, phase: "stopped", title: "Stopped" });
  check("stopped is grey, not red", stopped.includes("text-muted-foreground") && !stopped.includes("text-destructive"));
  const long = html({ ...running, title: "x".repeat(120) });
  check("long title truncates", long.includes("truncate"));
  check("stop stays reachable", long.includes("Stop "));
  const many = cornerJobs([j(1), j(2), j(3), j(4), j(5, { inCorner: false })], "/contacts");
  check("corner caps at 3, hidden ones excluded from more", many.shown.length === 3 && many.more === 1);
  const onCapture = cornerJobs([j(1, { id: "capture-extract-abc" }), j(2)], "/capture");
  check("capture job hidden on /capture", onCapture.shown.length === 1 && onCapture.shown[0].id !== "capture-extract-abc");
  ```
  Render both densities for each case.

- [ ] **Step 2: Run it and confirm it fails.**
  Run: `npx tsx scripts/smoke-job-card-render.ts`
  Expected: FAIL, module not found.

- [ ] **Step 3: Implement `job-card.tsx`.**
  - Swap both `JobRow`s to render it, deleting their duplicated headline and bar logic.
  - Keep each `JobRow`'s outer element, motion props, `mountedRunning` fold and `key={phase}`
    re-entrance (`action-done-in`) exactly as they are.
  - Register the smoke in `run-smoke.ts` as `"pure"`.

- [ ] **Step 4: Run the checks.**
  Run: `npx tsx scripts/smoke-job-card-render.ts && npm run typecheck && npm run lint`
  Expected: the smoke prints all ok, typecheck exits 0, and lint reports `0 errors` with no
  rule's count rising.

- [ ] **Step 5: Check it in the browser.**
  - Start the worktree's dev server: `.claude/launch.json` config `orbit-web`, or
    `npm run dev`. It runs in demo mode; there is no `.env.local`. Stop it before any smoke
    that writes PGlite.
  - On /contacts, use the "Refresh" contacts action, or any page that starts a background
    job. Confirm:
    - one card in the corner;
    - the finished card stays past 10 s;
    - Dismiss removes it;
    - swipe moves it to the bell.
  - If no real job can be started in demo mode, say "not driven in the browser" in the report.
  - A hidden Browser pane freezes motion and timers. Use Playwright + system Chrome
    (`C:/Program Files/Google/Chrome/Application/chrome.exe`) for timing.

- [ ] **Step 6: Commit:** `feat(jobs): one job card for the corner and the bell; corner shows at most 3`.

---

### Task 4: The wording sweep

**Files** (every row of the table below); the test is `scripts/smoke-job-copy.ts` (Task 1).

**Interfaces:**
- Consumes: `couldnt`, `STOPPED` (Task 1).

| File (find by the old string) | Old | New |
|---|---|---|
| `src/components/capture/notes-library-upload.tsx` `STATUS_COPY` | `uploading: "Reading…"` · `queued: "Reading in the background"` · `failed: "Failed"` | `uploading: "Uploading…"` · `queued: "Waiting to be read"` · `failed: "Couldn’t read it"` |
| same file, folder listing | `Reading that folder…` | `Opening that folder…` |
| `src/components/capture/drive-capture-button.tsx` | `` `Reading ${progress.done}/${progress.total}…` `` | `` `Adding ${progress.done} of ${progress.total}…` `` |
| `src/components/capture/messy-notes-capture.tsx` (the busy label shown while photos or pages are being turned into text) | `"Reading…"` | `"Transcribing…"`. Keep `"Reading…"` where the label shows during extraction; read the surrounding condition to tell which is which. |
| `src/components/imports/import-queue-card.tsx` | `"Reading your files…"` · `previewing: { label: "Reading…"` · `failed: { label: "Didn’t finish"` | `"Checking your files…"` · `"Checking…"` · `"Couldn’t import"` |
| `src/components/imports/import-history.tsx` | `failed: "Didn’t finish"` | `failed: "Couldn’t import"` |
| `src/components/imports/contacts-file-import.tsx` · `linkedin-connections-import.tsx` · `linkedin-messages-import.tsx` · `chat-messages-import.tsx` BusyHints | `Reading contacts…` / `Reading file…` / `Reading messages…` / `Reading chats…` | `Checking your file…` (all four) |
| `src/components/chat/bulk-notes-panel.tsx` | `"Parsing…"` · `"Re-reading…"` | `"Finding people…"` · `"Reading again…"` |
| `src/components/dashboard/suggested-outreach-card.tsx` (Brief button pending) | `"Reading…"` | `"Preparing…"` |
| `src/components/capture/capture-job-watcher.tsx` failure fallback | `"Couldn’t finish that capture — try again?"` | `couldnt("finish reading your notes")` for the extract job, `couldnt("save your capture")` for the save job |
| `src/components/capture/capture-flow.tsx` failure banner | `"Couldn’t finish that capture"` | `couldnt("read your notes")` when the failed job never reached review, `couldnt("save your capture")` when it failed while saving (the flow already knows which). |
| `src/lib/capture/use-capture-ingest.ts`, Stop on the background scan job | finishes as `status: "failed", error: "Stopped"` | `status: "cancelled", resultMessage: STOPPED` |

- [ ] **Step 1: Run the guard; it is still red from Task 1.**
  Run: `npx tsx scripts/smoke-job-copy.ts` → FAIL, with the offender list.
  Add one check to `smoke-job-copy.ts` for Review Focus 4: `use-capture-ingest.ts` contains
  no `status: "failed"` next to `"Stopped"`. Assert that
  `/status:\s*"failed"[^}]*Stopped/s` does not match. Run it: FAIL.

- [ ] **Step 2: Apply the table.** Change only the strings named. Where a row says to read
  the surrounding condition, do so, and note in the report which branch you changed.

- [ ] **Step 3: Run the checks.**
  Run: `npx tsx scripts/smoke-job-copy.ts && npx tsx scripts/smoke-toast-copy.ts && npm run typecheck && npm run lint`
  Expected: all pass, lint 0 errors.

- [ ] **Step 4: Run the smokes that render or assert the changed strings.** Run each with
  `npx tsx scripts/<name>.ts`, list every one in the report, and update any expectation
  pinned to an old string to the new one:
  - `smoke-import-history-render`
  - `smoke-import-finish`
  - `smoke-capture-fanout`
  - `smoke-capture-file-drop`
  - any smoke that `grep -rl` finds containing one of the old strings

- [ ] **Step 5: Commit:** `copy(jobs): one set of words across capture and imports; a stop is Stopped`.

---

### Task 5: Remove the two timer-faked bars

**Files:**
- Modify: `src/components/onboarding/steps/launch-step.tsx` (`LaunchProgress`, around lines 136–190)
- Modify: `src/components/outreach/linkedin-browser-use-dialog.tsx` (`handleSimulateRun` and its progress list)
- Test: extend `scripts/smoke-job-copy.ts` with two source checks.

**Interfaces:** none new.

**What changes:**
- **Launch step.** `LaunchProgress` fills to 92% on a timer, with bubbles, and the work is
  one server action with no measurable progress. Replace it with an honest status: a short
  line showing the current step ("Adding your example people") with the running
  `JobStatusIcon` (Task 3), switching to the done icon when `done`.
  - No fill, no width animation, no bubbles.
  - `HOLD_MS` and `FINISH_MS` may stay, because the "Enter orbit" hand-off timing depends on
    them. Keep `useEnterOrbit` and the retry paths untouched.
- **Browser Use dialog.** Nothing runs: `handleSimulateRun` advances an index every 2 s and
  toasts "simulation complete". Delete the timer and the "running" states. Show the targets
  as a static, numbered list headed "These go in this order", and rename the button to
  "Preview the order". Copy and Download stay.

- [ ] **Step 1: Add the failing checks** to `smoke-job-copy.ts`:
  ```ts
  check("launch step has no paced fill", !launch.includes('"92%"') && !launch.includes("BUBBLES"));
  check("browser-use dialog has no timer", !browserUse.includes("setInterval(") && !/simulation complete/i.test(browserUse));
  ```
  Run: `npx tsx scripts/smoke-job-copy.ts` → FAIL on both.

- [ ] **Step 2: Implement both changes.**

- [ ] **Step 3: Run the checks.**
  Run: `npx tsx scripts/smoke-job-copy.ts && npm run typecheck && npm run lint`, plus any
  onboarding smoke that renders `LaunchStep` (`grep -rl LaunchStep scripts`).
  Expected: all pass.

- [ ] **Step 4: Commit:** `fix(progress): no bar fakes progress (onboarding launch, Browser Use preview)`.

---

### Finish

- [ ] Run `npm run test:unit`, then
  `npx tsx scripts/run-smoke.ts --only smoke-job-copy smoke-job-card-render smoke-toast-copy smoke-page-shell smoke-import-history-render smoke-import-finish`
  (names space-separated), `npm run typecheck` and `npm run lint`. Run them one at a time:
  tsc needs over 3 GB.
  - Expected: all pass.
  - If `smoke-page-shell` reports counts that dropped, run it with `--update` and commit the
    baseline.
- [ ] Hand off with superpowers:finishing-a-development-branch.

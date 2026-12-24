# Progress and status you can trust: server-backed job feed

Date: 2026-12-20 · Status: reviewed, awaiting approval · Mockups: private canvas
"Orbit: extraction progress and reward mockups" (https://claude.ai/artifact/HodNhuFdoibS6tKfZZvGzS)

## Why

The person asked for progress bars and status updates that are intuitive throughout, starting
with extracting notes. In their words:

- "I want to see the progress of it and if it successfully got added."
- "Once I switch pages it just disappears."
- "I also want a good animation for it that is rewarding and fits with Orbit."

What the code does today (origin/main 29341f7ea):

- **Extraction has no real progress data.** The runner (`src/lib/capture-job-runner.ts`) does
  about six steps, and `capture_jobs` records none of them. `onProgress` in `src/lib/ai.ts` is
  only a heartbeat. So `ExtractingStage` can show only a spinner and "Reading your notes…".
- **Finished jobs vanish.** The corner widget reads `src/lib/background-jobs.ts`, a store that
  lives in the tab's memory and deletes a job 6 s after it finishes (`AUTO_REMOVE_MS`). The
  bell shows the same store, so the job leaves the bell too. A reload forgets everything.
- **Some jobs never show at all.** Multi-file extractions (folder drops; Drive, OneDrive,
  Notion and Granola picks) never create a background job.
- **The words disagree.** "Reading…" means six different things, failures are worded six
  ways, and stopping shows a red "failed".
- **There are about 10 hand-built progress bars.** Two of them fake progress on a timer:
  onboarding's launch step and the Browser Use dialog.

## Decisions

**Made by the person:**

- Approach: a server-backed job feed (approach 1 below).
- The reward: direction **A, "Into your orbit"**. Each person's planet swings into a ring
  around the sun (you), the ring flashes gold, and the line reads "3 people joined your orbit".
- Playback accepted (2026-12-20):
  - Extraction shows four real steps with counts and time left.
  - A multi-doc job is one card, "Reading 5 docs · 2 done".
  - A finished job stays in the corner until opened; "Later" moves it to the bell.
  - A saved capture stays in the bell under Done, with Undo, until cleared.
  - One set of words for every job.
  - "Throughout" covers every long job, using real counts only.
  - The reward plays only when people are added. Other jobs end with a calm check.
  - Reduced motion shows the finished frame.

**Earlier settled calls that bind this work** (from the Nov 28 "rewarding" plan):

- Rewards are quiet craft: no streaks, badges or levels.
- A sound plays on wins under the existing "Completion sound" switch (`src/lib/ding.ts`).
- The voice is calm and warm: no jokes, no exclamation marks. The "in your orbit" lines are
  the model.

## Goals

- The person can see what a job is doing right now, with real numbers.
- The person can tell for certain whether their people were added.
- Nothing a person started disappears until they have seen how it ended. This holds across
  page changes, reloads, tabs and devices.
- One card, one bar and one set of words for every long job.
- A reward moment, A, that fits Orbit and plays only when people join.

## Non-goals

- The review cards (the deck) themselves.
- Email or push notifications.
- Chat's streaming UI, and the meeting recorder's own status UI. They keep their own
  surfaces; only their wording is aligned.
- The constellation canvas.
- Changing how any job does its work. This project only adds reporting.

## Anti-goals (failures even if it works)

- A progress number that isn't real: a timer bar, or a percentage the server doesn't know.
  Where the total is unknown, say what is happening and show no fake fill.
- A job that finishes while the person is away and leaves no trace.
- More than one periodic poll per tab while nothing is running (see Constraints).
- A celebration on every small job, or on a failure.
- A reward that blocks the person: no modal, nothing to dismiss before they can continue.

## Constraints

- **One periodic read per tab.** `getAppPulse` → `loadAppPulse`, shared through
  `src/lib/app-pulse-store.ts` every 90 s. Anything periodic joins it. A faster poll is
  allowed only while a job is running, as `src/lib/capture/job-store.ts` already does (1.5 s,
  only while a subscriber exists and the job is active).
- **Vercel Hobby function cap.** Main sits at 12 functions. A new route handler must omit
  `maxDuration` or reuse an existing value. Prefer server actions or existing routes.
- **Schema changes follow the gate.** That means the DDL template, `alters` for columns,
  `schema.ts`, a `SCHEMA_VERSION` bump and `smoke-schema-ddl --update`. Main is at 261 and
  open PR #873 claims 262, so take a number above every branch's at push time.
- **Motion.** House tokens (`EASE_HOUSE`, `DUR`, `src/lib/motion.ts`) and the ONE
  reduced-motion mechanism (the global clamp plus `MotionConfig reducedMotion="user"`). Never
  add per-animation reduced-motion branches.
- **The corner column.** Toasts sit above the job widget, through `--orbit-job-stack-height`
  and the corner-lift hooks (`src/lib/corner-clearance.ts`). Changing the widget's height must
  keep both working.
- **Lint ratchet.** Per-rule warning counts may not rise, so prefer lazy `useState`,
  render-time previous values or `useEffectEvent` over set-state-in-effect.
- **House voice for copy.** `smoke-toast-copy` rules: no trailing period in toasts, curly
  apostrophes.
- **Shared checkout.** Work in a dedicated worktree on its own branch, cut from fresh
  `origin/main`.

## Approaches considered

1. **Server-backed job feed. Chosen.** The corner card and the bell render one list built
   from the rows the server already keeps, plus a stage, progress counts and a "seen" mark.
   Nothing disappears across reloads or devices.
   - *Against:* the most work, and a schema change.
2. **A sticky client store.** Stop auto-removing finished jobs and persist the in-tab store
   to storage.
   - *For:* cheaper.
   - *Against:* lost on another device or tab, the corner and the bell can disagree with the
     server, and extraction still needs server stages.
3. **Extraction only.** The full treatment on capture alone.
   - *Against:* the smallest, but not "throughout".

**Why 1:** both complaints, "it disappears" and "did it get added?", are about trusting what
you see. Only the server's record makes that true everywhere. The person picked it.

## Design

### 1. The job model (one shape for every job)

A pure module, `src/lib/jobs/job-view.ts`, defines the type every surface renders:

```ts
type JobView = {
  id: string;                 // "<source>:<row id>", e.g. "capture:…", "import:…"
  kind: JobKind;              // "capture" | "capture-group" | "import" | "radar" | "recruiter-scan" | "contacts-refresh" | "constellation-refresh"
  title: string;              // from job-copy (§3), never ad hoc
  phase: "running" | "needs-you" | "done" | "failed" | "stopped";
  step?: { index: number; count: number; label: string };   // real stages only
  counts?: { done: number; total: number | null };          // total null = unknown, no fill
  detail?: string;            // "2 people so far", "Tuesday’s career fair"
  etaSeconds?: number | null; // only from measured rates (existing useEtaCountdown)
  startedAt: string; finishedAt?: string;
  href?: string;              // where opening it goes (/capture?job=…, /imports/…)
  outcome?: { added: number; updated: number; followUps: number; planets: string[] }; // drives reward A
  canStop: boolean; canUndo: boolean;
  inCorner: boolean;          // shown in the corner widget (see §2, "Corner and bell")
  inBell: boolean;            // shown in the bell
  attended: boolean;          // the person started it in the app (corner-eligible); see §2
};
```

- **"needs-you"** is a finished extraction waiting for review.
- **"done"** is saved or imported.
- **"stopped"** is grey, never red.

### 2. Where the feed comes from

**Server-side jobs, from existing rows:**

| Source | Row | Today |
|---|---|---|
| Captures | `capture_jobs` | Status only, plus `result` when finished |
| Imports | `imports` | Already has `total_rows`, `rows_processed`, created and updated counts |
| Recruiter scans | `imports` rows, `import_type` `gmail_recruiter_scan` / `outlook_recruiter_scan` | Same columns as imports (`recruiter_scan_state` is only a per-user watermark) |
| Radar runs | `radar_runs` | While running only; see "Unattended jobs" |

**Multi-doc extractions:**

- A multi-doc extraction is many `capture_jobs` sharing a `batch_group_id`. The feed folds
  them into one `capture-group` view: "Reading 5 docs · 2 done", counted per doc.
- A folder drop is merged on /capture by `mergeCaptureBatchRows`. That moves the per-doc rows
  to `merged` and inserts one combined row with no `batch_group_id`.
- The group card hands off to the combined row: once the parts are `merged`, the feed shows
  the combined job in their place, and never shows both.

**Schema additions (one bump):**

- `capture_jobs.stage` (text, nullable)
- `capture_jobs.progress` (jsonb: `{ found, followUps, alreadyInOrbit, pages?, words?, extractMs? }`)
- `capture_jobs.corner_cleared_at` and `capture_jobs.bell_cleared_at` (timestamptz, nullable)
- `imports.corner_cleared_at` and `imports.bell_cleared_at`
- Radar gets no new column.

**Existing rows:** every job that finished before the deploy counts as cleared from both the
corner and the bell. The migration sets both columns from `updated_at` on finished rows
(saved, failed, discarded, merged, done imports), so the first deploy doesn't flood the
corner. Captures waiting for review (`ready`, `reviewing`) are not backfilled: they stay in
the bell as they do today.

### Corner and bell: what takes a job off each

The two lists follow the approved playback.

**The corner:**

- It shows `attended` jobs that are running, or finished with `corner_cleared_at` null.
- Opening the job, pressing Review, Open or "Later", or swiping it away sets
  `corner_cleared_at`.
- A save that finishes in view on /capture sets it at once, because the page plays the full
  reward there.
- At most 3 cards show. Beyond that, one summary row reads "N more in the bell".

**The bell:**

- **Needs-you captures** (`ready`, `reviewing`) stay until they leave those statuses. This is
  today's rule, unchanged: no age limit, top 3. Opening one does not take it out of the bell.
- **Done jobs** (a saved capture that touched people, a finished import) stay in a Done
  section, with Undo, until the person clears them (`bell_cleared_at`). The section shows the
  latest 5.
- **Failures** stay for 24 h, as today.

### Unattended jobs

Jobs the person didn't start in front of them never get a corner card. They are:

- cloud-notes auto-extract, a `capture_jobs` row created by `cloud-notes/scan.ts`;
- API notes (`source_kind` `api`);
- scheduled or automatic Radar runs (`trigger` not `manual`).

They go to the bell only: needs-you captures as today, and cloud-notes' own bell row and
toast as today.

A manual Radar refresh shows in the corner only while it runs. The Radar page awaits it, so
there's nothing to keep afterwards and no column for it.

**Recording extraction stages:**

- The runner reports its stage through a new
  `reportCaptureStage(id, token, stage, progress)` beside `heartbeatCaptureJob`. It writes
  only while the claim is held, and an update fails quietly like the heartbeat does.
- The stages map onto the runner's real work:
  1. `reading`: split and prepare the text (pages/words known)
  2. `people`: identify people, with `found` updated as passes return
  3. `dates`: commitments and dates, with `followUps`
  4. `contacts`: contact lookup, merges and checks, with `alreadyInOrbit`
- `ParseProgress` gains an optional argument, so `ai.ts` can pass counts at the points where
  it already calls `beat`. Calls without the argument behave exactly as today.

**Feed loading:**

- `loadJobFeed(userId, now)` (server, `src/lib/jobs/job-feed.ts`) returns `JobView[]` by the
  corner and bell rules above, with `inCorner` and `inBell` set per job.
- It joins the app pulse: `loadAppPulse` gains `jobs`. The bell's `capture_review` items come
  from the same feed, so the corner and the bell agree.

**Time left:**

- **Jobs with real counts** (imports, multi-doc groups): from the measured rate, as
  `useEtaCountdown` does today.
- **A single extraction** has nothing to count until its passes return.
  - The runner records `progress.extractMs` and `progress.words` when it settles.
  - The estimate is this account's median milliseconds per word over its last 10 finished
    extractions, times this job's words, minus the time already spent.
  - It shows only after 3 such jobs exist, and never below 5 s. Before then the card shows
    the step and no time.
  - This is measured, so it stays within the anti-goal.
- **Fast cadence while something runs:** the existing capture job store pattern, generalized
  to `src/lib/jobs/job-feed-store.ts`. It polls every 1.5 s only while a subscriber exists
  AND some job in the feed is running, then hands back to the 90 s pulse.
  - Polling goes through an existing route or a server action, with no new `maxDuration`
    group (builder's choice).
  - The capture page's own job store stays as it is for the job on screen; the feed store
    must not double-poll that job.

**Clearing:**

- `clearJobFromCorner(id)` runs on opening the job, pressing Review, Open or "Later", a
  swipe, or a save finishing in view.
- `clearJobFromBell(id)` runs on Clear in the bell's Done section, plus a "Clear all".
- Both are server actions, owner-scoped.

**Client-only jobs** (contacts refresh, constellation refresh; avatar backfill stays silent)
have no row. They keep using `background-jobs.ts`, rendered by the same card. A failure stays
until dismissed, and a success stays until the person moves on. Only these keep the
in-session lifetime, because they stop when the tab does.

### 3. One set of words

A pure module, `src/lib/jobs/job-copy.ts`, holds every job title, step label, failure line
and stop line. Every surface reads from it.

**Verbs:**

- Uploading: bytes moving
- Transcribing: audio or images becoming text
- Reading: notes or docs being read for people. **Only this.**
- Finding people
- Checking your contacts
- Importing
- Saving
- Refreshing

**Endings:**

- Failure: "Couldn’t <verb> …" plus Try again.
- Stop: "Stopped" in grey.
- Success for people: "N people joined your orbit".
- Other successes: plain past tense, e.g. "Radar refreshed".

A smoke test pins the vocabulary: no "Reading" outside reading, and no "failed" in
user-facing job copy.

### 4. The shared card

`src/components/jobs/job-card.tsx` renders one `JobView` in three densities:

- **page:** the capture stage. It replaces `ExtractingStage`'s body and is canvas artboard 1.
- **corner:** the widget row. It replaces `JobRow` in `global-job-progress-bar.tsx` and is
  canvas artboard 2.
- **bell:** a row in the notification panel.

**What the card shows:**

- the stage list with done / current / pending marks;
- a segmented bar when `step` is known;
- a filled bar only when `counts.total` is known;
- otherwise no fill, just the step text;
- time left only from measured rates;
- Stop where `canStop`, and Undo where `canUndo` in the bell's Done section.

**Corner behaviour:** as in §2, "Corner and bell".

- Failures stay until Try again or dismiss.
- Nothing auto-removes. The 6 s timer is deleted for server-backed jobs.
- On the capture page, the corner never shows the same job as the page (the duplication
  found in recon).

### 5. Reward A: "Into your orbit"

A new `src/components/jobs/orbit-arrival.tsx`, built from the canvas's artboard 3, direction A:

- The sun is centred.
- Each added person's planet (`src/lib/capture/planets.ts`, the same planets as their review
  cards; the first 8 have art, the rest are CSS spheres) swings into the ring with a
  ~0.15 s stagger.
- The ring turns gold and pulses once.
- A line rises:
  - When every saved person is new: "N people joined your orbit".
  - Otherwise: "N people are in your orbit", over a split such as "2 new · 1 updated". This
    keeps today's `capture-saved.tsx` wording, so "joined" is never untrue.
- Under 1.6 s in total, house curve.
- More than 8 people: show 8 planets and the full count in the line.

**Who counts:** everyone the save created or updated, as in the mockup the person picked,
where an "Already in Orbit" person also swings into the ring. For an import, created plus
updated contacts. The reward plays whenever that number is above 0.

**Where it plays:**

- On the capture page when a save finishes in view. It replaces moment 7's badge pop (#757),
  which only covered the single-save card.
- In the corner card, small, the first time a "done" job that added people is shown in this
  tab (a remembered set of shown ids).
- On the import finish card when contacts were created. People get planets in order, as in
  capture.

**Sound:** `playDing()` when the person's "Completion sound" switch is on.

**Reduced motion:** the global clamp lands every keyframe on its end frame, so it shows the
still, finished ring.

**Not on:** failures, or any job that added no one.

### 6. Rollout to every long job

| Surface | Today | Becomes |
|---|---|---|
| Capture page (`ExtractingStage`, `capture-flow.tsx`) | spinner | page card + stages + reward |
| Corner widget (`global-job-progress-bar.tsx`) | in-tab store, 6 s vanish | feed + corner card |
| Bell (`notifications-panel-body.tsx`, capture items in `notification-panel.ts`) | its own capture rows + store | feed rows; Done section with Undo |
| Folder drops / Drive / OneDrive / Notion / Granola picks | no widget entry | capture-group card |
| Imports (`ImportProgress`, `import-queue-card`, `import-finish-card`) | own bar | card; finish card plays reward when contacts created |
| Contacts refresh, constellation refresh | own bars | client-only card |
| Radar refresh, recruiter scan | own bars + stage labels | card from feed |
| Onboarding launch step, Browser Use dialog | **timer-faked bars** | real counts, or step text with no fill |
| Messy / Voice tabs, history list badges | "Reading…" / "Transcribing…" | job-copy words |

Email sends (`pending-sends.tsx`) and meetings keep their own UIs; only their wording moves
to job-copy where it overlaps.

### 7. Build order

Each PR comes from fresh main, one at a time, and the person merges.

1. **Words and card.** `job-copy.ts`, `job-view.ts`, `job-card.tsx` with all three
   densities, and the copy smoke. The fake bars are replaced. No schema change.
2. **Real extraction stages.** Schema bump (`stage`, `progress`), `reportCaptureStage`, the
   `ParseProgress` counts, and the capture page card with stages.
3. **The feed and nothing vanishing.** Schema (`corner_cleared_at`, `bell_cleared_at` on
   both tables, with the backfill), `loadJobFeed` in the pulse, the feed store, corner and
   bell on the feed, capture-group cards with the merge hand-off, "Later", Done with Undo,
   and the unattended rule.
4. **Reward A.** `orbit-arrival.tsx` on capture save, the corner and the import finish card,
   plus the ding.
5. **The rest.** Imports, radar, recruiter scan, contacts/constellation refresh, and the
   remaining "Reading…" call sites.

PRs 2 and 3 may share one schema bump if built together.

## Left to the builder

- Exact stage boundaries inside `ai.ts` (where `found` updates), within the four stages above.
- Whether the feed store polls through an existing route or a server action, with no new
  function group either way.
- How the Done section and Undo sit in the bell's existing layout.
- Planet layout for 1–8 people on the ring.
- Exact copy within job-copy's rules.

## Calls made during design (check these)

- **Two clear marks per table.** The corner and the bell clear separately: opening a job
  clears it from the corner, while the bell keeps needs-you captures until they are reviewed,
  and Done items until you clear them. Done shows the latest 5.
- **Jobs finished before the deploy count as cleared**, so the corner doesn't flood.
  Captures waiting for review keep today's bell behaviour.
- **"joined your orbit" only when everyone is new.** Otherwise the line is "N people are in
  your orbit" with the split. The reward plays for any save or import that created or
  updated people, as in the mockup you picked, where an updated person also flies in.
- **Time left for a single extraction** comes from your last 10 extractions' measured speed,
  shown only after 3 exist. Before then, no time is shown.
- **Unattended jobs never get a corner card:** cloud auto-extract, API notes, scheduled
  Radar. They go to the bell only.
- **The corner shows at most 3 cards,** with an "N more in the bell" row after that.
- **A manual Radar refresh shows only while it runs.** Radar gets no new column.
- **Client-only jobs** (no row) keep an in-session lifetime, minus the 6 s vanish.
- **The corner plays reward A once per job per tab;** the capture page plays the full one.
- **Reward A replaces moment 7's capture-saved pop (#757)** rather than stacking on it.
- **Email sends and meetings stay out of the card,** apart from wording.

## Corrections from the builder check (2026-12-20)

- Recruiter scans are `imports` rows (`gmail_recruiter_scan`, `outlook_recruiter_scan`),
  not `recruiter_scan_state`.
- A folder drop's parts are merged on /capture into a new combined row with no
  `batch_group_id`, so the group card hands off to it.

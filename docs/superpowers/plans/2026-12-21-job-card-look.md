# Job progress look Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Corner and bell job cards show the job's icon inside a progress ring in the job's category color; wide in-page progress keeps a full-width bar that takes the same icon and color.

**Architecture:** A pure `jobVisualFor(kind)` maps a background-job kind to an icon key and a tone; a tone maps to literal Tailwind class strings. Two shared components draw progress — `ProgressRing` (cards) and `WideProgressBar` (pages) — and every surface switches to them. Card code stays out of first loads (the corner's rows already load lazily).

**Tech Stack:** Next.js 16 (read `node_modules/next/dist/docs/` before Next-specific code), React, Tailwind v4, lucide-react, node:test, tsx smokes.

**Spec:** `docs/superpowers/specs/2026-12-21-job-card-look-design.md` (parent: `docs/superpowers/specs/2026-12-20-progress-status-design.md`). Mockup: board 4 of https://claude.ai/artifact/HodNhuFdoibS6tKfZZvGzS.

## Global Constraints

- Fresh worktree (`.claude/worktrees/job-card-look`, branch `feat/job-card-look`, stacked on #877): run `npm ci` first; no `.env.local` means demo mode on local PGlite. Never use bare `git stash`.
- Colors: only existing tokens — `import-connections`, `import-messages`, `import-calendar`, `import-scan`, `primary`, `gold`, `destructive`, `muted-foreground` (Jason's rule: category colors, no new hues). Class names must be literal strings in source (Tailwind compiles only names it can see).
- Outcomes are shared, not per job: done = gold ring + gold check badge; failed = `destructive` ring stopped at its fraction; stopped = `muted-foreground` ring.
- Running without a total (`counts` undefined or `total` null/0): an indeterminate arc / sliding segment, never a made-up percentage. A percentage clamps to 0–100.
- Motion: house tokens only (`duration-slow`, `ease-house`, `DUR`, `EASE_HOUSE`); reduced motion via Tailwind `motion-reduce:` (the ring jumps to its value, the arc and the slide stop).
- Accessibility: the ring / bar is `role="progressbar"` with `aria-valuenow` only when a percentage is known; icons are `aria-hidden`; the status line states the outcome in words.
- Reuse brand marks: `LinkedInMark`, `GoogleMark`, `MicrosoftMark` (`components/settings/provider-marks.tsx`), `NoteSourceMark` (`components/capture/note-source-mark.tsx`). No new dependencies.
- Bundle: `/capture/[batchId]` is at exactly 405 KB gz (the ceiling). Nothing new may join the shell's first load; check with `SENTRY_AUTH_TOKEN="" npm run build && node scripts/check-bundle-budget.mjs`.
- Lint ratchet must not rise (`npm run lint`); new smokes go in `scripts/run-smoke.ts`, and `node scripts/list-source-readers.mjs --update` after adding any smoke that reads source files.
- Copy: the house voice (no "!", calm). Existing job words come from `src/lib/jobs/job-copy.ts`; don't invent new status words.

## Review Focus

1. A job kind missing from the table (a future kind, `"k"` in tests) → the Orbit mark in `primary`, never a blank tile or a crash. (Task 1 test.)
2. `counts` with `total` 0 or null, or `done > total` → indeterminate, or clamped to 100. (Task 2 test.)
3. Reduced motion → no spinning arc, no sliding segment, ring jumps. (Task 2 and Task 4 tests assert the `motion-reduce:` classes.)
4. Dark mode → the ring's track stays visible on a dark card (track is the tone at low opacity, not a fixed grey). (Task 5 browser check in both themes.)
5. A phone (390 px) with 3+ jobs → 2 cards + "N more in the bell". (Task 3 test and Task 5 browser check.)

---

### Task 1: Job visuals (pure)

**Files:**
- Create: `src/lib/jobs/job-visual.ts`, `src/lib/jobs/job-visual.test.ts`
- Modify: `src/lib/jobs/job-view.ts` (add `sourceKind`), `src/lib/jobs/job-view.test.ts`

**Interfaces:**
- Produces:
  - `type JobTone = "connections" | "messages" | "calendar" | "scan" | "primary" | "gold"`
  - `type JobIconKey = "linkedin" | "google" | "microsoft" | "drive" | "contacts-file" | "messages" | "mail" | "calendar" | "page" | "people" | "planet" | "orbit"`
  - `jobVisualFor(kind: string): { icon: JobIconKey; tone: JobTone }`
  - `type ToneClasses = { text: string; stroke: string; track: string; fill: string; tile: string }`
  - `toneClasses(tone: JobTone | "done" | "failed" | "stopped"): ToneClasses` — literal strings, e.g. connections → `{ text: "text-import-connections", stroke: "stroke-import-connections", track: "stroke-import-connections/15", fill: "bg-import-connections", tile: "bg-import-connections/12" }`; done → gold; failed → destructive; stopped → muted-foreground.
  - `JobView.sourceKind?: string` — the store's `kind`, set by `fromBackgroundJob`.

- [ ] **Step 1: Write the failing tests** (`node:test`, style of `job-copy.test.ts`):
  - `jobVisualFor` maps: `connections-import`, `linkedin_export-import`, `linkedin-refresh` → `linkedin`/`connections`; `google_contacts-import` → `google`/`connections`; `outlook_contacts-import` → `microsoft`/`connections`; `contacts_file-import` → `contacts-file`/`connections`; `messages-import`, `chat-import` → `messages`/`messages`; `gmail-recruiter-scan` → `google`/`messages`; `outlook-recruiter-scan` → `microsoft`/`messages`; `calendar-import` → `calendar`/`calendar`; `drive_docs-import` → `drive`/`scan`; `capture-extract`, `scan-notes` → `page`/`scan`; `capture-save` → `people`/`primary`; `graph-refresh` → `planet`/`gold`; `"k"` and `""` → `orbit`/`primary`.
  - every tone and outcome returns five non-empty strings; no value contains `${` (literal).
  - `fromBackgroundJob({ …, kind: "calendar-import" }).sourceKind === "calendar-import"`.
- [ ] **Step 2: Run, expect FAIL:** `node --import tsx --test src/lib/jobs/job-visual.test.ts src/lib/jobs/job-view.test.ts`
- [ ] **Step 3: Implement** both files (a lookup table; unknown → orbit/primary).
- [ ] **Step 4: Run, expect PASS** (same command).
- [ ] **Step 5: Commit** `feat(jobs): one visual per job — icon and category tone`.

### Task 2: ProgressRing and JobIcon

**Files:**
- Create: `src/components/jobs/job-icon.tsx`, `src/components/jobs/progress-ring.tsx`, `scripts/smoke-progress-ring.ts`
- Modify: `scripts/run-smoke.ts` (register as `"pure"`, like `smoke-job-card-render`)

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `JobIcon({ icon: JobIconKey; className?: string })` — brand marks for linkedin/google/microsoft, `NoteSourceMark source="drive"` for drive, lucide for the rest (`FileSpreadsheet`, `MessageCircle`, `Mail`, `CalendarDays`, `FileText`, `Users`, `Orbit`), the Orbit logo `<img src="/orbit-logo.png">` for orbit. Always `aria-hidden`.
  - `ProgressRing({ pct: number | null; phase: JobPhase; tone: JobTone; label: string; size?: number /* default 40 */; children: ReactNode })` — SVG ring (r = size/2 − 3, stroke 3) with the icon centred. Running + pct → arc to pct, `transition-[stroke-dashoffset] duration-slow ease-house motion-reduce:transition-none`, `role="progressbar"` `aria-label={label}` `aria-valuenow={pct}`. Running + null → a 25 % arc with `animate-spin motion-reduce:animate-none`, no `aria-valuenow`. done / needs-you → full gold ring + 16 px gold check badge. failed → destructive ring at pct (or full when null). stopped → muted ring at pct (or full).

- [ ] **Step 1: Write the failing smoke** (`renderToStaticMarkup`, CSS-modules stub as in `smoke-job-card-render.ts`): asserts per case — running 35 → `aria-valuenow="35"` and the tone's stroke class; running null → `animate-spin` and `motion-reduce:animate-none`, no `aria-valuenow`; `pct` 140 → `aria-valuenow="100"`; done → the gold stroke class and a check; failed → `stroke-destructive`; stopped → the muted class; every `JobIconKey` renders without throwing and with `aria-hidden`.
- [ ] **Step 2: Run, expect FAIL:** `npx tsx scripts/smoke-progress-ring.ts`
- [ ] **Step 3: Implement** both components.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(jobs): a progress ring around the job's icon`.

### Task 3: The ring card in the corner and the bell

**Files:**
- Modify: `src/components/jobs/job-card.tsx`, `src/components/jobs/corner-job-rows.tsx`, `src/components/notifications/notifications-panel-body.tsx` (job row ~L610), `src/lib/jobs/job-lists.ts`, `src/components/jobs/global-job-progress-bar.tsx`, `scripts/smoke-job-card-render.ts`, and a new `src/lib/jobs/job-lists.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2; `useMediaQuery` from `src/lib/use-media-query.ts`.
- Produces: `JobCard` renders `ProgressRing` (with `JobIcon` from `jobVisualFor(job.sourceKind ?? "")`) at its left, then the title and ONE status line, then the action — one row, no `JobBar`. `cornerJobs(jobs, pathname, max = CORNER_MAX)`. `CORNER_MAX_PHONE = 2`.

- [ ] **Step 1: Write the failing tests:**
  - `job-lists.test.ts`: `cornerJobs(five, "/", CORNER_MAX_PHONE)` → 2 shown, `more` 3; default still 3.
  - `smoke-job-card-render.ts`: replace the `JobStatusIcon`/bar assertions with: a running counted card has one `role="progressbar"` (the ring) and no `h-2` bar; its status line reads `120 of 340 · 35%`; a running uncounted card has the spin class and its detail line; done/failed/stopped cards keep their dismiss button and title; the bell density renders the same ring. Keep the existing `cornerJobs`/`bellJobs`/`MoreInBell` checks.
- [ ] **Step 2: Run, expect FAIL:** `node --import tsx --test src/lib/jobs/job-lists.test.ts` and `npx tsx scripts/smoke-job-card-render.ts`.
- [ ] **Step 3: Implement.**
  - `JobCard`: drop `JobBar` and `foldProgress`; the ring replaces the status icon. Remove the separate `JobStatusIcon` from the corner row wrapper and the bell's `IconDisc` row (the card brings its own ring). Keep `JobStatusIcon` exported — `launch-step.tsx` still uses it.
  - Corner: `GlobalJobProgressBar` passes `isDesktop ? CORNER_MAX : CORNER_MAX_PHONE`, with `isDesktop = useMediaQuery("(min-width: 48rem)")`.
  - Keep the swipe, the lazy `CornerJobRows`, and `MoreInBell`.
- [ ] **Step 4: Run, expect PASS**, plus `npx tsx scripts/smoke-corner-clearance.ts`.
- [ ] **Step 5: Commit** `feat(jobs): corner and bell cards wear the ring; 2 cards on a phone`.

### Task 4: WideProgressBar on the in-page surfaces

**Files:**
- Create: `src/components/jobs/wide-progress-bar.tsx`, `scripts/smoke-wide-progress-bar.ts` (register `"pure"`)
- Modify: `src/app/theme.css` (one `@keyframes job-bar-slide`), `src/components/imports/import-utils.tsx` (`ImportProgress`), its callers `import-hub.tsx` ~L699, `import-queue-card.tsx` ~L269, `calendar-import-section.tsx` ~L129; `src/components/capture/extracting-stage.tsx` and its caller `capture-flow.tsx` ~L751; `src/components/graph/network-graph.tsx` refresh overlay ~L1426; `src/components/radar/refresh-radar-button.tsx`; `src/components/email/attachment-list.tsx` ~L57.

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `WideProgressBar({ pct: number | null; tone: JobTone; label: string; onDark?: boolean })` — `h-1.5` full-width; known pct → fill in the tone's `fill` class over its `track`-opacity background, `transition-[width] duration-slow ease-house motion-reduce:transition-none`, `role="progressbar"` + `aria-valuenow`; null → a 35 % segment sliding with `job-bar-slide` (`motion-reduce:animate-none`), no `aria-valuenow`. `onDark` uses a `bg-white/10` track (the night sky).
  - `JobTile({ icon: JobIconKey; tone: JobTone; className?: string })` — 32 px rounded tile in the tone's `tile` class holding `JobIcon`.
  - `ImportProgress` gains `kind?: ImportJobKind`; tile + bar take `jobVisualFor(\`${kind}-import\`)` (no kind → connections). Callers pass the job's `kind`; the calendar section passes `"calendar"`.
  - `ExtractingStage` gains `source?: NoteSource`: a `JobTile` (page, or that source's mark) beside the heading and, while reading, an indeterminate `WideProgressBar` in `scan`. The orbit animation stays. `capture-flow` passes the capture job's source if it carries one (see `capture-source-meta.ts`); otherwise none.
  - Constellation refresh: planet tile + `WideProgressBar tone="gold" onDark`. Radar button fill: the `primary` tone's track class. Attachment upload: `WideProgressBar tone="primary"`.

- [ ] **Step 1: Write the failing smoke:** known pct 49 → `aria-valuenow="49"`, `style` width 49 %, the gold fill class for `tone="gold"`; null → `job-bar-slide` + `motion-reduce:animate-none`, no `aria-valuenow`; `onDark` → `bg-white/10`; `ImportProgress` with `kind="calendar"` renders the calendar tile class; `ExtractingStage phase="reading"` renders an indeterminate bar, `phase="found"` none.
- [ ] **Step 2: Run, expect FAIL:** `npx tsx scripts/smoke-wide-progress-bar.ts`
- [ ] **Step 3: Implement**, replacing each hand-built bar with `WideProgressBar`.
- [ ] **Step 4: Run, expect PASS**, plus `npx tsx scripts/smoke-import-history-render.ts` and any smoke that renders `ImportProgress` or `ExtractingStage` (grep `scripts/` for both names).
- [ ] **Step 5: Commit** `feat(progress): wide bars take the job's icon and color`.

### Task 5: Verify and finish

**Files:** `scripts/smoke/source-readers.json` (regenerated), `scripts/lint-baseline.json` (only if a count drops).

- [ ] **Step 1:** `node scripts/list-source-readers.mjs --update`; `npx tsc --noEmit -p .`; `npm run lint` (ratchet ok); `node --import tsx --test src/lib/jobs/*.test.ts src/lib/capture/capture-job-cards.test.ts`; every smoke from Tasks 2–4 plus `smoke-job-copy`, `smoke-corner-clearance`, `smoke-onboarding-copy`.
- [ ] **Step 2:** `SENTRY_AUTH_TOKEN="" npm run build && node scripts/check-bundle-budget.mjs` → "Bundle budget: ok". Over → move what joined the first load behind `next/dynamic` before anything else.
- [ ] **Step 3:** Browser check in demo mode (`preview_start` "orbit-web", a temporary `window.__jobs` hook in `background-jobs.ts`, removed before committing; Playwright + system Chrome as in the scratchpad's `bars-shots.cjs`): corner and bell with LinkedIn, notes, calendar, done, failed and stopped jobs at 1440×900 in light and dark, and at 390×844 (2 cards + "N more in the bell"); the import panel, Capture's reading screen and the constellation refresh. Save screenshots to the scratchpad.
- [ ] **Step 4: Commit** `chore(progress): manifest and checks for the new look`.

# Application architecture

As read from `origin/main` 6485f8390 on 2026-12-30. Everything here comes from the source, not from measurement; measurements are in [BASELINE_BENCHMARKS.md](BASELINE_BENCHMARKS.md).

## In short

- **One Next.js 16 app** (App Router, React 19, Turbopack) on Vercel Hobby. Signed-in pages are server-rendered on every request; the landing page is static.
- **Neon Postgres over HTTPS.** Each SQL statement is its own request, so what makes a page slow is how many statements wait for each other, not how many there are. Batches count as one.
- **PGlite is only the local and test database.** There is no copy of the data in the browser and no local-first sync. The browser keeps two things: Next's router cache (30 to 60 s) and a small queue of offline changes (3 days).
- **Clerk** signs people in. The account row in `user_settings` is then read on every request.
- **Models** (Anthropic, OpenAI, Gemini, OpenRouter) are called from the server for chat, capture and research, on Orbit's key or the user's.
- **One outside scheduler** (QStash) calls the app every 30 minutes; everything else in the background runs after a response.

```mermaid
flowchart LR
  B[Browser: React, router cache, offline queue] -->|page, RSC, Server Action, SSE| P[proxy.ts: Clerk + stealth check]
  P --> R[Page render / action / route handler]
  R -->|one HTTPS request per statement| N[(Neon Postgres)]
  R --> M[Model providers]
  R -.after the response.-> J[Embeddings, briefs, photos, calendar]
  Q[QStash, every 30 min] --> T[/api/cron/tick/] --> J
  J --> N
```

## Frontend

Base: origin/main 6485f8390. Read from source; nothing here was measured. Paths are relative to `src/`. `(app)` means `app/(clerk)/(app)`, and `(main)` means `app/(clerk)/(app)/(main)`. A `~` marks an approximate line.

### 1. Routes

Every `page.tsx` listed here is a server component. Interactive parts are client components that receive server-loaded props. "Gate" is `pageVisibilityGate` (`components/coming-soon/page-gate.tsx:26`). It resolves the user and the surface visibility, and it runs in the page because Next does not re-run a shared layout when moving between sibling routes.

#### Signed-in routes

| Path | File | loading.tsx | Awaited before content | Suspense boundaries | Main client parts |
|---|---|---|---|---|---|
| /dashboard | `(main)/dashboard/page.tsx` | yes | visibility (`:44`); the bundle is started first (`:40`) | Radar widget (`:81`, null); whole body (`:94`, skeleton) | cards inside the server file `components/dashboard/dashboard-sections.tsx` |
| /contacts | `(main)/contacts/page.tsx` | yes | gate, then page, letters, plan, schools in parallel (`:131`) | search subtitle (`:144`), duplicates button (`:160`, null) | `ContactsFilters`, `ContactsList` |
| /contacts/new | `(main)/contacts/new/page.tsx` | yes | plan overview | none | `ContactForm` |
| /contacts/duplicates | `(main)/contacts/duplicates/page.tsx` | yes | gate | list (`:51`) | duplicate cards |
| /contacts/[id] | `(main)/contacts/[id]/page.tsx` | yes | see "Profile page" | 9 (`:428`-`:533`) | hero, timeline, follow-up and other sections |
| /reminders | `(main)/reminders/page.tsx` | yes | gate | whole stage | `RemindersStage` |
| /chat | `(main)/chat/page.tsx` | yes | gate, then settings and threads (`:24`) | none | `ChatPanelLazy` (dynamic, no SSR) |
| /capture | `(main)/capture/page.tsx` | yes | gate, then reads started early and awaited in turn (`:156`-`:194`) | history (`:248`) | `CaptureFlowLazy` (dynamic) |
| /capture/[batchId] | `(main)/capture/[batchId]/page.tsx` | yes | gate, batch (`:33`), capture method (`:40`) | none | batch result |
| /graph | `(main)/graph/page.tsx` | yes | gate | payload (`:77`) | `NetworkGraphLazy` |
| /radar | `(main)/radar/page.tsx` | yes | gate | body (`:97`) | `RadarView` or `RadarActivation` |
| /meetings | `(main)/meetings/page.tsx` | yes | gate, then 8 parallel reads (`:60`) | none | `CaptureFlowLazy`, `MeetingsList` |
| /meetings/[id] | `(main)/meetings/[id]/page.tsx` | yes | gate, meeting (`:97`), then batch (`:104`) | none | transcript, detail editor |
| /meetings/g/[batchId] | `(main)/meetings/g/[batchId]/page.tsx` | no | gate, meeting (`:38`), batch (`:40`) | none | Granola meeting |
| /events | `(main)/events/page.tsx` | yes | gate, then both event tabs (`:147`) | 4 (`:207`, `:213`, `:220`, `:227`; three null) | `EventsTabs`, dialogs |
| /events/[id] | `(main)/events/[id]/page.tsx` | yes | gate, event (`:132`), time zone (`:135`) | several, from `:173` | `AttendeeRoster` |
| /knowledge | `(main)/knowledge/page.tsx` | yes | gate, people (`:65`) | dossier (`:115`) | `PeopleIndex` |
| /find | `(main)/find/page.tsx` | yes | gate | none | search surface |
| /outreach, /outreach/new, /outreach/[id] | `(main)/outreach/**` | yes | gate, entitlements, campaign reads | none seen | wizard, workspace |
| /recruiters, /new, /compose, /[id] | `(main)/recruiters/**` | yes | gate, entitlements, parallel reads | not checked | compose workspace, link editor |
| /feedback/[feedbackId] | `(main)/feedback/[feedbackId]/page.tsx` | no | user, thread, mark read | none | thread view |
| /settings | `(app)/settings/page.tsx` | yes | user (`:121`), 11 parallel reads (`:122`), then voice minutes (`:159`) | none seen | all settings cards |
| /onboarding | `(app)/onboarding/page.tsx` | yes | user, settings, sometimes a grant claim (`:38`) | none seen | onboarding stage |

The two routes without their own `loading.tsx` inherit `(app)/loading.tsx`.

#### Loaders by route

| Route | Loader functions |
|---|---|
| /dashboard | `fetchDashboard` (`actions/reminders.ts:174`), which runs `getDashboardData` (`lib/reminders.ts:936`), `ensureOutreachSuggestions` and `getNetworkStats` in parallel; `fetchRadarBriefing` (`actions/radar.ts:102`); `getOutreachPerformanceSummary`; `listPendingAgentSends`; today's meetings; LinkedIn nudge; setup checklist |
| /contacts | `listContactsPage`, `listContactLetters`, `getPlanOverview`, `listContactSchoolOptions`. A search of 3+ characters also starts `enrichContactsSearch`, streamed as a promise prop (`page.tsx:113`). `countDuplicates` streams separately |
| /reminders | `loadReminderRail`, `loadRemindersPage`, `getCalendarFeedStatus`; `listSuggestedReminders` on the suggested view |
| /chat | `getSettings`, `listChatThreads` |
| /graph | `getGraphData` (`actions/graph.ts:48`), sent in a columnar wire form |
| /radar | `fetchRadarActivation`, then `fetchRadar` (`actions/radar.ts:68`, `:77`) |
| /meetings | `listMeetingsFor`, `getSettings`, `getPlanOverview`, `getEntitlements`, `getEffectivePlanConfig`, `getResumableMeeting`, `getActiveCaptureJobs`, `getConnectorConnection` |
| /events | `listEventsByTab`, called by the page (`:148`) and again by `EventsList` (`:98`); `getRecommendedEvents`; `getRecommendedEventsState`; `getRepeatCoAttendees`; `listHiddenEvents`; `getEventConnections` |
| /settings | `getSettings`, `listGoals`, `getDisplayProfile`, `getPlanOverview`, visibility, target companies, schools, settings row, two speech allowances, `getEmailSettings` |

#### Dashboard order

- `getDashboardData` runs in five serial stages: constellation config (`lib/reminders.ts:949`), nine parallel reads (`:976`), chart contacts (`:1020`), contact detail with recent contacts (`:1065`), and last-touch dates (`:1225`).
- The page body is one boundary, so the stats and charts appear together with the optional cards above them. A comment (`page.tsx:87`) says this replaced late-mounting cards that caused a layout shift.

#### Profile page

- All side reads start before the first await.
- The page then awaits contact, closeness and constellation config (`:161`); brief and goals (`:180`); relationship (`:253`); next steps (`:273`); and health (`:274`). It returns JSX after that.
- Streamed sections: contact updates (`:428`), experience (`:434`), pending sends (`:458`), timeline (`:469`), opportunities (`:501`), job matches (`:516`), mentions (`:522`), related people (`:528`), shared events (`:533`). The timeline and opportunities have skeleton fallbacks; the other seven use `null`.

#### List sizes

| List | Cap |
|---|---|
| Contacts | 50 per page (`lib/contacts-page.ts:93`); rows are memoized (`components/contacts/contacts-list.tsx:903`) and use `content-visibility` (`:974`) |
| Reminders | `REMINDERS_PAGE_SIZE` per page; rows are memoized (`components/reminders/reminder-row.tsx:81`) |
| Meetings | 20 per page (`lib/meetings-list.ts:40`) |
| Events | 100 per tab (`actions/events.ts:155`) |
| Knowledge people | 300 (`lib/knowledge-people-types.ts:11`) |
| Event roster | no limit seen in `listRosterForUser` (`lib/events/store.ts:238`) |

#### Segment config

| Scope | Setting |
|---|---|
| `(app)/layout.tsx:56` | `dynamic = "force-dynamic"` |
| `(main)/layout.tsx:32` | `maxDuration = 60` |
| /contacts/[id] `:66`, /capture `:74`, /meetings `:30` | `maxDuration = 300` |
| /chat `:12` | `maxDuration = 60` |

#### Other routes

| Path | Notes |
|---|---|
| / | `force-static`, revalidate 600 (`app/(site)/page.tsx:14-15`) |
| /pricing, /upgrade, /suspended, /interest, /interest/privacy, /scan/[token] | force-dynamic |
| /terms, /privacy, /contact, /connect | no segment config |
| /sign-in, /sign-up | in `(auth)`; /sign-up redirects a signed-in user |
| /admin/** | behind `requireAdminPage` in `(admin)/layout.tsx:27`; nearly all have `loading.tsx`; loaders not traced |

### 2. App shell

#### Layouts, outermost first

| Layout | Awaits | Provides |
|---|---|---|
| `app/layout.tsx` | nothing | fonts, theme, warp, toaster, `PageviewBeacon`, Speed Insights |
| `app/(clerk)/layout.tsx` | nothing | Clerk, reduced-motion config |
| `(app)/layout.tsx` | in order: `auth` (`:75`), settings (`:90`), cookies (`:105`), stealth check (`:123`), headers (`:134`), onboarding check (`:135`); then in parallel: entitlements, visibility, LinkedIn reminder, plan config (`:167`) | plan context, meeting session, `AppShell`, voice dock, feedback, survey |
| `(main)/layout.tsx` | user, headers, visibility, all request-cached | the surface gate |
| `(app)/template.tsx` | nothing | route transition, scroll restoration, route focus; it remounts on navigation |

- Attribution, time zone and brand colours run in `after()` (`(app)/layout.tsx:100`, `:112`, `:177`).
- The settings row is request-cached (`lib/user-settings.ts:34`). Surface flags are also kept in server memory for 15 s (`lib/plans/plan-rules.ts`, `FLAG_ROWS_TTL_MS`).

#### Mounted on every signed-in page

`/onboarding` gets a bare shell instead (`components/layout/app-shell.tsx:194`).

| Component | Where | After mount |
|---|---|---|
| `AppStarfield` | `app-shell.tsx:219` | dynamic, no SSR |
| `AvatarBackfill` | `:220` | route handler `/api/contacts/avatar-backfill` on idle, once per tab session |
| `DueNotificationsWatcher`, `CloudNotesWatcher`, `PlanCelebrationWatcher`, `PlanDowngradeWatcher` | `:221`-`:230` | read the app pulse |
| `CreditsIntroWatcher`, `LinkedInReminderWatcher` | `:227`-`:228` | driven by layout props |
| `ImportJobWatcher`, `CaptureJobWatcher`, `GlobalJobProgressBar` | `:231`-`:233` | follow running jobs |
| `CommandPalette` | `:234` | its dialog is dynamic and warmed on idle |
| `ComposeHost` | `:235` | compose dialog is dynamic |
| `AppSidebar`, `MobileNav` | `:243`, `:396` | both render until hydration, then one is kept by screen width (`:152`-`:153`) |
| `NotificationsPanelButton` | `:334`, `:352` | starts the first pulse; the panel body is dynamic |
| `FloatingAskBar` | `:394` | dynamic, no SSR, on allowed paths |
| `PresenceHeartbeat`, `OfflineSync`, `SectionFlash` | `(app)/layout.tsx:237`-`:247` | see section 4 |
| `VoiceDock` | `(app)/layout.tsx:254` | voice and Cosmo parts are dynamic |
| Feedback widget, survey prompt | `(app)/layout.tsx:283`, `:291` | lazy, no SSR |

The tour, celebration stages, meeting engine, voice panel and chat markdown also load on demand.

### 3. Client caching and prefetching

- **Router cache.** `staleTimes` is 30 s for dynamic pages and 60 s for static pages and full prefetches (`next.config.ts:192`).
- **RenderStamp and FreshOnArrival.** App pages render `<RenderStamp />`, which carries the server's render time. `components/layout/fresh-on-arrival.tsx` compares its age with the smallest offset seen in the tab. If the page is more than 2,000 ms older, it calls `router.refresh()` (`:41`) while the cached page stays on screen. Each stamp is refreshed at most once.
- **Intent prefetch.** `IntentLink` (`components/ui/intent-link.tsx:12`) switches a link to a full prefetch on hover, focus or touch. The intent state is set to true and is not reset while the link stays mounted (`lib/intent-prefetch.ts:68`-`:69`).
- **Delay.** Contact rows use `useIntentPrefetchHandlers` with a 60 ms delay (`lib/intent-prefetch.ts:27`). `IntentLink` has no delay.
- **Desktop sidebar.** Inactive links are `IntentLink`; the active one is a plain `Link` (`components/layout/app-sidebar.tsx:101`). Hover also warms the /capture and /chat chunks.
- **Phone nav.** Dashboard, Contacts and Reminders carry `prefetchFull` (`components/layout/app-nav.ts:47`, `:53`, `:71`) and are fetched whole while visible. Dashboard and Contacts are in the bottom bar; Reminders is under More.
- **Command palette.** The highlighted person's profile is fully prefetched after 100 ms (`components/layout/command-palette-dialog.tsx:470`).
- **Plain links.** Meeting rows (`components/meetings/meetings-list.tsx:165`) and event cards (`components/events/event-card.tsx:40`) use `<Link>` with the default prefetch.
- **After invalidation.** A refresh, or an action that revalidated, invalidates the prefetch cache. Next then schedules prefetches again for every visible link at that link's current strategy (`node_modules/next/dist/client/components/links.js:285`, `segment-cache/cache.js:270`-`:283`).
- **Contacts search.** Typing is debounced by 150 ms (`components/contacts/contacts-filters.tsx:33`), then the URL is replaced (`:145`).

### 4. Work that runs without a click

| What | Transport | When |
|---|---|---|
| App pulse (`getAppPulse`) | Server Action | on mount, on opening the panel, every 300 s (`lib/app-pulse-store.ts:22`), and when the tab returns; the timer skips hidden, idle and offline tabs |
| Cloud notes scan (`scanCloudNotesOnOpen`) | Server Action | 5 s after mount and when the tab returns, at most every 10 min (`components/notifications/cloud-notes-watcher.tsx:16`, `:19`) |
| Survey check (`getSurveyPrompt`) | Server Action | once, 4 s after mount (`components/surveys/survey-prompt.tsx:20`) |
| Integration statuses | Server Action | when the integrations settings mount; retried after 6 s if unsettled |
| Presence | route handler `/api/presence` | on an interval while the tab is visible and in use (`components/layout/presence-heartbeat.tsx:50`) |
| Avatar backfill | route handler | idle after load, once per session, then in batches 750 ms apart |
| Capture job status | route handler | every 1.5 s while a job is running (`lib/capture/job-store.ts:25`) |
| Voice state (Cosmo) | route handler `/api/voice` | on mount and tab return; every 15 s on /chat (`components/cosmo/cosmo-root.tsx:118`) |

- Ambient pulse callers share one request. A forced pulse starts a new one (`lib/app-pulse-store.ts:44`).
- Next runs Server Actions one at a time per tab. A navigation goes ahead of the pending action, which is marked discarded (`node_modules/next/dist/client/components/app-router-instance.js`).

### 5. How a mutation refreshes the page

1. A client component calls a Server Action, usually inside a transition.
2. The action writes, defers some work with `after()`, and calls `revalidatePath`.
3. Because a path was revalidated, Next renders the current page in the same action response (`node_modules/next/dist/server/app-render/action-handler.js:926`).
4. The client router invalidates its prefetch cache.
5. Many components then also call `router.refresh()`, which renders the page again.

Some components deliberately skip step 5: `components/contacts/log-interaction-sheet.tsx:143` and `components/contacts/contact-form.tsx:329`, which refreshes only for a create that stays on the same page.

`runToastAction` (`lib/toast.tsx`) is the shared wrapper. It runs the action, shows a toast with Undo where one exists, then calls the caller's `refresh` (`:461`). Undo calls it too (`:447`). On /reminders, `refresh` means `router.refresh()` plus a forced pulse (`components/reminders/reminders-stage.tsx:410`-`:412`), and the stage calls it a second time after the wrapper returns (`:432`, `:450`, `:466`, `:483`, `:504`).

| Mutation | Awaited before it returns | Deferred | Revalidates | Optimistic |
|---|---|---|---|---|
| Create contact (`actions/contacts.ts:775`) | person matching, insert, identity claims, tags, rescore, avatar lookup up to 2.5 s, re-read | embedding, LinkedIn export fill | /, /contacts, /graph | no |
| Edit contact (`actions/contacts.ts:820`, `lib/contact-writes.ts:1327`) | source reads, company, update, identities, tags, rescore | embedding, brief, avatar | /, /contacts, profile, /graph | no |
| Tags from the profile form | same call as edit, through `tagNames` (`lib/contact-writes.ts:1543`) | same | same | no |
| Log interaction (`actions/contacts.ts:972`, `lib/contact-writes.ts:1583`) | contact update, insert, action items, offers, passage index, rescore | embedding, brief | profile, /, /dashboard, /graph | no |
| Create reminder (`actions/reminders.ts:347`) | daily cap, ownership, inbox, list, insert | none seen | /, /dashboard, /reminders; also profile and /graph with a contact | no |
| Complete reminder (`actions/reminders.ts:816`) | read, update, linked action items, follow-up clear | none seen | same; profile, /graph and /contacts when a follow-up was cleared | yes on /reminders; not in `reminder-done-snooze.tsx` |

- With AI available, the log sheet first awaits `parseBulkCaptureNotes`, a model call, then `confirmBulkCapture`, and closes after both.
- When the LinkedIn URL is new, the contact form also awaits `queueContactWorkHistory` before its toast and redirect (`components/contacts/contact-form.tsx:316`, `:324`).
- Marking a reminder done can be queued offline and replayed on reconnect. `OfflineSync` refreshes the page after a replay or a long outage (`components/layout/offline-sync.tsx:81`).
- Import and capture watchers call `router.refresh()` when a background job finishes (`components/imports/import-job-watcher.tsx:41`, `components/capture/capture-job-watcher.tsx:56`).

### Not covered

Admin loaders, bundle sizes, SQL plans, and the internals of the /outreach, /recruiters and /knowledge loaders.

## Backend

Paths are relative to the worktree root. RTT = one neon-http round trip. This map comes from reading code; nothing was measured. "Inferred" marks a purpose or caller taken from names or docs. Line numbers are for commit 6485f8390.

### 1. Request path and auth chain

#### Proxy (`src/proxy.ts`)
| Step | Where | Notes |
|---|---|---|
| Bypass | :229-236 | `/api/health` and the waitlist host skip Clerk |
| Stealth check | :140-161 | Awaits `readStealthForProxy()` (`src/lib/site-mode-proxy.ts:38`): one read of `site_settings`, 10 s per-instance memo, raced to 1.5 s |
| Auth | :175-190 | `auth()` / `auth.protect()`, after the stealth check |
| JWT verification | :51 | No network call only when `CLERK_JWT_KEY` is set |
| Matcher | :238-260 | All pages plus `/api` and `/trpc`, so avatars, polls and beacons pass through it |

#### `requireAuthenticatedUser` (`src/lib/auth.ts:131-165`)
The steps run one after another.

| Order | Step | Database work |
|---|---|---|
| 1 | Clerk `auth()` | none |
| 2 | `ensureUserSettings`, `src/lib/user-settings.ts:34` | 1 SELECT; +1 INSERT for a new user (:41); +1 awaited `last_active_at` UPDATE at most every 15 min (:82-107) |
| 3 | `isHeldByStealth`, `src/lib/site-access.ts:173` | none when `stealthClearedAt` is set; otherwise `site_settings` through its own 10 s memo (:46, :74); a slow path calls Clerk `users.getUser` (:193) |

`getDisplayProfile` (`src/lib/auth.ts:189-210`) uses mirrored names and calls Clerk `currentUser()` when none are stored.

#### App layout (`src/app/(clerk)/(app)/layout.tsx`)
| Order | Step | Line |
|---|---|---|
| 1 | Settings | :90 |
| 2 | Stealth hold | :123 |
| 3 | Onboarding check: 2 parallel reads if not onboarded (`src/lib/onboarding.ts:52`) | :135 |
| 4 | In parallel: entitlements, surface visibility, LinkedIn reminder, plan config | :167-172 |
| after | Attribution, time zone, brand colours | :100, :112, :177 |

- Surface flags are one read of `app_surface_flags` with a 15 s memo (`src/lib/plans/plan-rules.ts:41,56`).
- Entitlements add no read during a page render.
- Pages await `pageVisibilityGate` first (`src/components/coming-soon/page-gate.tsx:26`).
- React `cache()` dedupes only within a page render. It does nothing in route handlers and Server Actions.

#### Serial RTT before page data
| Case | Memos warm | Memos cold |
|---|---|---|
| Full load | 1 | up to 4: proxy, settings, site mode, flags |
| Soft navigation | 1 | up to 4; the layout does not run |

A full load can add 1 for `last_active_at`, 1 for onboarding and 1 for the schema check on a new instance.

### 2. Database

| Topic | Fact | Where |
|---|---|---|
| Driver choice | Neon over HTTP when `DATABASE_URL` is set, else PGlite, imported lazily | `src/db/index.ts:5-9`, ensureReady :6169 |
| Schema version | 263 | :3310 |
| Cold-start check | One SELECT, started at module load in production | `schemaIsCurrentFast` :4408 |
| Fingerprint | Hashes all DDL once per instance | :4377 |
| Slow path | Takes a lease; the runtime waits at most 20 s | :6308 |
| Batches | `runAtomicWrite`, `runAtomicBatch` | :6583, :6618 |
| Simulated latency | `ORBIT_SIM_DB_LATENCY_MS`, PGlite only | :6247 |

- neon-http has no interactive transactions; a batch is one request.
- No query retry for neon-http was seen in this file.
- PGlite serves local development and tests. It is excluded from Vercel bundles (`next.config.ts`, from :131).

#### Indexes on the main tables (`src/db/index.ts`)
| Table | Lines |
|---|---|
| contacts | :3832-3900 (sort, updated, closeness, recent, last touch, lower(email), company, school, search GIN), :5028 (created) |
| interactions | :843-848, :3886, GIN :3921 |
| reminders | :422, :849-851, :3892 |
| tags, contact_tags | :841, :842, :3883 |
| ai_suggestions | :852 |

### 3. Caching layers

`src` has no `unstable_cache`, `"use cache"`, `cacheTag` or `revalidateTag`.

| Layer | TTL | Contents |
|---|---|---|
| React `cache()` | one render | settings, user id, entitlements, flags, onboarding, stealth hold |
| Client router cache | dynamic 30 s, static 60 s | pages (`staleTimes`, `next.config.ts`) |
| `FreshOnArrival` | page older than 2 s | calls `router.refresh()` in the background, `src/components/layout/fresh-on-arrival.tsx:12,34` |
| Instance memo | 10 s | proxy stealth; site mode (`src/lib/site-access.ts:46`) |
| Instance memo | 15 s | flags and plan table (a writer clears only its own instance); constellation config (`src/lib/constellation-config.ts:50`) |
| Instance memo | 30 s | managed AI pool state (`src/lib/ai-access.ts:194,255`) |
| Instance memo | 60 s | contact count (`src/lib/contact-count-memo.ts:14`), duplicate count (`src/lib/duplicate-count-memo.ts:12`), meeting candidates (`src/actions/meetings.ts:560`), speech credit, signup mode |
| Instance memo | 5 min | organisation brand colours (`src/lib/org-brand-learn.ts:277`) |
| Instance memo | 10 min | outreach sender |
| Instance memo | 1 h | query embeddings (`src/lib/embedding-cache.ts:14`), credit equivalents |
| Instance memo | 24 h | organisation suggestions |
| Database | up to 90 d | `ai_result_cache` (`src/lib/ai-result-cache.ts:25`) |
| Database | 10 min | admin aggregates |
| Browser | 1 day | avatar responses (`src/app/api/avatars/[contactId]/route.ts:29`); `public/` images, plus 7 days stale-while-revalidate |

Writes invalidate pages with `revalidatePath`.

### 4. API routes (`src/app/api`)

A dash means no `maxDuration` export in the route file. Purposes are partly inferred.

#### App
| Route | maxDuration (s) | Purpose |
|---|---|---|
| chat | 300 | Chat turn, SSE |
| capture/jobs | 300 | Upload and transcribe, then queue extraction |
| capture/jobs/[id]/status | - | Job status; polled about every 1.5 s while running |
| capture/meetings/[id]/chunks | 180 | Meeting audio chunks |
| capture/meetings/[id]/segments, stream-token | - | Live transcript support |
| capture/photos/[photoId] | - | Capture photo |
| avatars/[contactId], avatars/encode | - | Contact photo (auth plus a contact read); image encoding |
| contacts/avatar-backfill | - | Fills missing photos; called on a full page load |
| imports/[id]/status | - | Import progress; polled |
| imports/files | - | Import file upload |
| email/attachments/upload | - | Compose attachments |
| export | 300 | Data export |
| feedback/[feedbackId]/stream | 60 | Feedback thread, SSE |
| feedback/screenshots | - | Screenshot upload |
| knowledge/refresh | 60 | Knowledge refresh |
| logos/[domain] | - | Company favicon, fetched from Google by the server |
| meetings/candidates | - | Meetings to suggest; polled |
| onboarding/self-lookup | 150 | Finds the new user's public profile |
| people-to-meet | 150 | People-to-meet research |
| research | 150 | Contact research |
| orgs/suggest | - | Organisation autocomplete |
| plan-upgrades/claim | - | Upgrade celebration claim |
| presence | - | Heartbeat about every 45 s; the write runs after the 204 |
| radar/status | - | Radar run progress; polled during a run |
| speech/token, speech/usage | - | Speech token and usage |
| voice | 60 | Voice transcription |
| p/v, track | - | Page-view beacon; `track` is the old alias |

#### Admin, scan, marketing
| Route | maxDuration (s) | Purpose |
|---|---|---|
| admin/feedback/stream | 60 | Feedback inbox, SSE |
| admin/{overview,linkedin-queue,upkeep}/live | - | Live panels; polled |
| admin/{presence,export,email-preview}, ops/test-error | - | Admin tools |
| scan/[token]/pages | 300 | Pages scanned from a phone |
| scan/[token]/finish | 60 | Ends a phone scan |
| interest-list/progress, waitlist-poll/results | - | Waitlist pages; polled every 60 s |
| interest-list ticket-image, unsubscribe | - | Waitlist ticket and unsubscribe |

#### Extension, public API, callbacks
| Route | maxDuration (s) | Purpose |
|---|---|---|
| extension/parse, extension/starters | 30 | AI parse; message starters |
| extension/{avatars,contacts,event-roster,events,follow-ups,interactions,log-connections,me,resolve,signals,uninstalled} | - | Browser extension |
| v1/{contacts,events,followups,interactions,me,notes,openapi.json,webhook-endpoints} | - | Public REST API |
| mcp, mcp/[token] | 60 | MCP server |
| calendar/[token] | - | ICS feed |
| gmail, outlook, granola, notion, openrouter, events/eventbrite | - | OAuth callbacks |
| webhooks/{clerk,resend,stripe} | - | Inbound webhooks |
| csp-report; radar/digest and credits/email unsubscribe | - | CSP reports; one-click unsubscribe |
| health | 10 | Health probe |
| e2e/seed-* | 10 on the two that export it | Test seeding only |

#### Scheduled and internal (guarded by `CRON_SECRET`)
| Route | maxDuration (s) |
|---|---|
| cron/tick, sync/run, email/drain, email-intel/sweep, jobs/feed/sweep, imports/process-stalled, imports/[id]/continue, capture/jobs/[id]/run | 300 |
| radar/{run,web,digest}, cloud-notes/run, credits/notices, relationships/run, closeness/recalibrate, embeddings/backfill | 300 |
| contacts/{avatar-sweep,monthly-upkeep,name-sweep}, avatars/linkedin-queue, linkedin/timeline-events/backfill, work-history/{research,sweep} | 300 |
| ops/{rollup,billing-reconcile,weekly-digest} | 120 |
| ops/{sweep,speech-usage}, connectors/outbox/drain, webhooks/outbound/drain | 60 |

### 5. Page loaders

#### Dashboard (`src/app/(clerk)/(app)/(main)/dashboard/page.tsx`)
The data bundle starts before the visibility check (:40). Everything below the header is in one Suspense boundary (:94-159).

| Stage | Where |
|---|---|
| 1. `ensureOutreachSuggestions`, awaited | `src/actions/reminders.ts:174-229`, `src/lib/reminders.ts:594` |
| 2. Constellation config | `src/lib/reminders.ts:949` |
| 3. Nine parallel reads | from :936 |
| 4. Chart contacts | :1020 |
| 5. Hydrate rows | :1065 |
| 6. Display profile | :1158 |
| 7. `withShownLastTouch` | :1225; queries only when a stored last touch is in the future (`src/lib/shown-last-touch.ts:12`) |

If stage 1 inserts rows, the load runs a second time (`src/actions/reminders.ts:226`). Other sections in the same boundary: TodayMeetings (`src/components/dashboard/today-meetings.tsx:111→130→136`), LinkedIn nudge (`src/components/dashboard/dashboard-sections.tsx:113→119→121`), agent drafts, checklist, radar briefing. After the response: suggestion refresh and calendar sync (`src/actions/reminders.ts:190`).

#### Contacts list (`contacts/page.tsx`)
| Stage | Where |
|---|---|
| 1. Visibility gate | :48 |
| 2. In parallel: page, letters, plan overview, school options | :131-136 |
| 2a. Inside the page: rows, with the count beside them | `src/lib/contacts-page-query.ts:315-400` |
| 2b. Then import marks and `withShownLastTouch`, in parallel | same function |
| 3. Search only: enrichment streams in after the lexical results | :96-129 |

#### Contact profile (`contacts/[id]/page.tsx`)
After the gate (:89) about 13 reads start together. The page awaits contact and cohort (:161), brief and goals (:180), relationship (:253), next steps (:273) and health (:274). `getContactForProfile` runs a history summary after the contact read only when the history exceeds one page (`src/actions/contacts.ts:687→692`).

### 6. Write paths

| Path | Serial stages | Where |
|---|---|---|
| Create contact | plan check → entitlements → headroom → company → insert → rank check (capped plans) → phone check → claim identities → tags → rescore → mark cohort dirty | `src/lib/contact-writes.ts:623-722` |
| ... lost identity claim | merge with the existing contact | :737-749 |
| ... after the response | embedding, LinkedIn export fill, avatar | :771-879 |
| Log interaction | update last touch (also the ownership check) → insert → action items → take back offers → mark embedding stale → memory chunks → rescore → mark cohort dirty | :1583-1735 |
| Update contact | similar chain | :1327-1571 |
| Rescore one contact | cohort and contact reads together → four parallel reads → persist | `src/lib/closeness-materialize.ts:368-500` |
| Complete reminder | about 5 serial statements | `src/lib/reminders.ts:1579-1627` |
| Snooze reminder | about 3-4 serial statements | `src/lib/reminders.ts:1365-1398` |

- Offers are skipped for captures, for notes about several people and for sent messages. Chunks and the embedding mark are skipped with `skipEmbedding`.
- The rank check runs after the insert so that concurrent creates cannot exceed the plan cap (:674-678).

### 7. Search
- `src/lib/hybrid-search.ts:787-941`: word, name and meaning arms run in parallel (:884), then rows are hydrated. Filtered queries with few results rerun unfiltered (:941).
- Contacts shows lexical results first for queries of 3 or more characters, then streams the full ranking. The input debounce is 150 ms.
- The meaning arm needs pgvector, which PGlite lacks locally.

### 8. Chat and AI

#### Chat turn (`src/app/api/chat/route.ts`)
| Stage | Where |
|---|---|
| 1. Auth → surface visibility → rate bucket | :74-86 |
| 2. SSE stream opens | :205 |
| 3. AI access | :227 |
| 4. `prepareChatContext` | :240 |
| 4a. Goals and schools | `src/lib/chat-context.ts:451` |
| 4b. Parallel: question embedding (1.5 s soft timeout), understanding call (2.5 s timeout), decider | :464-485 |
| 4c. Embedding of the rewritten question, up to 600 ms | :515, :598 |
| 4d. Hybrid search | :513 |
| 4e. Rerank for open questions with more than 12 candidates; 4 s budget for the whole step, decision model first when available | :542-551, `src/lib/chat-retrieval.ts:335` |
| 4f. Beside 4a-4e: thread, prior turns, rosters, attention, calendar, network size | :906-1055 |
| 4g. Focus contact, then nine parallel reads | :1079, :1156 |
| 5. Supersede an unanswered question → insert message → touch thread; the title call runs in parallel | `route.ts:256-288` |
| 6. Tools, model grant, first streamed round | `src/lib/chat-agent-loop.ts:404` |

- Rounds and tool calls: quick 4 and 8, deep 8 and 16 (`src/lib/chat-agent-loop.ts:72-100`).
- Managed calls run `ensureAllowance` then `placeHold` before each grant (`src/lib/ai-access.ts:829-834`). Credits settle after the call (`src/lib/credits/ledger.ts`).
- Anthropic requests set cache breakpoints (`src/lib/ai-tools.ts:142-160`, `src/lib/ai.ts:726,752`). Gemini and OpenAI use provider caching.
- Fast-tier models are in `src/lib/ai-models.ts:19-26`; the managed provider order is in `src/lib/managed-ai-policy.ts:123`.

#### Capture
| Stage | Where |
|---|---|
| 1. Transcription, inside the request | `src/app/api/capture/jobs/route.ts:209` |
| 2. Extraction, in `after()` | :269 |
| 3. Self, goals, time zone (serial) | `src/lib/capture-parse.ts:207-222` |
| 4. People, dates and existing contacts in parallel | :299 |
| 5. Serial: engines → merge targets → tags → checks → web lookup → mentions | :561-618 |
| 6. Save, then briefs one contact at a time | `src/lib/capture-job-runner.ts:525`, :383 |

### 9. Imports
All import types run on the server. The generic engine is `runImportJob` (`src/lib/import-engine.ts:572`). `runImportJobById` picks the processor (`src/lib/import-job-dispatch.ts:79`).

| Processor | Import types |
|---|---|
| Generic engine | LinkedIn connections, messages and export; Google and Outlook contacts; contacts file; WhatsApp; iMessage; calendar ICS and CSV |
| Own processors | Gmail scan, Outlook scan, Drive |

| Stage | Fact |
|---|---|
| Start | A Server Action stores the rows and starts the job in `after()` (`src/actions/imports.ts:432,1037,1318`) |
| Lease | One UPDATE claims the job; a duplicate run exits (:542) |
| Setup | Loads the user's contacts, duplicate index, identities, companies and decision engines |
| Loop | Re-reads the job, then claims 250 rows per chunk in one UPDATE (`CHUNK_SIZE` :62) |
| Row failures | More than 10% of a chunk fails the import instead of the rows (:91) |
| Continuation | After 4.5 min the job releases its lease and continues in a new invocation (:67) |
| Recovery | `imports/process-stalled` resumes stalled jobs hourly |
| Progress | The browser polls every 1.5 s (`src/lib/import-job-runner.ts:40`) |

### 10. Background jobs and schedulers

One QStash schedule calls `POST /api/cron/tick` every 30 minutes, which starts whatever is due (`src/lib/schedules.ts`, `scripts/qstash-schedules.ts`). Times are UTC.

| When | Jobs |
|---|---|
| Every 30 min | ops sweep, sync run, email drain |
| Hourly at :30 | stalled imports, radar run, jobs feed, connector outbox, email intel |
| Every 2 h at :30 | credit notices |
| Hourly at :00 | work history, name sweep, radar web, outbound webhooks, cloud notes |
| Hourly on Sunday and Monday | radar digest |
| Daily | ops rollup 00:30, speech usage 05:30, billing reconcile 06:30 |
| Weekly | digest, Monday 14:00 |
| Monthly | contacts upkeep, day 1 at 03:30 |

- `imports/process-stalled` also prunes old rows and resumes captures, embeddings, recalibration and avatar work (see its imports).
- `.github/workflows/ops.yml` runs a health probe and ops sweep every 3 hours.
- App pulse is a Server Action that runs every 5 minutes (`src/actions/app-pulse.ts:13`, `src/lib/app-pulse-store.ts:22`). It pauses when the tab is hidden, idle or offline. Its calendar refresh runs in `after()`.
- `after()` work runs once the response is sent. In the layout (:177-185) and `src/actions/reminders.ts:190-197` the callback does not return its promise.
- The browser has no local database sync. It keeps a small offline mutation queue with a 3-day TTL (`src/lib/offline-queue*.ts`, `src/lib/offline-actions.ts:58`).
- The service worker (`public/orbit-sw.js`) handles push and notification clicks and has no fetch handler.

### 11. External services

| Service | Used for |
|---|---|
| Clerk | Sign-in, user profile, webhooks |
| Neon Postgres (pgvector, pg_trgm) | Production database |
| Vercel | Hosting; Blob storage for photos and files |
| QStash | Scheduler |
| Anthropic, OpenAI, Gemini, OpenRouter | Models, managed or with the user's own key |
| Deepgram | Speech to text (`src/lib/ai.ts:1131`) |
| Stripe | Billing |
| Resend | Email |
| Twilio | SMS outreach |
| Google, Microsoft, Granola, Notion, Eventbrite | User connections |
| Apollo | Contact enrichment |
| Gravatar, LinkedIn photos, Google favicons | Images |
| Sentry | Error reporting |

### 12. Not verified
- Production environment values, including `CLERK_JWT_KEY` and the Vercel and Neon regions.
- Exact RTT counts on write paths; they vary with input.
- Which modules each route loads.
- Every caller of the extension and public API routes.

# Reminders PR 1: the morning push, for the owner first

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a morning when something important is due, an operator account gets one push with Orbit closed, and tapping it opens those same items at the top of Today.

**Architecture:** A pure rules module decides what a morning message may mention and says. A loader feeds it from the shared due list (`due-counts.ts`), a sender claims the day and pushes through the existing `sendPushToUser`, and a new hourly job drives it. Settings gets a per-device push switch; the dashboard learns which items the message was about from the mentions table, never from the address.

**Tech Stack:** Next.js (this repo's version: read `node_modules/next/dist/docs/` first), Drizzle, Postgres on Neon, PGlite in tests, web-push, `node:test`, the `scripts/smoke-*.ts` suite.

**Spec:** `docs/superpowers/specs/2026-12-28-reminders-that-reach-you-design.md` (approved 2026-12-28). This plan covers its "Order of work" step 1. Steps 2 (closing), 3 (email, offers, iPhone) and 4 (Radar joins, open to all) each get their own plan, written when the one before has merged.

## Global Constraints

- Window: the first run at or after 8:00 and before 11:00 in `user_settings.radar_digest_tz`. No saved zone, nothing is sent.
- Mention only items at `IMPORTANT_TIER` or above, due today or earlier, at most 14 days late, never mentioned for this due day or mentioned once at least three days ago. Top three, one per person.
- Push text never contains a name or a reminder's title. Neither does the address it opens.
- One message per local day, claimed in one statement before sending. A crash loses a message; it never repeats one.
- Operator accounts only (`ADMIN_USER_IDS`). Every operator check goes through `audience.ts`, so step 4 lifts it in one file.
- New route: `maxDuration = 300`, on the :00 tick mark. No new browser polling.
- `Db` is a union of two drivers: use bare `.returning()`, and `rowsOf()` around `db.execute()`.
- No backticks or semicolons in SQL comments in `src/db/index.ts`, and no `--` comments in the `DDL` template.
- Curly apostrophes (’) in anything a person reads. No raw `err.message` in toasts: `friendlyError`.
- Every new `scripts/smoke-*.ts` is added to `MANIFEST` in `scripts/run-smoke.ts`, and starts with `import "./smoke/_env"`.
- No push, pull request, merge or production setting without the owner's yes.

## Review Focus

1. **Flying west after the message went out**, so the local date goes back a day: no second message for a day already covered. (Task 5)
2. **Yesterday's message still unread on the phone:** today's must buzz again, not silently replace it. (Task 6)
3. **The server dropped a device after failed sends while the browser still says "On":** opening Settings puts it back, so the switch never lies. (Task 6)
4. **An item ticked off between the message and the tap:** Today opens with the remaining ones first and no ghost row. (Task 7)
5. **More important items than fit:** the ones left out come up the next morning, and none is recorded as mentioned before it was. (Task 4)

## Files

| File | Responsibility |
| --- | --- |
| `src/lib/morning-message/rules.ts` (new) | Pure: window, what may be mentioned, the push text |
| `src/lib/morning-message/audience.ts` (new) | Who gets it. Operators only, for now |
| `src/lib/morning-message/load.ts` (new) | Candidates and mentions from the database |
| `src/lib/morning-message/send.ts` (new) | Claim, push, record |
| `src/app/api/reminders/morning/route.ts` (new) | The job |
| `src/actions/push.ts` (new) | Save or remove a device, test push, the account switch |
| `src/components/notifications/use-push-device.ts` (new) | One device's push state, shared with Radar's switch |
| `src/components/settings/device-notifications-row.tsx`, `morning-message-setting.tsx` (new) | The two Settings rows |
| `src/lib/due-counts.ts` | The tier rule, whole-day reading, "these first" |
| `src/lib/dashboard-today.ts`, `dashboard-day.ts`, dashboard page | Mentioned items lead the list |

## Before Task 1

The Today list exists only in #898 (`claude/ui-revision-dashboard`), which also edits `due-counts.ts`. On 2026-12-28 it was open and merged cleanly with main.

- [ ] If #898 has merged, merge `origin/main` into `claude/reminder-delivery`. If not, merge `origin/main` and then `origin/claude/ui-revision-dashboard`; the pull request then targets that branch.
- [ ] Install in this worktree: `npm ci --engine-strict=false`. Never link the main checkout's `node_modules`.
- [ ] Baseline, all expected to pass: `npx tsc --noEmit`, `npx tsx scripts/smoke-due-counts.ts`, `npx tsx scripts/smoke-radar-reach.ts`, `npx tsx scripts/smoke-schedules.ts`.

---

### Task 1: What you set yourself always counts as important

**Files:**
- Modify: `src/lib/due-counts.ts` (`followUpTierSql`), `src/lib/reminder-writes.ts` (`ReminderWriteTracking`, `scheduleContactFollowUpForUser`), `src/lib/radar/autopilot.ts` (its one call)
- Test: `scripts/smoke-due-counts.ts`, `scripts/smoke-radar-run.ts`

**Interfaces:**
- Produces: `followUpTierSql` (same name and use); `ReminderWriteTracking` gains `createdBy?: "user" | "system"` (default `"user"`).

- [ ] **Step 1: Write the failing tests.** In `smoke-due-counts.ts`, give the seeded "Follow up with Grace Due" twin `createdBy: "system"`, so the existing expectations keep their meaning. Then add, after the first `getDueCounts` checks:

```ts
const setTwin = (set: Partial<typeof reminders.$inferInsert>) =>
  db.update(reminders).set(set).where(and(eq(reminders.userId, USER), eq(reminders.title, `Follow up with ${people[1].name}`)));
await setTwin({ createdBy: "user" });
t.check("a follow-up you booked yourself is important, however distant the person", (await getDueCounts(USER, TZ, now)).important === 7);
await setTwin({ dueDate: at(5) });
t.check("your reminder for another day does not lift today's follow-up", (await getDueCounts(USER, TZ, now)).important === 6);
await setTwin({ dueDate: people[1].due, priority: "low" });
t.check("nor does one marked low", (await getDueCounts(USER, TZ, now)).important === 6);
await setTwin({ createdBy: "system", priority: "normal" });
```

In `smoke-radar-run.ts`, after the check that autopilot applied: the reminder it made has `createdBy === "system"`.

- [ ] **Step 2: Run both; the first and the autopilot check fail.** `npx tsx scripts/smoke-due-counts.ts`, `npx tsx scripts/smoke-radar-run.ts`
- [ ] **Step 3: Implement.** A follow-up is tier 1 when a pending reminder of the person's own (`ownReminderAuthorsSql`), not `low`, stands for the same contact at the same instant. Compare with `date_trunc('milliseconds', …)` on both sides, as `dueReminderWhereSql` does. Scope the subquery by `user_id`. Update the tier comment above it. Autopilot passes `createdBy: "system"`; a reminder it only reschedules keeps its author.
- [ ] **Step 4: Run both again; all pass.** Also `npx tsx scripts/smoke-follow-up-actions.ts`.
- [ ] **Step 5: Commit** `fix(reminders): a follow-up you booked yourself counts as important`

### Task 2: Where mentions and the day are kept

**Files:**
- Modify: `src/db/schema.ts`, `src/db/index.ts`, `src/lib/user-data.ts`, `scripts/setup-db.ts` (`EXPECTED_TABLES`), `scripts/smoke-purge.ts`, `scripts/schema-ddl.lock.json`, the `chat-context-*` goldens

**Interfaces:**
- Produces: table `reminderMentions` / `reminder_mentions`: `userId text`, `itemId uuid`, `dueDay text` (YYYY-MM-DD), `times integer default 1`, `lastDay text`, primary key on the first three. `userSettings.morningMessageEnabled` (`integer not null default 1`) and `userSettings.morningMessageLastDay` (`text`).

`itemId` is a reminder's id, or a contact's for a follow-up with no reminder. It has no foreign key and is not named `contact_id`: after a contact merge the worst case is one extra mention, which is not worth moving rows for.

- [ ] **Step 1: Write the failing test.** `smoke-purge.ts` seeds one `reminderMentions` row beside its `pushSubscriptions` row. Its existing "nothing is left" sweep is the assertion.
- [ ] **Step 2: Run it; it fails to compile.** `npx tsx scripts/smoke-purge.ts`
- [ ] **Step 3: Implement.** Table in the `DDL` template; both columns in the template, `ensureColumn` and `alters`, as `radar_moment_last_day` is. Take the next free `SCHEMA_VERSION`: 266 when this was written, because main is at 263 and open branches already claim 264 and 265. Scan every remote branch again for `^export const SCHEMA_VERSION`, anchored: the comments quote old numbers. In `user-data.ts`, mentions join the `reminders` category (export, count, delete), and both settings columns join the preserved list beside `radarDigestEnabled`.
- [ ] **Step 4: Refresh the locks.** `npx tsx scripts/smoke-schema-ddl.ts --update`; `UPDATE_GOLDEN=1 node --import tsx --test src/lib/chat-context.golden.test.ts`. The golden diff is only the two new keys.
- [ ] **Step 5: Run, all pass:** `smoke-purge`, `smoke-schema-ddl`, `smoke-schema-upgrade`, `smoke-schema-bootstrap`, `smoke-merge-coverage`.
- [ ] **Step 6: Commit** `feat(reminders): keep what a morning message has mentioned`

### Task 3: The rules, with no database

**Files:**
- Create: `src/lib/morning-message/rules.ts`, `src/lib/morning-message/rules.test.ts`

**Interfaces:**
- Consumes: `localClock` (`src/lib/radar/digest.ts`), `IMPORTANT_TIER`, `PushPayload` (`src/lib/push.ts`).
- Produces:

```ts
export const MORNING_WINDOW = { fromHour: 8, toHour: 11 } as const;
export const MORNING_LIMIT = 3;
export const MAX_DAYS_LATE = 14;
export const MENTION_AGAIN_AFTER_DAYS = 3;
export const MAX_MENTIONS = 2;
export const MORNING_URL = "/dashboard?from=morning";
export type MorningItem = {
  itemId: string; contactId: string | null; tier: number; at: Date;
  dueDay: string;          // YYYY-MM-DD, the person's own calendar
  promisedDay: string | null; // set only for something they said they would do
};
export type Mention = { itemId: string; dueDay: string; times: number; lastDay: string };
export function inMorningWindow(now: Date, tz: string): boolean;
export function pickMorningItems(items: readonly MorningItem[], mentions: readonly Mention[], today: string): MorningItem[];
export function morningPushText(items: readonly MorningItem[], today: string): PushPayload;
```

- [ ] **Step 1: Write the failing tests** (`today` is Monday 2026-12-28; `item(over)` builds a tier 1 item due today):

| Test | Assertion |
| --- | --- |
| window, New York | 12:59Z no; 13:00Z yes; 15:59Z yes; 16:00Z no |
| window, Kolkata (+5:30) | 02:00Z no; 03:00Z yes; 05:30Z no |
| window, New York on 2027-03-14, clocks forward | 12:00Z yes (8:00); 11:59Z no |
| importance | tier 0 and 1 kept, tier 2 dropped |
| lateness | due 2026-12-14 kept; 2026-12-13 dropped; 2026-12-29 dropped |
| mentions | once on 12-25 kept; once on 12-26 dropped; twice dropped; once for another `dueDay` kept |
| order and cap | five items give three, by tier, then `at`, then `itemId` |
| one per person | two items with one `contactId` give the better one; two with `null` both stay |
| title | `1 thing for today`; `3 things for today` |
| promise wording, several items | promised 12-28 `One is a promise you made today.`; 12-27 `…yesterday.`; 12-24 `…on Thursday.`; 12-21 `…last week.`; 12-14 `…on December 14.` |
| promise wording, one item | `It’s a promise you made last week.` |
| late wording | due 12-27 `One has been waiting since yesterday.`; 12-24 `…since Thursday.`; 12-18 `…since December 18.`; one item `It’s been waiting since Thursday.` |
| neither | `Tap to see it.`; `Tap to see them.` |
| which comes first | a promise wins over lateness; the longest late one is named |
| payload | `url === "/dashboard?from=morning"`, `kind === "morning"` |

- [ ] **Step 2: Run; it fails.** `node --import tsx --test src/lib/morning-message/rules.test.ts`
- [ ] **Step 3: Implement.** Days ago 0 "today", 1 "yesterday", 2 to 6 "on Thursday", 7 to 13 "last week", 14 or more "on December 14". Lateness uses the weekday up to 6 days, then the date. Compare days as YYYY-MM-DD, never as instants. Items carry no title or name, so the text cannot leak one.
- [ ] **Step 4: Run; all pass.**
- [ ] **Step 5: Commit** `feat(reminders): the rules of the morning message`

### Task 4: Loading what may be mentioned

**Files:**
- Create: `src/lib/morning-message/load.ts`, `scripts/smoke-morning-message.ts` (`"pglite"` in `MANIFEST`)
- Modify: `src/lib/due-counts.ts` (export the kept-meeting condition that `loadTodayDue` has inline), `src/lib/reminder-due-bucket.ts` (`endOfLocalDay`)
- Test also: `scripts/smoke-reminder-due-bucket.ts`

**Interfaces:**
- Consumes: Task 3's types; `dueReminderWhereSql`, `dueFollowUpWhereSql`, `reminderTierSql`, `followUpTierSql`; `dueDayOf`, `wallTimeToUtc`, `ymdInZone`.
- Produces: `keptMeetingSql(now: Date): SQL` in `due-counts.ts`; `endOfLocalDay(now: Date, tz: string): Date` in `src/lib/reminder-due-bucket.ts`; in `load.ts`:

```ts
export async function loadMorningItems(userId: string, tz: string, now: Date): Promise<MorningItem[]>; // already picked, in order
export async function recordMentions(userId: string, items: readonly MorningItem[], today: string): Promise<void>;
/** Ids to put first on Today: today's mentioned items and the people they are about. */
export async function loadMentionedToday(userId: string, today: string): Promise<string[]>;
```

- [ ] **Step 1: Write the failing smoke test.** Now is 13:00Z on a fixed weekday, zone America/New_York. Checks:
  - a hand-written reminder due today is in; a `system` one at normal priority is out; a suggestion (`suggested_reminders`) is out;
  - a follow-up booked for 3pm today is in at 8:00, and its `itemId` is its reminder's id; at 4pm the `itemId` and `dueDay` are the same;
  - a date-only follow-up with an inner-circle contact is in, with `itemId` the contact's id; after a sent email (`direction: "out"`) two days before it was due it is out; after a plain note, or an email they wrote, it stays in;
  - a reminder from notes, high priority, `category: "action_item"`, takes `promisedDay` from its source interaction's date; the same with `waiting_on` has `null`;
  - a kept meeting (`action_kind: "meet"`, 3pm) is out;
  - five important items: three load; after `recordMentions`, the next morning loads the other two and not the first three; three days later the first three load again; after a second `recordMentions` they never do;
  - moving a mentioned reminder to a new day makes it load on that day;
  - `loadMentionedToday` returns the item ids and their contact ids; another account's mentions never appear.

  In `smoke-reminder-due-bucket.ts`, `endOfLocalDay` for New York is one millisecond before local midnight on an ordinary day, on 2027-03-14 (a 23-hour day) and on 2026-11-01 (a 25-hour day).
- [ ] **Step 2: Run; it fails.** `npx tsx scripts/smoke-morning-message.ts`
- [ ] **Step 3: Implement.** Pass `endOfLocalDay` as `now` to the two due conditions: that gives the whole-day rule and keeps their reminder and follow-up pairing consistent. For a follow-up, take the pending reminder at the same contact and instant as the item when there is one. `dueDay` always comes from `dueDayOf(at, tz)`. "In touch" is an `ENCOUNTER_TYPES` row or `direction = 'out'`, with `countsAsTouch()` and `hasHappened()`, dated from three days before the due date. `promisedDay` needs `note_batch_id`, a category other than `waiting_on` and an action other than `meet`; it is null when the date is after today. `recordMentions` upserts `times + 1` and deletes that account's rows with `last_day` over 30 days old.
- [ ] **Step 4: Run; all pass.** Also `smoke-due-counts` and `smoke-today-meetings`.
- [ ] **Step 5: Commit** `feat(reminders): find what this morning's message is about`

### Task 5: Sending it, once a day

**Files:**
- Create: `src/lib/morning-message/audience.ts`, `src/lib/morning-message/send.ts`, `src/app/api/reminders/morning/route.ts`
- Modify: `src/lib/schedules.ts`, `src/lib/public-routes.ts`, `src/lib/cron-runs.ts` (`"reminders.morning"`), `docs/RUNBOOK.md`
- Test: `scripts/smoke-morning-message.ts`, `smoke-schedules.ts`, `smoke-cron-gates.ts`, `smoke-origin-checks.ts`, `smoke-public-routes.ts`

**Interfaces:**
- Consumes: Tasks 3 and 4; `sendPushToUser(userId, payload, transport?)`; `localClock`; `getHiddenSurfaceKeys`.
- Produces:

```ts
// audience.ts
export function morningAudience(): readonly string[] | "everyone"; // adminUserIds(); "everyone" only on localhost
export function mayUseMorningMessage(userId: string): boolean;      // isAdminUser(userId)
// send.ts
export type MorningStats = { people: number; sent: number; quiet: number; failed: number; budgetExhausted: boolean };
export async function hasMorningWork(now: Date): Promise<boolean>;
export async function sendMorningMessages(now?: Date, opts?: {
  push?: PushTransport; audience?: readonly string[] | "everyone"; budgetMs?: number;
}): Promise<MorningStats>;
```

- [ ] **Step 1: Write the failing tests.** In `smoke-morning-message.ts`, with an injected transport:
  - 7:59 sends nothing; 8:00 sends one push per device; 9:00 sends nothing more; the next morning may send again;
  - two overlapping `sendMorningMessages` calls push once;
  - nothing important due: no push, and the day still counts as decided, so a reminder written at 8:30 does not buzz at 9:00;
  - no push for: the switch off, suspended, last active 31 days ago, no saved zone, no device, not in the audience;
  - every device fails (500): the day is given back, nothing is recorded as mentioned, and 9:00 tries again;
  - one device works and one fails: delivered, recorded, not retried;
  - last sent day is 12-28 and the zone moves so the local day is 12-27: no push;
  - across every push sent in the file, no title or body contains any seeded name or reminder title.

  In `smoke-schedules.ts`: 21 jobs; the hourly split is 6 at :00 and 5 at :30; `"morning-message": 168` a week; the route joins the list that must check `hasMorningWork` before `startCronRun`; the ten-jobs-a-tick limit stays at ten. In `smoke-cron-gates.ts` (`DYNAMIC`), `smoke-origin-checks.ts` (`"cron secret"`) and `smoke-public-routes.ts`, add `reminders/morning`.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement.** A candidate has at least one device, so someone who turns push on at 9:20 still gets that morning's message at 10:00. Order for each person: window, claim, load, push, then record. The claim sets `morning_message_last_day` only where it is null or earlier than today (string compare), and returns the previous value so a full failure can restore it. "Full failure" is `sent === 0 && failed > 0`. Read people in batches of 200 by `user_id`, stop at the budget (default 240 s), and `reportError` a person's failure without ending the run. The route copies `credits/notices/route.ts`: 401 first, stand down when `page.reminders` is hidden, `hasMorningWork` before the ledger row. `hasMorningWork` returns false without a query when push is not configured or the audience is empty.
- [ ] **Step 4: Schedule it.** `{ id: "morning-message", cron: "0 * * * *", method: "POST", path: "/api/reminders/morning" }`. That would make 11 jobs on Mondays at 14:00 UTC, so move `weekly-digest` to `30 13 * * 1`. Update both rows in the runbook's table.
- [ ] **Step 5: Run all five; they pass.** On Windows `smoke-cron-gates` and `smoke-origin-checks` fail on backslash paths with or without this change: compare their messages with `origin/main`, and rely on CI.
- [ ] **Step 6: Commit** `feat(reminders): send the morning push, for operators`

### Task 6: Turning it on, on this device

**Files:**
- Create: `src/actions/push.ts`, `src/components/notifications/use-push-device.ts`, `src/lib/push-device.ts`, `src/lib/push-device.test.ts`, `src/lib/orbit-sw.test.ts`, `src/components/settings/device-notifications-row.tsx`, `src/components/settings/morning-message-setting.tsx`
- Modify: `public/orbit-sw.js`, `src/lib/product-event-schemas.ts` (`"morning"` in `NOTIFICATION_KINDS`), `src/components/radar/radar-settings-sheet.tsx` (use the hook, look unchanged), `src/components/settings/notification-settings.tsx`, `src/app/(clerk)/(app)/settings/page.tsx`, `src/actions/settings.ts` (return `morningMessageEnabled`)
- Test also: `scripts/smoke-action-input-events-settings-radar.ts`

**Interfaces:**
- Consumes: `mayUseMorningMessage`; `pushSubscriptionSchema`; `savePushSubscription`, `removePushSubscription`, `sendPushToUser`.
- Produces:

```ts
// src/actions/push.ts; each refuses an account mayUseMorningMessage refuses
type PushActionResult = { ok: true; message?: string } | { ok: false; message: string };
export async function savePushDevice(raw: unknown): Promise<PushActionResult>;
export async function removePushDevice(endpoint: string): Promise<PushActionResult>;
export async function sendTestPush(): Promise<PushActionResult>;       // 5 an hour, consumeBucket("push-test", …)
export async function setMorningMessage(on: boolean): Promise<PushActionResult>;
// src/lib/push-device.ts, no React and no globals
export type PushDeviceState = "loading" | "unset" | "unsupported" | "denied" | "off" | "on";
export async function readPushDevice(env: {
  key: string; supported: boolean; permission: NotificationPermission;
  subscription: () => Promise<PushSubscriptionJSON | null>;
  save: (sub: PushSubscriptionJSON) => Promise<{ ok: boolean }>;
}): Promise<PushDeviceState>;
// use-push-device.ts
export function usePushDevice(io: {
  save: (sub: PushSubscriptionJSON) => Promise<{ ok: boolean }>;
  remove: (endpoint: string) => Promise<{ ok: boolean }>;
}): { state: PushDeviceState; busy: boolean; turnOn(): Promise<void>; turnOff(): Promise<void> };
```

- [ ] **Step 1: Write the failing tests.**
  - `push-device.test.ts`: no key gives `unset`; unsupported, `denied` and no subscription give their states; a subscription gives `on` **and is saved again**; a refused or thrown save gives `off`.
  - `orbit-sw.test.ts` runs the worker in `node:vm` with a stub `self`: a `morning` push shows its title, body and `data.url`, with `tag` set and `renotify: true`; `kind` survives for `morning`, `radar_moment` and `test`, and any other is dropped; a missing or off-site url falls back to `/dashboard`.
  - The action smoke: malformed subscriptions and non-boolean switches are refused and write nothing; an account outside the audience is refused by all four.
- [ ] **Step 2: Run; they fail.**
- [ ] **Step 3: Implement the actions, the hook and the worker.** The hook takes over the body of `PushRow`. Radar's row stays, with its wording and its own two actions, until the new switch is open to everyone: replacing it now would leave everyone but operators with no way to turn push on. Both rows read the same device, so they always agree. The test push is titled `Orbit can reach you here` with the body `Morning messages will show up like this.`, `kind: "test"`, and opens `/settings`.
- [ ] **Step 4: Implement the rows,** shown instead of "Desktop notifications" only when `mayUseMorningMessage(userId)` and the public key is set. Title `Notifications on this device`:

| State | Status line | Buttons |
| --- | --- | --- |
| off, alerts in Orbit off | `Off · Orbit can’t reach you on this device` | Turn on |
| off, alerts in Orbit on | `Only while Orbit is open` | Turn on when Orbit is closed too · Turn off |
| on | `On · reaches you even when Orbit is closed` | Send test · Turn off |
| denied | `Blocked · allow notifications in this browser’s site settings` | none |
| unsupported | today's hint from `PUSH_HINTS` | none |

  Turning on also calls `setDesktopNotificationsPreferred(true)`. Turning off from "on" removes this device only: the account preference covers other devices. The second row, `Morning message`, follows `RadarDigestSetting`: `One message around 8am, only when something important is due · On`.
- [ ] **Step 5: Run; all pass.** Also `npx tsx scripts/smoke-toast-copy.ts` (fails on Windows paths either way; compare) and `npx tsc --noEmit`.
- [ ] **Step 6: Commit** `feat(settings): turn on notifications for this device`

### Task 7: The tap opens what the message was about

**Files:**
- Modify: `src/lib/due-counts.ts` (`loadTodayDue`), `src/lib/dashboard-today.ts` (`rankToday`), `src/lib/dashboard-day.ts`, `src/lib/reminders.ts` (`getDashboardData`), `src/actions/reminders.ts` (`fetchDashboard`), `src/app/(clerk)/(app)/(main)/dashboard/page.tsx`
- Test: `src/lib/dashboard-today.test.ts`, `scripts/smoke-morning-message.ts`

**Interfaces:**
- Consumes: `loadMentionedToday`, `endOfLocalDay`.
- Produces: `loadTodayDue(userId, tz, now?, opts?: { first?: readonly string[] })`, whose result gains `first: string[]`; `rankToday({ meetings, due, dueTotal, first?: ReadonlySet<string> })`; `fetchDashboard(opts?: { fromMorning?: boolean })`.

- [ ] **Step 1: Write the failing tests.**
  - `rankToday`: with `first` naming `d3`, the order is `d3`, the meetings, then the rest; when `d3`'s person is in a meeting today, that meeting's row leads and still carries it; without `first`, every existing test is unchanged.
  - Smoke: seven important items, three mentioned today: `loadTodayDue` with those ids returns them first; a date-only follow-up due at 3pm is listed at 8:05; after one is ticked off, the other two lead and it is gone; with no `first`, the result matches what it is today.
- [ ] **Step 2: Run; they fail.** `node --import tsx --test src/lib/dashboard-today.test.ts`, `npx tsx scripts/smoke-morning-message.ts`
- [ ] **Step 3: Implement.** `first` matches an item's id or its contact's. It sorts ahead of tier, both when picking a person's one row and in the final order, and it switches the due reading to `endOfLocalDay`. The page reads `searchParams.from === "morning"`; the action accepts only `=== true`, because the client can call it. `loadMentionedToday` runs only then, so the dashboard's limit of 17 statements holds.
- [ ] **Step 4: Run; all pass.** Also `smoke-page-budgets`, `smoke-today-meetings`, `dashboard-day.test.ts`.
- [ ] **Step 5: Commit** `feat(dashboard): open the morning message's items first`

### Task 8: Check the whole branch

- [ ] **Step 1: Run in parallel:** `npx tsc --noEmit`; `npm run lint`; `npm run test:unit`. Then the smoke suite, `npx tsx scripts/run-smoke.ts --ci --shard 1/4` through `4/4`, two shards at a time: it flakes when this machine is loaded. Any failure is compared with `origin/main` before it is called an old one.
- [ ] **Step 2: Look at it.** Demo mode, blank `DATABASE_URL`, a temporary `ORBIT_PGLITE_DIR`, throwaway VAPID keys (`npx web-push generate-vapid-keys`) passed on the command line and never written to a file. In Chrome: turn the device on, send a test, POST the job with a seeded reminder, tap the push. At 375 px and desktop: both Settings rows, and Today led by the mentioned items.
- [ ] **Step 3: Ask the owner** before pushing or opening the pull request. Its description lists what they must set in production: the three VAPID keys and a working half-hourly tick. Without both, nothing arrives.
- [ ] **Step 4: After it is live,** the owner turns on their phone or laptop and sends a test. The one-week check in the spec starts the next morning.

## Left for the later plans

- Closing reminders, "Closed for you" and Undo (step 2). Until then a message can mention something already done, except a date-only follow-up, which Task 4 covers.
- The email version, the one-time offers, the iPhone steps and "By email when push is off" (step 3). Until then an iPhone cannot get the push.
- Radar's items in the message, the afternoon push, the bell's order, the privacy page, an operator alert when the morning job fails, and Radar's switch becoming a line that points to Settings (step 4).

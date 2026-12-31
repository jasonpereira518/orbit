# Orbit's emails, step 1: the engine and the look. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Orbit's own emails go out through one engine that applies the rules, keeps one record and stops bad addresses, in the approved look; the credit emails and Radar's two emails move onto it, and the owner can see and stop each one.

**Architecture:** A new folder, `src/lib/orbit-mail/`, holds the list of emails, the record, the blocked addresses, the template and one door (`createMailer().send(job)`). The door runs the seven rules in order, claims the occasion in one statement, builds the email, and sends it. The three existing senders keep deciding who is due and when; they hand each person to the door instead of calling Resend.

**Tech Stack:** Next.js (App Router, the version in this repo), TypeScript, drizzle on Neon and PGlite, Resend 6, `node:test` through `tsx`, the repo's `scripts/smoke-*.ts`, `sharp` for the pictures.

**Spec:** `docs/superpowers/specs/2026-12-31-orbit-emails-design.md`. This plan covers only step 1 of its section 9. Steps 2 to 7 get their own plans.

**Two changes to the design's order, for Jason to approve with this plan:**

1. The privacy page changes here, not in step 2 (Task 13). The page lists every cookie Orbit sets and everything that remains after an account is deleted, and this step adds one of each. The words cover all the approved emails, so the terms date still moves once.
2. The single half-hourly job that replaces `credit-notices` and `radar-digest` comes in step 4, when there are windows to serve. Until then both schedules stay.

## Global Constraints

- Read the guide in `node_modules/next/dist/docs/` before writing a route handler, a page or `next.config.ts`.
- Header: night `#050a1c`, headline `#e8f3f1` in Fraunces falling back to Georgia, 31px on a phone, 38px on a computer, 26px in the short header. Logo 26px, `/orbit-logo.png`, unchanged.
- Light: paper `#fbfbf9`, text `#1a1c1a`, quieter `#5f6760`, lines `#e4e7e1`, button `#0f3d3e` with white text.
- Dark: paper `#1b1d20`, text `#e7ecf1`, quieter `#a4adb5`, lines `#3b3f45`, button `#7cc3e2` with `#0b1a20` text. The header does not change.
- System sans, 16px text, nothing under 13px. One button per email, 10px corners, full width on a phone. 600px wide on a computer.
- Tables and inline styles. The headline is real text on a solid color. HTML under 100 KB. The sunrise under 150 KB, at twice display size. A changed picture gets a new file name.
- The preview line repeats the headline. No reason and no name in a subject or preview line in this step (today's subjects only count, and stay as they are).
- Sending never calls AI.
- The record never holds a subject, text, address or contact's name. Neither do the engine's logs.
- Today's timing stays: the `credit-notices` and `radar-digest` schedules, same-day emails from the Radar run, and UTC for Radar accounts with no saved zone.
- Links in emails already sent keep working. Nobody is switched back on.
- A new route sets no `maxDuration` (the deployment is at its 12-function cap).
- `SCHEMA_VERSION` 268: main has 265, open branches hold 266 and 267. Check again before the pull request. No `--` comments, `;` or backticks inside the table SQL.
- Every new smoke imports `./smoke/_env` first and is registered in `scripts/run-smoke.ts`.
- Nothing here goes live before Jason approves the words in Task 13.
- Commits go on `claude/email-engine`. No push and no pull request until Jason asks.

## Review Focus

1. A mail app fills the preview with whatever text follows the preview line, so a reason about someone would show on a lock screen. The preview line is padded so nothing else fits (Task 8).
2. The week this ships, someone already emailed by the old code must not get the same email again, and rolling back must not resend either. The old marks are still read and still written (Tasks 9 and 10).
3. Resend accepts an email but the answer never arrives. The retry must not send a second copy (Task 6).
4. A company's mail scanner opens every link in an email before the person does. That must not count as coming back, and must not turn anything off (Task 5).
5. A very long name with no spaces must not push the email wider than a 320px screen (Task 8).

## Before starting

This worktree has no `node_modules`: run `npm ci --ignore-scripts --engine-strict=false` from its root (never link the main checkout's copy). There is no `.env`, so everything uses a local database. Point `TEMP` and `TMP` at a folder of your own before running tests, and clear it afterwards: each test database leaves about 50 MB.

One unit test: `node --import tsx --test <file>`. One smoke: `npx tsx scripts/<name>.ts`.

## Files

| File | Job |
|---|---|
| `src/db/schema.ts`, `src/db/index.ts`, `scripts/setup-db.ts`, `scripts/schema-ddl.lock.json` | Two tables, two columns |
| `src/lib/own-use.ts` (new) | Marks when a person themselves last used Orbit |
| `src/lib/orbit-mail/catalogue.ts` (new) | Every email: name, group, when, header, state. No database, safe in the browser |
| `src/lib/orbit-mail/modes.ts` (new) | Off, operators only, everyone |
| `src/lib/orbit-mail/blocked.ts` (new) | Blocked addresses, as hashes |
| `src/lib/orbit-mail/record.ts` (new) | Claims, outcomes, counts |
| `src/lib/orbit-mail/links.ts` (new), `src/app/api/mail/open/route.ts` (new) | Links that show who came back |
| `src/lib/orbit-mail/resend.ts` (new) | The only file here that calls Resend |
| `src/lib/orbit-mail/send.ts` (new) | The door: rules, claim, build, send |
| `src/lib/orbit-mail/template.ts` (new) | The look, and the plain-text version |
| `scripts/brand/render-share-card.ts`, `public/brand/mail-*` | The sunrise and the stars |
| `src/lib/credits/notices.ts` | Credit emails, through the door |
| `src/lib/radar/digest.ts`, `digest-email.ts`, `moments.ts` | Radar's two emails, through the door |
| `src/lib/local-clock.ts` (new) | `localClock`, moved out of Radar |
| `src/lib/account-alerts.ts`, `account-health.ts` | The bell's line for a blocked address |
| `src/app/(site)/(docs)/privacy/page.tsx`, `src/lib/legal.ts` | What Orbit keeps about its emails |
| `src/lib/orbit-mail/samples.ts`, `sample-send.ts` (new) | Previews, and "Send me this one" |
| `src/app/(clerk)/(admin)/admin/product/emails/page.tsx`, `src/components/admin/orbit-mail-panel.tsx` (new) | The admin page |

`scripts/smoke-orbit-mail.ts` (new, tier `pglite`) grows one section per task.

---

### Task 1: The record's tables

**Files:**
- Modify: `src/db/schema.ts`, `src/db/index.ts` (table SQL, the `ALTER TABLE` list, `SCHEMA_VERSION`), `scripts/setup-db.ts` (`EXPECTED_TABLES`), `src/lib/user-data.ts` (`activity`, `PRESERVED_SETTINGS_COLUMNS`), `src/lib/retention.ts`
- Create: `scripts/smoke-orbit-mail.ts`; register it in `scripts/run-smoke.ts`

**Interfaces:**
- Produces, in `schema.ts`:
  - `orbitEmails` (`orbit_emails`): `id` uuid key; `userId` text; `mail` text; `mailGroup` integer; `occasion` text; `localDay` text; `status` text default `'sending'` (`sending`, `retrying`, `sent`, `refused`, `unclear`); `refusals` integer default 0; `resendId` text null; `createdAt`, `claimedAt` timestamptz default now, not null; `sentAt`, `deliveredAt`, `bouncedAt`, `complainedAt`, `cameBackAt`, `turnedOffAt` timestamptz null
  - Indexes: `orbit_emails_occasion_uidx` unique `(user_id, mail, occasion)`; `orbit_emails_one_a_day_uidx` unique `(user_id, local_day) WHERE mail_group = 1 AND status <> 'refused'`, so an email Resend turned down doesn't use up the day; `orbit_emails_resend_idx (resend_id) WHERE resend_id IS NOT NULL`; `orbit_emails_created_idx (created_at)`
  - `mailBlockedAddresses` (`mail_blocked_addresses`): `addressHash` text key, `reason` text, `createdAt`
  - `siteSettings.mailModes` (`mail_modes` jsonb null), `userSettings.lastUsedAt` (`last_used_at` timestamptz null)
  - `RETENTION.orbitEmailsDays = 365`, stat `orbitEmailsPruned`

- [ ] **Step 1: Write the failing test** in `scripts/smoke-orbit-mail.ts`, using `checker()` and `run()`

```ts
const row = (userId: string, occasion: string, createdAt: Date) =>
  ({ userId, mail: "credits", mailGroup: 3, occasion, localDay: "2031-03-03", createdAt, claimedAt: createdAt });
await db.insert(orbitEmails).values([row(A, "old", daysAgo(366)), row(A, "kept", daysAgo(364))]);
await runRetentionSweeps({ now });
t.check("kept 12 months, then gone", (await occasionsOf(A)).join() === "kept");

await db.insert(mailBlockedAddresses).values({ addressHash: "h1", reason: "complained" });
await purgeUserData(A, { keepSettings: false });
t.check("deleting the account deletes its record", (await occasionsOf(A)).length === 0);
t.check("a blocked address outlives the account", (await db.select().from(mailBlockedAddresses)).length === 1);

// Deleting data but keeping the account must not switch an email back on.
await db.update(userSettings).set({ radarMomentEmailEnabled: 0, radarMomentLastDay: "2031-03-03", lastUsedAt: now }).where(eq(userSettings.userId, B));
await purgeUserData(B, { keepSettings: true });
const [b] = await db.select().from(userSettings).where(eq(userSettings.userId, B));
t.check("same-day emails stay off after deleting data", b.radarMomentEmailEnabled === 0 && b.radarMomentLastDay === "2031-03-03");
t.check("so does the own-use mark", b.lastUsedAt?.getTime() === now.getTime());
```

- [ ] **Step 2: Run it.** `npx tsx scripts/smoke-orbit-mail.ts`. Expected: fails, `orbitEmails` is not exported.
- [ ] **Step 3: Add the tables, columns and registry entries.** `orbitEmails` goes in the `activity` section (`exports`, `counts`, `run`). Add `radarMomentEmailEnabled`, `radarMomentLastDay` and `lastUsedAt` to `PRESERVED_SETTINGS_COLUMNS` (the first two were missing: today, deleting your data switches same-day emails back on). After the column is added, seed it: `UPDATE user_settings SET last_used_at = coalesce(last_active_at, created_at) WHERE last_used_at IS NULL AND created_at < '<merge day>'`. Every later schema change runs this list again. The date and the `created_at` fallback together mean it only ever fills an account once, so it can't later copy a background job's stamp and make a quiet person look active.
- [ ] **Step 4: Run the checks.** Expected: all pass.

```bash
npx tsx scripts/smoke-schema-ddl.ts --update && npx tsx scripts/smoke-orbit-mail.ts
npm test -- --only smoke-schema-ddl smoke-schema-upgrade smoke-schema-bootstrap smoke-purge smoke-housekeeping-sweeps smoke-merge-coverage
node --import tsx --test src/lib/chat-context.golden.test.ts src/db/schema-ddl.golden.test.ts
```

The three `src/lib/golden/chat-context-*.json` files list every settings column: add `lastUsedAt` to them by hand and check nothing else in them changed.

- [ ] **Step 5: Commit.** `git commit -m "feat(mail): tables for the email record and blocked addresses"`

---

### Task 2: When a person themselves last used Orbit

**Files:**
- Create: `src/lib/own-use.ts`, `scripts/smoke-own-use.ts` (tier `pglite`)
- Modify: `src/lib/presence.ts:40-46`, `src/lib/extension/auth.ts` (end of `requireExtensionUser`), `src/lib/api/auth.ts` (`assertAccountUsable`, after the stealth check)

**Interfaces:**
- Consumes: `userSettings.lastUsedAt`
- Produces: `stampOwnUse(userId: string, lastUsedAt: Date | null, now?: Date): Promise<void>`. At most one write per 15 minutes per account, never throws, leaves `updated_at` alone.

- [ ] **Step 1: Write the failing test**

```ts
await ensureUserSettings(U);                                  // what every background job does
t.check("a background job does not count", (await lastUsed(U)) === null);
await assertAccountUsable(U, { surface: "api" }).catch(() => {});
t.check("neither does an API key", (await lastUsed(U)) === null);
await assertAccountUsable(U, { surface: "mcp" });
t.check("a connected assistant does", (await lastUsed(U)) !== null);
await recordHeartbeat(V);
t.check("so does an open, visible tab", (await lastUsed(V)) !== null && (await lastActive(V)) !== null);
await requireExtensionUser(extensionRequest(X));                // a request with a real extension token for X
t.check("so does the extension", (await lastUsed(X)) !== null);
const first = new Date("2031-03-03T10:00:00Z");
await stampOwnUse(W, null, first);
await stampOwnUse(W, first, new Date(first.getTime() + 14 * 60_000));
t.check("written at most every 15 minutes", (await lastUsed(W))?.getTime() === first.getTime());
```

- [ ] **Step 2: Run it.** `npx tsx scripts/smoke-own-use.ts`. Expected: fails, no such module.
- [ ] **Step 3: Implement.** The heartbeat sets both columns in its one `UPDATE`. The extension and `surface === "mcp"` call `stampOwnUse` with the row they already hold.
- [ ] **Step 4: Run** `npx tsx scripts/smoke-own-use.ts && npx tsx scripts/smoke-presence.ts`. Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "feat(mail): mark when a person themselves uses Orbit"`

---

### Task 3: The list of emails, and a switch for each

**Files:**
- Create: `src/lib/orbit-mail/catalogue.ts`, `src/lib/orbit-mail/catalogue.test.ts`, `src/lib/orbit-mail/modes.ts`
- Modify: `scripts/smoke-orbit-mail.ts`

**Interfaces:**
- Produces, in `catalogue.ts` (no database import):

```ts
export type MailGroup = 1 | 2 | 3 | 4;
export type MailMode = "off" | "operators" | "everyone";
/** live: goes through the engine. later: not built. old-sender: still sent the old way. clerk: Clerk sends it. */
export type MailState = "live" | "later" | "old-sender" | "clerk";
export type MailSwitch = "creditEmailEnabled" | "radarDigestEnabled" | "radarMomentEmailEnabled";
export type MailSpec = {
  name: string; group: MailGroup; sent: string; subject: string;
  header: "tall" | "short"; state: MailState; mode: MailMode; offSwitch: MailSwitch | null;
};
export const MAILS: Record<MailId, MailSpec>;
export const MAIL_IDS: readonly MailId[];
```

  - `MailId`: the 19 are `welcome`, `first_person`, `your_week`, `morning`, `hello`, `payment_failed`, `reconnect`, `message_failed`, `import_done`, `receipt`, `plan_ending`, `credits`, `account_deleted`, `sign_in_code`, `interest_welcome`, `referral_reward`, `invite`, `letter`, `feedback_reply`. Two more last until later steps: `radar_monday` (until Your week) and `radar_same_day` (until the reminders design), both group 1.
  - `name`, `sent` and `subject` are the spec's section 3 tables, word for word. `header` follows section 1's two lists; `radar_monday` is tall (it becomes Your week), `radar_same_day` short. Radar's two, in the same order (name; sent; subject): "Radar on Monday"; "Monday, 6:00–9:00, with Radar on"; "2 drafts ready · 7 people worth a message this week", and "Radar, same day"; "8:00–20:00, when something on Radar won't keep"; "2 things on Radar won't keep".
  - `live` with mode `everyone`: `credits`, `radar_monday`, `radar_same_day`. `clerk`: `sign_in_code`. `old-sender`: the five in group 4. Everything else `later` with mode `operators`.
- Produces, in `modes.ts`: `getMailModes(): Promise<Record<MailId, MailMode>>` (the saved mode, else the list's), `setMailMode(adminUserId: string, id: MailId, mode: MailMode): Promise<void>` (audited as `mail.mode` with `{ mail, from, to }`)

- [ ] **Step 1: Write the failing tests**

```ts
// catalogue.test.ts
assert.equal(MAIL_IDS.filter((id) => !id.startsWith("radar_")).length, 19);
for (const id of MAIL_IDS) if (MAILS[id].state === "live") assert.ok(MAILS[id].offSwitch, `${id} can be turned off`);
for (const id of ["payment_failed", "receipt", "plan_ending", "account_deleted", "sign_in_code"] as const) assert.equal(MAILS[id].offSwitch, null);

// smoke-orbit-mail.ts
t.check("emails that exist today start on for everyone", (await getMailModes()).credits === "everyone");
t.check("new ones start with operators only", (await getMailModes()).welcome === "operators");
await setMailMode(ADMIN, "credits", "off");
await setMailMode(ADMIN, "radar_monday", "operators");
const modes = await getMailModes();
t.check("setting one leaves the others", modes.credits === "off" && modes.radar_monday === "operators" && modes.radar_same_day === "everyone");
await t.rejects("only a live email has a switch", () => setMailMode(ADMIN, "receipt", "everyone"));
```

- [ ] **Step 2: Run both.** Expected: fail, modules missing.
- [ ] **Step 3: Implement.** Save with one statement that merges a single key (`coalesce(mail_modes, '{}') || …`), so two operators changing two emails don't undo each other. No cache: "stop any of them at once" means the next send reads it.
- [ ] **Step 4: Run both.** Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "feat(mail): the list of emails and a switch for each"`

---

### Task 4: Bounces and complaints stop the mail

**Files:**
- Create: `src/lib/orbit-mail/blocked.ts`, `src/lib/orbit-mail/record.ts` (its first function)
- Modify: `src/lib/secrets.ts` (`KEY_PURPOSES.blockedAddress = "blocked-address"`), `src/lib/resend-webhook.ts`, `src/app/api/webhooks/resend/route.ts`, `scripts/smoke-tracking-events.ts`, `scripts/smoke-orbit-mail.ts`

**Interfaces:**
- Produces:
  - `type BlockReason = "bounced" | "complained"`
  - `blockReasonOf(event: ResendEvent): BlockReason | null` in `resend-webhook.ts`: complaint; permanent bounce (the test `shouldSuppress` uses); `email.suppressed`, which is Resend itself refusing a listed address
  - `addressHashes(address: string): string[]`: trimmed and lowercased, HMAC under `KEY_PURPOSES.blockedAddress`, today's key first, then the previous one
  - `blockAddress(address: string, reason: BlockReason): Promise<void>`: the first reason stays
  - `addressBlocked(address: string): Promise<BlockReason | null>`
  - `noteDelivery(resendId: string, what: "delivered" | "bounced" | "complained", at: Date): Promise<number>` in `record.ts`: keeps the earliest time, returns rows matched

- [ ] **Step 1: Write the failing tests**

```ts
// smoke-orbit-mail.ts
await blockAddress(" Maya@Example.com ", "bounced");
t.check("found however it is typed", (await addressBlocked("maya@example.com")) === "bounced");
t.check("another address is fine", (await addressBlocked("maya2@example.com")) === null);
t.check("the address itself is never stored", !JSON.stringify(await db.select().from(mailBlockedAddresses)).includes("example"));
// Rotating the secret, with the old one kept as ENCRYPTION_SECRET_PREVIOUS:
t.check("still blocked after the secret is rotated", (await addressBlocked("maya@example.com")) === "bounced");

// smoke-tracking-events.ts, through the real route with its signed-request helper
await post({ type: "email.delivered", data: { email_id: "re_1", to: ["a@x.test"] } });   // orbit_emails row has resend_id re_1
check("delivery reaches Orbit's own record", (await mailRow("re_1")).deliveredAt !== null);
await post({ type: "email.bounced", data: { email_id: "re_1", to: ["a@x.test"], bounce: { type: "Transient" } } });
check("a full mailbox blocks nothing", (await addressBlocked("a@x.test")) === null);
await post({ type: "email.bounced", data: { email_id: "re_1", to: ["a@x.test"], bounce: { type: "Permanent" } } });
check("a dead one is blocked", (await addressBlocked("a@x.test")) === "bounced" && (await mailRow("re_1")).bouncedAt !== null);
await post({ type: "email.complained", data: { email_id: "re_2", to: ["b@x.test"] } });
check("so is a complaint", (await addressBlocked("b@x.test")) === "complained");
await post({ type: "email.suppressed", data: { email_id: "re_3", to: ["c@x.test"] } });
check("and an address Resend already refuses", (await addressBlocked("c@x.test")) === "bounced");
```

- [ ] **Step 2: Run both.** Expected: fail.
- [ ] **Step 3: Implement.** The interest-list and Outreach handling in the route stay as they are; blocking and `noteDelivery` run beside them. An event that matches either table is `handled` with no reason.
- [ ] **Step 4: Run** `npx tsx scripts/smoke-orbit-mail.ts && npx tsx scripts/smoke-tracking-events.ts && npx tsx scripts/smoke-crypto-rotation.ts`. Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "fix(mail): a bounce or complaint stops every email from Orbit"`

---

### Task 5: Links that show who came back

**Files:**
- Create: `src/lib/orbit-mail/links.ts`, `src/lib/orbit-mail/links.test.ts`, `src/app/api/mail/open/route.ts`
- Modify: `src/lib/orbit-mail/record.ts`, `src/app/api/presence/route.ts`, `src/lib/public-routes.ts`, `scripts/smoke-orbit-mail.ts`

**Interfaces:**
- Produces:
  - `mailLink(rowId: string | null, path: string): string`: `<app>/api/mail/open?t=<token>&to=<path>`; the plain address when `rowId` is null (previews)
  - `readMailToken(token: string | null | undefined): string | null`, the row id. Signed with `signIdToken`, label `orbit:mail-open:v1`, devFallback `orbit-dev-mail-open`
  - `MAIL_OPEN_COOKIE = "orbit_mail"`: httpOnly, secure off localhost, `SameSite=Lax`, `Path=/api/presence`, 24 hours
  - `noteCameBack(token: string, userId: string, now?: Date): Promise<boolean>` in `record.ts`: only the account's own email, only within 24 hours of `sent_at`, once

How it works: the route reads and writes no data. It puts the token in the cookie and redirects (307) to the path, so the address bar shows only the page. The open tab's next heartbeat, which needs a signed-in person, carries the cookie; the presence route records it and clears the cookie. A scanner that fetches links never gets that far.

- [ ] **Step 1: Write the failing tests**

```ts
// links.test.ts
const url = new URL(mailLink("row-1", "/radar?focus=a b#top"));
assert.equal(url.pathname, "/api/mail/open");
assert.equal(url.searchParams.get("to"), "/radar?focus=a b#top");
assert.equal(readMailToken(url.searchParams.get("t")), "row-1");
assert.equal(readMailToken("junk"), null);
assert.ok(mailLink(null, "/radar").endsWith("/radar"));
const res = await GET(new NextRequest(url));
assert.equal(res.status, 307);
assert.ok(!res.headers.get("location")!.includes("row-1") && !res.headers.get("location")!.includes("t="));
assert.match(res.headers.get("set-cookie")!, /orbit_mail=.*Path=\/api\/presence/i);
for (const to of ["//evil.test", "https://evil.test", "/\\evil.test", ""]) {
  const bad = await GET(new NextRequest(`https://o.test/api/mail/open?t=junk&to=${encodeURIComponent(to)}`));
  assert.equal(new URL(bad.headers.get("location")!, "https://o.test").pathname, "/dashboard");
  assert.equal(bad.headers.get("set-cookie"), null);   // an unsigned token sets nothing, but the link still opens
}

// smoke-orbit-mail.ts (row: A's email, sent at `now`)
await GET(new NextRequest(mailLink(rowId, "/radar")));                                  // a company's mail scanner
t.check("opening the link is not enough to count", (await rowById(rowId)).cameBackAt === null);
t.check("someone else signed in does not count", !(await noteCameBack(token, B, hoursLater(1))));
t.check("a day later does not count", !(await noteCameBack(token, A, hoursLater(25))));
t.check("the person, within a day, does", await noteCameBack(token, A, hoursLater(2)));
t.check("and only once", !(await noteCameBack(token, A, hoursLater(3))));
```

- [ ] **Step 2: Run both.** Expected: fail.
- [ ] **Step 3: Implement.** The path goes through `safeReturnPath`. Add `/api/mail/open` to `PUBLIC_ROUTES` with a comment on why. In the presence route, `noteCameBack` runs inside the existing `after()`; the 204 clears the cookie only when one was sent.
- [ ] **Step 4: Run** both, then `npx tsx scripts/smoke-public-routes.ts`. Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "feat(mail): links that show who came back"`

---

### Task 6: One door

**Files:**
- Create: `src/lib/local-clock.ts`, `src/lib/orbit-mail/resend.ts`, `src/lib/orbit-mail/resend.test.ts`, `src/lib/orbit-mail/send.ts`
- Modify: `src/lib/orbit-mail/record.ts`, `src/lib/radar/digest.ts` (re-export `localClock`), `.env.example`, `docs/ENVIRONMENT.md`, `scripts/smoke-orbit-mail.ts`

**Interfaces:**
- Consumes: `getMailModes`, `addressBlocked`, `mailLink`, `MAILS`, `isHeldByStealth(userId, row)`, `isAdminUser`, `isUniqueViolation` (`src/db/index.ts`)
- Produces:

```ts
// local-clock.ts: `localClock` moved as it is, matching the same file on origin/claude/reminder-delivery

// resend.ts
export type MailMessage = { from: string; replyTo: string | null; to: string; subject: string; html: string; text: string; turnOffUrl: string | null; key: string };
/** refused: Resend answered no, so nothing went out. Otherwise nobody can tell. */
export type MailResult = { ok: true; id: string | null } | { ok: false; error: string; refused: boolean };
export type MailDeliver = (message: MailMessage) => Promise<MailResult>;
export function mailSender(): string | null;      // "Orbit <RESEND_FROM_EMAIL>", or the setting as it is when it has a name
export function mailConfigured(): boolean;        // RESEND_API_KEY and a sender
export function deliverWith(send: ResendSend, pauseMs?: number): MailDeliver;   // ResendSend = the SDK's emails.send
export const resendDeliver: MailDeliver;          // loads the SDK on first use

// record.ts
export type MailClaim = { id: string; refusals: number; maybeSent: boolean } | "already_sent" | "in_hand" | "day_taken";
export function claimMail(c: { userId: string; mail: MailId; occasion: string; localDay: string; now: Date }): Promise<MailClaim>;
export function markSent(id: string, resendId: string | null, now: Date): Promise<void>;
export function markFailed(id: string, refused: boolean): Promise<void>;   // status refused or unclear
export function dropClaim(id: string): Promise<void>;

// send.ts
export type BuiltMail = { subject: string; html: string; text: string; turnOffUrl: string | null };
export type MailLink = (path: string) => string;
export type MailSkip = "switched_off" | "operators_only" | "suspended" | "held" | "no_address" | "blocked" | "turned_off" | "already_sent" | "in_hand" | "day_taken" | "not_true";
export type MailOutcome = { status: "sent" } | { status: "skipped"; why: MailSkip } | { status: "failed"; error: string };
export type MailJob = { mail: MailId; userId: string; occasion: string; timeZone?: string; build: (link: MailLink) => Promise<BuiltMail | null> };
export type Mailer = { send(job: MailJob): Promise<MailOutcome> };
export function createMailer(opts?: { deliver?: MailDeliver; report?: MailReport; now?: () => Date; gapMs?: number; isOperator?: (userId: string) => boolean; isHeld?: typeof isHeldByStealth }): Mailer;
export type MailReport = (failure: { mail: MailId; userId: string; error: string; from: "resend" | "orbit" }) => Promise<void>;
```

Rules that the types don't show:
- **The claim** is one `INSERT … ON CONFLICT (user_id, mail, occasion) DO UPDATE … RETURNING id, refusals`. The update takes back a `refused` or `unclear` row, or, outside group 1, a `sending` row older than 10 minutes (a run that died), and, unless it is `refused`, only within 23 hours of `created_at` (Resend forgets a key after 24, and an email leaves a little after its claim). A `refused` row never went out and gets a new key, so it can be taken back at any age, and taking it back sets `created_at` to `now`: the 23 hours are each key's own. The caller's list and `build` decide how long an email is still worth sending. Every update sets `local_day` again. A unique violation on `orbit_emails_one_a_day_uidx`, from the insert or the update, is `day_taken`. No row back: `in_hand` when another run is sending now, else `already_sent` (sent, or given up).
- **The key** is `orbit-mail/<row id>/<refusals>`. `markFailed` adds one to `refusals` only when Resend said no, so an unclear failure retries with the same key and a refused one with a new key.
- **Resend's answers:** `rate_limit_exceeded` waits 1.1 s and tries once more; `invalid_idempotent_request` means an earlier try was accepted, so it is a success with no id; `application_error`, `internal_server_error`, `concurrent_idempotent_requests` and anything thrown are not `refused`; every other error is.
- **Once an email may have gone out, nothing gives it a new key or forgets it.** A row taken back from `unclear`, or from a run that died, becomes `retrying` instead of `sending`; the claim sets it from the row it has locked (`CASE WHEN orbit_emails.status = 'refused' THEN 'sending' ELSE 'retrying' END`) and returns it as `maybeSent`. `retrying` follows every rule `sending` does (`in_hand` for 10 minutes, then a run that died). When `maybeSent` is true, a refusal, a `build` that returns null and a `build` that throws all put the row back to `unclear` and leave `refusals` alone. So the day stays used, or in rare cases an email is lost, but never doubled.
- An error with `statusCode` 500 or above, or with no name, is not `refused` either.
- **Pace:** 550 ms between sends from one mailer.
- **Failures at Resend are logged once per mailer**, through `recordErrorEvent` with `ERROR_SOURCES.resendRejected` and kind `mail.<id>`; that function strips ordinary addresses but not every one, so `deliverWith` takes the address out of any text it passes on. Failures on Orbit's side (`build`, the database) are `from: "orbit"`, go under a new source `ERROR_SOURCES.mailFailed = "mail.failed"` with the same kind, and are logged once per distinct error per mailer: the ops alert for `resendRejected` blames `RESEND_FROM_EMAIL`, which would be wrong for them.
- `build` returning null drops the claim (unless `maybeSent`): nothing was sent, so the day and the occasion stay free. `build` throwing does the same, reports the error and returns `failed`.
- New optional setting `ORBIT_MAIL_REPLY_TO`: where replies go. Unset, no reply address is added.

- [ ] **Step 1: Write the failing tests**

```ts
// resend.test.ts: `answers` is a queue of { data, error }; `calls` records (payload, options)
it("waits once when Resend is busy", async () => { /* rate_limit_exceeded, then ok */ assert.deepEqual(result, { ok: true, id: "re_1" }); assert.equal(calls.length, 2); });
it("counts an earlier accepted try as sent", …  assert.deepEqual(result, { ok: true, id: null }));        // invalid_idempotent_request
it("says when nobody can tell", …               assert.equal(result.refused, false));                      // application_error, and a thrown Error
it("says when Resend refused", …                assert.equal(result.refused, true));                       // validation_error
it("adds one-click headers only with a link", … assert.equal(calls[0][0].headers["List-Unsubscribe"], "<https://o.test/off>"); // none when turnOffUrl is null
it("passes the key", …                          assert.equal(calls[0][1].idempotencyKey, message.key));

// smoke-orbit-mail.ts: every obstacle at once, removed one at a time, proves the order
const why = async () => { const o = await mailer.send(job); return o.status === "skipped" ? o.why : o.status; };
t.eq(await why(), "switched_off");    await setMailMode(ADMIN, "radar_same_day", "operators");
t.eq(await why(), "operators_only");  await setMailMode(ADMIN, "radar_same_day", "everyone");
t.eq(await why(), "suspended");       await set(A, { suspendedAt: null });
t.eq(await why(), "held");            held = false;
t.eq(await why(), "no_address");      await set(A, { email: "a@x.test" });
t.eq(await why(), "blocked");         await db.delete(mailBlockedAddresses);
t.eq(await why(), "turned_off");      await set(A, { radarMomentEmailEnabled: 1 });
t.eq(await why(), "day_taken");       await db.delete(orbitEmails).where(eq(orbitEmails.mail, "radar_monday"));
t.eq(await why(), "not_true");        stillTrue = true;
t.eq(await why(), "sent");
t.eq(await why(), "already_sent");

const [x, y] = await Promise.all([createMailer(o).send(credit), createMailer(o).send(credit)]);
t.check("two runs at once send one", [x, y].filter((r) => r.status === "sent").length === 1 && delivered.length === 1);
t.check("credits do not use up the day", (await mailer.send(sameDayJob)).status === "sent");
// B: Resend refuses Monday's email, then accepts
t.check("a refused email leaves the day free", (await mailer.send(sameDayFor(B))).status === "sent");
t.eq(await whyFor(mondayFor(B)), "day_taken");                 // and its retry respects what went since

// keys, from what `deliver` saw
t.check("a refused one gets a new key", keys[0] !== keys[1]);                 // refused, then unclear
t.check("an unclear failure keeps its key", keys[1] === keys[2]);             // unclear, then refused
t.check("and still does when Resend refuses the retry", keys[2] === keys[3]);
// the 10:00 email's answer is lost; at 11:00 build returns null; at 12:00 there is something new
t.eq(await whyFor(tenOClock), "not_true"); t.eq(await whyFor(noon), "day_taken");
t.check("group 3: a run that died is picked up after 10 minutes", …"sent");
t.check("group 1: a run that died is not repeated", …"already_sent");
t.check("a day later nobody repeats one that may have gone out", …"already_sent");
t.check("one that Resend refused is still tried after a day", …"sent");
// 23:30 on Mar 3 in New York is Mar 4 in UTC
t.check("the day is the person's own", (await rowOf(A)).localDay === "2031-03-03");
t.check("no name, address or subject in the record", !/x\.test|Priya|subject/i.test(JSON.stringify(await db.select().from(orbitEmails))));
// default `report`, two refusals reading "a@x.test is not a valid address"
const logged = await db.select().from(errorEvents);
t.check("one line in the log for the run, without the address", logged.length === 1 && logged[0].kind === "mail.credits" && !JSON.stringify(logged).includes("x.test"));
```

Add `eq(actual, expected)` as a local helper over `t.check`.

- [ ] **Step 2: Run both.** Expected: fail.
- [ ] **Step 3: Implement** the four files. The door reads one row for the account (`email`, `suspendedAt`, `createdAt`, `stealthClearedAt`, `radarDigestTz` and the three switches), after the mode and before the claim.
- [ ] **Step 4: Run** both, then `npx tsx scripts/smoke-radar-invites-slots.ts` (uses `localClock`). Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "feat(mail): one door that every email goes through"`

---

### Task 7: The sunrise and the stars

**Files:**
- Modify: `scripts/brand/render-share-card.ts` (a `--mail <folder>` option), `next.config.ts` (one header), `docs/brand.md` (a short "Email header" entry)
- Create: `public/brand/mail-sunrise-1.jpg`, `public/brand/mail-stars-1.png`, `public/brand/fraunces-500.woff2` (a copy of `extension/public/fonts/fraunces-500.woff2`), `src/lib/orbit-mail/art.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
const sunrise = sharp("public/brand/mail-sunrise-1.jpg");
assert.deepEqual(pick(await sunrise.metadata(), "width", "height"), { width: 1200, height: 344 });
assert.ok(statSync("public/brand/mail-sunrise-1.jpg").size < 150_000);
const top = await sunrise.extract({ left: 0, top: 0, width: 1200, height: 4 }).raw().toBuffer();
for (let i = 0; i < top.length; i += 3) [5, 10, 28].forEach((c, j) => assert.ok(Math.abs(top[i + j] - c) <= 4)); // #050a1c, so no seam
const stars = sharp("public/brand/mail-stars-1.png");
assert.deepEqual(pick(await stars.metadata(), "width", "height"), { width: 620, height: 260 });
assert.ok(statSync("public/brand/mail-stars-1.png").size < 20_000);
```

- [ ] **Step 2: Run it.** Expected: fails, no such file.
- [ ] **Step 3: Implement `--mail`.** It skips the words, the same picture otherwise. Sunrise: the part from x 200 to 1000 and y 349 to 578 (in the card's 1200 by 630), reduced to 1200 by 344, with `#050a1c` laid over the top, solid to 3% of the height and clear by 27%. Stars: 70 dots from `stream()`, radius 0.5 to 1.1px, `#e6eeff` at 25% to 80%, on nothing (a see-through PNG): Gmail on iPhone is reported to turn light text dark in dark mode while leaving background pictures alone, so a dark picture there could hide the headline. Without `--mail` the script's output must not change: render the share card before and after and compare the files byte for byte.
- [ ] **Step 4: Serve the font to mail apps:** `Access-Control-Allow-Origin: *` on `/brand/fraunces-500.woff2` only.
- [ ] **Step 5: Run the test**, and look at both pictures. Expected: passes; no words, no hard edge.
- [ ] **Step 6: Commit.** `git commit -m "feat(mail): sunrise and stars for the email header"`

---

### Task 8: The look

**Files:**
- Create: `src/lib/orbit-mail/template.ts`, `src/lib/orbit-mail/template.test.ts`

**Interfaces:**
- Consumes: `BuiltMail`, `MailLink` (types from `send.ts`, imported as types), `getAppBaseUrl`, `escapeHtml`
- Produces:

```ts
export type MailRow = { title: string; path?: string; quiet?: string | null; line: string };
export type MailBlock = { kind: "text"; text: string } | { kind: "rows"; heading?: string; rows: MailRow[] };
export type MailContent = {
  subject: string; headline: string; blocks: MailBlock[]; button: { label: string; path: string };
  why: string;                 // the footer's first sentence
  turnOffUrl: string | null;
  choosePath?: string;         // default "/settings#settings-notifications"
};
/** auto follows the reader's app. light and dark are for previews. */
export type MailTheme = "auto" | "light" | "dark";
export function renderMail(content: MailContent, opts: { header: "tall" | "short"; link: MailLink; theme?: MailTheme }): BuiltMail;
```

Photos and the day column in rows come in step 4, with the signed photo links. The approved pictures are the target: `docs/superpowers/specs/2026-12-31-orbit-emails/*.jpg`. One difference is expected: the sunrise keeps its shape, so on a phone it is about 112px tall where the picture shows 138px.

Measurements the pictures don't give: header padding 26px 24px 8px on a phone, 30px 36px 12px on a computer (24px below in the short one); brand line 18px serif, 9px from the logo; headline line height 1.17, 32px above it (24px short); body padding 24px, 36px on a computer; row padding 17px with a line between rows, title 16px semibold, text under it 15px/1.5; footer 13px/1.6; button padding 15px 18px, 15px 28px on a computer.

- [ ] **Step 1: Write the failing tests**

```ts
const html = renderMail(sample, { header: "tall", link }).html;
assert.ok(html.length < 100_000);
assert.ok(!html.includes("<script") && html.includes("&lt;b&gt;Eve&lt;/b&gt;"));     // every string escaped
assert.equal(count(html, /class="btn"/g), 1);
assert.ok([...html.matchAll(/font-size:(\d+)px/g)].every((m) => +m[1] >= 13 || m[1] === "1"));  // 1px: the hidden preview line
assert.ok([...html.matchAll(/<img [^>]*>/g)].every((m) => /alt="/.test(m[0]) && /width="\d+"/.test(m[0])));

// the preview line: the headline, then enough invisible filler that no app shows body text after it
const preview = html.match(/<div class="pre"[^>]*>([\s\S]*?)<\/div>/)![1];
assert.ok(preview.startsWith(escapeHtml(sample.headline)));
assert.equal(count(preview, /&#847;&zwnj;&nbsp;/g), 120);
assert.equal(preview.replace(/&#847;|&zwnj;|&nbsp;|\s/g, ""), escapeHtml(sample.headline).replace(/\s/g, ""));

// the headline is text on a solid color, and the header holds with images off
assert.match(html, /<td class="sky"[^>]*bgcolor="#050a1c"[\s\S]*?Your week on Radar/);
assert.ok(html.includes("mail-sunrise-1.jpg") && !renderMail(sample, { header: "short", link }).html.includes("mail-sunrise-1.jpg"));

// dark: only inside the media query, unless a preview asks for it
assert.match(html, /@media \(prefers-color-scheme: dark\)[\s\S]*#1b1d20/);
assert.ok(!renderMail(sample, { header: "tall", link, theme: "light" }).html.includes("#1b1d20"));
assert.ok(!renderMail(sample, { header: "tall", link, theme: "dark" }).html.includes("prefers-color-scheme: dark"));

// long names break instead of widening the email
assert.match(html, /<td class="row"[^>]*overflow-wrap:anywhere;word-break:break-word/);

// plain text says the same
const { text } = renderMail(sample, { header: "tall", link });
for (const row of rowsOf(sample)) assert.ok(text.includes(row.title) && text.includes(row.line) && text.includes(link(row.path!)));
assert.ok(text.includes(sample.why) && text.includes("Turn it off: https://o.test/off") && text.includes("Choose what Orbit sends you: "));
assert.ok(!renderMail({ ...sample, turnOffUrl: null }, { header: "short", link }).text.includes("Turn it off"));
```

- [ ] **Step 2: Run it.** Expected: fails, no such module.
- [ ] **Step 3: Implement `renderMail`.** Inline styles carry the light, phone version, so an app that drops `<style>` still gets it. Three separate `<style>` blocks (font, dark, `min-width: 600px`), because Gmail drops a whole block it dislikes. Declare `color-scheme: light dark`. The stars are the header cell's `background`; the sunrise is an `<img>`, `width="600"`, `width:100%;height:auto`. Row and button addresses go through `link`; the footer's two do not, so changing settings never counts as coming back.
- [ ] **Step 4: Run it.** Expected: pass.
- [ ] **Step 5: Look at it.** Write the sample to a file and take screenshots at 320, 390 and 700px, light and dark, once with images blocked, beside the approved pictures. No sideways scrolling at 320px with an 80-character name.
- [ ] **Step 6: Commit.** `git commit -m "feat(mail): the look"`

---

### Task 9: Credit emails move over

**Files:**
- Modify: `src/lib/credits/notices.ts`, `src/app/api/credits/notices/route.ts`, `src/app/api/credits/email/unsubscribe/route.ts`, `src/lib/orbit-mail/record.ts`
- Test: `scripts/smoke-credit-notices.ts`, `scripts/smoke-plan-copy.ts` (should pass unchanged)

**Interfaces:**
- Consumes: `createMailer`, `mailConfigured`, `renderMail`
- Produces:
  - `buildCreditEmail(notice, unsubscribeUrl, config?, opts?: { link?: MailLink; theme?: MailTheme }): BuiltMail`. Same words, short header, headline = subject, button "See your credits" to `/settings#settings-plan`
  - `sendCreditNotices(opts?: { mailer?: Mailer; now?: Date; limit?: number; candidates?: Candidate[] }): Promise<CreditNoticeStats>`
  - `noteTurnedOff(userId: string, mail: MailId, now?: Date): Promise<void>` in `record.ts`: marks the account's latest sent email of that kind, once
- Removes: `sender`, `resendDeliver`, `creditEmailConfigured`, `claim`, `release`, `CreditEmailMessage`, `CreditEmailDeliver`

- [ ] **Step 1: Change the smoke first.** Pass `mailer: createMailer({ deliver, now: () => now, gapMs: 0 })`, read `turnOffUrl` where it read `unsubscribeUrl`, and keep every existing check. Add:

```ts
check("already told by the old code this cycle: nothing", to(STAMPED).length === 0);      // creditNoticePeriodStart and Level set, no record row
const told = await settingsOf(LOW);
check("the old marks are still written, so going back resends nothing", told.creditNoticeLevel === 80 && told.creditNoticePeriodStart?.getTime() === periodStart.getTime());
check("the record says which level", (await mailRows(LOW)).map((r) => r.occasion).join() === `${periodStart.toISOString()}:80`);
await blockAddress(`${BOUNCED}@example.test`, "bounced");                                // before the first run
check("a bounced address gets nothing", to(BOUNCED).length === 0);
const listed = (await notices.loadCreditNoticeCandidates(now)).filter((c) => c.user_id === FIXED);
await giveBackCredits(FIXED);                                                            // between the list and the send
await notices.sendCreditNotices({ mailer, now, candidates: listed });
check("no longer true: nothing", listed.length === 1 && to(FIXED).length === 0 && (await mailRows(FIXED)).length === 0);
check("turning it off is counted on the email", (await mailRows(LOW)).some((r) => r.turnedOffAt));
```

- [ ] **Step 2: Run it.** Expected: fails on `mailer`.
- [ ] **Step 3: Implement.** Occasion `` `${periodStart.toISOString()}:${level}` ``. `build` re-reads the balance and returns null when the level no longer holds, and stores `credit_email_unsub_token_hash` before returning, so the link works the moment the email arrives. After `sent` or `already_sent`, write `credit_notice_period_start` and `credit_notice_level` as before; the candidate query stays as it is. `sent` counts as sent, `failed` as failed, everything else as skipped. The unsubscribe route calls `noteTurnedOff(userId, "credits")` on success.
- [ ] **Step 4: Run** `npx tsx scripts/smoke-credit-notices.ts && npx tsx scripts/smoke-plan-copy.ts && npx tsx scripts/smoke-credit-ledger-pure.ts && npx tsx scripts/smoke-cron-gates.ts`. Expected: pass (`smoke-cron-gates` has known path failures on Windows; compare with main).
- [ ] **Step 5: Commit.** `git commit -m "feat(mail): credit emails go through the engine"`

---

### Task 10: Radar's two emails move over

**Files:**
- Modify: `src/lib/radar/digest.ts`, `src/lib/radar/digest-email.ts`, `src/lib/radar/moments.ts`, `src/app/api/radar/digest/route.ts`, `src/app/api/radar/digest/unsubscribe/route.ts`
- Test: `scripts/smoke-radar-digest.ts`, `scripts/smoke-radar-reach.ts`, `scripts/smoke-radar-email-text.ts`

**Interfaces:**
- Consumes: `createMailer`, `mailConfigured`, `renderMail`, `noteTurnedOff`
- Produces:
  - `buildRadarDigestEmail(content: DigestContent, opts: { link: MailLink; turnOffUrl: string; theme?: MailTheme }): BuiltMail`: tall, headline "Your week on Radar"
  - `buildRadarMomentEmail(people, opts: same): BuiltMail`: short, today's headline, `choosePath` `/radar`
  - `sendRadarDigests(now?: Date, opts?: { mailer?: Mailer; budgetMs?: number })`, `sendRadarMoments(now?: Date, opts?: { mailer?: Mailer; push?: PushTransport; budgetMs?: number })`; same stats
- Removes: `DigestMessage`, `DigestDeliver`, `DigestReport`, `reportRefusal`, `radarDigestSender`, `radarDigestConfigured`, `resendDeliver`, `claimRadarDigestWeek`, `releaseRadarDigestWeek`, `claimMomentEmailDay`, `releaseMomentEmailDay`

Subjects, sections, counts and every line's words stay. A row is: name as the title, then kind, company and "draft ready" as the quiet line, then the reason, all linking to `/radar?focus=<id>`.

- [ ] **Step 1: Change the smokes first.** Use a mailer as in Task 9 and keep every existing check except the two on `claimRadarDigestWeek`, which Task 6 now covers. Add:

```ts
// smoke-radar-digest.ts
check("already sent by the old code this week: nothing", !sent.some((m) => m.to === `${U.stamped}@example.com`));   // radarDigestLastWeek = WEEK, no record row
check("the week is still stamped", claimed?.radarDigestLastWeek === WEEK);
check("only one of two overlapping runs sends", sent.filter((m) => m.to === `${U.utc}@example.com`).length === 1);
check("Resend's reason is recorded, once", reported.length === 1 && reported[0]!.mail === "radar_monday");
// smoke-radar-reach.ts
// Monday's email at 08:00, then the Radar run at 08:30 with a card that won't keep
t.check("Monday's email is that day's email", mailsTo(MONDAY_BOTH).length === 1);
t.check("the push still goes", pushesTo(MONDAY_BOTH).length === 1);
t.check("a link sent before this change still turns it off", await unsubscribeRadarMoments(oldToken));
```

- [ ] **Step 2: Run them.** Expected: fail on the new signatures.
- [ ] **Step 3: Implement.** Occasions: the ISO week, and the local day. `build` for Monday stores `radar_digest_unsub_token_hash`; after `sent` or `already_sent`, write `radar_digest_last_week` and `radar_moment_last_day` as before. The same-day link also works for an account with a `radar_same_day` record row, since the mark is now written after the send. Going last in line needs no code in whole-hour zones, where Monday's email runs at 6, 7 and 8 and same-day emails start at 8:30. In half-hour and 45-minute zones the 8:00 or 8:15 same-day run comes before Monday's last try, so there a person whose Monday email is on, not yet marked for this week, and still has a try to come waits for the next same-day run, push included; nothing is claimed or lost by waiting. With no Resend key, `sendRadarMoments` still sends its pushes and skips the email, as now. `digest.ts` is imported by the app layout, so it loads `orbit-mail/send` with `await import()` inside `sendRadarDigests`; the types can be imported normally. The unsubscribe route calls `noteTurnedOff` for the email its link names.
- [ ] **Step 4: Run** the three smokes, then `smoke-radar-lifecycle`, `smoke-radar-is-on-parity`, `smoke-email-intel-inbox-ui`, `smoke-crypto-rotation`, `smoke-ops-sweep`, `smoke-resend-rejection`, `smoke-email-no-resend` with `npm test -- --only …`, and `node --import tsx --test src/lib/crypto-tokens.test.ts src/lib/sentry-privacy.test.ts`. Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "feat(mail): Radar's emails go through the engine"`

---

### Task 11: The bell says when Orbit can't email someone

**Files:**
- Modify: `src/lib/account-alerts.ts` (`HealthCode`, `HealthInput`, `evaluateAccountHealth`, `DISMISSIBLE_CODES`, `KIND_BY_CODE`, `CODE_RANK`, `toAccountAlerts`), `src/lib/account-health.ts`, `scripts/smoke-credits.ts` (builds a `HealthInput`)
- Test: `scripts/smoke-account-alerts.ts`

**Interfaces:**
- Consumes: `addressHashes`
- Produces: code `email.address_blocked`, `HealthInput.emailBlocked: "bounced" | "complained" | null`

- [ ] **Step 1: Write the failing test**

```ts
await blockAddress(addressOf(U), "bounced");
const alert = (await alerts()).find((a) => a.code === "email.address_blocked");
check("a bounced address shows in the bell", alert?.title === "Orbit can’t email you" && alert.cta.href === "/settings#settings-profile");
check("…without an alarm", alert?.severity === "warn" && alert.dismissible);
await changeAddress(U, "new@x.test");
check("a new address clears it", !(await codes()).includes("email.address_blocked"));
```

- [ ] **Step 2: Run it.** `npx tsx scripts/smoke-account-alerts.ts`. Expected: fails.
- [ ] **Step 3: Implement.** One more subquery in the existing select, comparing `address_hash` with `addressHashes(settings.email)`. Kind `email`, ranked just after `email.send_failed`. Button "Change your email". Dismissible, because someone who marked an email as spam may have meant it. Words:
  - bounced: "Your email address turned our mail away, so Orbit’s emails can’t reach you. Change it to get them again."
  - complained: "An email from Orbit was marked as spam, so we stopped sending them. Change your address to get them again."
- [ ] **Step 4: Run** it with `smoke-credits` and `smoke-app-pulse`. Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "feat(mail): the bell says when Orbit can't email you"`

---

### Task 12: The admin Emails page

**Files:**
- Create: `src/lib/orbit-mail/samples.ts`, `src/lib/orbit-mail/samples.test.ts`, `src/lib/orbit-mail/sample-send.ts`, `src/app/(clerk)/(admin)/admin/product/emails/page.tsx`, `src/components/admin/orbit-mail-panel.tsx`
- Modify: `src/components/admin/admin-tabs.tsx:52-60`, `src/lib/admin-action-input.ts`, `src/actions/admin.ts`, `src/lib/orbit-mail/record.ts`, `scripts/smoke-orbit-mail.ts`, `scripts/smoke-admin-product-pages.ts`

**Interfaces:**
- Produces:
  - `MAIL_CASES: Partial<Record<MailId, readonly { id: string; label: string }[]>>` and `sampleMail(id: MailId, caseId: string, opts?: { theme?: MailTheme }): BuiltMail | null`. Cases: `credits` 80%, all used, on pack credits; `radar_monday` five people and an event, one row, a very long name, only events; `radar_same_day` one, two. People are Priya, Marcus, Tom, Elena and Maya.
  - `mailCounts(now?: Date): Promise<Record<MailId, { sent: number; delivered: number; cameBack: number; turnedOff: number; bounced: number }>>` in `record.ts`: the last 30 days, one query
  - `sendSampleToSelf(adminUserId: string, id: MailId, caseId: string, deliver?: MailDeliver): Promise<{ ok: true } | { ok: false; error: string }>`
  - Actions `setMailModeAction({ id, mode })` and `sendMailSampleAction({ id, caseId })`, gated and parsed like `setManagedAiPausedAction`. Neither takes an address.

- [ ] **Step 1: Write the failing tests**

```ts
// samples.test.ts: every case of every live email, against the rules every email must meet
for (const id of MAIL_IDS.filter((m) => MAILS[m].state === "live")) for (const c of MAIL_CASES[id]!) {
  const mail = sampleMail(id, c.id)!;
  assert.ok(mail.html.length < 100_000 && mail.text.length > 0, `${id}/${c.id}`);
  assert.ok(!/Priya|Marcus|Tom|Elena/.test(mail.subject), "no name in a subject in this step");
}
// smoke-orbit-mail.ts
await sendSampleToSelf(ADMIN, "credits", "80", deliver);
t.check("a sample goes to the owner's own address", delivered.at(-1)!.to === "admin@x.test");
t.check("and is not in the record", (await rowsFor(ADMIN)).length === 0);
t.check("no address on file: says so", !(await sendSampleToSelf(NO_EMAIL, "credits", "80", deliver)).ok);
const counts = await mailCounts(now);
t.check("counts", JSON.stringify(counts.credits) === JSON.stringify({ sent: 3, delivered: 2, cameBack: 1, turnedOff: 1, bounced: 1 }));  // seeded; a fourth sent 31 days ago is left out
// smoke-admin-product-pages.ts
check("Emails lists all 19 and Radar's two", MAIL_IDS.every((id) => text.includes(MAILS[id].name)));
```

- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement.** Add `{ href: "/admin/product/emails", label: "Emails" }` to `PRODUCT_TABS`. The page lists the emails by group with name, when it goes, switch and five counts; choosing one (`?mail=`) opens its preview.
  - Live emails have a switch (Off, Operators only, Everyone), previews and "Send me this one". The others say, in place of the switch, "Not built yet", "Sent the old way for now" or "Sent by Clerk".
  - Previews: phone (390px) beside computer (680px), light or dark, a case picker, and the plain text. Orbit's pages refuse to be framed, so each preview is `<iframe sandbox="" srcDoc={html} title="…">`, not an address.
  - The switch and "Send me this one" save with the usual toasts. "Send me this one" is unavailable, with the reason, when `mailConfigured()` is false. A sample's "Turn it off" points to Settings and its message has no one-click header, so trying it can't turn off the owner's own emails.
- [ ] **Step 4: Run** the three tests with `smoke-admin-gate`, `smoke-admin-actions`, `smoke-admin-render`. Expected: pass.
- [ ] **Step 5: Look at it** in `next dev` at phone and computer width, light and dark: choose each email, each case, both themes, and flip a switch.
- [ ] **Step 6: Commit.** `git commit -m "feat(mail): an Emails page in the admin console"`

---

### Task 13: The privacy page

**Files:**
- Modify: `src/app/(site)/(docs)/privacy/page.tsx`, `src/lib/legal.ts` (`TERMS_VERSION`, `LEGAL_LAST_UPDATED`, a comment line), `scripts/legal-pages.lock.json`, `scripts/smoke-legal-pages.ts`

Everyone is asked to accept the terms again once, the next time they open Orbit. **Jason approves these words before the pull request opens.** They hold from the first day and still hold when the later emails arrive.

- [ ] **Step 1: Write the failing test** in `smoke-legal-pages.ts`: the page names every cookie the app sets (`orbit_attr`, `orbit_attr_last` and `MAIL_OPEN_COOKIE`), says "12 months" beside the email record, and lists the blocked address under what remains after deletion.
- [ ] **Step 2: Run it.** `npx tsx scripts/smoke-legal-pages.ts`. Expected: fails.
- [ ] **Step 3: Put the words in.**
  - *What we collect*, a new item: "**Email Orbit sends you.** Orbit can email you about your account, about something that stopped working, and about people in your network and why it may be time to write. Those can name people on your list, by first name in the subject, and can show their photo through a private link that works for 90 days. For each of these, Orbit keeps which one it was, when it went, whether it was delivered, bounced or was reported as spam, whether you then turned those emails off from a link in one of them, and whether it brought you back within a day. It keeps neither the subject nor the text, and does not record whether you opened it. Emails you could get again have a link that turns them off, except the ones about payments, your plan and signing in, and replies to feedback you sent."
  - *Cookies*, after the sentence on `orbit_attr` expiring: "When you open Orbit from a link in one of its emails, a cookie, `orbit_mail`, holds a signed id of that email for up to a day, so Orbit can count that the email brought you back. It is removed as soon as it is counted."
  - *Cookies*, right after that: "A few more hold small things: whether your sidebar is open, your time zone and a random id for your vote on the waitlist's poll, for a year, and what is needed to finish connecting an account or moving between pages, for ten minutes at most." (Older cookies the page never mentioned. Added now so nobody is asked to accept new terms twice.)
  - *What we collect*, at the end of "Account information": "Orbit also notes when you last used it yourself, in the app, the browser extension or a connected assistant, so it can tell when you have been away."
  - *Cookies*, the last paragraph's first sentence becomes: "For email Orbit sends through its email provider, Resend, Resend reports back when a message is delivered, bounces or is marked as spam. Orbit notes that on its record of the email. When an address bounces for good, or an email from Orbit's Resend account is reported as spam, Orbit stops sending that address the account and network emails described under What we collect, and takes it off its waitlist mailings. To do that it keeps a one-way hash of the address and the reason, with no end date, even if the address has no Orbit account: someone you emailed through outreach, for example." The rest of that paragraph, on outreach, stays.
  - *Retention*, with the other records: "The record of emails Orbit sent you is deleted after 12 months, and with your account."
  - *Retention*, in "What remains": "a one-way hash of your email address and the reason, if an email to it bounced for good or was reported as spam, so Orbit stops sending it emails about your account and your network;"
  - *Resend*: "Email Orbit sends on its own behalf: emails about your account, AI credits and Radar, the waitlist confirmation, and outreach campaigns you send from Orbit. Email you write to a person goes from your own Gmail or Outlook instead. Resend reports back when a message is delivered, bounces or is marked as spam and, for outreach sent through Orbit's Resend account, when it was first opened and first clicked. See Cookies, storage & analytics."
- [ ] **Step 4: Move the date and version** to the day it ships, then `npx tsx scripts/smoke-legal-pages.ts --update && npx tsx scripts/smoke-legal-pages.ts`. Expected: pass.
- [ ] **Step 5: Commit.** `git commit -m "docs(privacy): what Orbit keeps about the emails it sends"`

---

### Task 14: The whole thing

- [ ] **Step 1: Everything together.** `npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm run test:check`, then `npm test` (about 40 minutes here; nothing else heavy at the same time). Expected: only failures that main also has on Windows; compare messages for any doubt.
- [ ] **Step 2: No new import cycles.** `npx --yes madge@8.0.0 --circular --json src` against `scripts/cycles.baseline.json` (`npm run check:cycles` does not run on Windows).
- [ ] **Step 3: One sender.** `grep -rn 'emails.send(' src` finds `orbit-mail/resend.ts` and the senders this step leaves alone (interest list, invites, letters, feedback replies, contact form, Outreach), and nothing in `credits/` or `radar/`.
- [ ] **Step 4: The link, for real.** In `next dev`, open a `/api/mail/open` link: the page opens, the address bar shows only its path, and the next `/api/presence` answer clears the cookie.
- [ ] **Step 5: Check `SCHEMA_VERSION`** against every open branch, then report to Jason with screenshots and the words from Task 13. Push and pull request only on Jason's word.

**From Jason before it ships:** a yes to the words in Task 13, and whether open and click tracking is on for the domain in Resend. If it is, Resend puts a hidden pixel in every email, so it has to be off before the page says Orbit doesn't record opens.

**With Jason, once it is live** (needs a real inbox): "Send me this one" for each case into Gmail, Apple Mail and Outlook, light and dark, phone and computer. In Resend: turn on the `email.bounced`, `email.complained`, `email.delivered` and `email.suppressed` webhook events. Set `ORBIT_MAIL_REPLY_TO` once there is an inbox for replies.

## Not in this step

- Previews of emails that aren't built, and the cases they need (no first name, no photo): each arrives with its email. The page lists all 19 from the start.
- Sending groups 2 and 3 before group 1 when Resend is busy: step 4, with the single job. Until then a busy answer is waited out once, and the next run tries again.
- "Emails from Orbit" in Settings, and the page behind the link without signing in: step 2. Until then "Choose what Orbit sends you" opens Settings.
- Interest-list mail, invites, letters and feedback replies keep their own senders until step 6, so a blocked address does not stop those yet.
- Undoing a block. A new address clears it; taking an address off the list by hand can be added if anyone needs it.
- "Jason from Orbit" as a sender: it starts with Welcome in step 4.

## Found while building, for the later steps

- **Step 3 (receipts):** add receipts to the bell's two sentences about a blocked address. Give operators a way to lift a block first; Resend's own suppression list needs clearing too. The credits email writes its reset date in UTC, so it can be a day off.
- **Step 4 (Welcome and the single job):**
  - "Could not tell" must mean "don't send": `isHeldByStealth` lets mail through when Clerk fails.
  - An email sent once ever needs a mark that outlives both "Delete data" and the 12 months `orbit_emails` rows are kept.
  - Group 1 has no order of its own: the first to claim the day wins.
  - `last_used_at` can be empty for accounts made between its seed and the merge. Read that as unknown, not away. `presence.ts` writes it too and swallows its errors, so warn there.
  - An email sent from an event needs the scheduled run behind it, for when Resend is busy.
- **Invites, the interest list and "Account deleted":** `MailJob` reaches only accounts with a settings row, so these need an address given to it. The old senders don't check blocked addresses until they move.
- **Outreach:** it sends from the same address and relies on Resend's open and click tracking, which is set for a whole domain. Move it to its own subdomain before that tracking is on again.

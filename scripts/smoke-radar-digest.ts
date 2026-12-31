/**
 * Radar's Monday email: the window, the week claim, the message, and the off switch.
 *
 * On a throwaway PGlite, through the real email engine with a recorder in Resend's place, so
 * nothing is sent. Checks:
 *   - the clock: ISO weeks at year edges, and each zone's Monday 06:00–09:00 (Auckland's is
 *     Sunday evening in UTC, which is why the cron runs Sundays too);
 *   - who gets one: only the email on, not paused, active this month, holding a card for
 *     today or soon, and only in their own window;
 *   - at most once a week: a second run is a no-op, of two at once only one sends, a send
 *     Resend refused is retried the next hour, and a week the old code stamped is left alone;
 *   - the marks on the account: written once the email has gone, never over a newer one, and
 *     one that can't be saved costs no second email;
 *   - the message: names stay out of the subject, every string is escaped, every link is
 *     the app's own, and the drafts count is there;
 *   - web finds: each is in the email once, under one heading, as a row or counted;
 *   - the off switch: a signed token turns it off, a forged or never-issued one does not,
 *     and the link's GET changes nothing (mail scanners fetch every link);
 *   - the timezone capture refuses a zone this runtime does not know;
 *   - the route stands down while Radar is coming soon, and once released stops short of
 *     claiming anyone while Resend is not configured.
 *
 * The clock is fixed years ahead so accounts other scripts leave in the shared database are
 * never "active this month" here. Leaves nothing behind.
 *
 * Run: npx tsx scripts/smoke-radar-digest.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../src/db";
import { contacts, cronRuns, errorEvents, orbitEmails, radarOpportunities, radarRuns, recommendations, userSettings } from "../src/db/schema";
import { getAppBaseUrl } from "../src/lib/app-url";
import { mailLink } from "../src/lib/orbit-mail/links";
import type { MailMessage } from "../src/lib/orbit-mail/resend";
import { createMailer, type MailReport, type Mailer } from "../src/lib/orbit-mail/send";
import { buildRadarDigestEmail, radarDigestSubject } from "../src/lib/radar/digest-email";
import {
  captureRadarTimeZone,
  hashRadarDigestToken,
  inDigestWindow,
  isoWeekOf,
  localClock,
  loadDigestContent,
  openDigestZones,
  radarDigestUnsubscribeToken,
  readRadarDigestUnsubscribeToken,
  sendRadarDigests,
  unsubscribeRadarDigest,
} from "../src/lib/radar/digest";
import { scoreOpportunityFind } from "../src/lib/radar/opportunity-score";
import { DEFAULT_COMING_SOON_KEYS } from "../src/lib/surfaces";
import { ensureUserSettings } from "../src/lib/user-settings";

const PREFIX = "smoke-radar-digest-";
const U = {
  utc: `${PREFIX}utc`,
  auckland: `${PREFIX}auckland`,
  off: `${PREFIX}off`,
  idle: `${PREFIX}idle`,
  later: `${PREFIX}later`,
  paused: `${PREFIX}paused`,
  flaky: `${PREFIX}flaky`,
  /** Never turned Radar on (schema v225): no email, even with a card. */
  neverOn: `${PREFIX}never-on`,
  /** Radar on, a card, but this week's plan was never built (Radar revision PR 4). */
  noPlan: `${PREFIX}no-plan`,
  /** Web finds this week and nobody to message. */
  finds: `${PREFIX}finds`,
  oneAndFinds: `${PREFIX}one-and-finds`,
  /** People, some of them in the lane the finds go in, and more finds than there is room for. */
  mixed: `${PREFIX}mixed`,
  /** Five people, and a find for today that no row is left for. */
  full: `${PREFIX}full`,
  /** The code before the engine has already sent this week's. */
  stamped: `${PREFIX}stamped`,
  /** Cards that go between the list and the send. */
  gone: `${PREFIX}gone`,
  /** The record says sent, the account does not. */
  recorded: `${PREFIX}recorded`,
  /** An account whose week can't be saved. */
  stuck: `${PREFIX}stuck`,
};
const USERS = Object.values(U);
/** Monday 3 March 2031, ISO week 10. */
const MONDAY_7_UTC = new Date("2031-03-03T07:00:00Z");
const WEEK = "2031-W10";
const DAY = 86_400_000;

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function reset() {
  const db = await getDb();
  // Contacts cascade to recommendations.
  await db.delete(contacts).where(inArray(contacts.userId, USERS));
  await db.delete(radarRuns).where(inArray(radarRuns.userId, USERS));
  await db.delete(radarOpportunities).where(inArray(radarOpportunities.userId, USERS));
  await db.delete(orbitEmails).where(inArray(orbitEmails.userId, USERS));
  await db.delete(errorEvents).where(inArray(errorEvents.userId, USERS));
  await db.delete(userSettings).where(inArray(userSettings.userId, USERS));
}

async function account(
  userId: string,
  opts: { tz?: string | null; enabled?: boolean; paused?: boolean; off?: boolean; activeDaysAgo?: number; email?: string; noPlan?: boolean } = {}
) {
  const db = await getDb();
  await ensureUserSettings(userId);
  await db
    .update(userSettings)
    .set({
      email: opts.email ?? `${userId}@example.com`,
      radarDigestTz: opts.tz ?? null,
      radarDigestEnabled: opts.enabled === false ? 0 : 1,
      radarPaused: opts.paused ? 1 : 0,
      radarEnabledAt: opts.off ? null : MONDAY_7_UTC,
      radarDigestLastWeek: null,
      radarDigestUnsubTokenHash: null,
      lastActiveAt: new Date(MONDAY_7_UTC.getTime() - (opts.activeDaysAgo ?? 1) * DAY),
    })
    .where(eq(userSettings.userId, userId));
  // The email is about this week's plan, so it waits for the weekly build. Real time, not the
  // smoke's clock: the query compares against the database's now().
  if (!opts.noPlan) {
    await db.insert(radarRuns).values({ userId, trigger: "schedule", status: "ok", startedAt: new Date(Date.now() - 60 * 60 * 1000), stats: { mode: "weekly" } });
  }
}

async function card(
  userId: string,
  name: string,
  seed: Partial<typeof recommendations.$inferInsert> = {}
): Promise<string> {
  const db = await getDb();
  const [contact] = await db.insert(contacts).values({ userId, fullName: name, company: "Acme" }).returning();
  const [row] = await db
    .insert(recommendations)
    .values({
      userId,
      contactId: contact!.id,
      kind: "reconnect",
      score: 40,
      bucket: "today",
      // Real time, not the smoke's clock: the query compares against the database's now().
      expiresAt: new Date(Date.now() + 30 * DAY),
      inputsHash: "h1",
      reasons: [{ code: "dormant", label: "Quiet for 7 months", points: 30 }],
      ...seed,
    })
    .returning();
  return row!.id;
}

async function main() {
  await reset();
  const db = await getDb();

  console.log("the clock");
  check("ISO week of a mid-year Monday", isoWeekOf("2026-09-28") === "2026-W40", isoWeekOf("2026-09-28"));
  check("1 Jan 2027 belongs to 2026's last week", isoWeekOf("2027-01-01") === "2026-W53", isoWeekOf("2027-01-01"));
  check("4 Jan 2021 is week 1", isoWeekOf("2021-01-04") === "2021-W01", isoWeekOf("2021-01-04"));
  check("29 Dec 2025 is 2026's week 1", isoWeekOf("2025-12-29") === "2026-W01", isoWeekOf("2025-12-29"));
  check("the smoke's Monday is week 10", isoWeekOf(localClock(MONDAY_7_UTC, "UTC").ymd) === WEEK);
  const sundayEveningUtc = new Date("2031-03-02T18:00:00Z");
  check("Auckland's Monday 07:00 is Sunday evening in UTC", inDigestWindow(sundayEveningUtc, "Pacific/Auckland"));
  check("…and not in UTC's window", !inDigestWindow(sundayEveningUtc, "UTC"));
  check("UTC's Monday 07:00 is in UTC's window", inDigestWindow(MONDAY_7_UTC, "UTC"));
  check("…but Monday 20:00 in Auckland is not", !inDigestWindow(MONDAY_7_UTC, "Pacific/Auckland"));
  check("Los Angeles opens at Monday 15:00 UTC", inDigestWindow(new Date("2031-03-03T15:30:00Z"), "America/Los_Angeles"));
  check("09:00 local is already closed", !inDigestWindow(new Date("2031-03-03T09:00:00Z"), "UTC"));
  const open = openDigestZones(sundayEveningUtc, ["UTC", "Pacific/Auckland", "America/Los_Angeles", "Not/AZone"]);
  check(
    "open zones on Sunday evening UTC: Auckland alone, in Monday's week",
    open.size === 1 && JSON.stringify(open.get(WEEK)) === JSON.stringify(["Pacific/Auckland"]),
    JSON.stringify([...open])
  );

  console.log("\nthe unsubscribe token");
  {
    const token = radarDigestUnsubscribeToken(U.utc);
    check("a token names its account", readRadarDigestUnsubscribeToken(token) === U.utc);
    const [id, mac] = token.split(".");
    const forged = `${Buffer.from(U.off).toString("base64url")}.${mac}`;
    check("another account's id under this MAC is refused", readRadarDigestUnsubscribeToken(forged) === null);
    check("a tampered MAC is refused", readRadarDigestUnsubscribeToken(`${id}.${mac!.slice(1)}x`) === null);
    check("junk is refused", readRadarDigestUnsubscribeToken("nope") === null && readRadarDigestUnsubscribeToken(null) === null);
    check("the token is the same every week", radarDigestUnsubscribeToken(U.utc) === token);
  }

  console.log("\nthe message");
  {
    const content = {
      total: 7,
      drafts: 2,
      people: [
        { id: "rec<1>", name: "Ada <script>alert(1)</script>", kind: "reconnect" as const, company: "Acme & Co", line: "Quiet for 7 months", hasDraft: true },
        { id: "rec2", name: "Grace", kind: "heads_up" as const, company: null, line: "x".repeat(400), hasDraft: false },
      ],
    };
    const base = getAppBaseUrl();
    const off = `${base}/api/radar/digest/unsubscribe?token=t`;
    const email = buildRadarDigestEmail(content, { link: (path) => mailLink(null, path), turnOffUrl: off });
    check("the subject counts, and names nobody", email.subject === "2 drafts ready · 7 people worth a message this week", email.subject);
    check("a subject without drafts", radarDigestSubject({ total: 1, drafts: 0 }) === "1 person worth a message this week");
    check("names are escaped", !email.html.includes("<script>") && email.html.includes("&lt;script&gt;"));
    check("companies are escaped", email.html.includes("Acme &amp; Co"));
    const hrefs = [...email.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
    check("every link is the app's own", hrefs.length > 0 && hrefs.every((h) => h.startsWith(`${base}/`)), hrefs.join(" "));
    check("the headline and the count line are there", email.html.includes(">Your week on Radar</h1>") && email.html.includes("7 people worth a message · 2 drafts ready to review"));
    check("each person links to their card", email.html.includes("/radar?focus=rec%3C1%3E"));
    check("a long line is clipped", !email.html.includes("x".repeat(200)));
    check("the text part carries the off switch", email.text.includes(`Turn it off: ${off}`) && email.turnOffUrl === off);
    check("and says how many others", email.text.includes("Open Radar · 5 others"));
    check("its switch is chosen under Notifications", email.text.includes(`Choose what Orbit sends you: ${base}/settings#settings-notifications`));
  }

  console.log("\nwho gets one, and when");
  await account(U.utc, { tz: null });
  await account(U.auckland, { tz: "Pacific/Auckland" });
  await account(U.off, { tz: "UTC", enabled: false });
  await account(U.idle, { tz: "UTC", activeDaysAgo: 40 });
  await account(U.later, { tz: "UTC" });
  await account(U.paused, { tz: "UTC", paused: true });
  await account(U.flaky, { tz: "UTC", enabled: false });
  await account(U.neverOn, { tz: "UTC", off: true });
  await account(U.noPlan, { tz: "UTC", noPlan: true });
  const utcCard = await card(U.utc, "Ada Lovelace", {
    aiNote: { why: "She asked about your launch", opener: "o", inputsHash: "h1", generatedAt: "2031-03-01T00:00:00Z" },
    draft: { body: "Hi Ada", channel: "email", inputsHash: "h1", generatedAt: "2031-03-01T00:00:00Z" },
  });
  await card(U.utc, "Grace Hopper", { bucket: "soon", score: 30, aiNote: { why: "stale note", opener: "o", inputsHash: "old", generatedAt: "x" } });
  await card(U.utc, "Snoozed Sam", { status: "snoozed" });
  await card(U.auckland, "Kiri");
  await card(U.off, "Off Olly");
  await card(U.idle, "Idle Ida");
  await card(U.later, "Later Lee", { bucket: "later" });
  await card(U.paused, "Paused Pat");
  await card(U.neverOn, "Never Nia");
  await card(U.noPlan, "Planless Pia");

  await account(U.stamped, { tz: "UTC" });
  await db.update(userSettings).set({ radarDigestLastWeek: WEEK }).where(eq(userSettings.userId, U.stamped));
  await card(U.stamped, "Stamped Stan");

  const sent: MailMessage[] = [];
  /** Addresses Resend says no to. */
  const refusing = new Set<string>();
  const deliver = async (m: MailMessage) => {
    if (refusing.has(m.to)) return { ok: false as const, error: "rate limited", refused: true };
    sent.push(m);
    return { ok: true as const, id: null };
  };
  // Recorded here, not in error_events: a real `resend.rejected` row would open an alert in
  // any ops smoke sharing this database.
  const reported: Parameters<MailReport>[0][] = [];
  const report: MailReport = async (f) => {
    reported.push(f);
  };
  const mailerAt = (at: Date) => createMailer({ deliver, report, now: () => at, gapMs: 0 });
  const runAt = (at: Date, budgetMs?: number) => sendRadarDigests(at, { mailer: mailerAt(at), budgetMs });
  const settingsOf = async (userId: string) => (await db.select().from(userSettings).where(eq(userSettings.userId, userId)))[0]!;
  const mailRows = (userId: string) => db.select().from(orbitEmails).where(eq(orbitEmails.userId, userId));
  // Two at once, as when a run and its continuation overlap.
  const [first, overlapping] = await Promise.all([runAt(MONDAY_7_UTC), runAt(MONDAY_7_UTC)]);
  const mine = sent.filter((m) => m.to.startsWith(PREFIX));
  check("Monday 07:00 UTC: only the UTC account with the email on, active, and a card today", mine.length === 1 && mine[0]!.to === `${U.utc}@example.com`, mine.map((m) => m.to).join(","));
  check("an account whose week's plan was never built gets no email", !mine.some((m) => m.to === `${U.noPlan}@example.com`));
  check("only one of two overlapping runs sends", sent.filter((m) => m.to === `${U.utc}@example.com`).length === 1);
  check("already sent by the old code this week: nothing", !sent.some((m) => m.to === `${U.stamped}@example.com`));
  check("the run's stats agree", first.sent + overlapping.sent === 1 && first.failed + overlapping.failed === 0 && first.claimed + overlapping.claimed === 1, JSON.stringify([first, overlapping]));
  check("the record holds the ISO week", (await mailRows(U.utc)).map((r) => `${r.mail} ${r.occasion} ${r.status}`).join() === `radar_monday ${WEEK} sent`);
  const msg = mine[0]!;
  check("its subject counts the draft and both live cards", msg.subject === "1 draft ready · 2 people worth a message this week", msg.subject);
  check("today's card comes first, with the AI note's line", msg.text.indexOf("Ada Lovelace") < msg.text.indexOf("Grace Hopper") && msg.text.includes("She asked about your launch"));
  check("a stale AI note is not used; the lead reason is", !msg.text.includes("stale note") && msg.text.includes("Quiet for 7 months"));
  check("a snoozed card is left out", !msg.text.includes("Snoozed Sam"));
  check("its card link is there", msg.text.includes(`to=${encodeURIComponent(`/radar?focus=${utcCard}`)}`));
  const [claimed] = await db.select().from(userSettings).where(eq(userSettings.userId, U.utc));
  check("the week is stamped", claimed?.radarDigestLastWeek === WEEK, String(claimed?.radarDigestLastWeek));
  check("the token's hash is recorded", claimed?.radarDigestUnsubTokenHash === hashRadarDigestToken(radarDigestUnsubscribeToken(U.utc)));

  sent.length = 0;
  await runAt(new Date(MONDAY_7_UTC.getTime() + 3_600_000));
  check("the next hour's run sends nobody a second one", sent.filter((m) => m.to.startsWith(PREFIX)).length === 0);

  sent.length = 0;
  await runAt(new Date("2031-03-02T18:00:00Z"));
  const nz = sent.filter((m) => m.to.startsWith(PREFIX));
  check("Sunday 18:00 UTC: Auckland's Monday morning, Auckland alone", nz.length === 1 && nz[0]!.to === `${U.auckland}@example.com`, nz.map((m) => m.to).join(","));

  console.log("\na refused send");
  {
    await card(U.flaky, "Flaky Flo");
    await db
      .update(userSettings)
      .set({ radarDigestEnabled: 1, radarDigestLastWeek: "2031-W09" })
      .where(eq(userSettings.userId, U.flaky));
    refusing.add(`${U.flaky}@example.com`);
    const refused = await runAt(MONDAY_7_UTC);
    const row = await settingsOf(U.flaky);
    check("Resend refusing marks it failed", refused.failed === 1 && refused.claimed === 1, JSON.stringify(refused));
    check("and leaves the week as it was, so the next hour retries", row.radarDigestLastWeek === "2031-W09", String(row.radarDigestLastWeek));
    check("Resend's reason is recorded, once", reported.length === 1 && reported[0]!.mail === "radar_monday" && reported[0]!.error === "rate limited", JSON.stringify(reported));
    refusing.clear();
    sent.length = 0;
    await runAt(new Date(MONDAY_7_UTC.getTime() + 3_600_000));
    check("the next hour sends it", sent.some((m) => m.to === `${U.flaky}@example.com`));
    check("…and then stamps the week", (await settingsOf(U.flaky)).radarDigestLastWeek === WEEK);
  }

  console.log("\nthe cards go before the send");
  {
    await account(U.gone, { tz: "UTC" });
    await card(U.gone, "Gone Gina");
    const real = mailerAt(MONDAY_7_UTC);
    const mailer: Mailer = {
      async send(job) {
        if (job.userId === U.gone) await db.delete(recommendations).where(eq(recommendations.userId, U.gone));
        return real.send(job);
      },
    };
    sent.length = 0;
    const out = await sendRadarDigests(MONDAY_7_UTC, { mailer });
    check("nothing to mention: no email, counted as empty", out.claimed === 1 && out.empty === 1 && out.sent === 0 && sent.length === 0, JSON.stringify(out));
    check("…and neither a stamp nor a record", (await settingsOf(U.gone)).radarDigestLastWeek === null && (await mailRows(U.gone)).length === 0);
  }

  console.log("\nthe marks");
  {
    // As an email whose run died leaves things: a record, and no mark.
    await account(U.recorded, { tz: "UTC" });
    await card(U.recorded, "Recorded Rae");
    await db.insert(orbitEmails).values({ userId: U.recorded, mail: "radar_monday", mailGroup: 1, occasion: WEEK, localDay: "2031-03-03", status: "sent" });
    sent.length = 0;
    await db.update(userSettings).set({ radarDigestLastWeek: "2031-W11" }).where(eq(userSettings.userId, U.recorded));
    const newer = await runAt(MONDAY_7_UTC);
    check("an older week never replaces a newer mark", (await settingsOf(U.recorded)).radarDigestLastWeek === "2031-W11");
    check("…and an email already on record isn't counted as claimed", newer.claimed === 0 && sent.length === 0, JSON.stringify(newer));
    await db.update(userSettings).set({ radarDigestLastWeek: null }).where(eq(userSettings.userId, U.recorded));
    await runAt(MONDAY_7_UTC);
    check("an email on record with no mark gets the mark, not a second copy", (await settingsOf(U.recorded)).radarDigestLastWeek === WEEK && sent.length === 0);

    await account(U.stuck, { tz: "UTC" });
    await card(U.stuck, "Stuck Sue");
    await db.execute(sql.raw(`ALTER TABLE user_settings ADD CONSTRAINT smoke_radar_stuck CHECK (user_id <> '${U.stuck}' OR radar_digest_last_week IS NULL)`));
    const real = console.error;
    const lines: string[] = [];
    console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    const out = await runAt(MONDAY_7_UTC).finally(() => (console.error = real));
    await db.execute(sql`ALTER TABLE user_settings DROP CONSTRAINT smoke_radar_stuck`);
    check("a mark that can't be saved doesn't end the run", out.sent === 1 && out.failed === 0, JSON.stringify(out));
    check("…is reported without the address", /job\.radar\.digest/.test(lines.join()) && !lines.join().includes("@"), lines.join());
    sent.length = 0;
    await runAt(MONDAY_7_UTC);
    check("…and costs no second email", sent.length === 0 && (await settingsOf(U.stuck)).radarDigestLastWeek === WEEK);
  }

  console.log("\nweb finds");
  {
    // 00:30 UTC three days from now: the evening before in New York.
    const evening = new Date(new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10) + "T00:30:00Z");
    // The furthest off, so the one of the six that gets no row.
    const lastEvent = new Date(evening.getTime() + 6 * DAY);
    const dayIn = (timeZone: string, date = lastEvent) => date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone });
    for (const u of [U.finds, U.oneAndFinds]) {
      await account(u, { tz: "America/New_York" });
      await db.insert(radarOpportunities).values(
        Array.from({ length: 6 }, (_, i) => {
          const startsAt = i === 0 ? evening : new Date(evening.getTime() + (i + 1) * DAY);
          return { userId: u, kind: "event" as const, title: i === 0 ? "Evening Meetup" : `Event ${i}`, startsAt, expiresAt: startsAt, dedupeKey: `e${i}`, ...scoreOpportunityFind({ kind: "event", startsAt, now: new Date() }) };
        })
      );
    }
    await card(U.oneAndFinds, "Ada Solo");
    sent.length = 0;
    await runAt(new Date("2031-03-03T12:00:00Z"));
    const only = sent.find((m) => m.to === `${U.finds}@example.com`);
    const withOne = sent.find((m) => m.to === `${U.oneAndFinds}@example.com`);
    check("an account with finds and nobody to message still gets its Monday email", Boolean(only));
    check("  which counts opportunities, not people", only?.subject === "6 opportunities on Radar this week" && !/people|person/.test(only.text), `${only?.subject}\n${only?.text}`);
    check("one person and six events is one person", withOne?.subject === "1 person worth a message this week" && !/And \d+ other/.test(withOne.text), `${withOne?.subject}\n${withOne?.text}`);
    check("an evening event is on its own day, not UTC's", Boolean(only?.text.includes(`Event 5 · ${dayIn("America/New_York")}`)) && !only?.text.includes(dayIn("UTC")), only?.text);
    check("the finds without a row are one that opens Radar", Boolean(only?.text.includes("to=%2Fradar\n")), only?.text);
    const count = (text: string | undefined, what: string) => (text ?? "").split(what).length - 1;
    const titles = ["Evening Meetup", ...[1, 2, 3, 4].map((i) => `Event ${i}`)];
    check("  and the five with a row are listed once", titles.every((title) => count(only?.text, title) === 1 && count(only?.html, title) === 1), only?.text);
    await db.update(userSettings).set({ radarDigestEnabled: 0 }).where(inArray(userSettings.userId, [U.finds, U.oneAndFinds]));

    // Read and built directly: who gets the email is not the question here.
    const emailFor = async (userId: string) => {
      const content = (await loadDigestContent(userId, "UTC"))!;
      return { content, email: buildRadarDigestEmail(content, { link: (path) => mailLink(null, path), turnOffUrl: "https://orbit.example/u" }) };
    };
    const found = (userId: string, kind: "event" | "program" | "person", title: string, inDays: number) => {
      const at = new Date(Date.now() + inDays * DAY);
      const when = kind === "event" ? { startsAt: at, expiresAt: at } : { expiresAt: at };
      return { userId, kind, title, ...when, dedupeKey: title, ...scoreOpportunityFind({ kind, ...when, now: new Date() }) };
    };
    for (const u of [U.mixed, U.full]) await account(u, { tz: "UTC" });
    await card(U.mixed, "Path Pam", { kind: "warm_path", bucket: "soon" });
    await card(U.mixed, "Quiet Quin", { bucket: "soon" });
    const firstTwo = [found(U.mixed, "event", "Climate Meetup", 10), found(U.mixed, "program", "Design Fellowship", 10)];
    await db.insert(radarOpportunities).values(firstTwo);
    const once = (email: { html: string; text: string }, ...what: string[]) =>
      count(email.text, "OPPORTUNITIES") === 1 && count(email.html, ">Opportunities</h2>") === 1 && what.every((w) => count(email.text, w) === 1 && count(email.html, w) === 1);
    const roomy = await emailFor(U.mixed);
    check("a warm path, an event and a program: one heading, each once, nothing counted twice", once(roomy.email, "Path Pam", "Climate Meetup", "Design Fellowship") && !/\d+ (more )?(event|program)/.test(roomy.email.text), roomy.email.text);

    await db.insert(radarOpportunities).values([found(U.mixed, "event", "Spring Fair", 30), found(U.mixed, "event", "Summer Fair", 60), found(U.mixed, "program", "Late Grant", 60)]);
    const tight = await emailFor(U.mixed);
    const rows = tight.content.people.filter((p) => p.find).length;
    const left = tight.content.finds!;
    check("more finds than rows: every one is a row or counted, and none is both", rows === 3 && left.events + left.programs + left.people === 2 && left.total === 5, JSON.stringify(tight.content));
    check("  in one section, each title at most once", once(tight.email, "Path Pam", "Climate Meetup", "Design Fellowship") && ["Spring Fair", "Summer Fair", "Late Grant"].every((title) => count(tight.email.text, title) <= 1), tight.email.text);

    for (const n of [1, 2, 3, 4, 5]) await card(U.full, `Full Fay ${n}`, { bucket: "soon" });
    await db.insert(radarOpportunities).values(found(U.full, "event", "Tomorrow Meetup", 1));
    const crowded = await emailFor(U.full);
    check("a find for today that five people leave no row for is still named", crowded.content.people.length === 5 && !crowded.content.people.some((p) => p.find) && once(crowded.email, `Tomorrow Meetup · ${dayIn("UTC", new Date(Date.now() + DAY))}`), crowded.email.text);
  }

  console.log("\nthe budget");
  {
    await db.update(userSettings).set({ radarDigestLastWeek: null }).where(eq(userSettings.userId, U.flaky));
    sent.length = 0;
    const out = await runAt(MONDAY_7_UTC, 0);
    check("no time left: nothing claimed, and the run says so", out.budgetExhausted && out.claimed === 0 && sent.length === 0, JSON.stringify(out));
  }

  console.log("\nthe off switch");
  {
    const { GET, POST } = await import("../src/app/api/radar/digest/unsubscribe/route");
    const token = radarDigestUnsubscribeToken(U.utc);
    const url = `https://app.example/api/radar/digest/unsubscribe?token=${encodeURIComponent(token)}`;
    const get = await GET(new NextRequest(url));
    let [row] = await db.select().from(userSettings).where(eq(userSettings.userId, U.utc));
    check("GET asks, and changes nothing", get.status === 200 && (await get.text()).includes('method="post"') && row?.radarDigestEnabled === 1);
    const post = await POST(new NextRequest(url, { method: "POST" }));
    [row] = await db.select().from(userSettings).where(eq(userSettings.userId, U.utc));
    check("POST turns it off", post.status === 200 && row?.radarDigestEnabled === 0, `${post.status} ${row?.radarDigestEnabled}`);
    check("turning it off is counted on the email", (await mailRows(U.utc)).some((r) => r.turnedOffAt !== null));
    check("a second click is still fine", await unsubscribeRadarDigest(token));
    check("a token for an account never sent one does nothing", !(await unsubscribeRadarDigest(radarDigestUnsubscribeToken(U.later))));
    const forged = await POST(new NextRequest(`https://app.example/api/radar/digest/unsubscribe?token=${U.later}.abc`, { method: "POST" }));
    check("a forged token is a 404", forged.status === 404);
    const missing = await POST(new NextRequest("https://app.example/api/radar/digest/unsubscribe", { method: "POST" }));
    check("no token is a 400", missing.status === 400);
    sent.length = 0;
    await db.update(userSettings).set({ radarDigestLastWeek: null }).where(eq(userSettings.userId, U.utc));
    // Without the record too, or that alone would hold the email back.
    await db.delete(orbitEmails).where(eq(orbitEmails.userId, U.utc));
    await runAt(MONDAY_7_UTC);
    check("once off, no email even with the week unclaimed", !sent.some((m) => m.to === `${U.utc}@example.com`));
  }

  console.log("\nthe timezone capture");
  {
    await captureRadarTimeZone(U.later, "Mars/Olympus_Mons");
    let [row] = await db.select().from(userSettings).where(eq(userSettings.userId, U.later));
    check("an unknown zone is refused", row?.radarDigestTz === "UTC", String(row?.radarDigestTz));
    await captureRadarTimeZone(U.later, "'; DROP TABLE users; --");
    [row] = await db.select().from(userSettings).where(eq(userSettings.userId, U.later));
    check("so is anything that isn't a zone", row?.radarDigestTz === "UTC");
    await captureRadarTimeZone(U.later, "America/New_York");
    [row] = await db.select().from(userSettings).where(eq(userSettings.userId, U.later));
    check("a real zone is kept", row?.radarDigestTz === "America/New_York");
  }

  console.log("\nthe route");
  {
    const started = new Date();
    process.env.CRON_SECRET = "smoke-radar-digest-secret";
    const { POST } = await import("../src/app/api/radar/digest/route");
    const res = await POST(
      new Request("https://app.example/api/radar/digest", {
        method: "POST",
        headers: { Authorization: "Bearer smoke-radar-digest-secret" },
      })
    );
    const body = (await res.json()) as { standDown?: boolean; notConfigured?: boolean };
    if (DEFAULT_COMING_SOON_KEYS.has("page.radar")) {
      check("while Radar is coming soon, the route sends nobody anything", res.status === 200 && body.standDown === true, JSON.stringify(body));
    } else {
      // Released: the gate lets the run through, and with no Resend key (smoke/_env removes
      // it) it stops before claiming anyone's week, so no week is spent on an unsendable email.
      check("once released, the route gets past the gate", res.status === 200 && body.standDown !== true, JSON.stringify(body));
      check("and without Resend it claims nobody's week", body.notConfigured === true, JSON.stringify(body));
    }
    await db.delete(cronRuns).where(and(eq(cronRuns.job, "radar.digest"), gte(cronRuns.startedAt, started)));
    delete process.env.CRON_SECRET;
  }

  await reset();
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll Radar digest checks passed.");
}

run(main);

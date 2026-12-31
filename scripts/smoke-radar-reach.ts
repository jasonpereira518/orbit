/**
 * How Radar reaches people (Radar revision PR 9b): same-day alerts, push, the emails, the bell
 * and the dashboard briefing.
 *
 *   - Only Today items alert, only in the person's waking hours, at most two cards a local day,
 *     and never twice for the same card.
 *   - The same-day email goes out at most once a day, only with its switch on; a refused send
 *     leaves the day unmarked. It says only what is still on Radar when it is written, and it
 *     gives way to Monday's email. Its one-click link turns off that email and nothing else,
 *     and links sent before the engine still work.
 *   - An alert that reached nobody is given back and tried again; one that may have is not.
 *     One person's error costs nobody else theirs.
 *   - A push never names anyone; a subscription the push service says is gone is deleted.
 *   - The Monday email groups the week by Today and lane and counts the web finds.
 *   - The bell counts Today's moments; the briefing leads with them.
 *
 * Writes to local PGlite. Run: npx tsx scripts/smoke-radar-reach.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { inspect } from "node:util";
import { eq, like, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../src/db";
import { errorEvents, orbitEmails, pushSubscriptions, radarOpportunities, radarRuns, rateLimitBuckets, recommendations, userSettings } from "../src/db/schema";
import { getAppBaseUrl } from "../src/lib/app-url";
import { mailLink } from "../src/lib/orbit-mail/links";
import type { MailMessage } from "../src/lib/orbit-mail/resend";
import { createMailer, type MailReport, type Mailer } from "../src/lib/orbit-mail/send";
import { loadNotificationPanel } from "../src/lib/notification-panel";
import { parsePushSubscription, type PushTransport } from "../src/lib/push";
import { buildRadarDigestEmail, buildRadarMomentEmail, digestSections, type DigestFinds, type DigestPerson } from "../src/lib/radar/digest-email";
import { radarMomentUnsubscribeUrl, sendRadarDigests, unsubscribeRadarMoments } from "../src/lib/radar/digest";
import { claimMomentCards, momentPushText, RADAR_ALERTS_PER_DAY, sendRadarMoments, type MomentCard } from "../src/lib/radar/moments";
import { scoreOpportunityFind } from "../src/lib/radar/opportunity-score";
import { loadRadarBriefing } from "../src/lib/radar/page-data";
import { briefingHeadline } from "../src/lib/radar/briefing";
import { RECOMMENDATION_KINDS, type RecommendationKind } from "../src/lib/radar/types";
import { ensureUserSettings } from "../src/lib/user-settings";
import { checker } from "./smoke/check";
import { fakeUserId, insertContact, purgeUsers } from "./smoke/factories";

const t = checker();
const DAY = 86_400_000;
/** Noon UTC today: inside the window for an account on UTC. */
const NOON = new Date(new Date().toISOString().slice(0, 10) + "T12:00:00Z");

run(async () => {
  const db = await getDb();
  const ALL = fakeUserId("reach-all");
  const NOMAIL = fakeUserId("reach-nomail");
  const FAIL = fakeUserId("reach-fail");
  const OFF = fakeUserId("reach-off");
  const FINDS = fakeUserId("reach-finds");
  const users = [ALL, NOMAIL, FAIL, OFF, FINDS];
  try {
    await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.bucket, "%reach-%"));
    await db.delete(orbitEmails).where(like(orbitEmails.userId, "%reach-%"));
    for (const u of users) {
      await ensureUserSettings(u);
      await db
        .update(userSettings)
        .set({ email: `${u}@example.com`, radarDigestTz: "UTC", radarEnabledAt: u === OFF ? null : new Date(NOON.getTime() - 10 * DAY), radarLastRunAt: NOON, radarPaused: 0, radarMomentEmailEnabled: u === NOMAIL ? 0 : 1 })
        .where(eq(userSettings.userId, u));
    }
    const card = async (userId: string, n: number, kind: RecommendationKind, bucket: "today" | "soon", score: number) => {
      const c = (await insertContact(db, userId, n, { fullName: `Person ${userId.slice(-4)}-${n}` }))!;
      const [row] = await db
        .insert(recommendations)
        .values({ userId, contactId: c.id, kind, score, bucket, expiresAt: new Date(Date.now() + 30 * DAY), inputsHash: `h${n}`, reasons: [{ code: "x", label: `Reason ${n}`, points: 30 }] })
        .returning();
      return { id: row!.id, name: c.fullName };
    };
    const a1 = await card(ALL, 1, "follow_up", "today", 90);
    const a2 = await card(ALL, 2, "prep", "today", 80);
    const a3 = await card(ALL, 3, "heads_up", "today", 70);
    await card(ALL, 4, "reconnect", "soon", 95);
    await card(ALL, 5, "introduce", "soon", 40);
    await card(NOMAIL, 1, "follow_up", "today", 50);
    await card(FAIL, 1, "follow_up", "today", 50);
    await card(OFF, 1, "follow_up", "today", 50);
    await db.insert(radarOpportunities).values({ userId: ALL, kind: "event", title: "Climate Meetup", url: "https://example.com/e", startsAt: new Date(Date.now() + 20 * DAY), expiresAt: new Date(Date.now() + 20 * DAY), dedupeKey: "e1" });

    // Found a month ago, when it was nowhere near "today"; it is tomorrow now. Nobody to message.
    const tomorrow = new Date(Date.now() + DAY);
    const monthAgo = new Date(Date.now() - 29 * DAY);
    await db.insert(radarOpportunities).values({ userId: FINDS, kind: "event", title: "Tomorrow Meetup", startsAt: tomorrow, expiresAt: tomorrow, createdAt: monthAgo, dedupeKey: "f1", ...scoreOpportunityFind({ kind: "event", startsAt: tomorrow, now: monthAgo }) });

    const subs = [
      { userId: ALL, endpoint: `https://push.example.com/${ALL}/keep`, p256dh: "BKeep", auth: "aKeep" },
      { userId: ALL, endpoint: `https://push.example.com/${ALL}/gone`, p256dh: "BGone", auth: "aGone" },
      { userId: NOMAIL, endpoint: `https://push.example.com/${NOMAIL}/nomail`, p256dh: "BNm", auth: "aNm" },
    ];
    await db.insert(pushSubscriptions).values(subs);

    const pushed: { endpoint: string; payload: { title: string; body: string; url: string } }[] = [];
    const push: PushTransport = async (target, payload) => {
      if ([...unreachable].some((id) => payload.includes(id))) return { statusCode: 500 };
      pushed.push({ endpoint: target.endpoint, payload: JSON.parse(payload) });
      return { statusCode: target.endpoint.endsWith("/gone") ? 410 : 201 };
    };
    /** Cards whose push no device takes for now. */
    const unreachable = new Set<string>();
    /** What Resend accepted. */
    const mails: MailMessage[] = [];
    /** Addresses Resend says no to for now, and ones it gives no answer about. */
    const refusing = new Set<string>([`${FAIL}@example.com`]);
    const unanswered = new Set<string>();
    const deliver = async (m: MailMessage) => {
      if (refusing.has(m.to)) return { ok: false as const, error: "refused", refused: true };
      if (unanswered.has(m.to)) return { ok: false as const, error: "no answer", refused: false };
      mails.push(m);
      return { ok: true as const, id: null };
    };
    const reports: string[] = [];
    const report: MailReport = async (f) => void reports.push(f.userId);
    const mailerAt = (at: Date) => createMailer({ deliver, report, now: () => at, gapMs: 0 });
    const momentsAt = (at: Date, mailer: Mailer = mailerAt(at)) => sendRadarMoments(at, { push, mailer });
    const pushesTo = (u: string) => pushed.filter((p) => p.endpoint.includes(u));
    const mailsTo = (u: string) => mails.filter((m) => m.to.startsWith(u));
    // The cards that went out, once each however many devices they reached.
    const cardsPushed = (ids: string[]) => ids.filter((id) => pushed.some((p) => p.payload.url.includes(id)));

    console.log("same-day alerts");
    await momentsAt(new Date(NOON.getTime() - 6 * 3600_000));
    t.check("nothing goes out before the person's waking hours", pushed.length === 0 && mails.length === 0);

    await momentsAt(NOON);
    const first = cardsPushed([a1.id, a2.id, a3.id]);
    t.check("the best two Today cards alert, and no more", first.join() === [a1.id, a2.id].join(), first.join());
    t.check("each to every device the person turned push on for", pushed.filter((p) => p.payload.url.includes(a1.id)).length === 2);
    t.check("a push names nobody", pushed.every((p) => !/Person /.test(`${p.payload.title} ${p.payload.body}`)));
    const left = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, ALL));
    t.check("a subscription the push service calls gone is deleted", left.length === 1 && left[0]!.endpoint.endsWith("/keep"));
    t.check("one same-day email, with both cards", mailsTo(ALL).length === 1 && mailsTo(ALL)[0]!.html.includes(a1.name) && mailsTo(ALL)[0]!.html.includes(a2.name));
    t.check("its subject counts and names nobody", mailsTo(ALL)[0]!.subject === "2 things on Radar won’t keep" && !mailsTo(ALL)[0]!.subject.includes("Person"));
    t.check("it carries its own one-click link", Boolean(mailsTo(ALL)[0]!.turnOffUrl?.includes("kind=moment")));
    t.check("with the email off, the push still goes and no email", pushed.some((p) => p.endpoint.endsWith("/nomail")) && mailsTo(NOMAIL).length === 0);
    t.check("an account with Radar off gets nothing", mailsTo(OFF).length === 0);
    t.check("tomorrow's event alerts someone with nobody to message", mailsTo(FINDS).length === 1 && mailsTo(FINDS)[0]!.html.includes("Tomorrow Meetup"), mailsTo(FINDS).map((m) => m.subject).join());

    const before = pushed.length;
    await momentsAt(new Date(NOON.getTime() + 3 * 3600_000));
    t.check("later the same day: the cap holds, nothing new", pushed.length === before && mailsTo(ALL).length === 1);

    const [failRow] = await db.select().from(userSettings).where(eq(userSettings.userId, FAIL));
    t.check("a refused email leaves the day unmarked, and the next run tries it again", failRow?.radarMomentLastDay === null && reports.filter((r) => r === FAIL).length === 2, `${failRow?.radarMomentLastDay} ${reports.length}`);

    await momentsAt(new Date(NOON.getTime() + DAY));
    const nextDay = pushed.slice(before).filter((p) => p.endpoint.includes(ALL));
    t.check("the next day only the card not yet alerted goes out", nextDay.length === 1 && nextDay[0]!.payload.url.includes(a3.id), nextDay.map((p) => p.payload.url).join());
    t.check("and a new day may bring one more email", mailsTo(ALL).length === 2 && mailsTo(ALL)[1]!.subject === "1 thing on Radar won’t keep");

    console.log("\nunsubscribe and push input");
    const token = new URL(radarMomentUnsubscribeUrl(ALL)).searchParams.get("token");
    t.check("the same-day link turns that email off", await unsubscribeRadarMoments(token));
    const [allRow] = await db.select().from(userSettings).where(eq(userSettings.userId, ALL));
    t.check("and leaves the Monday email alone", allRow?.radarMomentEmailEnabled === 0 && allRow.radarDigestEnabled === 1);
    const neverSent = fakeUserId("reach-never");
    users.push(neverSent);
    await ensureUserSettings(neverSent);
    t.check("a link for an account never sent one does nothing", !(await unsubscribeRadarMoments(new URL(radarMomentUnsubscribeUrl(neverSent)).searchParams.get("token"))));
    t.check("a forged token does nothing", !(await unsubscribeRadarMoments("not-a-token")));

    const { POST } = await import("../src/app/api/radar/digest/unsubscribe/route");
    const clicked = await POST(new NextRequest(radarMomentUnsubscribeUrl(ALL), { method: "POST" }));
    const counted = await db.select().from(orbitEmails).where(eq(orbitEmails.userId, ALL));
    t.check("turning it off is counted on the latest email only", clicked.status === 200 && counted.filter((r) => r.turnedOffAt !== null).length === 1, `${clicked.status} ${counted.length}`);

    console.log("\naround the same-day email");
    const fresh = async (name: string, set: Partial<typeof userSettings.$inferInsert> = {}) => {
      const u = fakeUserId(`reach-${name}`);
      users.push(u);
      await ensureUserSettings(u);
      await db
        .update(userSettings)
        .set({ email: `${u}@example.com`, radarDigestTz: "UTC", radarEnabledAt: new Date(NOON.getTime() - 10 * DAY), radarPaused: 0, ...set })
        .where(eq(userSettings.userId, u));
      return u;
    };
    const lastDay = async (u: string) => (await db.select().from(userSettings).where(eq(userSettings.userId, u)))[0]!.radarMomentLastDay;
    const today = NOON.toISOString().slice(0, 10);

    const old = await fresh("old", { radarMomentLastDay: "2026-01-05" });
    const oldToken = new URL(radarMomentUnsubscribeUrl(old)).searchParams.get("token");
    t.check("a link sent before this change still turns it off", await unsubscribeRadarMoments(oldToken));

    const unmarked = await fresh("unmarked");
    await db.insert(orbitEmails).values({ userId: unmarked, mail: "radar_same_day", mailGroup: 1, occasion: today, localDay: today, status: "unclear" });
    t.check("so does one whose email is on record but not yet marked", await unsubscribeRadarMoments(new URL(radarMomentUnsubscribeUrl(unmarked)).searchParams.get("token")));

    const handled = await fresh("handled");
    await card(handled, 1, "follow_up", "today", 50);
    const real = mailerAt(NOON);
    await momentsAt(NOON, {
      async send(job) {
        if (job.userId === handled) await db.update(recommendations).set({ status: "dismissed" }).where(eq(recommendations.userId, handled));
        return real.send(job);
      },
    });
    t.check("a card handled before the email is written is not sent", mailsTo(handled).length === 0 && (await lastDay(handled)) === null);

    const recorded = await fresh("recorded");
    await card(recorded, 1, "follow_up", "today", 50);
    await db.insert(orbitEmails).values({ userId: recorded, mail: "radar_same_day", mailGroup: 1, occasion: today, localDay: today, status: "sent" });
    await momentsAt(NOON);
    t.check("an email already on record is marked, not sent again", mailsTo(recorded).length === 0 && (await lastDay(recorded)) === today);

    const keyless = await fresh("keyless");
    await card(keyless, 1, "follow_up", "today", 50);
    await db.insert(pushSubscriptions).values({ userId: keyless, endpoint: `https://push.example.com/${keyless}/k`, p256dh: "BK", auth: "aK" });
    await sendRadarMoments(NOON, { push });
    t.check("with no Resend key the push goes and no email is claimed", pushesTo(keyless).length === 1 && (await db.select().from(orbitEmails).where(eq(orbitEmails.userId, keyless))).length === 0);

    // Monday 3 March 2031: Monday's email at 08:00, then the Radar run at 08:30.
    const mondayAt = new Date("2031-03-03T08:00:00Z");
    const both = await fresh("monday", { radarDigestEnabled: 1, lastActiveAt: new Date(mondayAt.getTime() - DAY) });
    await card(both, 1, "follow_up", "today", 50);
    await db.insert(radarRuns).values({ userId: both, trigger: "schedule", status: "ok", startedAt: new Date(Date.now() - 3600_000), stats: { mode: "weekly" } });
    await db.insert(pushSubscriptions).values({ userId: both, endpoint: `https://push.example.com/${both}/m`, p256dh: "BM", auth: "aM" });
    await sendRadarDigests(mondayAt, { mailer: mailerAt(mondayAt) });
    await momentsAt(new Date(mondayAt.getTime() + 30 * 60_000));
    t.check("Monday's email is that day's email", mailsTo(both).length === 1 && mailsTo(both)[0]!.subject.endsWith("this week"), mailsTo(both).map((m) => m.subject).join());
    t.check("the push still goes", pushesTo(both).length === 1);
    t.check("and the day is not marked as emailed by Radar's same-day email", (await lastDay(both)) === null);

    // The digest runs on the hour in UTC and Radar half past it, so where the zone is not a whole
    // number of hours from UTC a same-day run comes before the last Monday run.
    console.log("\nMonday's email keeps its place");
    const at = (utc: string) => new Date(`2031-03-03T${utc}:00Z`);
    const mondayPerson = async (name: string, tz: string, set: Partial<typeof userSettings.$inferInsert> = {}) => {
      const u = await fresh(name, { radarDigestTz: tz, radarDigestEnabled: 1, lastActiveAt: new Date(at("00:00").getTime() - DAY), ...set });
      await card(u, 1, "follow_up", "today", 50);
      await db.insert(radarRuns).values({ userId: u, trigger: "schedule", status: "ok", startedAt: new Date(Date.now() - 3600_000), stats: { mode: "weekly" } });
      await db.insert(pushSubscriptions).values({ userId: u, endpoint: `https://push.example.com/${u}/w`, p256dh: "BW", auth: "aW" });
      return u;
    };
    // Each run's mail to one person, as "monday" or "same-day", with their pushes beside it.
    const got = (u: string) => ({
      mails: mailsTo(u).map((m) => (m.subject.endsWith("this week") ? "monday" : "same-day")).join(),
      pushes: pushesTo(u).length,
    });
    const is = (u: string, sent: string, pushes: number) => got(u).mails === sent && got(u).pushes === pushes;
    const buckets = (u: string) => db.select().from(rateLimitBuckets).where(like(rateLimitBuckets.bucket, `%${u}%`));
    const claimed = async (u: string) => (await buckets(u)).length;
    const digestsAt = (utc: string) => sendRadarDigests(at(utc), { mailer: mailerAt(at(utc)) });
    const sameDayAt = (utc: string) => momentsAt(at(utc));
    const refusedRuns = async (u: string, ...hours: string[]) => {
      refusing.add(`${u}@example.com`);
      for (const utc of hours) await digestsAt(utc);
      refusing.delete(`${u}@example.com`);
    };

    // Kolkata: Monday's runs at 6:30, 7:30 and 8:30, same-day runs at 8:00 and 9:00.
    const back = await mondayPerson("ist-back", "Asia/Kolkata");
    await refusedRuns(back, "01:00", "02:00");
    await sameDayAt("02:30");
    t.check("India, 8:00: with Monday's last run still to come, nothing goes and no card is claimed", is(back, "", 0) && (await claimed(back)) === 0, JSON.stringify(got(back)));
    await digestsAt("03:00");
    t.check("  8:30: Monday's email arrives", is(back, "monday", 0), JSON.stringify(got(back)));
    await sameDayAt("03:30");
    t.check("  9:00: the push goes, and no second email", is(back, "monday", 1), JSON.stringify(got(back)));

    const down = await mondayPerson("ist-down", "Asia/Kolkata");
    await refusedRuns(down, "01:00", "02:00");
    await sameDayAt("02:30");
    await refusedRuns(down, "03:00");
    await sameDayAt("03:30");
    t.check("India, Monday refused all morning: the 9:00 run sends the push and the same-day email", is(down, "same-day", 1), JSON.stringify(got(down)));

    const noMonday = await mondayPerson("ist-off", "Asia/Kolkata", { radarDigestEnabled: 0 });
    await sameDayAt("02:30");
    t.check("India, Monday's email off: both go at 8:00", is(noMonday, "same-day", 1), JSON.stringify(got(noMonday)));

    const early = await mondayPerson("ist-early", "Asia/Kolkata");
    await digestsAt("01:00");
    await sameDayAt("02:30");
    t.check("India, Monday's email already here: the push goes at 8:00, not an hour later", is(early, "monday", 1), JSON.stringify(got(early)));

    const whole = await mondayPerson("whole-hour", "UTC");
    await refusedRuns(whole, "06:00", "07:00", "08:00");
    await sameDayAt("08:30");
    t.check("a whole-hour zone at 8:30 waits for nothing", is(whole, "same-day", 1), JSON.stringify(got(whole)));

    // Kathmandu is 45 minutes off: 8:15 there, with a Monday run at 8:45.
    const npt = await mondayPerson("npt", "Asia/Kathmandu");
    await sameDayAt("02:30");
    t.check("Nepal, 8:15: the same wait", is(npt, "", 0) && (await claimed(npt)) === 0, JSON.stringify(got(npt)));

    console.log("\nan alert is spent only when it reached someone");
    const runAfter = (hours: number, mailer?: Mailer) => momentsAt(new Date(NOON.getTime() + hours * 3_600_000), mailer);
    /** Someone Monday's email never concerns, and whether a device can be pushed to. */
    const alertPerson = async (name: string, withPush: boolean, set: Partial<typeof userSettings.$inferInsert> = {}) => {
      const u = await fresh(name, { radarDigestEnabled: 0, ...set });
      if (withPush) await db.insert(pushSubscriptions).values({ userId: u, endpoint: `https://push.example.com/${u}/p`, p256dh: "BP", auth: "aP" });
      return u;
    };
    /** What is spent for one person: their cards, and each day's count. */
    const spent = async (u: string) => {
      const rows = await buckets(u);
      return {
        cards: rows.filter((r) => r.bucket.startsWith("radar-alert-card:") && r.count > 0).length,
        days: rows.filter((r) => r.bucket.startsWith("radar-alert-day:")).map((r) => r.count).join(),
      };
    };
    const spentIs = async (u: string, cards: number, days: string) => {
      const now = await spent(u);
      return now.cards === cards && now.days === days;
    };
    const names = (u: string, ...people: { name: string }[]) => mailsTo(u).map((m) => people.flatMap((p, i) => (m.text.includes(p.name) ? [i + 1] : [])).join("+")).join();

    // Whoever is still waiting from above goes first, so that each run below is about one person.
    await runAfter(0);
    const refused = await alertPerson("refused", false);
    await card(refused, 1, "follow_up", "today", 50);
    refusing.add(`${refused}@example.com`);
    const refusedRun = await runAfter(0);
    t.check("Resend says no, and there is no push: the alert is given back", await spentIs(refused, 0, "0"), JSON.stringify(await spent(refused)));
    t.check("  and nobody counts as told", refusedRun.people === 0 && refusedRun.alerted === 0 && refusedRun.failed === 2, JSON.stringify(refusedRun));
    refusing.delete(`${refused}@example.com`);
    const goodRun = await runAfter(1);
    t.check("  the next run emails it", mailsTo(refused).length === 1 && goodRun.people === 1 && goodRun.alerted === 1, JSON.stringify(goodRun));
    for (const hours of [2, 3, 24, 25]) await runAfter(hours);
    t.check("  once", mailsTo(refused).length === 1 && (await spentIs(refused, 1, "1")));

    // Monday's email goes at 8:00, and the card turns up that afternoon.
    const afternoon = await fresh("afternoon", { radarDigestEnabled: 1, lastActiveAt: new Date(at("00:00").getTime() - DAY) });
    await card(afternoon, 1, "reconnect", "soon", 50);
    await db.insert(radarRuns).values({ userId: afternoon, trigger: "schedule", status: "ok", startedAt: new Date(Date.now() - 3600_000), stats: { mode: "weekly" } });
    await digestsAt("08:00");
    const late = await card(afternoon, 2, "follow_up", "today", 90);
    for (const utc of ["14:30", "15:30"]) await sameDayAt(utc);
    t.check("a card after Monday's email isn't emailed that day, and stays unspent", is(afternoon, "monday", 0) && (await spentIs(afternoon, 0, "0")), JSON.stringify([got(afternoon), await spent(afternoon)]));
    for (const hours of [24.5, 25.5, 48.5]) await momentsAt(new Date(at("08:00").getTime() + hours * 3_600_000));
    t.check("  and is emailed on Tuesday, once", is(afternoon, "monday,same-day", 0) && mailsTo(afternoon)[1]!.text.includes(late.name), JSON.stringify(got(afternoon)));

    const second = await alertPerson("second", false);
    const s1 = await card(second, 1, "follow_up", "today", 90);
    await runAfter(-2.5);
    const s2 = await card(second, 2, "follow_up", "today", 50);
    await runAfter(2.5);
    t.check("a second card after the day's email: nothing is read or spent", names(second, s1, s2) === "1" && (await claimed(second)) === 2 && (await spentIs(second, 1, "1")), JSON.stringify(await spent(second)));
    for (const hours of [20.5, 21.5, 44.5]) await runAfter(hours);
    t.check("  and it is emailed the next day, once", names(second, s1, s2) === "1,2", names(second, s1, s2));

    const silent = await alertPerson("silent", false, { radarMomentEmailEnabled: 0 });
    await card(silent, 1, "follow_up", "today", 50);
    await runAfter(0);
    t.check("no push and the email off: nothing is spent", (await claimed(silent)) === 0);

    const buzzed = await alertPerson("buzzed", true);
    await card(buzzed, 1, "follow_up", "today", 50);
    refusing.add(`${buzzed}@example.com`);
    await runAfter(0);
    refusing.delete(`${buzzed}@example.com`);
    await runAfter(1);
    t.check("a push that arrived is an alert, even with its email refused", is(buzzed, "", 1) && (await spentIs(buzzed, 1, "1")), JSON.stringify([got(buzzed), await spent(buzzed)]));

    const unsure = await alertPerson("unsure", false);
    await card(unsure, 1, "follow_up", "today", 50);
    unanswered.add(`${unsure}@example.com`);
    await runAfter(0);
    unanswered.delete(`${unsure}@example.com`);
    for (const hours of [1, 24]) await runAfter(hours);
    t.check("an email that may have gone out is never sent again", mailsTo(unsure).length === 0 && (await spentIs(unsure, 1, "1")), JSON.stringify(await spent(unsure)));

    // Three cards and two a day. The second one's push fails, so only that one is given back.
    const capped = await alertPerson("capped", true, { radarMomentEmailEnabled: 0 });
    const cappedCards = [90, 80, 70].map((score, i) => card(capped, i + 1, "follow_up", "today", score));
    const [c1, c2, c3] = await Promise.all(cappedCards);
    const went = () => pushesTo(capped).map((p) => [c1, c2, c3].findIndex((c) => p.payload.url.includes(c!.id)) + 1).join();
    unreachable.add(c2!.id);
    await runAfter(0);
    t.check("a card whose own push fails is given back, and the other is not", went() === "1" && (await spentIs(capped, 1, "1")), `${went()} ${JSON.stringify(await spent(capped))}`);
    unreachable.clear();
    await runAfter(1);
    await runAfter(2);
    t.check("  it goes the next hour, and two a day is still the most", went() === "1,2" && (await spentIs(capped, 2, "2")), `${went()} ${JSON.stringify(await spent(capped))}`);
    await runAfter(24);
    t.check("  the third waits for the next day", went() === "1,2,3", went());

    // Whoever comes first by id has an account that breaks after their first push.
    const breaks = await alertPerson("err-a", true, { radarMomentEmailEnabled: 0 });
    const [b1, b2] = [await card(breaks, 1, "follow_up", "today", 90), await card(breaks, 2, "follow_up", "today", 50)];
    const next = await alertPerson("err-b", true, { radarMomentEmailEnabled: 0 });
    await card(next, 1, "follow_up", "today", 50);
    /** Runs work that is meant to report something, and hands back the lines instead of printing them. */
    const logged = async <T>(work: () => Promise<T>): Promise<[T, string]> => {
      const real = console.error;
      const lines: string[] = [];
      console.error = (...args: unknown[]) => void lines.push(args.map((a) => (typeof a === "string" ? a : inspect(a, { depth: 6 }))).join(" "));
      try {
        return [await work(), lines.join("\n")];
      } finally {
        console.error = real;
      }
    };
    await db.execute(sql.raw(`ALTER TABLE push_subscriptions ADD CONSTRAINT smoke_reach_breaks CHECK (user_id <> '${breaks}' OR last_success_at IS NULL)`));
    const [broken, brokenLog] = await logged(() => runAfter(0));
    await db.execute(sql`ALTER TABLE push_subscriptions DROP CONSTRAINT smoke_reach_breaks`);
    t.check("one person's error doesn't stop the next", breaks < next && pushesTo(next).length === 1, JSON.stringify(broken));
    t.check("  it is counted and reported, without what the error said", broken.failed === 2 && /job\.radar\.moments/.test(brokenLog) && !/smoke_reach_breaks|push\.example|Person /.test(brokenLog), brokenLog);
    t.check("  the card whose push went is spent, and the one after it is given back", pushesTo(breaks).length === 1 && (await spentIs(breaks, 1, "1")), JSON.stringify(await spent(breaks)));
    await runAfter(1);
    t.check("  so the next run sends that one, and never the first again", pushesTo(breaks).map((p) => (p.payload.url.includes(b1.id) ? 1 : p.payload.url.includes(b2.id) ? 2 : 0)).join() === "1,2");

    // The buckets go while the email is being sent, so what was claimed can't be given back.
    const kept = await alertPerson("kept", false);
    await card(kept, 1, "follow_up", "today", 50);
    const [, allLogs] = await logged(() =>
      runAfter(0, {
        async send(job) {
          if (job.userId === kept) await db.execute(sql`ALTER TABLE rate_limit_buckets RENAME TO rate_limit_buckets_away`);
          return { status: "failed", error: "refused", maybeSent: false };
        },
      })
    );
    await db.execute(sql`ALTER TABLE rate_limit_buckets_away RENAME TO rate_limit_buckets`);
    // Everyone after them finds no buckets either, and is reported too.
    const keptLog = allLogs.split("\n").filter((line) => line.includes(kept)).join();
    t.check("an alert that can't be given back is reported and stays spent", /could not be given back/.test(keptLog) && (await spentIs(kept, 1, "1")), keptLog);

    const twice = await alertPerson("twice", true);
    await card(twice, 1, "follow_up", "today", 90);
    await card(twice, 2, "follow_up", "today", 50);
    await Promise.all([runAfter(0), runAfter(0)]);
    await runAfter(1);
    t.check("two runs at once alert once for each card", pushesTo(twice).length === 2 && new Set(pushesTo(twice).map((p) => p.payload.url)).size === 2 && mailsTo(twice).length === 1, JSON.stringify(got(twice)));

    // Two runs that hold different cards and meet at the day's limit.
    const meet = fakeUserId("reach-meet");
    const four = ["a", "b", "c", "d"].map((id): MomentCard => ({ id, kind: "follow_up", name: id, line: "", hasDraft: false }));
    const held = (await Promise.all([claimMomentCards(meet, today, four.slice(0, 2)), claimMomentCards(meet, today, four.slice(2))])).flat();
    t.check("a card the day has no room for is not used up", held.length === RADAR_ALERTS_PER_DAY && (await spentIs(meet, held.length, String(held.length))), JSON.stringify([held.map((c) => c.id), await spent(meet)]));

    // Shaped like a browser's PushSubscription.toJSON() (an 87-char P-256 key, a 22-char auth
    // secret, both base64url) but built here, so no secret-shaped literal sits in the repo.
    const good = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: `B${"A".repeat(86)}`, auth: "a".repeat(22) } };
    t.check("a real browser subscription is accepted", parsePushSubscription(good) !== null);
    t.check("a plain-http endpoint is refused", parsePushSubscription({ ...good, endpoint: "http://fcm.googleapis.com/x" }) === null);
    t.check("a local endpoint is refused", parsePushSubscription({ ...good, endpoint: "https://127.0.0.1/x" }) === null);
    t.check("keys that aren't base64url are refused", parsePushSubscription({ ...good, keys: { p256dh: "<script>", auth: "x" } }) === null);
    t.check("every kind has push text that opens its card", RECOMMENDATION_KINDS.every((k) => momentPushText({ id: "id1", kind: k }).url === "/radar?focus=id1"));

    console.log("\nthe emails");
    const people = [
      { id: "1", name: "Marcus", kind: "follow_up" as const, company: null, line: "Asked for your deck", hasDraft: true, today: true },
      { id: "2", name: "Priya", kind: "heads_up" as const, company: "Stripe", line: "New role", hasDraft: false },
      { id: "3", name: "Tom", kind: "introduce" as const, company: null, line: "Hiring", hasDraft: false },
    ];
    t.check("the Monday email groups by Today, then lane", digestSections(people).map((sec) => sec.title).join(",") === "Today,Follow up,Connect");
    const links = { link: (path: string) => mailLink(null, path), turnOffUrl: "https://orbit.example/u" };
    const finds: DigestFinds = { total: 3, events: 2, people: 1, programs: 0, nextEvent: { title: "Climate Meetup", startsAt: "2026-11-20T18:00:00Z" } };
    const monday = buildRadarDigestEmail({ people, total: 3, drafts: 1, finds }, links);
    const order = ["Today", "Follow up", "Connect", "Opportunities"].map((h) => monday.html.indexOf(`>${h}</h2>`));
    t.check("its sections appear in order", order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1]!)), order.join());
    /** What stands under "Opportunities" in the plain text, without the links. Null unless there is exactly one. */
    const opportunities = (rows: DigestPerson[], found: DigestFinds) => {
      const { html, text } = buildRadarDigestEmail({ people: rows, total: rows.filter((r) => !r.find).length, drafts: 0, finds: found }, links);
      const parts = text.split("OPPORTUNITIES\n\n");
      if (parts.length !== 2 || html.split(">Opportunities</h2>").length !== 2) return null;
      return parts[1]!.split("\nOpen Radar")[0]!.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("http")).join(" | ");
    };
    const nextEvent = "Climate Meetup · Fri, Nov 20 | + 1 more event, 1 person to meet";
    t.check("the finds that have no row are one row, the next event by name", opportunities(people, finds) === nextEvent, String(opportunities(people, finds)));
    const path: DigestPerson = { id: "4", name: "Maya", kind: "warm_path", company: null, line: "Knows the founder", hasDraft: false };
    t.check("under the same heading as the lane's own rows, and after them", opportunities([...people, path], finds) === `Maya — Warm path | Knows the founder | ${nextEvent}`, String(opportunities([...people, path], finds)));
    const shown = (name: string, find: DigestPerson["find"], isToday = false): DigestPerson => ({ id: name, name, kind: "opportunity", company: null, line: "Near you", hasDraft: false, find, today: isToday });
    const none: DigestFinds = { total: 2, events: 0, people: 0, programs: 0, nextEvent: null };
    const allShown = [shown("Design Fair", "event"), shown("Fellowship", "program")];
    t.check("nothing is added when every find has a row", opportunities(allShown, none) === "Design Fair — Opportunity | Near you | Fellowship — Opportunity | Near you", String(opportunities(allShown, none)));
    t.check("  and the subject still counts them all", buildRadarDigestEmail({ people: allShown, total: 0, drafts: 0, finds: none }, links).subject === "2 opportunities on Radar this week");
    const undated: DigestFinds = { total: 4, events: 1, people: 2, programs: 1, nextEvent: null };
    t.check("“more” only follows one of the same kind", opportunities([path], undated) === "Maya — Warm path | Knows the founder | 1 event, 2 people to meet, 1 program", String(opportunities([path], undated)));
    const underToday = opportunities([shown("Design Fair", "event", true), shown("Fellowship", "program")], undated);
    t.check("  which can be anywhere above", underToday === "Fellowship — Opportunity | Near you | 1 more event, 2 people to meet, 1 more program", String(underToday));
    const escaped = buildRadarMomentEmail([{ id: "x", name: "<b>Eve</b>", kind: "follow_up", line: "a & b", hasDraft: false }], links);
    t.check("the same-day email escapes what it shows", escaped.html.includes("&lt;b&gt;Eve&lt;/b&gt;") && !escaped.html.includes("<b>Eve</b>"));
    t.check("one card's button goes straight to it", escaped.text.includes(`Open it on Radar: ${getAppBaseUrl()}/radar?focus=x`), escaped.text);
    t.check("and its switch is chosen on Radar", escaped.text.includes(`Choose what Orbit sends you: ${getAppBaseUrl()}/radar`));

    console.log("\nthe bell and the briefing");
    const panel = await loadNotificationPanel(ALL, new Date(), { withAlerts: false, radar: true });
    t.check("the bell counts Today's moments", panel.radar?.today === 3 && (panel.radar?.todayNames.length ?? 0) === 2, JSON.stringify(panel.radar));
    const briefing = await loadRadarBriefing(ALL);
    t.check("the briefing leads with Today", briefing.today === 3 && briefing.top.every((r) => r.bucket === "today"), briefing.top.map((r) => r.bucket).join());
    t.check("and counts the week by lane, finds included", briefing.lanes.followUp === 4 && briefing.lanes.connect === 1 && briefing.lanes.opportunities === 1, JSON.stringify(briefing.lanes));
    t.check("its headline says what won't keep", briefingHeadline(3) === "Three things won’t keep today" && briefingHeadline(0, 4) === "4 moves on this week’s plan");
  } finally {
    await purgeUsers(db, users);
    await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.bucket, "%reach-%"));
    await db.delete(orbitEmails).where(like(orbitEmails.userId, "%reach-%"));
    await db.delete(errorEvents).where(like(errorEvents.userId, "%reach-%"));
    await db.delete(radarRuns).where(like(radarRuns.userId, "%reach-%"));
  }

  t.done("radar reach");
});

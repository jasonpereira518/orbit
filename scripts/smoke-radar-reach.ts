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
 *   - A push never names anyone; a subscription the push service says is gone is deleted.
 *   - The Monday email groups the week by Today and lane and counts the web finds.
 *   - The bell counts Today's moments; the briefing leads with them.
 *
 * Writes to local PGlite. Run: npx tsx scripts/smoke-radar-reach.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";
import { eq, like } from "drizzle-orm";
import { NextRequest } from "next/server";
import { getDb } from "../src/db";
import { errorEvents, orbitEmails, pushSubscriptions, radarOpportunities, radarRuns, rateLimitBuckets, recommendations, userSettings } from "../src/db/schema";
import { getAppBaseUrl } from "../src/lib/app-url";
import { mailLink } from "../src/lib/orbit-mail/links";
import type { MailMessage } from "../src/lib/orbit-mail/resend";
import { createMailer, type MailReport, type Mailer } from "../src/lib/orbit-mail/send";
import { loadNotificationPanel } from "../src/lib/notification-panel";
import { parsePushSubscription, type PushTransport } from "../src/lib/push";
import { buildRadarDigestEmail, buildRadarMomentEmail, digestSections, findsSummary } from "../src/lib/radar/digest-email";
import { radarMomentUnsubscribeUrl, sendRadarDigests, unsubscribeRadarMoments } from "../src/lib/radar/digest";
import { momentPushText, sendRadarMoments } from "../src/lib/radar/moments";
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
      pushed.push({ endpoint: target.endpoint, payload: JSON.parse(payload) });
      return { statusCode: target.endpoint.endsWith("/gone") ? 410 : 201 };
    };
    const mails: MailMessage[] = [];
    /** Addresses Resend says no to for now. */
    const refusing = new Set<string>();
    const deliver = async (m: MailMessage) => {
      mails.push(m);
      return m.to.startsWith(FAIL) || refusing.has(m.to) ? { ok: false as const, error: "refused", refused: true } : { ok: true as const, id: null };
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
    t.check("a refused email leaves the day unmarked, and is reported once", failRow?.radarMomentLastDay === null && reports.filter((r) => r === FAIL).length === 1, String(failRow?.radarMomentLastDay));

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
    const claimed = async (u: string) => (await db.select().from(rateLimitBuckets).where(like(rateLimitBuckets.bucket, `%${u}%`))).length;
    const digestsAt = (utc: string) => sendRadarDigests(at(utc), { mailer: mailerAt(at(utc)) });
    const sameDayAt = (utc: string) => momentsAt(at(utc));
    // What Resend refused is taken out of `mails` again, so that only what arrived is counted.
    const refusedRuns = async (u: string, ...hours: string[]) => {
      refusing.add(`${u}@example.com`);
      const before = mails.length;
      for (const utc of hours) await digestsAt(utc);
      for (let i = mails.length - 1; i >= before; i--) if (mails[i]!.to === `${u}@example.com`) mails.splice(i, 1);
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

    const whole = await mondayPerson("whole-hour", "UTC");
    await refusedRuns(whole, "06:00", "07:00", "08:00");
    await sameDayAt("08:30");
    t.check("a whole-hour zone at 8:30 waits for nothing", is(whole, "same-day", 1), JSON.stringify(got(whole)));

    // Kathmandu is 45 minutes off: 8:15 there, with a Monday run at 8:45.
    const npt = await mondayPerson("npt", "Asia/Kathmandu");
    await sameDayAt("02:30");
    t.check("Nepal, 8:15: the same wait", is(npt, "", 0) && (await claimed(npt)) === 0, JSON.stringify(got(npt)));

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
    const finds = { events: 2, people: 1, programs: 0, nextEvent: { title: "Climate Meetup", startsAt: "2026-11-20T18:00:00Z" } };
    t.check("and counts the finds in one line", findsSummary(finds) === "Climate Meetup · Fri, Nov 20 · + 1 more event, 1 person to meet", findsSummary(finds) ?? "");
    const monday = buildRadarDigestEmail({ people, total: 3, drafts: 1, finds }, links);
    const order = ["Today", "Follow up", "Connect", "Opportunities"].map((h) => monday.html.indexOf(`>${h}</h2>`));
    t.check("its sections appear in order", order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1]!)), order.join());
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

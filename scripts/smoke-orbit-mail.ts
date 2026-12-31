/**
 * The emails Orbit sends: the door each one goes through, their record (`orbit_emails`), the
 * blocked addresses, and what an account deletion leaves behind. Nothing is really sent.
 * Run: npx tsx scripts/smoke-orbit-mail.ts
 */
import "./smoke/_env";

import { createRequire } from "node:module";
import { and, eq, inArray, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as openLink } from "../src/app/api/mail/open/route";
import { POST as heartbeat } from "../src/app/api/presence/route";
import { getDb, reconcileSchema } from "../src/db";
import { adminAuditLog, errorEvents, mailBlockedAddresses, orbitEmails, siteSettings, userSettings } from "../src/db/schema";
import { ERROR_SOURCES } from "../src/lib/error-events";
import { addressBlocked, addressHashes, blockAddress } from "../src/lib/orbit-mail/blocked";
import type { MailId } from "../src/lib/orbit-mail/catalogue";
import { MAIL_OPEN_COOKIE, mailLink } from "../src/lib/orbit-mail/links";
import { getMailModes, setMailMode } from "../src/lib/orbit-mail/modes";
import { claimMail, dropClaim, mailCounts, markFailed, noteCameBack, noteDelivery } from "../src/lib/orbit-mail/record";
import type { MailDeliver, MailMessage, MailResult } from "../src/lib/orbit-mail/resend";
import { sendSampleToSelf } from "../src/lib/orbit-mail/sample-send";
import { createMailer, type BuiltMail, type MailJob, type MailReport } from "../src/lib/orbit-mail/send";
import { runRetentionSweeps } from "../src/lib/retention";
import { DEV_ENCRYPTION_FALLBACK } from "../src/lib/secrets";
import { purgeUserData } from "../src/lib/user-data";
import { ensureUserSettings } from "../src/lib/user-settings";
import { run } from "./smoke/_env";
import { checker } from "./smoke/check";
import { fakeUserId, purgeUsers } from "./smoke/factories";

// `after()` only works inside a request; keep what the heartbeat hands it, so it can be awaited.
const pending: Promise<unknown>[] = [];
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => {
  pending.push(Promise.resolve(fn()));
};
const settle = () => Promise.all(pending.splice(0));

const base = checker();
const t = Object.assign(base, {
  eq: (actual: unknown, expected: unknown, label = `gives ${expected}`) =>
    base.check(label, actual === expected, actual === expected ? "" : `got ${actual}`),
});
const A = fakeUserId("orbit-mail-a");
const B = fakeUserId("orbit-mail-b");
const ADMIN = fakeUserId("orbit-mail-admin");
const NO_EMAIL = fakeUserId("orbit-mail-no-email");
const HASH = "smoke-orbit-mail-h1";
const now = new Date();
const BLOCKED = ["maya@example.com", "noa@example.com", "a@x.test", "admin@x.test"];
const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

const row = (userId: string, occasion: string, createdAt: Date) =>
  ({ userId, mail: "credits", mailGroup: 3, occasion, localDay: "2031-03-03", createdAt, claimedAt: createdAt });

async function occasionsOf(userId: string): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select({ occasion: orbitEmails.occasion }).from(orbitEmails).where(eq(orbitEmails.userId, userId));
  return rows.map((r) => r.occasion).sort();
}

async function settingsOf(userId: string) {
  const db = await getDb();
  const [settings] = await db.select().from(userSettings).where(eq(userSettings.userId, userId));
  return settings;
}

const set = async (userId: string, values: Partial<typeof userSettings.$inferInsert>) =>
  (await getDb()).update(userSettings).set(values).where(eq(userSettings.userId, userId));

/** The site's saved switches, read and written as they are stored. */
async function savedModes() {
  const db = await getDb();
  const [site] = await db.select({ mailModes: siteSettings.mailModes }).from(siteSettings).where(eq(siteSettings.id, 1));
  return site?.mailModes ?? null;
}

async function putModes(mailModes: Record<string, string> | null) {
  const db = await getDb();
  await db.execute(sql`
    INSERT INTO site_settings (id, mail_modes) VALUES (1, ${mailModes && JSON.stringify(mailModes)}::jsonb)
    ON CONFLICT (id) DO UPDATE SET mail_modes = excluded.mail_modes`);
}

/** The runner shares one PGlite across scripts, so this leaves nothing behind. */
async function cleanup() {
  const db = await getDb();
  await db.delete(orbitEmails).where(inArray(orbitEmails.userId, [A, B]));
  await db.delete(mailBlockedAddresses).where(eq(mailBlockedAddresses.addressHash, HASH));
  await db.delete(mailBlockedAddresses).where(inArray(mailBlockedAddresses.addressHash, BLOCKED.flatMap(addressHashes)));
  await db.delete(adminAuditLog).where(eq(adminAuditLog.adminUserId, ADMIN));
  await db.delete(errorEvents).where(inArray(errorEvents.userId, [A, B]));
  await purgeUsers(db, [A, B, ADMIN, NO_EMAIL]);
}

async function oneAnOccasionAndOneADay() {
  const db = await getDb();
  const daily = (occasion: string) => ({ ...row(A, occasion, now), mail: "radar_same_day", mailGroup: 1 });
  const refusedByIndex = async (values: typeof orbitEmails.$inferInsert) =>
    db.insert(orbitEmails).values(values).then(() => false, () => true);

  await db.insert(orbitEmails).values(daily("first"));
  t.check("one row for each occasion", await refusedByIndex({ ...daily("first"), localDay: "2031-03-04" }));
  t.check("one daily email a day", await refusedByIndex(daily("second")));
  await db.update(orbitEmails).set({ status: "refused" }).where(eq(orbitEmails.userId, A));
  t.check("an email Resend turned down doesn't use up the day", !(await refusedByIndex(daily("second"))));
  t.check("other groups don't count towards the day", !(await refusedByIndex(row(A, "third", now))));
  await db.delete(orbitEmails).where(eq(orbitEmails.userId, A));
}

async function keptAndDeleted() {
  const db = await getDb();
  await db.insert(orbitEmails).values([row(A, "old", daysAgo(366)), row(A, "kept", daysAgo(364))]);
  await runRetentionSweeps({ now });
  t.check("kept 12 months, then gone", (await occasionsOf(A)).join() === "kept");

  await db.insert(mailBlockedAddresses).values({ addressHash: HASH, reason: "complained" });
  await purgeUserData(A, { keepSettings: false });
  t.check("deleting the account deletes its record", (await occasionsOf(A)).length === 0);
  const blocked = await db.select().from(mailBlockedAddresses).where(eq(mailBlockedAddresses.addressHash, HASH));
  t.check("a blocked address outlives the account", blocked.length === 1);

  // Deleting data but keeping the account must not switch an email back on.
  await db
    .update(userSettings)
    .set({ radarMomentEmailEnabled: 0, radarMomentLastDay: "2031-03-03", lastUsedAt: now })
    .where(eq(userSettings.userId, B));
  await purgeUserData(B, { keepSettings: true });
  const b = await settingsOf(B);
  t.check("same-day emails stay off after deleting data", b.radarMomentEmailEnabled === 0 && b.radarMomentLastDay === "2031-03-03");
  t.check("so does the own-use mark", b.lastUsedAt?.getTime() === now.getTime());
}

/** The first own-use marks are filled in by the schema sweep, which every later change replays. */
async function seededOnce() {
  const db = await getDb();
  const active = new Date("2026-11-02T12:00:00Z");
  const joined = new Date("2026-10-01T12:00:00Z");
  const sweep = async () => {
    await db.execute(sql`DELETE FROM schema_migrations`);
    await reconcileSchema();
  };

  await ensureUserSettings(A);
  await set(A, { createdAt: joined, lastActiveAt: active, lastUsedAt: null });
  await set(B, { createdAt: joined, lastActiveAt: null, lastUsedAt: null });
  await sweep();
  t.check("an older account is seeded from its last activity", (await settingsOf(A)).lastUsedAt?.getTime() === active.getTime());
  t.check("or from when it was made", (await settingsOf(B)).lastUsedAt?.getTime() === joined.getTime());

  await set(A, { lastActiveAt: now });
  await set(B, { createdAt: new Date("2027-02-01T12:00:00Z"), lastActiveAt: now, lastUsedAt: null });
  await sweep();
  t.check("a later sweep never copies a newer stamp", (await settingsOf(A)).lastUsedAt?.getTime() === active.getTime());
  t.check("an account made after the merge is not seeded", (await settingsOf(B)).lastUsedAt === null);
}

/** Who each email is on for: the list's own answer until an operator saves another. */
async function switches() {
  const db = await getDb();
  const before = await savedModes();
  await putModes(null);

  t.check("emails that exist today start on for everyone", (await getMailModes()).credits === "everyone");
  t.check("new ones start with operators only", (await getMailModes()).welcome === "operators");

  await setMailMode(ADMIN, "credits", "off");
  await setMailMode(ADMIN, "radar_monday", "operators");
  const modes = await getMailModes();
  t.check("setting one leaves the others", modes.credits === "off" && modes.radar_monday === "operators" && modes.radar_same_day === "everyone");

  const audit = await db.select().from(adminAuditLog).where(eq(adminAuditLog.adminUserId, ADMIN));
  const detail = audit.find((entry) => (entry.detail as { mail?: string }).mail === "credits");
  t.check(
    "a change is audited with what it was",
    detail?.action === "mail.mode" && detail.detail?.from === "everyone" && detail.detail?.to === "off"
  );

  await t.rejects("only a live email has a switch", () => setMailMode(ADMIN, "receipt", "everyone"));

  // The switch and its audit row are saved together, or a change could be in force that the log never had.
  const changes = async () =>
    (await db.select().from(adminAuditLog).where(eq(adminAuditLog.adminUserId, ADMIN)))
      .map(({ action, resourceId, detail: d }) => JSON.stringify([action, resourceId, d?.mail, d?.from, d?.to]))
      .sort();
  const logged = await changes();
  await db.execute(sql`ALTER TABLE admin_audit_log ADD CONSTRAINT smoke_no_mail_mode CHECK (action <> 'mail.mode') NOT VALID`);
  try {
    await t.rejects("a change that can't be audited fails", () => setMailMode(ADMIN, "credits", "everyone"));
  } finally {
    await db.execute(sql`ALTER TABLE admin_audit_log DROP CONSTRAINT smoke_no_mail_mode`);
  }
  t.eq((await getMailModes()).credits, "off", "and the switch stays where it was");
  t.eq((await changes()).join(), logged.join(), "with nothing in the log");
  await setMailMode(ADMIN, "credits", "everyone");
  t.eq((await getMailModes()).credits, "everyone", "tried again, it is saved");
  t.eq(
    (await changes()).filter((entry) => !logged.includes(entry)).join(),
    JSON.stringify(["mail.mode", "1", "credits", "off", "everyone"]),
    "and the log has what it really was and what it became"
  );

  await putModes(null);
  await Promise.all([setMailMode(ADMIN, "credits", "off"), setMailMode(ADMIN, "radar_same_day", "operators")]);
  const both = await getMailModes();
  t.check("two changes made at once both survive", both.credits === "off" && both.radar_same_day === "operators");

  await putModes({ credits: "sometimes", nonsense: "off" });
  const junk = await getMailModes();
  t.check("an unknown saved mode is not trusted", junk.credits === "everyone");
  t.check("nor an unknown saved email", !("nonsense" in junk));

  await putModes(before);
}

/** A bounce or complaint is remembered by a keyed hash, which has to survive a new secret. */
async function blockedAddresses() {
  const db = await getDb();
  await blockAddress(" Maya@Example.com ", "bounced");
  t.check("found however it is typed", (await addressBlocked("maya@example.com")) === "bounced");
  t.check("another address is fine", (await addressBlocked("maya2@example.com")) === null);
  const stored = async () => db.select().from(mailBlockedAddresses);
  t.check("the address itself is never stored", !JSON.stringify(await stored()).includes("example"));
  await blockAddress("maya@example.com", "complained");
  t.check("the first reason stays", (await addressBlocked("maya@example.com")) === "bounced");

  const before = (await stored()).length;
  await blockAddress("", "bounced");
  await blockAddress("   ", "complained");
  t.check("an empty address is never stored", (await stored()).length === before && (await addressBlocked("")) === null);

  const saved = { current: process.env.ENCRYPTION_SECRET, previous: process.env.ENCRYPTION_SECRET_PREVIOUS };
  const put = (name: "ENCRYPTION_SECRET" | "ENCRYPTION_SECRET_PREVIOUS", value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    put("ENCRYPTION_SECRET", "smoke-orbit-mail-rotated-secret-not-real");
    put("ENCRYPTION_SECRET_PREVIOUS", saved.current ?? DEV_ENCRYPTION_FALLBACK);
    t.check("still blocked after the secret is rotated", (await addressBlocked("maya@example.com")) === "bounced");
    await blockAddress("maya@example.com", "complained");
    t.check(
      "the first reason stays across a rotation too",
      (await addressBlocked("maya@example.com")) === "bounced" && (await stored()).length === before
    );
    await blockAddress("noa@example.com", "complained");
    const [newest] = addressHashes("noa@example.com");
    t.check("a new block is written under today's key", (await stored()).some((r) => r.addressHash === newest));
  } finally {
    put("ENCRYPTION_SECRET", saved.current);
    put("ENCRYPTION_SECRET_PREVIOUS", saved.previous);
  }
}

/** What Resend reports about one email lands on its row, and a redelivery can't move it. */
async function deliveries() {
  const db = await getDb();
  await db.insert(orbitEmails).values({ ...row(A, "delivery", now), resendId: "re_smoke_orbit_mail" });
  const read = async () => (await db.select().from(orbitEmails).where(eq(orbitEmails.userId, A)))[0];
  const early = daysAgo(2);
  t.check("a delivery finds its email by Resend's id", (await noteDelivery("re_smoke_orbit_mail", "delivered", daysAgo(1))) === 1);
  await noteDelivery("re_smoke_orbit_mail", "delivered", early);
  await noteDelivery("re_smoke_orbit_mail", "delivered", now);
  t.check("the earliest time is kept", (await read()).deliveredAt?.getTime() === early.getTime());
  await noteDelivery("re_smoke_orbit_mail", "bounced", early);
  await noteDelivery("re_smoke_orbit_mail", "complained", now);
  const after = await read();
  t.check("bounces and complaints have their own times", after.bouncedAt?.getTime() === early.getTime() && after.complainedAt?.getTime() === now.getTime());
  t.check("an email Orbit didn't send matches nothing", (await noteDelivery("re_smoke_unknown", "delivered", now)) === 0);
  await db.delete(orbitEmails).where(eq(orbitEmails.userId, A));
}

/** A link counts only once the person it was sent to is using Orbit, within a day of sending. */
async function cameBack() {
  const db = await getDb();
  const sent = (userId: string, occasion: string) =>
    db.insert(orbitEmails).values({ ...row(userId, occasion, now), status: "sent" as const, sentAt: now }).returning();
  const rowById = async (id: string) => (await db.select().from(orbitEmails).where(eq(orbitEmails.id, id)))[0];
  const hoursLater = (hours: number) => new Date(now.getTime() + hours * 60 * 60 * 1000);
  const tokenFor = (id: string) => new URL(mailLink(id, "/radar")).searchParams.get("t")!;

  const [{ id: rowId }] = await sent(A, "came-back");
  const token = tokenFor(rowId);
  openLink(new NextRequest(mailLink(rowId, "/radar"))); // a company's mail scanner
  t.check("opening the link is not enough to count", (await rowById(rowId)).cameBackAt === null);
  t.check("someone else signed in does not count", !(await noteCameBack(token, B, hoursLater(1))));
  t.check("a day later does not count", !(await noteCameBack(token, A, hoursLater(25))));
  t.check("a token nobody signed does not count", !(await noteCameBack("junk", A, hoursLater(1))));
  t.check("the person, within a day, does", await noteCameBack(token, A, hoursLater(2)));
  t.check("and only once", !(await noteCameBack(token, A, hoursLater(3))));
  t.check("the first time is kept", (await rowById(rowId)).cameBackAt?.getTime() === hoursLater(2).getTime());

  const [{ id: unsentId }] = await db.insert(orbitEmails).values(row(A, "unsent", now)).returning();
  t.check("an email that never went out does not count", !(await noteCameBack(tokenFor(unsentId), A, hoursLater(1))));
  const [{ id: twiceId }] = await sent(A, "two-tabs");
  const tabs = await Promise.all([1, 2].map(() => noteCameBack(tokenFor(twiceId), A, hoursLater(1))));
  t.check("two tabs at once count once", tabs.filter(Boolean).length === 1);
  await db.delete(orbitEmails).where(eq(orbitEmails.userId, A));
}

/** The open tab's heartbeat is what carries the link's cookie to a signed-in person. */
async function heartbeatCounts() {
  const db = await getDb();
  const env = process.env as Record<string, string | undefined>;
  const saved = { NODE_ENV: env.NODE_ENV, ORBIT_DEMO_DATA: env.ORBIT_DEMO_DATA };
  const put = (name: string, value: string | undefined) => {
    if (value === undefined) delete env[name];
    else env[name] = value;
  };
  const hadDemo = Boolean(await settingsOf("demo-user"));
  const [{ id }] = await db
    .insert(orbitEmails)
    .values({ ...row("demo-user", "smoke-heartbeat", now), status: "sent" as const, sentAt: new Date() })
    .returning();
  const read = async () => (await db.select().from(orbitEmails).where(eq(orbitEmails.id, id)))[0];
  const beat = async (cookie?: string) => {
    const res = await heartbeat(
      new NextRequest("http://localhost:3000/api/presence", {
        method: "POST",
        headers: cookie === undefined ? {} : { cookie: `${MAIL_OPEN_COOKIE}=${cookie}` },
      })
    );
    await settle();
    return res;
  };
  const token = new URL(mailLink(id, "/radar")).searchParams.get("t")!;

  try {
    put("ORBIT_DEMO_DATA", "off");
    put("NODE_ENV", "test"); // no Clerk and not development: nobody is signed in
    const refused = await beat(token);
    t.check(
      "a heartbeat nobody is signed in for counts nothing and keeps the cookie",
      refused.status === 204 && refused.headers.get("set-cookie") === null && (await read()).cameBackAt === null
    );

    put("NODE_ENV", "development");
    const plain = await beat();
    t.check("a heartbeat with no cookie sets none", plain.status === 204 && plain.headers.get("set-cookie") === null);
    const junk = await beat("junk");
    t.check("a cookie that doesn't verify is still a 204", junk.status === 204 && (await read()).cameBackAt === null);
    const counted = await beat(token);
    t.check("the signed-in person's heartbeat counts", counted.status === 204 && (await read()).cameBackAt !== null);
    const cleared = counted.headers.get("set-cookie") ?? "";
    t.check(
      "and clears the cookie where it was set",
      cleared.startsWith(`${MAIL_OPEN_COOKIE}=;`) && /Path=\/api\/presence/i.test(cleared) && /Max-Age=0/i.test(cleared),
      cleared
    );
  } finally {
    put("NODE_ENV", saved.NODE_ENV);
    put("ORBIT_DEMO_DATA", saved.ORBIT_DEMO_DATA);
    await db.delete(orbitEmails).where(eq(orbitEmails.id, id));
    if (!hadDemo) await purgeUsers(db, ["demo-user"]);
  }
}

// ---- The door ------------------------------------------------------------------------------

/** What `build` gives back. The words are ones that must never reach the record or a log. */
const BUILT: BuiltMail = {
  subject: "Priya is waiting: a subject",
  html: "<p>Priya</p>",
  text: "Priya",
  turnOffUrl: "https://o.test/off",
};
const ACCEPTED: MailResult = { ok: true, id: "re_smoke_door" };
const REFUSED: MailResult = { ok: false, error: "a@x.test is not a valid address", refused: true };
/** Resend may have accepted it, but its answer never came. */
const LOST: MailResult = { ok: false, error: "The answer never came.", refused: false };

const DAY = "2031-03-03";
/** A time on that day, in UTC. */
const at = (time: string) => new Date(`${DAY}T${time}:00Z`);

/** Stands in for Resend: keeps what it was given, and answers from a queue, then yes. */
function fakeResend(...answers: (MailResult | Error)[]) {
  const delivered: MailMessage[] = [];
  const deliver: MailDeliver = async (message) => {
    delivered.push(message);
    const answer = answers.shift() ?? ACCEPTED;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { delivered, deliver };
}

const job = (mail: MailId, userId: string, occasion = DAY, extra: Partial<MailJob> = {}): MailJob => ({
  mail,
  userId,
  occasion,
  build: async () => BUILT,
  ...extra,
});

/** A mailer whose clock the test sets, with everything a real one would reach replaced. */
function testMailer(opts: Parameters<typeof createMailer>[0] = {}) {
  const clock = { now: at("12:00") };
  const reported: Parameters<MailReport>[0][] = [];
  const mailer = createMailer({
    deliver: fakeResend().deliver,
    report: async (failure) => void reported.push(failure),
    now: () => clock.now,
    gapMs: 0,
    isOperator: () => false,
    isHeld: async () => false,
    ...opts,
  });
  const why = async (what: MailJob, time?: Date): Promise<string> => {
    if (time) clock.now = time;
    const outcome = await mailer.send(what);
    return outcome.status === "skipped" ? outcome.why : outcome.status;
  };
  return { mailer, why, clock, reported };
}

async function mailRows(userId: string) {
  const db = await getDb();
  return db.select().from(orbitEmails).where(eq(orbitEmails.userId, userId)).orderBy(orbitEmails.createdAt);
}

async function clearMail() {
  const db = await getDb();
  await db.delete(orbitEmails).where(inArray(orbitEmails.userId, [A, B]));
}

/** Every obstacle at once, removed one at a time, proves the order they are checked in. */
async function everyObstacle() {
  const db = await getDb();
  let held = true;
  let stillTrue = false;
  let builds = 0;
  const { delivered, deliver } = fakeResend();
  const { why } = testMailer({ deliver, isHeld: async () => held });
  const sameDay = job("radar_same_day", A, DAY, {
    build: async () => {
      builds++;
      return stillTrue ? BUILT : null;
    },
  });

  await putModes({ radar_same_day: "off" });
  await set(A, { suspendedAt: now, email: null, radarMomentEmailEnabled: 0 });
  await blockAddress("a@x.test", "bounced");
  await db.insert(orbitEmails).values({ ...row(A, "2031-W10", at("07:00")), mail: "radar_monday", mailGroup: 1, status: "sent" });

  t.eq(await why(sameDay), "switched_off");
  await setMailMode(ADMIN, "radar_same_day", "operators");
  t.eq(await why(sameDay), "operators_only");
  await setMailMode(ADMIN, "radar_same_day", "everyone");
  t.eq(await why(sameDay), "suspended");
  await set(A, { suspendedAt: null });
  t.eq(await why(sameDay), "held");
  held = false;
  t.eq(await why(sameDay), "no_address");
  await set(A, { email: " a@x.test " });
  t.eq(await why(sameDay), "blocked");
  await db.delete(mailBlockedAddresses).where(inArray(mailBlockedAddresses.addressHash, addressHashes("a@x.test")));
  t.eq(await why(sameDay), "turned_off");
  await set(A, { radarMomentEmailEnabled: 1 });
  t.eq(await why(sameDay), "day_taken");
  t.check("nothing is built until the email is this run's to send", builds === 0);
  await db.delete(orbitEmails).where(and(eq(orbitEmails.userId, A), eq(orbitEmails.mail, "radar_monday")));
  t.eq(await why(sameDay), "not_true");
  t.check("an email that is no longer true leaves no row", (await mailRows(A)).length === 0);
  t.check("and nothing has gone out so far", delivered.length === 0);
  stillTrue = true;
  t.eq(await why(sameDay), "sent");
  t.eq(await why(sameDay), "already_sent");
  t.check("one email went out", delivered.length === 1 && delivered[0].to === "a@x.test");

  const [sent] = await mailRows(A);
  t.check(
    "the record says what became of it",
    sent.status === "sent" && sent.resendId === "re_smoke_door" && sent.mailGroup === 1 && sent.occasion === DAY &&
      sent.sentAt?.getTime() === at("12:00").getTime()
  );
  t.check("its times are the run's, not the database's", sent.createdAt.getTime() === at("12:00").getTime() && sent.claimedAt.getTime() === at("12:00").getTime());
  t.check("no name, address or subject in the record", !/x\.test|Priya|subject/i.test(JSON.stringify(await mailRows(A))));

  t.eq(await why(job("radar_same_day", fakeUserId("orbit-mail-nobody"))), "no_address", "an account that is gone has no address");
  const operators = testMailer({ isOperator: (userId) => userId === A });
  await setMailMode(ADMIN, "credits", "operators");
  t.eq(await operators.why(job("credits", A)), "sent", "an operator gets one that is on for operators");
  await set(B, { creditEmailEnabled: 0, radarDigestEnabled: 0 });
  await putModes(null);
  t.eq(await why(job("credits", B)), "turned_off", "credits have a switch of their own");
  t.eq(await why(job("radar_monday", B)), "turned_off", "and so does Monday's email");
  await putModes({ receipt: "everyone" });
  t.eq(await why(job("receipt", B)), "sent", "an email with no switch is never turned off");
  await putModes(null);
  await set(B, { creditEmailEnabled: 1, radarDigestEnabled: 1 });
  await clearMail();
}

/** What `build` and Resend are handed. */
async function whatIsSent() {
  const { delivered, deliver } = fakeResend();
  const { mailer } = testMailer({ deliver });
  const savedReply = process.env.ORBIT_MAIL_REPLY_TO;
  delete process.env.ORBIT_MAIL_REPLY_TO;
  let href = "";
  try {
    await mailer.send(job("credits", A, "linked", { build: async (link) => ((href = link("/settings")), BUILT) }));
    process.env.ORBIT_MAIL_REPLY_TO = " hello@o.test ";
    await mailer.send(job("credits", A, "replies"));
  } finally {
    if (savedReply === undefined) delete process.env.ORBIT_MAIL_REPLY_TO;
    else process.env.ORBIT_MAIL_REPLY_TO = savedReply;
  }
  const [linked] = await mailRows(A);
  t.check("the email's links carry its own row", href === mailLink(linked.id, "/settings"));
  t.check("the key is the row and how often it was refused", delivered[0].key === `orbit-mail/${linked.id}/0`);
  t.check("what was built is what is sent", delivered[0].subject === BUILT.subject && delivered[0].html === BUILT.html && delivered[0].text === BUILT.text && delivered[0].turnOffUrl === BUILT.turnOffUrl);
  t.check("replies go somewhere only when that is set", delivered[0].replyTo === null && delivered[1].replyTo === "hello@o.test");
  await clearMail();
}

async function oneOfEach() {
  const { delivered, deliver: accept } = fakeResend();
  // Slow enough that the second run asks while the first is still sending.
  const deliver: MailDeliver = async (message) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    return accept(message);
  };
  const credit = job("credits", A);
  const both = await Promise.all([testMailer({ deliver }).why(credit), testMailer({ deliver }).why(credit)]);
  t.check("two runs at once send one", both.toSorted().join() === "in_hand,sent" && delivered.length === 1, both.join());
  const daily = [job("radar_same_day", A), job("radar_monday", A, "2031-W10")];
  const sameDay = await Promise.all(daily.map((what) => testMailer({ deliver }).why(what)));
  t.check("credits do not use up the day, and two daily emails at once send one", sameDay.toSorted().join() === "day_taken,sent", sameDay.join());

  // B: Resend refuses Monday's email, then accepts.
  const { why } = testMailer({ deliver: fakeResend(REFUSED).deliver });
  const monday = job("radar_monday", B, "2031-W10");
  t.eq(await why(monday, at("07:00")), "failed");
  t.eq(await why(job("radar_same_day", B), at("08:30")), "sent", "a refused email leaves the day free");
  t.eq(await why(monday, at("09:00")), "day_taken", "and its retry respects what went since");
  t.check("which leaves it refused, so the next day can have it", (await mailRows(B))[0].status === "refused");
  t.eq(await why(monday, new Date("2031-03-04T05:30:00Z")), "sent", "as it does");
  await clearMail();
}

/** Once an email may have gone out, nothing gives it a new key or forgets it. */
async function neverASecondCopy() {
  const answers = fakeResend(REFUSED, LOST, REFUSED, new Error("socket hang up"));
  const keyed = testMailer({ deliver: answers.deliver });
  const credit = job("credits", A);
  // Refused at 10:00 and taken back at 10:10, which is when the key in use was first tried.
  const created = at("10:10").getTime();
  const doubts: string[] = [];
  for (const time of ["10:00", "10:10", "10:20", "10:30"]) {
    keyed.clock.now = at(time);
    const outcome = await keyed.mailer.send(credit);
    doubts.push(`${outcome.status} ${outcome.status === "failed" && outcome.maybeSent}`);
  }
  t.eq(doubts.join(), "failed false,failed true,failed true,failed true", "a failure says whether this try or an earlier one may have gone out");
  t.eq(await keyed.why(credit, at("10:40")), "sent");
  const keys = answers.delivered.map((message) => message.key);
  t.check("a refused one gets a new key", keys[0] !== keys[1]);
  t.check("an unclear failure keeps its key", keys[1] === keys[2]);
  t.check("and still does when Resend refuses the retry", keys[2] === keys[3]);
  t.check("or when sending throws", keys[3] === keys[4]);
  const [kept] = await mailRows(A);
  t.check("a retry keeps when its key was first tried", kept.createdAt.getTime() === created && kept.claimedAt.getTime() === at("10:40").getTime());
  await clearMail();

  // The 10:00 email arrives but Resend's answer is lost. The person acts on it, so at 11:00
  // there is nothing to say. At 12:00 there is something new.
  const nothingToSay: [MailJob["build"], string][] = [
    [async () => null, "not_true"],
    [async () => Promise.reject(new Error("Priya")), "failed"],
  ];
  for (const [nothing, ends] of nothingToSay) {
    const lost = fakeResend(LOST);
    const { mailer, why, clock } = testMailer({ deliver: lost.deliver });
    const card = (build?: MailJob["build"]) => job("radar_same_day", A, DAY, build ? { build } : {});
    t.eq(await why(card(), at("10:00")), "failed");
    clock.now = at("11:00");
    const second = await mailer.send(card(nothing));
    t.eq(second.status === "skipped" ? second.why : second.status, ends);
    if (second.status === "failed") t.check("an email that can't be written may still have gone out before", second.maybeSent);
    t.eq(await why(job("radar_monday", A, "2031-W10"), at("12:00")), "day_taken", "the day stays used by an email that may have gone out");
    t.eq(await why(card(), at("12:00")), "sent");
    t.check("and what goes at noon has the key of the one at 10:00", lost.delivered.length === 2 && lost.delivered[0].key === lost.delivered[1].key);
    await clearMail();
  }

  // The same for a run that died with a group 3 email in its hands.
  const died = await claimMail({ userId: B, mail: "credits", occasion: DAY, localDay: DAY, now: at("10:00") });
  if (typeof died === "string") throw new Error(`could not claim: ${died}`);
  t.check("a first try has not gone out before", !died.maybeSent);
  const after = fakeResend(REFUSED);
  const { why } = testMailer({ deliver: after.deliver });
  t.eq(await why(job("credits", B), at("10:09")), "in_hand");
  t.eq(await why(job("credits", B, DAY, { build: async () => null }), at("10:11")), "not_true");
  t.eq(await why(job("credits", B), at("10:20")), "failed");
  t.eq(await why(job("credits", B), at("10:30")), "sent", "group 3: a run that died is picked up after 10 minutes");
  t.check("with the key the dead run had", after.delivered.every((message) => message.key === `orbit-mail/${died.id}/0`));
  await clearMail();
}

/** A run that dies during a retry, and the end of the 23 hours. */
async function runsThatDie() {
  const claim = (mail: MailId, now: Date) => claimMail({ userId: A, mail, occasion: DAY, localDay: DAY, now });
  const again = (claimed: Awaited<ReturnType<typeof claimMail>>) => typeof claimed !== "string" && claimed.maybeSent;
  const { why, reported } = testMailer();

  await claim("radar_same_day", at("10:00"));
  t.eq(await why(job("radar_same_day", A), at("10:05")), "in_hand");
  t.eq(await why(job("radar_same_day", A), at("10:11")), "already_sent", "group 1: a run that died is not repeated");
  t.eq(await why(job("radar_monday", A), at("10:12")), "day_taken", "and its day stays used");
  await clearMail();

  await testMailer({ deliver: fakeResend(LOST).deliver }).why(job("radar_same_day", A), at("10:00"));
  t.check("group 1: an unclear email is tried again", again(await claim("radar_same_day", at("10:10"))));
  t.check("a retry is marked as one", (await mailRows(A))[0].status === "retrying");
  t.eq(await claim("radar_same_day", at("10:15")), "in_hand", "a retry is in hand like a first try");
  t.eq(await claim("radar_monday", at("10:15")), "day_taken", "a retry uses up the day like a first try");
  t.eq(await claim("radar_same_day", at("10:21")), "already_sent", "group 1: a retry that died is not repeated either");
  await clearMail();

  await claim("credits", at("10:00"));
  t.check("group 3: a dead run is taken over", again(await claim("credits", at("10:11"))));
  t.eq(await claim("credits", at("10:20")), "in_hand");
  t.check("group 3: a retry that died is taken over too, and still counts as maybe sent", again(await claim("credits", at("10:22"))));
  t.check("an email another run has is not a failure", reported.length === 0);
  await clearMail();

  // The other run lets go between this one's claim and its look at who has the email. Saying
  // "already sent" then would make the caller stop trying.
  for (const letGo of [(id: string) => markFailed(id, true), (id: string) => markFailed(id, false), dropClaim]) {
    const first = await claim("credits", at("10:00"));
    if (typeof first === "string") throw new Error(`could not claim: ${first}`);
    const [second] = await Promise.all([claim("credits", at("10:01")), letGo(first.id)]);
    t.eq(second, "in_hand", "an email another run has just let go of is not one that was sent");
    await clearMail();
  }

  const nextDay = (time: string) => new Date(`2031-03-04T${time}:00Z`);
  // A run has had this one since yesterday, and Resend turns it down between the second run's claim
  // and its look. The key is too old to try again, but nobody was told.
  const old = await claim("credits", at("10:00"));
  if (typeof old === "string") throw new Error(`could not claim: ${old}`);
  const [seen] = await Promise.all([claim("credits", nextDay("10:01")), markFailed(old.id, true)]);
  t.eq(seen, "in_hand", "a refused email is never one that was sent, however old");
  await clearMail();

  const credit = job("credits", A);
  const unclear = testMailer({ deliver: fakeResend(LOST, LOST).deliver });
  t.eq(await unclear.why(credit, at("10:00")), "failed");
  t.eq(await unclear.why(credit, nextDay("08:59")), "failed", "tried again for 23 hours");
  t.eq(await unclear.why(credit, nextDay("09:01")), "already_sent", "a day later nobody repeats one that may have gone out");
  await clearMail();

  const down = fakeResend(REFUSED);
  const refusing = testMailer({ deliver: down.deliver });
  t.eq(await refusing.why(credit, at("10:00")), "failed");
  t.eq(await refusing.why(credit, nextDay("11:00")), "sent", "one that Resend refused is still tried after a day");
  t.check("with a new key", down.delivered.length === 2 && down.delivered[0].key !== down.delivered[1].key);
  await clearMail();

  // The 23 hours belong to the key: one taken back 30 hours on has all of them again.
  const lost = fakeResend(REFUSED, LOST, LOST);
  const retaken = testMailer({ deliver: lost.deliver });
  t.eq(await retaken.why(credit, at("10:00")), "failed");
  t.eq(await retaken.why(credit, nextDay("16:00")), "failed");
  t.eq(await retaken.why(credit, nextDay("17:00")), "failed", "an unclear try of a retaken email can be tried again");
  t.check("with the key it was retaken with", lost.delivered.length === 3 && lost.delivered[1].key === lost.delivered[2].key);
  t.check("its 23 hours start when it is retaken", (await mailRows(A))[0].createdAt.getTime() === nextDay("16:00").getTime());
  t.eq(await retaken.why(credit, new Date("2031-03-05T15:01:00Z")), "already_sent", "and end 23 hours later");
  await clearMail();
}

/** One email a day is one a day where the person is. */
async function theirOwnDay() {
  const late = new Date("2031-03-04T04:30:00Z"); // 23:30 on Mar 3 in New York
  const dayOf = async (what: Partial<MailJob>, zone: string | null) => {
    await set(A, { radarDigestTz: zone });
    t.eq(await testMailer().why(job("radar_same_day", A, DAY, what), late), "sent");
    const [{ localDay }] = await mailRows(A);
    await clearMail();
    return localDay;
  };
  t.eq(await dayOf({ timeZone: "America/New_York" }, null), "2031-03-03", "the day is the person's own");
  t.eq(await dayOf({}, "America/New_York"), "2031-03-03", "from the zone Radar saved, when the job names none");
  t.eq(await dayOf({ timeZone: "Asia/Tokyo" }, "America/New_York"), "2031-03-04", "the job's zone wins");
  t.eq(await dayOf({}, null), "2031-03-04", "UTC when nobody knows");
  t.eq(await dayOf({ timeZone: "Mars/Olympus" }, "America/New_York"), "2031-03-04", "and for a zone nobody knows");
  await set(A, { radarDigestTz: null });
}

/** Whatever breaks, `send` ends in an outcome: its callers loop over many accounts. */
async function whenThingsBreak() {
  const db = await getDb();
  const secret = /x\.test|Priya/i;
  const breaks = async () => {
    throw new TypeError("Priya Shah <priya@x.test> has no company");
  };

  const { mailer, why, reported } = testMailer();
  const thrown = await mailer.send(job("radar_same_day", A, DAY, { build: breaks }));
  t.check(
    "a build that throws is named by its kind only",
    thrown.status === "failed" && thrown.error.includes("TypeError") && !secret.test(thrown.error),
    JSON.stringify(thrown)
  );
  t.check("and it certainly didn't go out", thrown.status === "failed" && !thrown.maybeSent);
  t.check("its occasion and its day stay free", (await mailRows(A)).length === 0);
  await mailer.send(job("radar_same_day", B, DAY, { build: breaks }));
  t.check("the same failure is reported once a run", reported.length === 1 && reported[0].from === "orbit" && reported[0].userId === A && !secret.test(reported[0].error));
  await mailer.send(job("radar_same_day", B, DAY, { build: async () => Promise.reject(new RangeError("Priya")) }));
  t.check("a different one is reported too", reported.length === 2 && reported[1].userId === B);
  t.eq(await why(job("radar_same_day", A)), "sent");
  await clearMail();

  const noReport = testMailer({ deliver: fakeResend(REFUSED).deliver, report: async () => Promise.reject(new Error("the log is down")) });
  t.eq(await noReport.why(job("credits", A)), "failed", "a report that fails doesn't throw");
  await clearMail();

  // Only the one-a-day index means the day is taken. Any other is something broken.
  await db.execute(sql.raw(`CREATE UNIQUE INDEX orbit_emails_smoke_uidx ON orbit_emails(user_id, mail) WHERE user_id = '${A}'`));
  try {
    const other = testMailer();
    t.eq(await other.why(job("radar_same_day", A, "first")), "sent");
    t.eq(await other.why(job("radar_same_day", A, "second", { timeZone: "Pacific/Kiritimati" })), "failed", "another unique index is not a day that is taken");
    t.check("and that failure is Orbit's", other.reported.length === 1 && other.reported[0].from === "orbit");
  } finally {
    await db.execute(sql`DROP INDEX IF EXISTS orbit_emails_smoke_uidx`);
    await clearMail();
  }

  // Take the record away, and put it back whatever happens.
  const hide = () => db.execute(sql`ALTER TABLE orbit_emails RENAME TO orbit_emails_away`);
  const back = () => db.execute(sql`ALTER TABLE IF EXISTS orbit_emails_away RENAME TO orbit_emails`);
  const losesTheRecord = (answer: MailResult): MailDeliver => async () => {
    await hide();
    return answer;
  };
  try {
    const sent = testMailer({ deliver: losesTheRecord(ACCEPTED) });
    t.eq(await sent.why(job("credits", A)), "sent", "an email Resend accepted is sent, even if that can't be saved");
    t.check("and the failure is Orbit's", sent.reported.length === 1 && sent.reported[0].from === "orbit");
    await back();
    t.eq((await mailRows(A))[0].status, "sending", "its row waits for the next run");
    await clearMail();

    const refused = testMailer({ deliver: losesTheRecord(REFUSED) });
    t.eq(await refused.why(job("credits", A)), "failed", "a refusal that can't be saved still fails");
    t.eq(refused.reported.map((failure) => failure.from).toSorted().join(), "orbit,resend", "and both are reported");

    const down = testMailer();
    const outcome = await down.mailer.send(job("credits", B));
    t.check("a database that is down is a failure, not a throw", outcome.status === "failed" && !outcome.maybeSent && !/orbit_emails|insert/i.test(outcome.error), JSON.stringify(outcome));
    t.check("and is Orbit's", down.reported.length === 1 && down.reported[0].from === "orbit");
  } finally {
    await back();
    await clearMail();
  }
}

/** The default report: one line for a run that Resend refuses, and Orbit's own kept apart. */
async function whatIsLogged() {
  const db = await getDb();
  const logged = () => db.select().from(errorEvents).where(inArray(errorEvents.userId, [A, B]));
  await db.delete(errorEvents).where(inArray(errorEvents.userId, [A, B]));
  const { mailer } = testMailer({ deliver: fakeResend(REFUSED, REFUSED).deliver, report: undefined });
  await mailer.send(job("credits", A));
  await mailer.send(job("credits", B));
  const refusals = await logged();
  t.check(
    "one line in the log for the run, without the address",
    refusals.length === 1 && refusals[0].source === ERROR_SOURCES.resendRejected && refusals[0].kind === "mail.credits" &&
      !JSON.stringify(refusals).includes("x.test"),
    JSON.stringify(refusals)
  );
  await db.delete(errorEvents).where(inArray(errorEvents.userId, [A, B]));

  // One the log's own pattern for addresses misses, quoted by Resend in other capitals.
  await set(A, { email: "josé@x.test" });
  const quoting: MailResult = { ok: false, error: "Invalid `to` field: JOSÉ@x.test is not valid", refused: true };
  const odd = testMailer({ deliver: fakeResend(quoting).deliver, report: undefined });
  const outcome = await odd.mailer.send(job("credits", A, "odd"));
  t.eq(outcome.status === "failed" && outcome.error, "Invalid `to` field: [address] is not valid", "no address in what a caller is told");
  t.eq((await logged()).map((event) => event.message).join(), "Invalid `to` field: [address] is not valid", "nor in the log, however unusual");
  await set(A, { email: "a@x.test" });

  await mailer.send(job("radar_same_day", A, DAY, { build: async () => Promise.reject(new TypeError("Priya")) }));
  const own = (await logged()).filter((event) => event.source === ERROR_SOURCES.mailFailed);
  t.check("Orbit's own failure is logged apart, and never blames the sender", own.length === 1 && own[0].kind === "mail.radar_same_day" && !JSON.stringify(own).includes("Priya"));
  await clearMail();
}

/** Resend takes two requests a second, however the mailer is called. */
async function pace() {
  const GAP = 60;
  const spans: { start: number; end: number }[] = [];
  const slow: MailDeliver = async () => {
    const start = performance.now();
    await new Promise((resolve) => setTimeout(resolve, 20));
    spans.push({ start, end: performance.now() });
    return spans.length === 2 ? LOST : ACCEPTED;
  };
  const { mailer } = testMailer({ deliver: slow, gapMs: GAP });
  await Promise.all(["1", "2", "3", "4"].map((occasion) => mailer.send(job("credits", A, occasion))));
  const gaps = spans.slice(1).map((span, i) => span.start - spans[i].end);
  t.check("sends asked for at once still go one at a time, with a gap", gaps.length === 3 && gaps.every((gap) => gap >= GAP - 2), gaps.map(Math.round).join());

  const started = performance.now();
  t.eq(await testMailer({ gapMs: 60_000 }).why(job("credits", A, "alone")), "sent");
  t.check("nothing waits before the first or after the last", performance.now() - started < 30_000);
  await clearMail();
}

/** What the admin's page counts: emails by when they were sent, in the last 30 days. */
async function counted() {
  const db = await getDb();
  const noon = at("12:00");
  const before = (days: number) => new Date(noon.getTime() - days * 24 * 60 * 60 * 1000);
  const sent = (occasion: string, sentAt: Date, more: Partial<typeof orbitEmails.$inferInsert> = {}) =>
    ({ ...row(A, occasion, sentAt), status: "sent" as const, sentAt, ...more });
  const counts = { sent: 0, delivered: 0, cameBack: 0, turnedOff: 0, bounced: 0 };
  await db.insert(orbitEmails).values([
    sent("back", before(1), { deliveredAt: before(1), cameBackAt: before(1) }),
    // First tried 31 days ago, but it went out 29 days ago, and that is what counts.
    sent("off", before(29), { createdAt: before(31), deliveredAt: before(29), turnedOffAt: before(28) }),
    sent("bounced", before(2), { bouncedAt: before(2) }),
    // Reported on inside the 30 days, but sent before them.
    sent("too old", before(31), { deliveredAt: before(1), cameBackAt: before(1), turnedOffAt: before(1), bouncedAt: before(1) }),
    { ...row(A, "refused", before(1)), status: "refused" },
    { ...row(A, "in hand", before(1)), status: "sending" },
    { ...sent("monday", before(3)), mail: "radar_monday", mailGroup: 1 },
  ]);
  const found = await mailCounts(noon);
  t.eq(JSON.stringify(found.credits), JSON.stringify({ sent: 3, delivered: 2, cameBack: 1, turnedOff: 1, bounced: 1 }), "the last 30 days, by when each was sent");
  t.eq(JSON.stringify(found.radar_monday), JSON.stringify({ ...counts, sent: 1 }), "each email on its own");
  t.eq(JSON.stringify(found.welcome), JSON.stringify(counts), "zeros for an email with no rows");
  await clearMail();
}

/** "Send me this one" on the admin's page: a sample goes to whoever pressed it, and nowhere else. */
async function samples() {
  const { delivered, deliver } = fakeResend();
  await ensureUserSettings(ADMIN);
  await set(ADMIN, { email: " admin@x.test " });
  const first = await sendSampleToSelf(ADMIN, "credits", "80", deliver);
  t.check("a sample goes to the owner's own address", first.ok && delivered.at(-1)!.to === "admin@x.test");
  t.check("and is not in the record", (await mailRows(ADMIN)).length === 0);
  t.check("it says what the real one says", delivered[0].subject === "You’ve used 80% of this month’s AI credits" && delivered[0].html.includes("AI credits"));
  t.check("it can't turn the owner's own emails off", delivered[0].turnOffUrl === null && !delivered[0].html.includes("unsubscribe"));
  await sendSampleToSelf(ADMIN, "credits", "80", deliver);
  t.check("pressing twice sends twice", delivered.length === 2 && delivered[0].key !== delivered[1].key);

  t.check("an email nobody has built has no sample", !(await sendSampleToSelf(ADMIN, "welcome", "80", deliver)).ok);
  await ensureUserSettings(NO_EMAIL);
  t.check("no address on file: says so", !(await sendSampleToSelf(NO_EMAIL, "credits", "80", deliver)).ok);
  t.check("so does an account with no settings", !(await sendSampleToSelf(fakeUserId("orbit-mail-nobody"), "credits", "80", deliver)).ok);
  await blockAddress("admin@x.test", "bounced");
  const blocked = await sendSampleToSelf(ADMIN, "credits", "80", deliver);
  t.check("a blocked address: says so", !blocked.ok && /bounced/.test(blocked.error), JSON.stringify(blocked));
  t.check("and nothing is tried", delivered.length === 2);
  const db = await getDb();
  await db.delete(mailBlockedAddresses).where(inArray(mailBlockedAddresses.addressHash, addressHashes("admin@x.test")));

  const no: MailResult = { ok: false, error: "The o.test domain is not verified", refused: true };
  const refused = await sendSampleToSelf(ADMIN, "credits", "80", fakeResend(no).deliver);
  t.check("Resend's own reason is shown when it refuses", !refused.ok && refused.error.includes("The o.test domain is not verified"), JSON.stringify(refused));
  const lost = await sendSampleToSelf(ADMIN, "credits", "80", fakeResend(LOST).deliver);
  t.check("no answer is not called a no", !lost.ok && /may still arrive/.test(lost.error), JSON.stringify(lost));
}

async function theDoor() {
  const before = await savedModes();
  await set(B, { email: "b@x.test", radarMomentEmailEnabled: 1 });
  try {
    await everyObstacle();
    await whatIsSent();
    await oneOfEach();
    await neverASecondCopy();
    await runsThatDie();
    await theirOwnDay();
    await whenThingsBreak();
    await whatIsLogged();
    await pace();
  } finally {
    await putModes(before);
  }
}

run(async () => {
  await cleanup();
  await ensureUserSettings(A);
  await ensureUserSettings(B);
  await oneAnOccasionAndOneADay();
  await keptAndDeleted();
  await seededOnce();
  await switches();
  await blockedAddresses();
  await deliveries();
  await cameBack();
  await heartbeatCounts();
  await theDoor();
  await counted();
  await samples();
  await cleanup();
  t.done("orbit mail smoke");
});

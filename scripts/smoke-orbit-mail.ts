/**
 * The record of the emails Orbit sends (`orbit_emails`), the blocked addresses, and what an
 * account deletion leaves behind. Run: npx tsx scripts/smoke-orbit-mail.ts
 */
import "./smoke/_env";

import { createRequire } from "node:module";
import { eq, inArray, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as openLink } from "../src/app/api/mail/open/route";
import { POST as heartbeat } from "../src/app/api/presence/route";
import { getDb, reconcileSchema } from "../src/db";
import { adminAuditLog, mailBlockedAddresses, orbitEmails, siteSettings, userSettings } from "../src/db/schema";
import { addressBlocked, addressHashes, blockAddress } from "../src/lib/orbit-mail/blocked";
import { MAIL_OPEN_COOKIE, mailLink } from "../src/lib/orbit-mail/links";
import { getMailModes, setMailMode } from "../src/lib/orbit-mail/modes";
import { noteCameBack, noteDelivery } from "../src/lib/orbit-mail/record";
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

const t = checker();
const A = fakeUserId("orbit-mail-a");
const B = fakeUserId("orbit-mail-b");
const ADMIN = fakeUserId("orbit-mail-admin");
const HASH = "smoke-orbit-mail-h1";
const now = new Date();
const BLOCKED = ["maya@example.com", "noa@example.com"];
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

/** The runner shares one PGlite across scripts, so this leaves nothing behind. */
async function cleanup() {
  const db = await getDb();
  await db.delete(orbitEmails).where(inArray(orbitEmails.userId, [A, B]));
  await db.delete(mailBlockedAddresses).where(eq(mailBlockedAddresses.addressHash, HASH));
  await db.delete(mailBlockedAddresses).where(inArray(mailBlockedAddresses.addressHash, BLOCKED.flatMap(addressHashes)));
  await db.delete(adminAuditLog).where(eq(adminAuditLog.adminUserId, ADMIN));
  await purgeUsers(db, [A, B]);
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
  const set = (userId: string, values: Partial<typeof userSettings.$inferInsert>) =>
    db.update(userSettings).set(values).where(eq(userSettings.userId, userId));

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
  const saved = async () => {
    const [site] = await db.select({ mailModes: siteSettings.mailModes }).from(siteSettings).where(eq(siteSettings.id, 1));
    return site;
  };
  const before = await saved();
  const put = (mailModes: Record<string, string> | null) =>
    db.execute(sql`
      INSERT INTO site_settings (id, mail_modes) VALUES (1, ${mailModes && JSON.stringify(mailModes)}::jsonb)
      ON CONFLICT (id) DO UPDATE SET mail_modes = excluded.mail_modes`);
  await put(null);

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

  await put(null);
  await Promise.all([setMailMode(ADMIN, "credits", "off"), setMailMode(ADMIN, "radar_same_day", "operators")]);
  const both = await getMailModes();
  t.check("two changes made at once both survive", both.credits === "off" && both.radar_same_day === "operators");

  await put({ credits: "sometimes", nonsense: "off" });
  const junk = await getMailModes();
  t.check("an unknown saved mode is not trusted", junk.credits === "everyone");
  t.check("nor an unknown saved email", !("nonsense" in junk));

  await put(before?.mailModes ?? null);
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
  await cleanup();
  t.done("orbit mail smoke");
});

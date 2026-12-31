/**
 * The record of the emails Orbit sends (`orbit_emails`), the blocked addresses, and what an
 * account deletion leaves behind. Run: npx tsx scripts/smoke-orbit-mail.ts
 */
import "./smoke/_env";

import { eq, inArray, sql } from "drizzle-orm";
import { getDb, reconcileSchema } from "../src/db";
import { mailBlockedAddresses, orbitEmails, userSettings } from "../src/db/schema";
import { runRetentionSweeps } from "../src/lib/retention";
import { purgeUserData } from "../src/lib/user-data";
import { ensureUserSettings } from "../src/lib/user-settings";
import { run } from "./smoke/_env";
import { checker } from "./smoke/check";
import { fakeUserId, purgeUsers } from "./smoke/factories";

const t = checker();
const A = fakeUserId("orbit-mail-a");
const B = fakeUserId("orbit-mail-b");
const HASH = "smoke-orbit-mail-h1";
const now = new Date();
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

run(async () => {
  await cleanup();
  await ensureUserSettings(A);
  await ensureUserSettings(B);
  await oneAnOccasionAndOneADay();
  await keptAndDeleted();
  await seededOnce();
  await cleanup();
  t.done("orbit mail smoke");
});

import { createHmac } from "node:crypto";
import { lt, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { deletionTombstones } from "@/db/schema";
import { deriveKey, encryptionSecrets, KEY_PURPOSES, subKey } from "@/lib/secrets";

/**
 * Deletions must survive a database restore (privacy audit F-13).
 *
 * Backups are kept for weeks (docs/RUNBOOK.md → Restore the database). Restoring one taken
 * before an account was deleted would silently bring that account back (every contact, note
 * and token) and nothing recorded which deletions to redo: `data_purge_runs`, the only ledger,
 * is pruned after 30 days and names the account in clear. A tombstone is the minimum needed to
 * redo the deletion on a restored copy: a keyed hash of the account id and of its email, and
 * when.
 *
 * Keyed (HMAC with the `deletion-tombstone` HKDF sub-key of ENCRYPTION_SECRET) rather than a
 * plain hash: an email's plain SHA-256 is one dictionary lookup away from the address. Matching
 * a restored database means hashing ITS ids and emails with the same key, so the tombstone never
 * needs the values. Replay tries the current secret and, during a rotation, the previous one;
 * tombstones written under a secret retired before that are unmatchable, so rotate only after
 * the newest backup older than the rotation has aged out, or keep the old secret for a replay.
 *
 * Kept TOMBSTONE_RETENTION_DAYS (longer than any backup), then pruned.
 */
export const TOMBSTONE_RETENTION_DAYS = 120;

function hmac(key: Buffer, value: string): string {
  return createHmac("sha256", key).update(value.trim().toLowerCase()).digest("hex");
}

/** The tombstone hash of `value` under the current secret: what every NEW tombstone holds. */
export function tombstoneHash(value: string): string {
  return hmac(subKey(KEY_PURPOSES.deletionTombstone), value);
}

/** Every key a stored tombstone may have been written with, newest first. */
function tombstoneKeys(): Buffer[] {
  return encryptionSecrets().map((secret) => deriveKey(secret, KEY_PURPOSES.deletionTombstone));
}

/** Called by the purge when a whole account is closed, before its settings row (and email) goes. */
export async function writeDeletionTombstone(userId: string, email: string | null | undefined): Promise<void> {
  const db = await getDb();
  await db.insert(deletionTombstones).values({
    userIdHash: tombstoneHash(userId),
    emailHash: email ? tombstoneHash(email) : null,
  });
}

/** Hourly: drop tombstones older than every backup that could still be restored. */
export async function pruneDeletionTombstones(now: Date): Promise<number> {
  const db = await getDb();
  const cutoff = new Date(now.getTime() - TOMBSTONE_RETENTION_DAYS * 86_400_000);
  const removed = await db.delete(deletionTombstones).where(lt(deletionTombstones.deletedAt, cutoff)).returning();
  return removed.length;
}

export type Tombstone = { userIdHash: string; emailHash: string | null; deletedAt: Date };

export type ReplayPlan = {
  tombstones: number;
  /** Restored accounts whose id or email matches a tombstone. */
  accounts: string[];
  /** Restored waitlist rows whose email matches a tombstone. */
  waitlistRows: string[];
};

export type ReplayResult = { tombstones: number; accountsPurged: string[]; waitlistRowsDeleted: number };

/**
 * What a replay would delete from the database `getDb()` points at (a RESTORED copy), given
 * tombstones read from production. Reads only; `scripts/replay-deletions.ts` prints it as the
 * dry run.
 */
export async function planReplay(tombstones: readonly Tombstone[]): Promise<ReplayPlan> {
  const plan: ReplayPlan = { tombstones: tombstones.length, accounts: [], waitlistRows: [] };
  if (tombstones.length === 0) return plan;
  const ids = new Set(tombstones.map((t) => t.userIdHash));
  const emails = new Set(tombstones.map((t) => t.emailHash).filter((h): h is string => Boolean(h)));
  const keys = tombstoneKeys();
  const matches = (set: Set<string>, value: string) => keys.some((key) => set.has(hmac(key, value)));

  const db = await getDb();
  const accounts = rowsOf<{ user_id: string; email: string | null }>(
    await db.execute(sql`SELECT user_id, email FROM user_settings`)
  );
  plan.accounts = accounts
    .filter((a) => matches(ids, a.user_id) || (a.email ? matches(emails, a.email) : false))
    .map((a) => a.user_id);
  if (emails.size > 0) {
    const signups = rowsOf<{ id: string; email: string }>(
      await db.execute(sql`SELECT id, email FROM interest_list_signups`)
    );
    plan.waitlistRows = signups.filter((s) => matches(emails, s.email)).map((s) => s.id);
  }
  return plan;
}

/**
 * Re-apply deletions to a restored copy: every matching account is purged in full (`purge`,
 * which the script passes as `purgeUserData(..., { keepSettings: false })`, so a Stripe cancel
 * is queued again too), and matching waitlist rows are deleted for the people who never had an
 * account row. `purge` is injected so the smoke test runs this without a cycle back into
 * `user-data.ts`. Idempotent: a second run finds nothing.
 */
export async function replayDeletions(
  tombstones: readonly Tombstone[],
  purge: (userId: string) => Promise<unknown>
): Promise<ReplayResult> {
  const plan = await planReplay(tombstones);
  const result: ReplayResult = { tombstones: tombstones.length, accountsPurged: [], waitlistRowsDeleted: 0 };
  for (const userId of plan.accounts) {
    await purge(userId);
    result.accountsPurged.push(userId);
  }
  if (plan.waitlistRows.length > 0) {
    const db = await getDb();
    const list = sql`ARRAY[${sql.join(plan.waitlistRows.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`;
    await db.execute(sql`UPDATE interest_list_signups SET referred_by_id = NULL WHERE referred_by_id = ANY(${list})`);
    await db.execute(sql`DELETE FROM waitlist_poll_votes WHERE signup_id = ANY(${list})`);
    await db.execute(sql`DELETE FROM broadcast_recipients WHERE signup_id = ANY(${list})`);
    const deleted = rowsOf(await db.execute(sql`DELETE FROM interest_list_signups WHERE id = ANY(${list}) RETURNING id`));
    result.waitlistRowsDeleted = deleted.length;
  }
  return result;
}

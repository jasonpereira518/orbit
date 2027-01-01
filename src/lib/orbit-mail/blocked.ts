/**
 * Addresses Orbit no longer emails, because one of them bounced for good or complained.
 *
 * Only a keyed hash of the address is kept, so the list can outlive the account without holding
 * anyone's address. The key is derived from `ENCRYPTION_SECRET`, so a lookup also tries the
 * secret being rotated out. A row can't be re-hashed (the address is not there to hash), so it
 * stops matching once `ENCRYPTION_SECRET_PREVIOUS` is removed.
 */
import { createHmac } from "node:crypto";
import { inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { mailBlockedAddresses } from "@/db/schema";
import { deriveKey, encryptionSecrets, KEY_PURPOSES } from "@/lib/secrets";

export type BlockReason = "bounced" | "complained";

/** Every hash the address may be stored under, today's key first. None for an empty address. */
export function addressHashes(address: string): string[] {
  const normal = address.trim().toLowerCase();
  if (!normal) return [];
  return encryptionSecrets().map((secret) =>
    createHmac("sha256", deriveKey(secret, KEY_PURPOSES.blockedAddress)).update(normal).digest("hex")
  );
}

export async function addressBlocked(address: string): Promise<BlockReason | null> {
  const hashes = addressHashes(address);
  if (hashes.length === 0) return null;
  const db = await getDb();
  const [row] = await db
    .select({ reason: mailBlockedAddresses.reason })
    .from(mailBlockedAddresses)
    .where(inArray(mailBlockedAddresses.addressHash, hashes))
    .limit(1);
  return (row?.reason as BlockReason | undefined) ?? null;
}

/** The first reason stays, including one stored under the previous key. */
export async function blockAddress(address: string, reason: BlockReason): Promise<void> {
  const [addressHash] = addressHashes(address);
  if (!addressHash || (await addressBlocked(address))) return;
  const db = await getDb();
  // Two deliveries of one event can both get past the check above.
  await db.insert(mailBlockedAddresses).values({ addressHash, reason }).onConflictDoNothing();
}

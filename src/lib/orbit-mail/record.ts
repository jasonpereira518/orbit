/**
 * What happened to each email Orbit sent, as kept in `orbit_emails`.
 */
import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { orbitEmails } from "@/db/schema";

const DELIVERY_COLUMN = {
  delivered: "deliveredAt",
  bounced: "bouncedAt",
  complained: "complainedAt",
} as const;

/**
 * Stamps what Resend reports about one email, and returns how many rows carry its id. The
 * earliest time wins, so a redelivered or out-of-order event can't move it.
 */
export async function noteDelivery(
  resendId: string,
  what: keyof typeof DELIVERY_COLUMN,
  at: Date
): Promise<number> {
  const key = DELIVERY_COLUMN[what];
  const column = orbitEmails[key];
  const stamp = at.toISOString();
  const db = await getDb();
  const rows = await db
    .update(orbitEmails)
    .set({ [key]: sql`least(coalesce(${column}, ${stamp}::timestamptz), ${stamp}::timestamptz)` })
    .where(eq(orbitEmails.resendId, resendId))
    .returning();
  return rows.length;
}

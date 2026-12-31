/**
 * What happened to each email Orbit sent, as kept in `orbit_emails`.
 */
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { orbitEmails } from "@/db/schema";
import { readMailToken } from "@/lib/orbit-mail/links";

/** How long after sending a return still counts as the email's doing. */
const CAME_BACK_WINDOW_MS = 24 * 60 * 60 * 1000;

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

/**
 * Marks that the person an email was sent to is back in Orbit through one of its links, and
 * returns whether this call did the marking. One UPDATE holds every rule, so two tabs at once
 * can't both count. An email that was never sent has no `sent_at`, so it matches nothing.
 */
export async function noteCameBack(token: string, userId: string, now: Date = new Date()): Promise<boolean> {
  const rowId = readMailToken(token);
  if (!rowId) return false;
  const db = await getDb();
  const rows = await db
    .update(orbitEmails)
    .set({ cameBackAt: now })
    .where(
      and(
        eq(orbitEmails.id, rowId),
        eq(orbitEmails.userId, userId),
        gte(orbitEmails.sentAt, new Date(now.getTime() - CAME_BACK_WINDOW_MS)),
        isNull(orbitEmails.cameBackAt)
      )
    )
    .returning();
  return rows.length > 0;
}

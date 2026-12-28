import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { interactions } from "@/db/schema";
import { countsAsTouch, lastTouchAggregate } from "@/lib/interaction-provenance";

/**
 * `lastInteractionAt` as a screen may say it. Calendar sync moves the column to meetings still to
 * come, which read as "Last in touch in 26 days": those rows get the last touch that did happen
 * instead, or null. No query when nobody's date is ahead. The column itself stays as it is: it
 * orders the contact list, through an index.
 */
export async function withShownLastTouch<T extends { id: string; lastInteractionAt: Date | string | null }>(
  userId: string,
  rows: T[]
): Promise<T[]> {
  const now = Date.now();
  const ahead = rows.filter((r) => r.lastInteractionAt && new Date(r.lastInteractionAt).getTime() > now).map((r) => r.id);
  if (!ahead.length) return rows;
  const db = await getDb();
  const touches = await db
    .select({ id: interactions.contactId, at: lastTouchAggregate() })
    .from(interactions)
    .where(and(eq(interactions.userId, userId), inArray(interactions.contactId, ahead), countsAsTouch()))
    .groupBy(interactions.contactId);
  const last = new Map(touches.map((t) => [t.id, t.at]));
  const isAhead = new Set(ahead);
  return rows.map((r) => (isAhead.has(r.id) ? { ...r, lastInteractionAt: last.get(r.id) ?? null } : r));
}

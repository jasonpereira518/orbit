import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { constellationVersions } from "@/db/schema";
import type { ConstellationConfig } from "@/lib/constellation-config";

/**
 * "Has anything the constellation draws changed since this payload?", answered from one row.
 *
 * The chart refetches when its tab comes back into focus. That used to re-read the whole drawn
 * network every time (the drawn rows, the network totals, the score check), even when nothing had
 * changed, which is most of the time. Now the payload carries a version token, the refetch sends
 * it back (`refreshGraphData`), and an unchanged token is answered without the network read.
 *
 * The token is made of:
 *   - `constellation_versions.seq`, moved by database triggers on every write to something the
 *     chart reads (contacts, tags, interaction tallies, goals, social links). See
 *     `CONSTELLATION_VERSION_DDL` in `src/db/index.ts`.
 *   - the constellation config's values (an operator's switch, global, not per user).
 *   - a time bucket (`CONSTELLATION_VERSION_BUCKET_MS`). Some of what the chart shows moves with
 *     the clock, not with a write: a follow-up becoming overdue, a contact going quiet enough to
 *     be a comet. Others are written where these triggers cannot see them: the Clerk name and
 *     photo, the shared LinkedIn and email avatar tables. The bucket caps how stale any of those
 *     can get on a tab that is kept open.
 */
export const CONSTELLATION_VERSION_BUCKET_MS = 15 * 60_000;

/** The user's change counter; 0 before the first write that moved it. */
export async function readConstellationSeq(userId: string): Promise<number> {
  const db = await getDb();
  const [row] = await db
    .select({ seq: constellationVersions.seq })
    .from(constellationVersions)
    .where(eq(constellationVersions.userId, userId))
    .limit(1);
  return Number(row?.seq ?? 0);
}

export function constellationVersionToken(
  seq: number,
  config: ConstellationConfig,
  now: number = Date.now()
): string {
  const { enabled, thresholds } = config;
  const bucket = Math.floor(now / CONSTELLATION_VERSION_BUCKET_MS);
  return `${seq}.${enabled ? 1 : 0}.${thresholds.minInbound}.${thresholds.minOutbound}.${bucket}`;
}

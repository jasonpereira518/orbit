import { sql, type SQL } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { TOUR_EXAMPLE_SOURCE } from "@/lib/onboarding-examples/marker";

/**
 * Radar's unlock. The page stays locked until an account has enough in it for Radar to say
 * something useful; then it is ready, once and for good (`user_settings.radar_ready_at`).
 *
 * Tiny on purpose, like `triggers.ts`: every writer of a note or goal imports it.
 */

/** What an account needs before Radar can be turned on. All three. */
export const RADAR_UNLOCK_BAR = { people: 10, notes: 15, goals: 1 } as const;

/** Shorter than this is a label ("Coffee"), not a note Radar could learn from. */
const MIN_NOTE_CHARS = 40;

export type RadarUnlockCounts = { people: number; notes: number; goals: number };

/**
 * True for an account that is still locked. Put it in the RETURNING of a statement a save
 * already runs, so an account that is ready or on never pays for the question.
 */
export const radarLockedSql = (userId: string) => sql<boolean>`exists (
  select 1 from user_settings
   where user_id = ${userId} and radar_ready_at is null and radar_enabled_at is null)`;

/** For a query-builder statement: the union-typed `Db` hides `.returning`'s field selector. */
export type LockedReturning = { returning(fields: { locked: SQL<boolean> }): Promise<{ locked: boolean }[]> };

/**
 * Count what a locked account has and, when that meets the bar, stamp it ready. One statement.
 * Only call it for an account known to be locked.
 *
 * A note about five people is stored as five rows, so it counts as one note (its batch, or its
 * text) and five people. Rows nobody wrote are left out: what Orbit derived itself, calendar
 * entries from any source, and the made-up people of the onboarding tour. An event counts when
 * the person wrote it up (its source is the capture), not as Orbit's own record of who was there
 * (source `event`). Emails never count: Radar reads them only for an account that opted in.
 */
export async function checkRadarUnlock(userId: string): Promise<{ ready: boolean; counts: RadarUnlockCounts }> {
  const db = await getDb();
  const bar = RADAR_UNLOCK_BAR;
  const [row] = rowsOf<RadarUnlockCounts>(
    await db.execute(sql`
      with real_notes as (
        select contact_id, coalesce(note_batch_id::text, btrim(raw_notes, E' \\t\\r\\n')) as note
          from interactions
         where user_id = ${userId}
           and char_length(btrim(raw_notes, E' \\t\\r\\n')) >= ${MIN_NOTE_CHARS}
           and interaction_type not in ('job_change', 'reach_out', 'email')
           and coalesce(source, '') not in ('ai_derived', 'event', ${TOUR_EXAMPLE_SOURCE})
           and coalesce(source, '') not like '%calendar%'
      ), counted as (
        select count(distinct contact_id)::int as people,
               count(distinct note)::int as notes,
               ((select count(*) from user_goals where user_id = ${userId} and active = 1)
                + (select count(*) from user_projects where user_id = ${userId} and status = 'active'))::int as goals
          from real_notes
      ), stamped as (
        update user_settings set radar_ready_at = ${new Date().toISOString()}::timestamptz
          from counted
         where user_id = ${userId} and radar_ready_at is null and radar_enabled_at is null
           and people >= ${bar.people} and notes >= ${bar.notes} and goals >= ${bar.goals}
      )
      select people, notes, goals from counted
    `)
  );
  const counts = { people: Number(row?.people ?? 0), notes: Number(row?.notes ?? 0), goals: Number(row?.goals ?? 0) };
  // From the counts, not from whether this call wrote the stamp: another save may have just done it.
  const ready = counts.people >= bar.people && counts.notes >= bar.notes && counts.goals >= bar.goals;
  return { ready, counts };
}

/** Ready, not turned on, and not yet seen on the Radar page: the bell and the nav icon say so. */
export function radarReadyUnseen(s: {
  radarReadyAt?: Date | null;
  radarEnabledAt?: Date | null;
  radarOpenedAt?: Date | null;
}): boolean {
  if (!s.radarReadyAt || s.radarEnabledAt) return false;
  return !s.radarOpenedAt || s.radarOpenedAt < s.radarReadyAt;
}

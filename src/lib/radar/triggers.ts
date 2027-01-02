import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { checkRadarUnlock, radarLockedSql, type LockedReturning } from "@/lib/radar/unlock";
import { reportAndContinue } from "@/lib/report-error";

const MAX_DIRTY_CONTACT_IDS = 50;

/**
 * Mark an account's Radar state as dirty so the next scheduled cron pass (subject to
 * debounce & cooldown) or page visit can refresh recommendations around what changed.
 *
 * Designed to be tiny and standalone (imports only `@/db`, `drizzle-orm` and `unlock.ts`) so high-fan-out
 * writers (`user-goals`, `projects/store`, `note-batch-save`, `sync-scheduler`, etc.) never
 * pull Radar's full module graph or introduce import cycles.
 *
 * `unlock`: this save was a note, a goal or a project, so an account still locked is checked
 * against the unlock bar. Left out by everything else (calendar sync above all), which is what
 * keeps the count from running on a timer.
 */
export async function markRadarDirty(
  userId: string,
  options: { contactIds?: readonly string[]; immediate?: boolean; unlock?: boolean } = {}
): Promise<void> {
  if (!userId) return;
  try {
    const db = await getDb();
    const now = new Date();
    const incomingIds = (options.contactIds ?? [])
      .map((id) => id.trim())
      .filter((id) => id.length > 0 && id.length <= 64);

    let merged: string[] | undefined;
    if (incomingIds.length > 0) {
      const row = await db.query.userSettings.findFirst({
        where: eq(userSettings.userId, userId),
        columns: { radarDirtyContactIds: true },
      });
      merged = Array.from(
        new Set([...(Array.isArray(row?.radarDirtyContactIds) ? row.radarDirtyContactIds : []), ...incomingIds])
      ).slice(0, MAX_DIRTY_CONTACT_IDS);
    }

    const update = db
      .update(userSettings)
      .set({
        radarDirtyAt: options.immediate ? now : sql`coalesce(${userSettings.radarDirtyAt}, ${now})`,
        ...(merged ? { radarDirtyContactIds: merged } : {}),
        updatedAt: now,
      })
      .where(eq(userSettings.userId, userId));
    const [after] = await (update as unknown as LockedReturning).returning({ locked: radarLockedSql(userId) });
    if (options.unlock && after?.locked) {
      await checkRadarUnlock(userId).catch(reportAndContinue({ where: "job.radar.unlock", userId }, null));
    }
  } catch {
    // Best-effort wake hint; Radar still runs on schedule or manual refresh.
  }
}

/**
 * Clears dirty markers after a Radar run completes, only if nothing new arrived while running
 * (checks `radarDirtyAt <= startedAt` or null).
 */
export async function clearRadarDirty(userId: string, startedAt: Date): Promise<void> {
  if (!userId) return;
  try {
    const db = await getDb();
    await db
      .update(userSettings)
      .set({
        radarDirtyAt: null,
        radarDirtyContactIds: [],
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(userSettings.userId, userId),
          sql`(${userSettings.radarDirtyAt} IS NULL OR ${userSettings.radarDirtyAt} <= ${startedAt})`
        )
      );
    // Safety net for clean accounts with stale empty arrays
    await db
      .update(userSettings)
      .set({ radarDirtyContactIds: [] })
      .where(
        and(
          eq(userSettings.userId, userId),
          isNull(userSettings.radarDirtyAt),
          sql`jsonb_array_length(${userSettings.radarDirtyContactIds}) > 0`
        )
      );
  } catch {
    // Non-fatal.
  }
}

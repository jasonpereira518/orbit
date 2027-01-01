/**
 * When a person themselves last used Orbit: an open tab, the browser extension or a connected
 * assistant.
 *
 * `user_settings.last_active_at` cannot answer that, because `ensureUserSettings` stamps it for
 * background jobs too. "It's been a while" emails are sent from `last_used_at`, so call this
 * only where the person is the one asking, never from a sync, a cron job or the REST API.
 *
 * Like `presence.ts`, this imports nothing that reaches `next/server`.
 */
import { and, eq, isNull, lte, or } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { reportError } from "@/lib/report-error";

const OWN_USE_THROTTLE_MS = 15 * 60 * 1000;
/** While the database is down every request that stamps fails, and one line an hour says so. */
const REPORT_EVERY_MS = 60 * 60 * 1000;
let lastReport = Number.NEGATIVE_INFINITY;

/**
 * Stamp `last_used_at`, at most once per account every 15 minutes.
 *
 * `lastUsedAt` is the value on the row the caller already holds, so a fresh one costs no query.
 * The WHERE clause re-checks it, because requests that arrive together all hold the old row.
 *
 * Never throws, and does not touch `updated_at`: using Orbit is not a settings change.
 */
export async function stampOwnUse(
  userId: string,
  lastUsedAt: Date | null,
  now: Date = new Date()
): Promise<void> {
  if (lastUsedAt && now.getTime() - lastUsedAt.getTime() < OWN_USE_THROTTLE_MS) return;

  try {
    const db = await getDb();
    await db
      .update(userSettings)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(userSettings.userId, userId),
          or(
            isNull(userSettings.lastUsedAt),
            lte(userSettings.lastUsedAt, new Date(now.getTime() - OWN_USE_THROTTLE_MS))
          )
        )
      );
  } catch (err) {
    // A usage stamp is never worth failing a request over. But "it's been a while" emails are sent
    // from it, so stamps that stop being written must not go unseen.
    if (now.getTime() - lastReport < REPORT_EVERY_MS) return;
    lastReport = now.getTime();
    // Its own message can quote the whole row.
    const kind = err instanceof Error ? err.constructor.name : typeof err;
    reportError(new Error(`When someone last used Orbit could not be saved (${kind}).`), { where: "own-use.stamp" });
  }
}

/**
 * When a person themselves last used Orbit: an open tab, the browser extension or a connected
 * assistant.
 *
 * `user_settings.last_active_at` cannot answer that, because `ensureUserSettings` stamps it for
 * background jobs too. "It's been a while" emails are sent from `last_used_at`, so call this
 * only where the person is the one asking, never from a sync, a cron job or an API key.
 *
 * Like `presence.ts`, this imports nothing that reaches `next/server`.
 */
import { and, eq, isNull, lte, or } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";

const OWN_USE_THROTTLE_MS = 15 * 60 * 1000;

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
  } catch {
    // A usage stamp is never worth failing a request over.
  }
}

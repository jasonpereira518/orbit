import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { TZ_COOKIE, isValidTimeZone, resolveTimeZone, ymdInZone } from "@/lib/reminder-due-bucket";

/**
 * The zone of whoever is asking. Server only. The `orbit-tz` cookie (this browser, right now)
 * first, then the zone the app layout last saved for the account, then UTC. Outside a request
 * (MCP, cron, scripts) there is no cookie and the saved zone answers.
 *
 * Reads the column itself rather than `userTimeZone` (meeting-context.ts): that module's
 * imports would follow every caller of this one into the marketing bundle graph.
 */
export async function viewerTimeZone(userId?: string | null): Promise<string> {
  try {
    const { cookies } = await import("next/headers");
    const raw = (await cookies()).get(TZ_COOKIE)?.value;
    if (isValidTimeZone(raw)) return raw;
  } catch {
    // No request scope.
  }
  if (!userId) return "UTC";
  const db = await getDb();
  const row = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: { radarDigestTz: true },
  });
  return resolveTimeZone(row?.radarDigestTz);
}

/**
 * Whether a window of interactions opening on `day` (YYYY-MM-DD…) opens today or later for the
 * user. "This month" is who they met; "this week from today" also asks who is booked, so only
 * such a window counts the meetings calendar sync logs ahead (`hasHappened`).
 */
export async function opensAhead(userId: string, day: string | null | undefined): Promise<boolean> {
  return Boolean(day) && day!.slice(0, 10) >= ymdInZone(new Date(), await viewerTimeZone(userId));
}

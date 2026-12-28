/**
 * The Events page's Recommended tab: upcoming events Radar's web pass found near the person
 * (`src/lib/radar/opportunities.ts`). Every one has a link the search cited and a date in the
 * future; nothing here is invented. Empty until the person's account has run a web pass.
 *
 * The web pass asks only for in-person events in the one city the account set
 * at the time (`career_profile.city`, else the imported profile location), so every suggestion is
 * in person and in that city. That is why the tab has no city or online filter: neither could ever narrow
 * the list. Dismissing one is stored on the Radar row, so it stays gone on Radar too.
 */
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { events, radarOpportunities, userSettings } from "@/db/schema";
import { resolveThemeColor } from "@/lib/events/theme";
import { dismissOpportunityForUser } from "@/lib/radar/opportunity-actions";

export type RecommendedEvent = {
  id: string;
  title: string;
  description: string;
  startsAt: string;
  endsAt?: string | null;
  venue: string | null;
  city: string | null;
  attendanceMode: "offline" | "online" | "mixed";
  url: string;
  coverImageUrl?: string | null;
  themeColor: string;
  organizerName: string | null;
  platform: "luma" | "eventbrite" | "partiful" | "web";
  /** 0 = no score to show. */
  matchScore: number;
  matchReasons: string[];
  topics: string[];
  alreadyAdded: boolean;
};

const SHOWN = 12;

function platformOf(url: string): RecommendedEvent["platform"] {
  const host = new URL(url).hostname;
  if (/(^|\.)(lu\.ma|luma\.com)$/.test(host)) return "luma";
  if (/(^|\.)eventbrite\./.test(host)) return "eventbrite";
  if (/(^|\.)partiful\.com$/.test(host)) return "partiful";
  return "web";
}

/** Why the tab may be empty: Radar off, no city to search, or simply nothing found yet. */
export type RecommendedEventsStatus = { radarOn: boolean; city: string | null };

export async function getRecommendedEventsStatus(userId: string): Promise<RecommendedEventsStatus> {
  const db = await getDb();
  const [s] = await db
    .select({ enabledAt: userSettings.radarEnabledAt, paused: userSettings.radarPaused, career: userSettings.careerProfile })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return {
    radarOn: Boolean(s?.enabledAt) && !s?.paused,
    city: searchCity(s?.career),
  };
}

/** The city the web pass searched, read the way it reads it (`runRadarWebForUser`). */
function searchCity(career: { city?: string | null; profile?: { location?: string | null } | null } | null | undefined): string | null {
  const city = (career?.city ?? career?.profile?.location ?? "").trim();
  return city ? city.slice(0, 120) : null;
}

export async function getRecommendedUpcomingEvents(userId: string, now: Date = new Date()): Promise<RecommendedEvent[]> {
  const db = await getDb();
  const [rows, mine] = await Promise.all([
    db
      .select()
      .from(radarOpportunities)
      .where(
        and(
          eq(radarOpportunities.userId, userId),
          eq(radarOpportunities.kind, "event"),
          inArray(radarOpportunities.status, ["found", "pending"]),
          gt(radarOpportunities.startsAt, now)
        )
      )
      .orderBy(asc(radarOpportunities.startsAt))
      .limit(SHOWN),
    db.select({ url: events.url }).from(events).where(eq(events.userId, userId)),
  ]);
  const added = new Set(mine.map((e) => e.url).filter(Boolean));
  return rows.flatMap((r) => {
    if (!r.url || !r.startsAt) return [];
    // The writer puts the venue the page (or search) gave in the proof's label: "At <venue>".
    const label = r.evidence[0]?.label ?? "";
    return [
      {
        id: r.id,
        title: r.title,
        description: r.why ?? "",
        startsAt: r.startsAt.toISOString(),
        endsAt: null,
        venue: label.startsWith("At ") ? label.slice(3) : null,
        // The city that search was for, not today's setting: it may have changed since, and
        // adding the event keeps this value. Finds from before it was recorded have none.
        city: r.evidence[0]?.city ?? null,
        attendanceMode: "offline" as const,
        url: r.url,
        coverImageUrl: null,
        themeColor: resolveThemeColor({ seed: r.title }).color,
        organizerName: null,
        platform: platformOf(r.url),
        matchScore: 0,
        // The one reason there is already reads as the description.
        matchReasons: [],
        topics: [],
        alreadyAdded: added.has(r.url),
      },
    ];
  });
}

/** Dismiss a suggestion for good: the Radar row is marked dismissed, so it is gone there too. */
export async function dismissRecommendedEventForUser(userId: string, id: string): Promise<{ ok: boolean }> {
  return dismissOpportunityForUser(userId, id, null);
}

/** Undo for a dismissal: back to found, only for this account's own dismissed event finds. */
export async function restoreRecommendedEventForUser(userId: string, id: string): Promise<{ ok: boolean }> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false };
  const db = await getDb();
  const restored = await db
    .update(radarOpportunities)
    .set({ status: "found", dismissReason: null, updatedAt: new Date() })
    .where(
      and(
        eq(radarOpportunities.id, id),
        eq(radarOpportunities.userId, userId),
        eq(radarOpportunities.kind, "event"),
        eq(radarOpportunities.status, "dismissed")
      )
    )
    // A bare `.returning()`: the explicit column form does not type-check against the union `Db`.
    .returning();
  return { ok: restored.length > 0 };
}

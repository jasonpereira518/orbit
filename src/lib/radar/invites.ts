/**
 * The meeting a Radar card suggests, and its one-click "Add to calendar".
 *
 * Pre-constructs smart meeting slots with context-derived agendas, and writes the one picked to
 * the person's own Google or Outlook calendar. The contact is not invited or emailed.
 */
import { and, eq, gte, lte } from "drizzle-orm";
import { getDb } from "@/db";
import { calendarEvents, contacts, recommendations } from "@/db/schema";
import { freeSlots } from "@/lib/calendar-free";
import { addCalendarMeeting, calendarWriteState, type CalendarProvider } from "@/lib/calendar-write";
import { fromWallClockInput } from "@/lib/events/wall-clock";
import { recordFeedback } from "@/lib/radar/store";
import type { RadarCalendarInvite, RadarCalendarSlot } from "@/lib/radar/types";
import { localClock } from "@/lib/radar/digest";
import { reportError } from "@/lib/report-error";

const DAY_MS = 86_400_000;
const SLOT_MINUTES = 30;
const MAX_PROPOSED_SLOTS = 3;

export type BusyCalendarEvent = {
  startAt: Date;
  endAt: Date | null;
  allDay: boolean;
  selfResponse: string | null;
};

function formatSlotLabel(start: Date, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(start);
  } catch {
    return start.toISOString().slice(0, 16);
  }
}

function addLocalDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0)).toISOString().slice(0, 10);
}

function fallbackSlots(now: Date, tz: string = "UTC"): RadarCalendarSlot[] {
  const baseYmd = localClock(now, tz).ymd;
  const slots: RadarCalendarSlot[] = [];
  for (let offset = 2; offset <= 10 && slots.length < MAX_PROPOSED_SLOTS; offset++) {
    const ymd = addLocalDaysYmd(baseYmd, offset);
    const noonUtc = new Date(`${ymd}T12:00:00Z`);
    const wd = localClock(noonUtc, tz).weekday;
    if (wd === 6 || wd === 7) continue;
    const start = fromWallClockInput(`${ymd}T10:00`, tz) ?? new Date(`${ymd}T15:00:00Z`);
    if (start.getTime() <= now.getTime() + 2 * 3_600_000) continue;
    const end = new Date(start.getTime() + SLOT_MINUTES * 60_000);
    slots.push({
      startTime: start.toISOString(),
      endTime: end.toISOString(),
      label: formatSlotLabel(start, tz),
    });
  }
  if (slots.length === 0) {
    const start = new Date(now.getTime() + 3 * DAY_MS);
    const end = new Date(start.getTime() + SLOT_MINUTES * 60_000);
    slots.push({
      startTime: start.toISOString(),
      endTime: end.toISOString(),
      label: formatSlotLabel(start, tz),
    });
  }
  return slots;
}

/**
 * Computes up to 3 conflict-free 30-minute meeting slots across upcoming weekdays using real
 * `calendar_events` busy intervals in `tz`.
 */
export function selectFreeInviteSlots(
  busyEvents: BusyCalendarEvent[],
  now: Date,
  tz: string = "UTC",
  count: number = MAX_PROPOSED_SLOTS
): RadarCalendarSlot[] {
  if (busyEvents.length === 0) return fallbackSlots(now, tz).slice(0, count);
  const baseYmd = localClock(now, tz).ymd;
  const out: RadarCalendarSlot[] = [];
  for (let offset = 1; offset <= 9 && out.length < count; offset++) {
    const ymd = addLocalDaysYmd(baseYmd, offset);
    const wd = localClock(new Date(`${ymd}T12:00:00Z`), tz).weekday;
    if (wd === 6 || wd === 7) continue;
    const gaps = freeSlots(busyEvents, ymd, tz, { from: "09:30", to: "17:00", minMinutes: SLOT_MINUTES });
    if (gaps.length === 0) continue;
    // Pick the first clean gap at least 2 hours after `now` (skip half-hour if morning started earlier)
    for (const gap of gaps) {
      if (gap.start.getTime() < now.getTime() + 2 * 3_600_000) continue;
      if (gap.end.getTime() - gap.start.getTime() < SLOT_MINUTES * 60_000) continue;
      const start = gap.start;
      const end = new Date(start.getTime() + SLOT_MINUTES * 60_000);
      out.push({
        startTime: start.toISOString(),
        endTime: end.toISOString(),
        label: formatSlotLabel(start, tz),
      });
      break;
    }
  }
  return out.length > 0 ? out : fallbackSlots(now, tz).slice(0, count);
}

/**
 * Calculates a logical next available meeting slot (local working-hours slot, DST-safe).
 */
export function calculateNextSuggestedSlot(now: Date, tz: string = "UTC"): Date {
  return new Date(fallbackSlots(now, tz)[0].startTime);
}

/**
 * Reads the user's mirrored `calendar_events` once for `[now, now + 9d]` so a batch of
 * Radar cards can all get real conflict-free slots in a single DB read.
 */
export async function loadBusyCalendarEvents(userId: string, now: Date): Promise<BusyCalendarEvent[]> {
  const db = await getDb();
  const to = new Date(now.getTime() + 9 * DAY_MS);
  return db
    .select({
      startAt: calendarEvents.startAt,
      endAt: calendarEvents.endAt,
      allDay: calendarEvents.allDay,
      selfResponse: calendarEvents.selfResponse,
    })
    .from(calendarEvents)
    .where(and(eq(calendarEvents.userId, userId), gte(calendarEvents.startAt, now), lte(calendarEvents.startAt, to)));
}

/**
 * Prepares a suggested calendar invite payload for a Radar recommendation card.
 */
export function prepareSuggestedCalendarInvite(
  contact: { fullName: string; email?: string | null },
  reason: string,
  now: Date,
  tz: string = "UTC",
  slots?: readonly RadarCalendarSlot[]
): RadarCalendarInvite {
  const chosenSlots = slots && slots.length > 0 ? [...slots] : fallbackSlots(now, tz);
  const first = chosenSlots[0];
  const cleanReason = reason.replace(/^(prep|heads_up|follow_up|opportunity|reach_out|reconnect|introduce|ask|share):\s*/i, "");

  return {
    title: `Catch up: ${contact.fullName}`,
    proposedStartTime: first.startTime,
    proposedSlots: chosenSlots,
    durationMinutes: SLOT_MINUTES,
    agenda: `Discussion & follow-up regarding: ${cleanReason.slice(0, 100)}`,
    attendeeEmail: contact.email ?? undefined,
    attendeeName: contact.fullName,
    status: "suggested",
  };
}

const CARD_CHANGED = { ok: false as const, message: "That card has already changed — refresh to see the latest" };
const NO_CALENDAR = { ok: false as const, message: "Connect Google or Outlook in Settings to add meetings to your calendar" };

/**
 * A Radar card's "Add to calendar": puts the meeting on the person's own Google or Outlook
 * calendar and settles the card. Nobody is emailed (`calendar-write.ts`). When no calendar may be
 * written the card stays as it was, and `grant` names the provider to ask when one is connected.
 */
export async function confirmCalendarInviteFromRecommendation(
  userId: string,
  recommendationId: string,
  overrides?: { startTime?: string; title?: string; agenda?: string }
): Promise<{ ok: true; message: string; eventId: string } | { ok: false; message: string; grant?: CalendarProvider }> {
  try {
    const db = await getDb();
    const [rec] = await db
      .select({
        id: recommendations.id,
        contactId: recommendations.contactId,
        kind: recommendations.kind,
        status: recommendations.status,
        invite: recommendations.suggestedCalendarInvite,
      })
      .from(recommendations)
      .where(and(eq(recommendations.id, recommendationId), eq(recommendations.userId, userId)))
      .limit(1);

    if (!rec) return { ok: false, message: "Recommendation not found" };
    if (rec.status !== "pending") return CARD_CHANGED;

    const [contact] = await db
      .select({ fullName: contacts.fullName })
      .from(contacts)
      .where(and(eq(contacts.id, rec.contactId), eq(contacts.userId, userId)))
      .limit(1);

    if (!contact) return { ok: false, message: "Contact not found" };

    const title = overrides?.title || rec.invite?.title || `Catch up: ${contact.fullName}`;
    const startTimeStr = overrides?.startTime || rec.invite?.proposedStartTime;
    const startsAt = startTimeStr ? new Date(startTimeStr) : calculateNextSuggestedSlot(new Date());
    const description = overrides?.agenda || rec.invite?.agenda || "Catch up call via Orbit";
    const durationMin = rec.invite?.durationMinutes ?? SLOT_MINUTES;

    const state = await calendarWriteState(userId);
    if (state.kind === "grant") {
      return { ok: false, grant: state.provider, message: "Allow Orbit to add events to your calendar, then try again" };
    }
    if (state.kind === "none") return NO_CALENDAR;

    // The card is claimed before the calendar is touched: a second press at the same moment, in
    // another tab say, finds it settled instead of adding a second meeting.
    const card = and(eq(recommendations.id, rec.id), eq(recommendations.userId, userId));
    const now = new Date();
    const claimed = await db
      .update(recommendations)
      .set({ status: "accepted", resolvedAt: now, actedAt: now, updatedAt: now })
      .where(and(card, eq(recommendations.status, "pending")))
      .returning();
    if (!claimed.length) return CARD_CHANGED;
    let added: Awaited<ReturnType<typeof addCalendarMeeting>> = null;
    try {
      added = await addCalendarMeeting(userId, { title, startsAt, durationMin, description });
    } finally {
      if (!added) await db.update(recommendations).set({ status: "pending", resolvedAt: null, actedAt: null }).where(card);
    }
    if (!added) return NO_CALENDAR;

    await db
      .update(recommendations)
      .set({
        suggestedCalendarInvite: {
          ...(rec.invite || {}),
          title,
          proposedStartTime: startsAt.toISOString(),
          durationMinutes: durationMin,
          agenda: description,
          status: "confirmed",
          calendarEventKey: added.eventId,
        },
      })
      .where(card);

    await recordFeedback(userId, {
      contactId: rec.contactId,
      recommendationId: rec.id,
      kind: rec.kind,
      action: "accepted",
    });

    return {
      ok: true,
      eventId: added.eventId,
      message: `Added to your ${added.provider === "google" ? "Google" : "Outlook"} calendar`,
    };
  } catch (err) {
    const message = "Couldn’t add that to your calendar — try again?";
    reportError(err, { where: "confirmCalendarInviteFromRecommendation", userId, words: message, seen: true, extra: { recommendationId } });
    return { ok: false, message };
  }
}

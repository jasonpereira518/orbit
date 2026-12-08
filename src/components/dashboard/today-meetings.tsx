/**
 * Today's remaining meetings, as rows for the dashboard's Today list. Read from
 * `calendar_events` (no Google round-trip) and from the meetings Orbit keeps itself (a `meet`
 * reminder set at a time — what chat's `create_meeting` makes), marked "in Orbit".
 */
import { and, eq, gte, inArray, lt } from "drizzle-orm";
import { cookies } from "next/headers";
import { after } from "next/server";
import { getDb } from "@/db";
import { contacts, reminders } from "@/db/schema";
import { listUpcomingEvents, relinkEvents } from "@/lib/calendar-events";
import { hhmmInZone, userTimeZone } from "@/lib/meeting-context";
import { isDateOnlyDue, isValidTimeZone, TZ_COOKIE, ymdInZone } from "@/lib/reminder-due-bucket";
import { captureRadarTimeZone } from "@/lib/radar/digest";

export type TodayMeeting = {
  key: string;
  at: Date;
  endAt: Date | null;
  title: string;
  /** The first guest you know, who stands for the meeting in the row. */
  contactId: string | null;
  name: string | null;
  firstName: string | null;
  photo: string | null;
  /** "with Priya + 2", or "in Orbit". */
  sub: string | null;
  /** Prep in chat, offered when a known contact is on the guest list. */
  prep: string | null;
  /** Web links only: an ICS feed can carry any scheme. */
  join: string | null;
};

/** Pending `meet` reminders from an hour ago to a day ahead — cut to the local day by the caller. */
async function orbitMeetings(userId: string, now: Date) {
  const db = await getDb();
  return db
    .select({
      id: reminders.id,
      title: reminders.title,
      dueDate: reminders.dueDate,
      calendarEventKey: reminders.calendarEventKey,
      contactId: reminders.contactId,
      contactName: contacts.preferredName,
      contactFullName: contacts.fullName,
      contactFirstName: contacts.firstName,
      photo: contacts.profileImageUrl,
    })
    .from(reminders)
    .leftJoin(contacts, eq(contacts.id, reminders.contactId))
    .where(
      and(
        eq(reminders.userId, userId),
        eq(reminders.status, "pending"),
        eq(reminders.actionKind, "meet"),
        gte(reminders.dueDate, new Date(now.getTime() - 3_600_000)),
        lt(reminders.dueDate, new Date(now.getTime() + 86_400_000))
      )
    )
    .limit(6);
}

/** The viewer's zone: this browser's first, and remembered for chat and the prep card. */
export async function dashboardTimeZone(userId: string): Promise<string> {
  const browserTz = (await cookies()).get(TZ_COOKIE)?.value;
  if (isValidTimeZone(browserTz)) {
    after(() => captureRadarTimeZone(userId, browserTz).catch(() => undefined));
    return browserTz;
  }
  return userTimeZone(userId);
}

export async function loadTodayMeetings(userId: string, now: Date, tz: string): Promise<TodayMeeting[]> {
  const [events, kept] = await Promise.all([
    // In progress counts (the read is by overlap); a day at most 24h ahead, cut to the local day below.
    listUpcomingEvents(userId, { from: now, to: new Date(now.getTime() + 86_400_000), limit: 30 }),
    orbitMeetings(userId, now).catch(() => []),
  ]);
  const today = ymdInZone(now, tz);
  const shown = events
    .filter((e) => !e.allDay && e.selfResponse !== "declined" && ymdInZone(e.startAt, tz) <= today)
    .slice(0, 6);
  // A meeting Orbit also put on the calendar shows once, as the calendar's row.
  const onCalendar = new Set(events.map((e) => e.providerEventId));
  const ours: TodayMeeting[] = kept.flatMap((r) => {
    if (!r.dueDate || isDateOnlyDue(r.dueDate) || ymdInZone(r.dueDate, tz) > today) return [];
    if (r.calendarEventKey && onCalendar.has(r.calendarEventKey)) return [];
    const who = r.contactName || r.contactFullName;
    return [
      {
        key: `orbit:${r.id}`,
        at: r.dueDate,
        endAt: null,
        title: r.title,
        contactId: r.contactId,
        name: who,
        firstName: r.contactFirstName,
        photo: r.photo,
        sub: who ? `${who} · in Orbit` : "in Orbit",
        prep: null,
        join: null,
      },
    ];
  });
  if (!shown.length) return ours;

  // Someone added since the last sync shows by name.
  const rows = await relinkEvents(userId, shown);
  // The calendar's own guest name is often blank (the email showed instead), so known guests
  // read their name and photo from the contact.
  const ids = [...new Set(rows.flatMap((e) => e.attendees.map((a) => a.contactId)).filter((id): id is string => !!id))];
  const found = ids.length
    ? await (await getDb())
        .select({
          id: contacts.id,
          fullName: contacts.fullName,
          firstName: contacts.firstName,
          profileImageUrl: contacts.profileImageUrl,
        })
        .from(contacts)
        .where(and(eq(contacts.userId, userId), inArray(contacts.id, ids)))
    : [];
  const byId = new Map(found.map((c) => [c.id, c]));

  const calendar: TodayMeeting[] = rows.map((e) => {
    const known = e.attendees.flatMap((a) => {
      const c = a.contactId ? byId.get(a.contactId) : undefined;
      return c ? [c] : [];
    });
    const lead = known[0];
    const leadName = lead?.fullName || e.attendees[0]?.name || e.attendees[0]?.email || null;
    const others = Math.max(e.attendeeCount, e.attendees.length) - 1;
    const title = e.title || "Untitled meeting";
    return {
      key: `cal:${e.id}`,
      at: e.startAt,
      endAt: e.endAt,
      title,
      contactId: lead?.id ?? null,
      name: leadName,
      firstName: lead?.firstName ?? null,
      photo: lead?.profileImageUrl ?? null,
      sub: leadName ? `with ${leadName}${others > 0 ? ` + ${others}` : ""}` : null,
      prep: lead ? `/chat?q=${encodeURIComponent(`Prep me for my ${hhmmInZone(e.startAt, tz)} meeting, “${title}”`)}` : null,
      join: e.conferenceUrl && /^https?:\/\//i.test(e.conferenceUrl) ? e.conferenceUrl : null,
    };
  });
  return [...calendar, ...ours];
}

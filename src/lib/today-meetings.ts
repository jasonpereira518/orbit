/**
 * Today's remaining meetings, for the dashboard's Today list: the calendar's (read from
 * `calendar_events`, so no Google round-trip) and the ones Orbit keeps itself (a `meet`
 * reminder set at a time, which is what chat's `create_meeting` makes).
 */
import { and, asc, eq, gte, inArray, lt } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts, reminders, type CalendarEventAttendee } from "@/db/schema";
import { listUpcomingEvents, relinkEvents } from "@/lib/calendar-events";
import { clientAvatarUrlSql } from "@/lib/contact-avatar-sql";
import { formatTime } from "@/lib/dates";
import { firstNameOf } from "@/lib/names/parse";
import { hhmmInZone } from "@/lib/meeting-context";
import { isDateOnlyDue, ymdInZone } from "@/lib/reminder-due-bucket";
import type { DayPerson, DueRow } from "@/lib/dashboard-day";

export type TodayMeeting = {
  id: string;
  at: Date;
  title: string;
  sub: string | null;
  /** "2:00 PM", or "Now" once it has started. */
  time: string;
  /** Who the row shows: the first guest you know. */
  person: DayPerson | null;
  contactId: string | null;
  /** Set on a meeting Orbit keeps: the reminder it is. */
  reminderId: string | null;
  /** And what editing it opens with. */
  reminder: DueRow["reminder"];
  /** Chat's prep for it. Only when you know someone who is coming. */
  prep: string | null;
  join: string | null;
  record: string | null;
  /** Guests who are not contacts yet, to add from the row's menu. */
  strangers: { name: string; email: string }[];
};

const HOUR = 3_600_000;
const CALL: Record<string, string> = { meet: "Google Meet", zoom: "Zoom", teams: "Teams", webex: "Webex" };

function length(from: Date, to: Date | null): string | null {
  const min = to ? Math.round((to.getTime() - from.getTime()) / 60_000) : 0;
  if (min <= 0) return null;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return [h && `${h} ${h === 1 ? "hour" : "hours"}`, rest && `${rest} minutes`].filter(Boolean).join(" ");
}

/** Pending `meet` reminders from an hour ago to a day ahead, cut to the local day by the caller. */
async function orbitMeetings(userId: string, now: Date) {
  const db = await getDb();
  return db
    .select({
      id: reminders.id,
      title: reminders.title,
      description: reminders.description,
      listId: reminders.listId,
      noteBatchId: reminders.noteBatchId,
      dueDate: reminders.dueDate,
      calendarEventKey: reminders.calendarEventKey,
      contactId: reminders.contactId,
      preferredName: contacts.preferredName,
      fullName: contacts.fullName,
      photo: clientAvatarUrlSql,
    })
    .from(reminders)
    .leftJoin(contacts, eq(contacts.id, reminders.contactId))
    .where(
      and(
        eq(reminders.userId, userId),
        eq(reminders.status, "pending"),
        eq(reminders.actionKind, "meet"),
        gte(reminders.dueDate, new Date(now.getTime() - HOUR)),
        lt(reminders.dueDate, new Date(now.getTime() + 24 * HOUR))
      )
    )
    .orderBy(asc(reminders.dueDate))
    .limit(6);
}

export async function loadTodayMeetings(userId: string, tz: string, now: Date): Promise<TodayMeeting[]> {
  const [events, kept] = await Promise.all([
    // In progress counts (the read is by overlap); a day at most 24h ahead, cut to the local day below.
    listUpcomingEvents(userId, { from: now, to: new Date(now.getTime() + 24 * HOUR), limit: 30 }),
    orbitMeetings(userId, now).catch(() => []),
  ]);
  const today = ymdInZone(now, tz);
  const time = (at: Date) => (at <= now ? "Now" : formatTime(at, { timeZone: tz }));
  const shown = events.filter((e) => !e.allDay && e.selfResponse !== "declined" && ymdInZone(e.startAt, tz) <= today);

  // A meeting Orbit also put on the calendar shows once, as the calendar's row, if it has one:
  // declined there but still kept here, it is Orbit's row that says so.
  const onCalendar = new Set(shown.map((e) => e.providerEventId));
  const ours: TodayMeeting[] = kept.flatMap((r) => {
    const at = r.dueDate;
    if (!at || isDateOnlyDue(at) || ymdInZone(at, tz) > today) return [];
    if (r.calendarEventKey && onCalendar.has(r.calendarEventKey)) return [];
    const name = r.preferredName || r.fullName;
    return [{
      id: r.id,
      at,
      title: r.title,
      sub: name && !r.title.includes(name) ? `${name}, kept in Orbit` : "Kept in Orbit",
      time: time(at),
      person: r.contactId && name ? { id: r.contactId, name, first: firstNameOf(name), photo: r.photo } : null,
      contactId: r.contactId,
      reminderId: r.id,
      reminder: { description: r.description, dueDate: at, listId: r.listId, actionKind: "meet", noteBatchId: r.noteBatchId },
      prep: null,
      join: null,
      record: null,
      strangers: [],
    }];
  });
  if (!shown.length) return ours;

  // Someone added since the last sync shows by name.
  const rows = await relinkEvents(userId, shown);
  // The calendar's own guest name is often blank (the email showed instead), so known guests
  // read their name and photo from the contact.
  const ids = [...new Set(rows.flatMap((e) => e.attendees.map((a) => a.contactId)).filter((id): id is string => !!id))];
  const known = ids.length
    ? await (await getDb())
        .select({ id: contacts.id, fullName: contacts.fullName, preferredName: contacts.preferredName, photo: clientAvatarUrlSql })
        .from(contacts)
        .where(and(eq(contacts.userId, userId), inArray(contacts.id, ids)))
    : [];
  const byId = new Map(known.map((c) => [c.id, c]));
  const guest = (a: CalendarEventAttendee) => {
    const c = a.contactId ? byId.get(a.contactId) : undefined;
    const name = c?.preferredName || c?.fullName || a.name || a.email;
    return { id: c?.id ?? null, name, email: a.email, photo: c?.photo ?? null };
  };

  const calendar = rows.map((e): TodayMeeting => {
    // Contacts first: the row names someone you know.
    const guests = e.attendees.map(guest).sort((a, b) => Number(!!b.id) - Number(!!a.id));
    const lead = guests[0];
    // Guests Google counted but did not list (a hidden or truncated guest list) count too.
    const others = Math.max(guests.length, e.attendeeCount) - 1;
    const title = e.title || "Untitled meeting";
    const who = lead && [title.includes(lead.name) ? null : lead.name, others > 0 && `${others} ${others === 1 ? "other" : "others"}`].filter(Boolean).join(" and ");
    return {
      id: e.id,
      at: e.startAt,
      title,
      sub: [who, e.conferenceKind && (CALL[e.conferenceKind] ?? "Video call"), length(e.startAt, e.endAt)].filter(Boolean).join(", ") || null,
      time: time(e.startAt),
      person: lead?.id ? { id: lead.id, name: lead.name, first: firstNameOf(lead.name), photo: lead.photo } : null,
      contactId: lead?.id ?? null,
      reminderId: null,
      reminder: null,
      prep: lead?.id ? `/chat?q=${encodeURIComponent(`Prep me for my ${hhmmInZone(e.startAt, tz)} meeting, “${e.title}”`)}` : null,
      // Only a web link: an ICS feed can carry any scheme.
      join: e.conferenceUrl && /^https?:\/\//i.test(e.conferenceUrl) ? e.conferenceUrl : null,
      record: `/meetings?candidate=${encodeURIComponent(e.providerEventId)}`,
      strangers: guests.filter((g) => !g.id && g.email).slice(0, 3).map((g) => ({ name: g.name === g.email ? "" : g.name, email: g.email })),
    };
  });
  return [...calendar, ...ours].sort((a, b) => a.at.getTime() - b.at.getTime());
}

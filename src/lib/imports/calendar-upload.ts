/**
 * A calendar file dropped on /imports, as the meetings it logs.
 *
 * One definition for the preview and the import, so a confirm logs exactly what the preview
 * counted. Pure, and outside `src/actions/imports.ts` because a `"use server"` file can only
 * export async functions; outside `calendar-import.ts` because that file reaches the browser.
 */
import Papa from "papaparse";
import type { CalendarEventRowPayload } from "@/db/schema";
import { ownResponse } from "@/lib/calendar-classify";
import {
  CALENDAR_BACKFILL_DAYS,
  CALENDAR_LOOKAHEAD_DAYS,
  mapCalendarCsvRow,
  parseIcsEvents,
  peopleFromEvent,
  windowCalendarEvents,
  type ParsedCalendarEvent,
} from "@/lib/calendar-import";
import { expandIcsEvents, latestPastOccurrences } from "@/lib/recurrence";

const DAY_MS = 86_400_000;

/**
 * Every meeting in an .ics file, repeats included: a weekly 1:1 is ONE event in the file, dated
 * the week it began. Expanded with the same ids the calendar syncs use, so a meeting both of
 * them saw is one interaction.
 */
function icsMeetings(text: string, selfEmails: string[], now: Date): ParsedCalendarEvent[] {
  const parsed = parseIcsEvents(text);
  // One expansion returns at most MAX_OCCURRENCES (400) of a series, oldest first, so two years
  // of a daily meeting would stop months ago. Half the window holds under 400 days.
  const from = now.getTime() - CALENDAR_BACKFILL_DAYS * DAY_MS;
  const to = now.getTime() + CALENDAR_LOOKAHEAD_DAYS * DAY_MS;
  const middle = new Date((from + to) / 2);
  const events = [
    ...expandIcsEvents(parsed, { from: new Date(from), to: middle }),
    ...expandIcsEvents(parsed, { from: middle, to: new Date(to) }),
  ];
  // A one-off comes back from both halves.
  const once = new Map(events.map((e) => [`${e.uid}|${e.start?.getTime()}`, e]));
  return [...once.values()].filter(
    (e) => e.status?.toUpperCase() !== "CANCELLED" && ownResponse(e, selfEmails)?.toUpperCase() !== "DECLINED"
  );
}

function csvMeetings(text: string): ParsedCalendarEvent[] {
  const { data } = Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: true });
  return data.map((row, i) => {
    const { attendees, ...mapped } = mapCalendarCsvRow(row);
    return {
      ...mapped,
      uid: `csv-${i}-${mapped.summary}`,
      attendees: attendees.map((part) => ({
        name: part.replace(/<[^>]+>/, "").trim(),
        email: (part.match(/([\w.+-]+@[\w.-]+)/)?.[1] || "").toLowerCase(),
      })),
      organizer: null,
    };
  });
}

/** The file's meetings inside the upload window, and how many it held in all. */
export function uploadedCalendarEvents(input: {
  kind: "ics" | "csv";
  text: string;
  /** The user's own addresses, to find their answer among an invite's. */
  selfEmails: string[];
  now?: Date;
}): { total: number; events: ParsedCalendarEvent[] } {
  const now = input.now ?? new Date();
  const events = input.kind === "ics" ? icsMeetings(input.text, input.selfEmails, now) : csvMeetings(input.text);
  return { total: events.length, events: windowCalendarEvents(events, now) };
}

/**
 * One row per (event, attendee) pair — see `CalendarEventRowPayload`'s doc comment. An event with
 * no attendees and no organizer contributes none. Only a series' latest past meeting may ask for
 * a follow-up: a weekly 1:1 is one person to follow up with, not three weeks of them.
 *
 * ponytail: a daily meeting of 100 people fills the 50,000-row limit by itself, and the whole file
 * is then refused. Stage only the people who match a contact if real calendars hit that.
 */
export function calendarUploadRows(
  events: ParsedCalendarEvent[],
  createFollowUps: boolean,
  now: Date = new Date()
): CalendarEventRowPayload[] {
  const latest = latestPastOccurrences(events, now);
  return events.flatMap((event) =>
    peopleFromEvent(event).map((person) => ({
      kind: "calendar_event" as const,
      eventUid: event.uid,
      summary: event.summary,
      description: event.description,
      location: event.location,
      start: event.start ? event.start.toISOString() : null,
      end: event.end ? event.end.toISOString() : null,
      attendeeName: person.name,
      attendeeEmail: person.email,
      createFollowUps: createFollowUps && latest.has(event.uid),
    }))
  );
}

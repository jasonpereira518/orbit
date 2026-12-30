import { fromWallClockInput, offsetMinutes } from "@/lib/events/wall-clock";
import { ianaFromWindowsZone } from "@/lib/windows-zones";

export type ParsedCalendarEvent = {
  uid: string;
  summary: string;
  description: string;
  location: string;
  start: Date | null;
  end: Date | null;
  /**
   * `partstat` (ICS `PARTSTAT`) and `resource` (a room or equipment `CUTYPE`) come from ICS only,
   * and only when the line says — the iCloud window reads them to find the owner's own answer.
   */
  attendees: Array<{ name: string; email: string; partstat?: string; resource?: boolean }>;
  organizer: { name: string; email: string } | null;
  /** A `DTSTART` that is a date, not a time. ICS only; Google says so in its own field. */
  allDay?: boolean;
  /**
   * The event's own link, from the ICS `URL` property or Google's `source.url`.
   *
   * Optional because the CSV path has no such column. It matters to event discovery: a Luma
   * or Partiful feed puts the event page here, which is a far better answer than fishing a
   * link out of the description.
   */
  url?: string | null;
  /** `CONFIRMED` / `TENTATIVE` / `CANCELLED`, where the source said. */
  status?: string | null;
  /**
   * The IANA zone from a `TZID` parameter.
   *
   * Kept because a floating local time is otherwise read in the SERVER's zone — the same
   * class of bug `src/lib/events/wall-clock.ts` exists to prevent, and the reason a 7pm
   * event could display as 2am.
   */
  timezone?: string | null;
  /** The zone is one that used to be read as UTC. `recurrence.ts` keeps the ids such a series has. */
  onceReadAsUtc?: true;
  /**
   * False when the source said the guest list is hidden from guests.
   *
   * Undefined means "not stated", which is treated as visible — an ICS feed does not carry
   * the flag, and its ATTENDEE lines are there in plain sight either way.
   */
  guestsVisible?: boolean;
  /**
   * The calendar owner's own answer — Google's `responseStatus` on the `self` attendee, or the
   * `PARTSTAT` on a personal feed's single ATTENDEE line. `status` is the EVENT's state (a
   * confirmed event you were only invited to is still `CONFIRMED`); this is the user's.
   */
  selfResponse?: string | null;
  /**
   * The raw RRULE value (no `RRULE:` prefix), when the source is a recurring master.
   * Parsing it is `recurrence.ts`'s job; this type only carries it.
   */
  rrule?: string | null;
  /** EXDATE instants, already resolved against the event's TZID. */
  exDates?: Date[] | null;
  /**
   * The `RECURRENCE-ID` instant, when this VEVENT is an OVERRIDE of one occurrence of a
   * recurring series sharing its `uid` — the original (pre-override) scheduled instant of the
   * occurrence being replaced, not this VEVENT's own (possibly moved) `start`. Resolved against
   * its own `TZID`, falling back to the `DTSTART` zone when the line carries none — exactly as
   * `exDates` already does.
   *
   * `null`/absent means this VEVENT is a plain event or a recurring master, never an override.
   * `recurrence.ts`'s `expandEvent`/`expandIcsEvents` are what actually consume this.
   */
  recurrenceId?: Date | null;
};

/**
 * First connect: reach much further back. A new user's orbit is cold precisely
 * because Orbit has no history, and two years of past meetings is the
 * cheapest real evidence available.
 */
export const CALENDAR_BACKFILL_DAYS = 730;
/** How far ahead a calendar upload reads. */
export const CALENDAR_LOOKAHEAD_DAYS = 14;

/**
 * Windows calendar events to a lookback of `CALENDAR_BACKFILL_DAYS` through
 * the next 14 days, for the one-time calendar upload
 * (`previewCalendarImport` / `confirmCalendarImport`). An event whose date could
 * not be read is left out: there is no day to log it on, and logging it as today
 * told the user they had just met.
 *
 * This window is specific to that one-time backfill. If an ongoing-sync
 * consumer is ever added, it must pass its own (shorter) lookback explicitly
 * rather than reusing this function unchanged — otherwise it silently
 * inherits a two-year window instead of a recent one.
 *
 * Lives outside `src/actions/imports.ts` (a `"use server"` file) because a
 * `"use server"` module may only export async functions — plain constant
 * exports there throw at build time.
 */
export function windowCalendarEvents(
  events: ParsedCalendarEvent[],
  now: Date = new Date()
): ParsedCalendarEvent[] {
  const from = now.getTime() - CALENDAR_BACKFILL_DAYS * 86400000;
  const to = now.getTime() + CALENDAR_LOOKAHEAD_DAYS * 86400000;
  return events.filter((e) => {
    if (!e.start) return false;
    const t = e.start.getTime();
    return t >= from && t <= to;
  });
}

function unfoldIcs(text: string) {
  return text.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
}

function unescapeIcs(value: string) {
  return value
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

/** The `TZID=` parameter as written, unquoted: `TZID="Eastern Standard Time"` is legal too. */
function rawTzidOfLine(line: string): string | null {
  const hit = /^[^:]*;TZID=(?:"([^"]+)"|([^:;]+))/i.exec(line);
  return (hit?.[1] ?? hit?.[2])?.trim() || null;
}

/**
 * The zone of a single property line, e.g. `DTSTART;TZID=America/New_York:2026…`, with Outlook's
 * Windows names ("Eastern Standard Time") as the IANA zone they mean.
 */
function tzidOf(line: string): string | null {
  const raw = rawTzidOfLine(line);
  return ianaFromWindowsZone(raw) ?? raw;
}

/** The whole line of a property, e.g. `DTSTART;TZID=America/New_York:2026…`, or "". */
function lineOf(block: string, name: string): string {
  return block.split(/\r?\n/).find((candidate) => new RegExp(`^${name}[;:]`, "i").test(candidate)) ?? "";
}

function parseIcsDate(raw: string, timezone?: string | null): Date | null {
  const value = raw.trim();
  if (!value) return null;

  // DATE only: YYYYMMDD
  if (/^\d{8}$/.test(value)) {
    const y = Number(value.slice(0, 4));
    const m = Number(value.slice(4, 6)) - 1;
    const d = Number(value.slice(6, 8));
    return new Date(Date.UTC(y, m, d));
  }

  // UTC: YYYYMMDDTHHMMSSZ
  const utc = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (utc) {
    return new Date(
      Date.UTC(
        Number(utc[1]),
        Number(utc[2]) - 1,
        Number(utc[3]),
        Number(utc[4]),
        Number(utc[5]),
        Number(utc[6])
      )
    );
  }

  // Local floating: YYYYMMDDTHHMMSS
  const local = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/);
  if (local) {
    // With a TZID this is a wall clock in a NAMED zone, and reading it in the server's zone
    // instead — which is what this did, and still does when no TZID was given — moves the
    // event by however far Vercel happens to be from the venue.
    if (timezone) {
      const wall = `${local[1]}-${local[2]}-${local[3]}T${local[4]}:${local[5]}`;
      const instant = fromWallClockInput(wall, timezone);
      if (instant) return instant;
    }
    return new Date(
      Number(local[1]),
      Number(local[2]) - 1,
      Number(local[3]),
      Number(local[4]),
      Number(local[5]),
      Number(local[6])
    );
  }

  const fallback = new Date(value);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

function parsePerson(raw: string): { name: string; email: string } {
  const emailMatch =
    raw.match(/mailto:([^;>\s]+)/i) || raw.match(/([\w.+-]+@[\w.-]+)/);
  const email = (emailMatch?.[1] || "").trim().toLowerCase();
  const cnMatch = raw.match(/CN=([^:;]+)/i);
  let name = unescapeIcs((cnMatch?.[1] || "").trim());
  if (name.startsWith('"') && name.endsWith('"')) {
    name = name.slice(1, -1);
  }
  return { name, email };
}

function getProp(block: string, name: string): string {
  const lines = block.split(/\r?\n/);
  for (const line of lines) {
    if (new RegExp(`^${name}[;:]`, "i").test(line)) {
      const colon = line.indexOf(":");
      if (colon < 0) return "";
      return unescapeIcs(line.slice(colon + 1).trim());
    }
  }
  return "";
}

function getAllPropLines(block: string, name: string): string[] {
  const lines = block.split(/\r?\n/);
  const out: string[] = [];
  for (const line of lines) {
    if (new RegExp(`^${name}[;:]`, "i").test(line)) {
      out.push(line);
    }
  }
  return out;
}

/**
 * Minimal VEVENT parser for calendar exports (.ics).
 * Supports SUMMARY, DESCRIPTION, LOCATION, DTSTART/DTEND, ATTENDEE, ORGANIZER, UID.
 */
/**
 * Whether a payload is plausibly an iCalendar file at all.
 *
 * `parseIcsEvents` returns `[]` for a truncated export, an HTML error page saved as
 * .ics, and an empty string alike — byte-identical to a valid calendar containing no
 * events. The upload UI reported all of them the same cheerful way: a green toast
 * reading "0 events in window · 0 with matches". Someone whose export was cut short was
 * told, confidently, that they had no meetings.
 *
 * Deliberately separate from `parseIcsEvents`, which stays total: the feed sync and the
 * capture ingest both parse payloads where an empty result is a normal outcome, and only
 * the upload path has a human to tell.
 */
export function looksLikeCalendar(icsText: string): boolean {
  const text = icsText.trim();
  if (!text) return false;
  // A VCALENDAR wrapper is required by RFC 5545 and present in every real export.
  if (!/BEGIN:VCALENDAR/i.test(text)) return false;
  // A calendar with no VEVENT at all is legitimate (a subscribed-but-empty feed), so the
  // wrapper alone is enough to say "this is a calendar".
  return true;
}

/**
 * `floatingZone` is the user's zone, for a caller that knows it: a time written with no zone, or
 * with one `offsetMinutes` can't place, is on their clock.
 * Without it such a time is read in the server's zone.
 */
export function parseIcsEvents(icsText: string, floatingZone?: string): ParsedCalendarEvent[] {
  const unfolded = unfoldIcs(icsText);
  const blocks = unfolded.split(/BEGIN:VEVENT/i).slice(1);
  const events: ParsedCalendarEvent[] = [];

  for (const chunk of blocks) {
    const block = chunk.split(/END:VEVENT/i)[0] || "";
    const summary = getProp(block, "SUMMARY");
    const description = getProp(block, "DESCRIPTION");
    const location = getProp(block, "LOCATION");
    const uid = getProp(block, "UID") || `${summary}-${getProp(block, "DTSTART")}`;
    const startLine = lineOf(block, "DTSTART");
    const timezone = tzidOf(startLine);
    const zoneFor = (tzid: string | null) =>
      floatingZone && offsetMinutes(tzid) === null ? floatingZone : tzid;
    const start = parseIcsDate(getProp(block, "DTSTART"), zoneFor(timezone));
    const end = parseIcsDate(getProp(block, "DTEND"), zoneFor(tzidOf(lineOf(block, "DTEND")) ?? timezone));

    const attendees = getAllPropLines(block, "ATTENDEE")
      .map((line) => {
        const params = line.slice(0, line.indexOf(":") + 1);
        const partstat = /;PARTSTAT=([^;:]+)/i.exec(params)?.[1]?.toUpperCase();
        const resource = /;CUTYPE=(RESOURCE|ROOM)[;:]/i.test(params);
        return { ...parsePerson(line), ...(partstat ? { partstat } : {}), ...(resource ? { resource } : {}) };
      })
      .filter((p) => p.email || p.name);

    // A personal feed (Luma, Partiful) that lists anyone lists exactly one person: its owner.
    // More than one ATTENDEE line is somebody's shared calendar, and then no line is "ours".
    const attendeeLines = getAllPropLines(block, "ATTENDEE");
    const selfResponse =
      attendeeLines.length === 1
        ? /;PARTSTAT=([^;:]+)/i.exec(attendeeLines[0].slice(0, attendeeLines[0].indexOf(":") + 1))?.[1] ?? null
        : null;

    const organizerLine = block
      .split(/\r?\n/)
      .find((l) => /^ORGANIZER[;:]/i.test(l));
    const organizer = organizerLine ? parsePerson(organizerLine) : null;

    const rrule = getProp(block, "RRULE") || null;
    const exDates = getAllPropLines(block, "EXDATE")
      .flatMap((line) => {
        const zone = tzidOf(line) ?? timezone;
        return line
          .slice(line.indexOf(":") + 1)
          .split(",")
          .map((raw) => parseIcsDate(raw.trim(), zone));
      })
      .filter((d): d is Date => d !== null);

    // RECURRENCE-ID marks this VEVENT as an override of one occurrence of a series sharing its
    // UID — resolved the same TZID-aware way as EXDATE, falling back to DTSTART's zone.
    const recurrenceIdLine = block.split(/\r?\n/).find((l) => /^RECURRENCE-ID[;:]/i.test(l));
    const recurrenceId = recurrenceIdLine
      ? parseIcsDate(
          recurrenceIdLine.slice(recurrenceIdLine.indexOf(":") + 1).trim(),
          tzidOf(recurrenceIdLine) ?? timezone
        )
      : null;

    if (!summary && !attendees.length && !start) continue;

    events.push({
      uid,
      summary,
      description,
      location,
      start,
      end,
      attendees,
      organizer:
        organizer && (organizer.email || organizer.name) ? organizer : null,
      // The Luma and Partiful personal feeds put the event's own page here, which is a much
      // better link than anything that can be fished out of a description.
      url: getProp(block, "URL") || null,
      status: getProp(block, "STATUS") || null,
      timezone,
      // A Windows name, or any name in quotes.
      ...(ianaFromWindowsZone(rawTzidOfLine(startLine)) || /;TZID="/i.test(startLine) ? { onceReadAsUtc: true as const } : {}),
      ...(/^\d{8}$/.test(getProp(block, "DTSTART").trim()) ? { allDay: true } : {}),
      selfResponse,
      rrule,
      exDates: exDates.length > 0 ? exDates : null,
      recurrenceId,
    });
  }

  return events;
}

export type CalendarCsvRow = {
  summary: string;
  start: Date | null;
  end: Date | null;
  description: string;
  location: string;
  /** One entry per person: a name, an address, or both. */
  attendees: string[];
};

/** Best-effort Google Calendar / Outlook CSV mapping. */
export function mapCalendarCsvRow(row: Record<string, string>): CalendarCsvRow {
  const get = (...keys: string[]) => {
    for (const k of keys) {
      const found = Object.entries(row).find(
        ([key]) => key.trim().toLowerCase() === k.toLowerCase()
      );
      if (found?.[1]) return found[1].trim();
    }
    return "";
  };

  const startRaw =
    get("Start", "Start Date", "Starts", "DTSTART", "Date") +
    (get("Start Time") ? ` ${get("Start Time")}` : "");
  const endRaw =
    get("End", "End Date", "Ends", "DTEND") +
    (get("End Time") ? ` ${get("End Time")}` : "");

  // Outlook's columns separate people with ";" and write a name as "Lee, Dana", so there a comma
  // only ends a person who has already given an address.
  const outlookPeople = [get("Required Attendees"), get("Optional Attendees"), get("Meeting Organizer", "Organizer")];
  const attendees = [
    ...get("Attendees", "Guests", "Participants").split(/[,;]/),
    ...outlookPeople.flatMap((people) => people.replace(/(@[^;,]*),/g, "$1;").split(";")),
  ]
    .map((person) => person.trim())
    .filter(Boolean);

  const start = startRaw.trim() ? new Date(startRaw) : null;
  const end = endRaw.trim() ? new Date(endRaw) : null;

  return {
    summary: get("Subject", "Title", "Summary", "Event"),
    start: start && !Number.isNaN(start.getTime()) ? start : null,
    end: end && !Number.isNaN(end.getTime()) ? end : null,
    description: get("Description", "Notes"),
    location: get("Location"),
    attendees,
  };
}

/**
 * Resolved-identity key for deduping one event's people list: email if present (the
 * stronger, near-unique signal), else the normalized name. Two entries that resolve to the
 * same key are treated as the same attendee — most commonly the organizer also listed as an
 * ATTENDEE (routine in ICS exports), or the same person appearing twice with slightly
 * different casing.
 */
export function personIdentityKey(person: { name: string; email: string }): string {
  const email = person.email.trim().toLowerCase();
  if (email) return `email:${email}`;
  return `name:${person.name.trim().toLowerCase()}`;
}

/**
 * One event's people (attendees plus the organizer, if any), deduped by resolved identity.
 *
 * Without the dedupe, an event whose organizer is also listed as an ATTENDEE (routine in ICS
 * exports) would explode into two `import_job_rows` for the same person once
 * `confirmCalendarImport` (src/actions/imports.ts) turns each event into one row per
 * (event, attendee) pair — inflating `totalRows`/progress by that pair, and producing two
 * identical `calendar_event` rows whose `interactions()` output collapses safely (Postgres
 * dedupes same-key rows within one `ON CONFLICT ... DO UPDATE` insert) but whose
 * `reminders()` output does not, since the engine only dedupes reminder candidates against
 * what already exists in the table, never against each other within the same insert — see
 * `ImportAdapter.reminders`'s doc comment in `src/lib/import-engine.ts`.
 *
 * Lives here, not in `src/actions/imports.ts`, for the same reason `windowCalendarEvents`
 * does (see its own comment): it's a pure function with no DB/auth dependency, and a
 * `"use server"` module can only export async functions, which would make this untestable
 * outside a full server-action call. `scripts/smoke-parsers.ts` exercises it directly.
 */
export function peopleFromEvent(event: ParsedCalendarEvent) {
  const people: Array<{ name: string; email: string }> = [...event.attendees];
  if (event.organizer) people.push(event.organizer);
  const seen = new Set<string>();
  const deduped: Array<{ name: string; email: string }> = [];
  for (const person of people) {
    if (!person.email && !person.name) continue;
    const key = personIdentityKey(person);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(person);
  }
  return deduped;
}

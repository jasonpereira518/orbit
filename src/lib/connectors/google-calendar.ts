/**
 * Google Calendar, as a source of `NetworkEvent`s.
 *
 * Fetch and map only — this module issues no database statement of any kind. That is what
 * lets it be tested against recorded fixtures with no database at all, and it keeps the
 * write path in exactly one place (`src/lib/ingest/events.ts`).
 *
 * It is a *scope extension*, not a new provider: the tokens come from the Google connection
 * Orbit already holds for Gmail and Contacts, so there is no second OAuth flow, no second
 * table, and no second callback route. What there is, unavoidably, is a capability probe —
 * see `hasCalendarScope`.
 *
 * ## The three ways an incremental calendar sync goes wrong
 *
 * 1. **Taking `nextSyncToken` from the wrong page.** Google returns it only on the *final*
 *    page of a run. Persisting it earlier means every event on the pages you had not read yet
 *    is skipped forever, silently, because the next run starts from a token that claims you
 *    are up to date.
 * 2. **Combining `syncToken` with a time window.** Google rejects `syncToken` sent alongside
 *    `timeMin`/`timeMax`/`q`/`orderBy` with a 400. The window belongs to the first full fetch
 *    and to nothing else.
 * 3. **Treating a 410 as a failure.** An expired `syncToken` is a normal, expected part of the
 *    lifecycle — Google expires them on its own schedule. It means "start over", not "this
 *    connection is broken", and counting it as a failure would walk a perfectly healthy
 *    connection up the backoff ladder and eventually disarm it.
 */
import { googleFetchWithRetry } from "@/lib/google-fetch";
import { refusal } from "@/lib/http/parse-response";
import type { ParsedCalendarEvent } from "@/lib/calendar-import";
import { classifyCalendarEvent, peopleOnEvent } from "@/lib/calendar-classify";
import { calendarExternalIdBase } from "@/lib/ingest/external-id";
import { occurrenceUid } from "@/lib/recurrence";
import type { NetworkEvent } from "@/lib/ingest/events";
import type { Engines } from "@/lib/decisions/engine";
import { decideCalendarEvents } from "@/lib/decisions/calendar";
import type { CalendarSyncCursor } from "@/db/schema";

/** One calendar's events. "primary" is the account's own calendar; others come from `listGoogleCalendars`. */
const eventsUrl = (calendarId = "primary") =>
  `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;

/**
 * How far back the FIRST sync reaches, and how far forward.
 *
 * Deliberately the ongoing-sync window (90 days back), not `CALENDAR_BACKFILL_DAYS` (730).
 * `windowCalendarEvents`' own comment warns that a consumer which does not pass its own
 * lookback silently inherits the two-year one — which on a first sync of a busy calendar is
 * thousands of events fetched to discover a handful of new contacts.
 */
export const CALENDAR_WINDOW_PAST_MS = 90 * 86400000;
export const CALENDAR_WINDOW_FUTURE_MS = 60 * 86400000;

/** One page is the API's maximum, so a quiet calendar finishes in a single request. */
const PAGE_SIZE = 250;

/** Raised for an expired `syncToken`. Callers must reset the cursor, NOT count a failure. */
export class CalendarSyncTokenExpiredError extends Error {
  constructor() {
    super("Google Calendar syncToken expired (410) — full resync required");
    this.name = "CalendarSyncTokenExpiredError";
  }
}

type GoogleAttendee = {
  email?: string;
  displayName?: string;
  self?: boolean;
  resource?: boolean;
  responseStatus?: string;
};

type GoogleEvent = {
  id?: string;
  iCalUID?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: GoogleAttendee[];
  organizer?: { email?: string; displayName?: string; self?: boolean };
  /** Where the event came from, when another app created it — a Luma or Partiful page. */
  source?: { url?: string; title?: string };
  /**
   * Google's own privacy switch. False means the organiser chose to hide the guest list from
   * guests, and the API still returns it to the calendar owner — so honouring it is on us.
   */
  guestsCanSeeOtherGuests?: boolean;
  /** Set when Google truncated the guest list; what came back is not the whole room. */
  attendeesOmitted?: boolean;
  /** The series an instance belongs to (`singleEvents=true` expands recurrences). */
  recurringEventId?: string;
  /** An instance's slot in its series, which a reschedule does not move. */
  originalStartTime?: { dateTime?: string; date?: string };
  /** The Meet link Google adds itself. */
  hangoutLink?: string;
  conferenceData?: { entryPoints?: Array<{ entryPointType?: string; uri?: string }> };
};

type GoogleEventsPage = {
  items?: GoogleEvent[];
  nextPageToken?: string;
  nextSyncToken?: string;
};

export type CalendarFetchResult = {
  events: ParsedCalendarEvent[];
  /** Present only on the last page of a run. */
  nextSyncToken: string | null;
  nextPageToken: string | null;
  /** Cancelled events, counted and skipped — see `toNetworkEvents`. */
  tombstones: number;
  /** Emails Google itself marked `self`, used to filter the calendar owner out. */
  selfEmails: string[];
  /**
   * The recurrence/query window this page was fetched against. Only the CalDAV connector
   * (`apple-calendar.ts`) sets this — Google's and Microsoft's incremental sync is unbounded
   * by date, so they have no window whose containment a cursor could usefully assert. It
   * exists here, on the type every connector shares, rather than as a CalDAV-only return
   * shape, only so `advanceCursor` can persist it onto `CalendarSyncCursor.windowStart` /
   * `windowEnd` — the fields `caldav/client.ts`'s ctag fallback short-circuit depends on
   * (`windowCoveredByCursor`) and that nothing was writing, leaving that short-circuit dead.
   */
  window?: { from: Date; to: Date };
};

function parseWhen(when: GoogleEvent["start"]): Date | null {
  const raw = when?.dateTime || when?.date;
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Map one Google event onto the shape the existing ICS pipeline already understands, so
 * `classifyCalendarEvent` and `counterpartsOf` can be reused verbatim rather than
 * reimplemented for a second source.
 *
 * `iCalUID` — never `id` — is the identity. It is the same string as the `UID` in an .ics
 * export of the same calendar, which is what lets a user who has both an ICS subscription and
 * this connector end up with one interaction per meeting instead of two.
 *
 * Every instance of a recurring series carries the SAME `iCalUID`, so on its own a year of
 * weekly calls was one interaction. An instance takes the id the .ics expansion gives that
 * occurrence (`occurrenceUid`, on its original slot), which keeps the two sources agreeing.
 */
export function toParsedEvent(raw: GoogleEvent): ParsedCalendarEvent | null {
  const seriesOrOwnUid = raw.iCalUID || raw.id;
  if (!seriesOrOwnUid) return null;
  const slot = raw.recurringEventId ? parseWhen(raw.originalStartTime) ?? parseWhen(raw.start) : null;
  const uid = slot ? occurrenceUid(seriesOrOwnUid, slot) : seriesOrOwnUid;
  return {
    uid,
    summary: raw.summary || "",
    description: raw.description || "",
    location: raw.location || "",
    start: parseWhen(raw.start),
    end: parseWhen(raw.end),
    attendees: (raw.attendees || [])
      // Meeting rooms and equipment are attendees as far as the API is concerned.
      .filter((a) => !a.resource)
      .map((a) => ({ name: a.displayName || "", email: a.email || "" }))
      .filter((a) => a.name || a.email),
    organizer: raw.organizer
      ? { name: raw.organizer.displayName || "", email: raw.organizer.email || "" }
      : null,
    url: raw.source?.url || null,
    status: raw.status || null,
    // Two ways the guest list is not ours to keep: the organiser hid it, or Google itself
    // truncated it. Either way, storing what we happen to have been handed would be storing
    // other people's contact details they did not agree to share with this room.
    guestsVisible: raw.guestsCanSeeOtherGuests !== false && raw.attendeesOmitted !== true,
    selfResponse: (raw.attendees || []).find((a) => a.self)?.responseStatus ?? null,
  };
}

/**
 * Who Google says is the calendar owner.
 *
 * Strictly better than the ICS path's user-typed `selfEmail`: the API marks the owner with
 * `self: true` on their own attendee entry, so there is nothing for the user to get wrong and
 * no alias to miss.
 */
export function selfEmailsFrom(raw: GoogleEvent): string[] {
  const found: string[] = [];
  for (const attendee of raw.attendees || []) {
    if (attendee.self && attendee.email) found.push(attendee.email.toLowerCase());
  }
  if (raw.organizer?.self && raw.organizer.email) found.push(raw.organizer.email.toLowerCase());
  // The organizer is usually also listed as a self attendee, so the raw list repeats.
  return [...new Set(found)];
}

export type ConferenceKind = "meet" | "zoom" | "teams" | "webex" | "other";

const CONFERENCE_URL = /https:\/\/[^\s<>"')]*(meet\.google\.com|zoom\.us|teams\.microsoft\.com|teams\.live\.com|webex\.com)[^\s<>"')]*/i;

function conferenceKindOf(url: string): ConferenceKind {
  if (/meet\.google\.com/i.test(url)) return "meet";
  if (/zoom\.us/i.test(url)) return "zoom";
  if (/teams\.(microsoft|live)\.com/i.test(url)) return "teams";
  if (/webex\.com/i.test(url)) return "webex";
  return "other";
}

/**
 * The call link, if the event has one: Google's own Meet link, then the conference's video
 * entry point, then a Zoom/Teams/Webex link pasted into the location or description — which is
 * how most webinars arrive.
 */
export function conferenceOf(raw: GoogleEvent): { url: string; kind: ConferenceKind } | null {
  const video = raw.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video" && e.uri)?.uri;
  return conferenceFrom({ url: raw.hangoutLink || video, location: raw.location, description: raw.description });
}

/** Any provider's call link: the one it names, else a Zoom/Teams/Webex/Meet link in the text. */
export function conferenceFrom(e: {
  url?: string | null;
  location?: string | null;
  description?: string | null;
}): { url: string; kind: ConferenceKind } | null {
  const url = e.url || CONFERENCE_URL.exec(e.location || "")?.[0] || CONFERENCE_URL.exec(e.description || "")?.[0];
  return url ? { url, kind: conferenceKindOf(url) } : null;
}

const AGENDA_MAX = 2000;

/**
 * An invite description as the summarizer should read it: plain text, without the call-joining
 * boilerplate Meet, Zoom and Teams append ("Join with Google Meet", dial-ins, passcodes), and
 * capped. Null when nothing is left — most invites have no agenda at all.
 */
export function agendaFrom(description: string | undefined): string | null {
  if (!description) return null;
  const text = description
    .replace(/<\s*(br|\/p|\/li|\/div)\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  const kept = text
    .split("\n")
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !CONFERENCE_URL.test(l) &&
        !/^(-::~[:~]*::-|join (with|zoom|on|the meeting|microsoft teams)|meeting id|passcode|password|dial[- ]in|one tap mobile|find your local number|or call in|phone numbers|pin:|learn more about meet|please do not edit this section|invitation from google calendar|you are receiving this)/i.test(l)
    );
  const out = kept.join("\n").trim().slice(0, AGENDA_MAX);
  return out || null;
}

export type StoredCalendarEvent = {
  providerEventId: string;
  icalUid: string | null;
  seriesId: string | null;
  title: string;
  startAt: Date;
  endAt: Date | null;
  allDay: boolean;
  location: string | null;
  agenda: string | null;
  conferenceUrl: string | null;
  conferenceKind: ConferenceKind | null;
  /** Everyone but the owner and rooms; empty when the guest list is not ours to keep. */
  attendees: Array<{ name: string; email: string; response?: string | null }>;
  /** How many other people are on it, which stays honest even when the names are hidden. */
  attendeeCount: number;
  guestsHidden: boolean;
  selfResponse: string | null;
  organizerEmail: string | null;
};

/** At most this many names per event — a webinar's guest list is not a meeting's. */
export const MAX_STORED_ATTENDEES = 50;

/**
 * One Google event as a `calendar_events` row. Keyed on `id`, not `iCalUID`: every instance of
 * a recurring series shares one `iCalUID`, and the instance is what has a time.
 */
export function toStoredEvent(raw: GoogleEvent): StoredCalendarEvent | null {
  if (!raw.id || raw.status === "cancelled") return null;
  const startAt = parseWhen(raw.start);
  if (!startAt) return null;
  const parsed = toParsedEvent(raw);
  const self = new Set(selfEmailsFrom(raw));
  const others = (raw.attendees || []).filter(
    (a) => !a.resource && !a.self && !(a.email && self.has(a.email.toLowerCase()))
  );
  const guestsHidden = parsed?.guestsVisible === false;
  const conference = conferenceOf(raw);
  return {
    providerEventId: raw.id,
    icalUid: raw.iCalUID || null,
    seriesId: raw.recurringEventId || null,
    title: (raw.summary || "").trim().slice(0, 300),
    startAt,
    endAt: parseWhen(raw.end),
    allDay: !raw.start?.dateTime,
    location: raw.location?.trim().slice(0, 300) || null,
    agenda: agendaFrom(raw.description),
    conferenceUrl: conference?.url.slice(0, 500) ?? null,
    conferenceKind: conference?.kind ?? null,
    attendees: guestsHidden
      ? []
      : others
          .map((a) => ({ name: a.displayName || "", email: (a.email || "").toLowerCase(), response: a.responseStatus ?? null }))
          .filter((a) => a.name || a.email)
          .slice(0, MAX_STORED_ATTENDEES),
    attendeeCount: others.length,
    guestsHidden,
    selfResponse: parsed?.selfResponse ?? null,
    organizerEmail: raw.organizer?.email?.toLowerCase() || null,
  };
}

/** The recurring instances in a window read, as parsed events, for `logStartedOccurrences`. */
export function occurrencesOf(items: GoogleEvent[]): { events: ParsedCalendarEvent[]; selfEmails: string[] } {
  const recurring = items.filter((raw) => raw.recurringEventId && raw.status !== "cancelled");
  return {
    events: recurring.map(toParsedEvent).filter((e): e is ParsedCalendarEvent => e !== null),
    selfEmails: [...new Set(recurring.flatMap(selfEmailsFrom))],
  };
}

/** A Google window read as `calendar_events` rows. */
export function storedEventsOf(items: GoogleEvent[]): StoredCalendarEvent[] {
  return items.map(toStoredEvent).filter((e): e is StoredCalendarEvent => e !== null);
}

/**
 * Every event between two instants, live — no sync token, ordered by start. What the recorder's
 * suggestions and the `calendar_events` window both read. `complete` is false when the window
 * held more than `maxPages` pages (or a page failed), so a caller that prunes by absence knows
 * not to.
 */
export async function fetchCalendarWindow(opts: {
  accessToken: string;
  /** Defaults to the primary calendar. */
  calendarId?: string;
  from: Date;
  to: Date;
  maxResults?: number;
  maxPages?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ items: GoogleEvent[]; complete: boolean; status: number }> {
  const items: GoogleEvent[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < (opts.maxPages ?? 1); page++) {
    const params = new URLSearchParams({
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: String(opts.maxResults ?? PAGE_SIZE),
      timeMin: opts.from.toISOString(),
      timeMax: opts.to.toISOString(),
    });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await googleFetchWithRetry(`${eventsUrl(opts.calendarId)}?${params}`, {
      headers: { Authorization: `Bearer ${opts.accessToken}` },
      timeoutMs: opts.timeoutMs ?? 20_000,
      fetchImpl: opts.fetchImpl,
    });
    if (!res.ok) return { items, complete: false, status: res.status };
    const body = (await res.json()) as GoogleEventsPage;
    items.push(...(body.items || []));
    pageToken = body.nextPageToken;
    if (!pageToken) return { items, complete: true, status: res.status };
  }
  return { items, complete: false, status: 200 };
}

export type FetchPageOptions = {
  accessToken: string;
  cursor: CalendarSyncCursor | null;
  /** Defaults to the primary calendar. */
  calendarId?: string;
  now?: Date;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
};

/**
 * Fetch one page of events.
 *
 * Incremental when the cursor carries a `syncToken`, windowed otherwise. Never both — see
 * failure mode 2 in this file's header.
 */
export async function fetchCalendarPage(opts: FetchPageOptions): Promise<CalendarFetchResult> {
  const { accessToken, cursor } = opts;
  const now = opts.now ?? new Date();

  const params = new URLSearchParams({
    singleEvents: "true",
    maxResults: String(PAGE_SIZE),
    // Without this an incremental run cannot learn that an event was deleted or declined.
    showDeleted: "true",
  });

  if (cursor?.syncToken) {
    params.set("syncToken", cursor.syncToken);
  } else {
    params.set("timeMin", new Date(now.getTime() - CALENDAR_WINDOW_PAST_MS).toISOString());
    params.set("timeMax", new Date(now.getTime() + CALENDAR_WINDOW_FUTURE_MS).toISOString());
  }
  // A page token is valid with either mode and must survive a time-budget stop, or a long
  // first sync restarts from the beginning every run and never reaches its last page.
  if (cursor?.pageToken) params.set("pageToken", cursor.pageToken);

  const res = await googleFetchWithRetry(`${eventsUrl(opts.calendarId)}?${params}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    // Well inside the scheduler's 60-second per-connection budget.
    timeoutMs: 20_000,
    fetchImpl: opts.fetchImpl,
  });

  if (res.status === 410) throw new CalendarSyncTokenExpiredError();
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Google Calendar ${refusal(res.status, body)}`);
  }

  const page = (await res.json()) as GoogleEventsPage;
  const items = page.items || [];

  const events: ParsedCalendarEvent[] = [];
  const selfEmails = new Set<string>();
  let tombstones = 0;

  for (const raw of items) {
    for (const email of selfEmailsFrom(raw)) selfEmails.add(email);
    if (raw.status === "cancelled") {
      // Counted, not acted on. `interactions` has no soft delete, so removing rows on a
      // provider signal is a materially bigger decision than this connector should make on
      // its own — and a cancelled meeting that genuinely happened is still evidence.
      tombstones++;
      continue;
    }
    const parsed = toParsedEvent(raw);
    if (parsed) events.push(parsed);
  }

  return {
    events,
    nextSyncToken: page.nextSyncToken ?? null,
    nextPageToken: page.nextPageToken ?? null,
    tombstones,
    selfEmails: [...selfEmails],
  };
}

/**
 * Keep the events that represent a real relationship touch, and shape them for ingest.
 *
 * The judgement of what counts is `classifyCalendarEvent`'s, unchanged — a standup, a
 * dentist appointment and a focus block are not networking, and that logic already exists and
 * is already tested. This function's only opinions are which identifier to key on and how to
 * phrase the note.
 */
function toNetworkEvent(
  event: ParsedCalendarEvent & { start: Date },
  selfEmails: string[],
  ownName: string | null
): NetworkEvent | null {
  const people = peopleOnEvent(event, selfEmails, ownName);
  if (people.length === 0) return null;
  return {
    externalIdBase: calendarExternalIdBase(event.uid),
    type: "meeting",
    timestamp: event.start,
    participants: people.map((p) => ({
      name: p.name || null,
      email: p.email || null,
      knownOnly: p.knownOnly,
    })),
    summary: event.summary || null,
    notes: [
      event.summary ? `Meeting: ${event.summary}` : "Calendar meeting",
      event.location ? `Location: ${event.location}` : "",
      event.description ? event.description.slice(0, 500) : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

export function toNetworkEvents(
  events: ParsedCalendarEvent[],
  selfEmails: string[]
): NetworkEvent[] {
  const out: NetworkEvent[] = [];
  for (const event of events) {
    if (!event.start) continue;
    const classification = classifyCalendarEvent(event, selfEmails);
    if (!classification.keep) continue;
    const shaped = toNetworkEvent({ ...event, start: event.start }, selfEmails, null);
    if (shaped) out.push(shaped);
  }
  return out;
}

/**
 * `toNetworkEvents` with the decision model reading each event the rules would keep
 * (decisions/calendar.ts). Without Jev it is exactly `toNetworkEvents`.
 *
 * `own` is who the user is beyond this one connection: an invite often has a second address of
 * theirs on it, and `selfEmails` only knows the calendar's.
 */
export async function toNetworkEventsDecided(
  engines: Engines,
  events: ParsedCalendarEvent[],
  calendarEmails: string[],
  own: { emails: string[]; name: string | null }
): Promise<{ events: NetworkEvent[]; skippedByDecision: number; keptByDecision: number }> {
  const selfEmails = [...calendarEmails, ...own.emails];
  const { decided, skippedByDecision, keptByDecision } = await decideCalendarEvents(engines, events, selfEmails);
  const out: NetworkEvent[] = [];
  for (const { event, classification } of decided) {
    if (!event.start || !classification.keep) continue;
    const shaped = toNetworkEvent({ ...event, start: event.start }, selfEmails, own.name);
    if (shaped) out.push(shaped);
  }
  return { events: out, skippedByDecision, keptByDecision };
}

/**
 * Fold one page's outcome into the cursor to persist.
 *
 * The `nextSyncToken` is only ever adopted once `nextPageToken` is absent — that is the
 * mechanical expression of failure mode 1. While paging continues, the previous `syncToken`
 * is retained so an interrupted run resumes rather than restarting.
 */
export function advanceCursor(
  previous: CalendarSyncCursor | null,
  page: CalendarFetchResult
): CalendarSyncCursor {
  if (page.nextPageToken) {
    return { ...(previous ?? {}), pageToken: page.nextPageToken };
  }
  return {
    syncToken: page.nextSyncToken ?? previous?.syncToken ?? null,
    pageToken: null,
  };
}

export type GoogleCalendarListEntry = { id: string; summary: string; primary: boolean; color: string | null };

/**
 * The calendars this account can read, for the Google page's picker. `calendar.readonly` —
 * the scope meetings already need — covers calendarList, so this asks Google for nothing new.
 */
export async function listGoogleCalendars(opts: {
  accessToken: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleCalendarListEntry[]> {
  const out: GoogleCalendarListEntry[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 5; page++) {
    const params = new URLSearchParams({ minAccessRole: "reader", maxResults: "250" });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await (opts.fetchImpl ?? fetch)(
      `https://www.googleapis.com/calendar/v3/users/me/calendarList?${params}`,
      { headers: { Authorization: `Bearer ${opts.accessToken}` } },
    );
    if (!res.ok) throw new Error(`Google calendar list failed (${res.status})`);
    const body = (await res.json()) as {
      items?: Array<{ id?: string; summary?: string; summaryOverride?: string; primary?: boolean; backgroundColor?: string; deleted?: boolean }>;
      nextPageToken?: string;
    };
    for (const c of body.items ?? []) {
      if (!c.id || c.deleted) continue;
      out.push({
        // The primary calendar's id is the address; "primary" is what the sync already keys it by.
        id: c.primary ? "primary" : c.id,
        summary: (c.summaryOverride || c.summary || c.id).trim(),
        primary: Boolean(c.primary),
        color: typeof c.backgroundColor === "string" ? c.backgroundColor : null,
      });
    }
    pageToken = body.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

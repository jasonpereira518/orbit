/**
 * Every read and write against the three event tables.
 *
 * `upsertEventAttendees` is deliberately the single chokepoint each acquisition path goes
 * through — paste, CSV, screenshot, Luma, Eventbrite. That is what makes "add another source"
 * mean "write a parser or a fetcher" rather than "reimplement the write and hope it dedupes
 * the same way", and it is where a future browser-extension path would slot in with no new
 * write logic.
 *
 * Every function takes `userId` explicitly and scopes on it. There are no FKs to users
 * anywhere in this schema — ownership is a `WHERE` clause, so forgetting one is a data leak
 * rather than a type error. Auth itself belongs to `src/actions/events.ts`.
 *
 * No `next/*` imports: `internal-auth.ts` and `cron-runs.ts` both record that importing
 * `next/server` alone retains the Node event loop and hangs any `tsx` script, and the sync
 * scheduler and smoke scripts both load this module. `revalidatePath` belongs to whichever
 * caller has a request.
 */
import { and, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { contacts, eventAttendees, events, type EventRecord } from "@/db/schema";
import { del } from "@/lib/blob-lazy";
import { asStored, type FieldColumn } from "@/lib/contact-fields";
import { attendeeIdentityKey } from "@/lib/events/identity";
import { personKeyOf } from "@/lib/events/people";
import { UserFacingError } from "@/lib/errors";
import type {
  AttendeeRole,
  AttendeeSource,
  EventProviderId,
  EventRole,
  EventSource,
  RosterRow,
} from "@/lib/events/types";
import type { ParsedAttendee } from "@/lib/events/parse-roster";
import { markProjectsBeforeMailGoes } from "@/lib/projects/store";
import { viewerTimeZone } from "@/lib/viewer-time-zone";

export type EventListRow = Pick<
  EventRecord,
  | "id"
  | "title"
  | "startsAt"
  | "endsAt"
  | "timezone"
  | "venue"
  | "city"
  | "url"
  | "role"
  | "source"
  | "coverImageUrl"
  | "themeColor"
  | "discoveredVia"
  | "rsvpStatus"
> & { attendeeCount: number; connectedCount: number };

/**
 * The one definition of "an event the user should see".
 *
 * Every list, count and aggregate goes through this. A hidden event that leaks into one of
 * them is worse than not hiding it at all: the user pressed "not mine", and then it turns up
 * in a total, or in a suggestion about who to talk to at an event they said they were not at.
 */
function visibleEvents() {
  return attendedEventFilter();
}

/**
 * Not hidden, and — for an event Orbit added on its own — one the user is actually going to.
 *
 * The SQL twin of `isAttendingReport` (`attendance.ts`), for rows written before discovery
 * stopped creating the others: a Luma feed lists every waitlisted and pending registration, and
 * those rows are still in the table. Filtered rather than deleted, because the next sync that
 * says "going" makes the same row appear with its roster and aliases intact.
 *
 * `role_source = 'inferred'` is what marks a row discovery CREATED. An event the user typed in,
 * or one a host API synced, is theirs whatever a feed later says about it. Expects the events
 * table aliased `e`.
 */
export function attendedEventFilter() {
  return sql`(e.dismissed_at IS NULL AND (
    e.role_source IS DISTINCT FROM 'inferred'
    OR e.role = 'hosted'
    OR e.rsvp_status = 'going'
    OR (e.rsvp_status IS NULL AND e.discovered_via IS DISTINCT FROM 'gmail')
  ))`;
}

/**
 * When an event `e` that is only a day ends. "Friday the 13th" is stored with no zone, at UTC
 * midnight (the add dialog, an event page) or noon (chat, once), and no end or the same one: it
 * runs until the 13th is over in the user's zone. Null for an event with a time.
 * ponytail: 7 PM EST with no zone is UTC midnight too, and reads as a day; nothing stored tells them apart.
 */
export function dayOnlyEventEnd(tz: string) {
  const day = sql`(e.starts_at AT TIME ZONE 'UTC')`;
  return sql`CASE WHEN e.timezone IS NULL AND (e.ends_at IS NULL OR e.ends_at = e.starts_at) AND ${day}::time IN ('00:00', '12:00')
    THEN (date_trunc('day', ${day}) + interval '1 day') AT TIME ZONE ${tz} END`;
}

/**
 * The list page.
 *
 * Counts come from one grouped subquery rather than a query per event — a page of 50 events
 * would otherwise be 100 extra round trips, and on `neon-http` every statement is its own
 * HTTPS request with no pipelining, so round-trip count *is* runtime.
 *
 * Ordered newest-first with nulls last: an event whose date nobody recorded belongs at the
 * bottom, not pinned above everything by a NULL sort. `id` trails the sort key to keep the
 * ordering total.
 *
 * `when` splits the list the way the page's tabs do. An event is upcoming until it ENDS, so a
 * conference on its second day is still on the Upcoming tab, and a day with no time lasts until
 * that day ends for the user (`dayOnlyEventEnd`); one with no date at all is past,
 * because an event nobody can place in the future is not something to plan around. Upcoming
 * runs soonest-first — the next thing on the calendar belongs at the top — and past runs
 * newest-first.
 */
export async function listEventsForUser(
  userId: string,
  limit = 100,
  options: { hidden?: boolean; when?: "upcoming" | "past"; now?: Date; tz?: string } = {}
): Promise<EventListRow[]> {
  const db = await getDb();
  const now = options.now ?? new Date();
  const endsAt = options.when && sql`COALESCE(${dayOnlyEventEnd(options.tz ?? (await viewerTimeZone(userId)))}, e.ends_at, e.starts_at)`;
  const whenFilter =
    options.when === "upcoming"
      ? sql`AND ${endsAt} >= ${now}`
      : options.when === "past"
        ? sql`AND (${endsAt} < ${now} OR ${endsAt} IS NULL)`
        : sql``;
  const order =
    options.when === "upcoming"
      ? sql`e.starts_at ASC NULLS LAST, e.id ASC`
      : sql`e.starts_at DESC NULLS LAST, e.id DESC`;
  const rows = await db.execute(sql`
    SELECT e.id, e.title, e.starts_at, e.ends_at, e.timezone, e.venue, e.city, e.url, e.role, e.source,
           e.cover_image_url, e.theme_color, e.discovered_via, e.rsvp_status,
           COALESCE(a.total, 0)     AS attendee_count,
           COALESCE(a.connected, 0) AS connected_count
      FROM events e
      LEFT JOIN (
        SELECT event_id,
               COUNT(*)                                        AS total,
               COUNT(*) FILTER (WHERE contact_id IS NOT NULL)   AS connected
          FROM event_attendees
         WHERE user_id = ${userId}
         GROUP BY event_id
      ) a ON a.event_id = e.id
     WHERE e.user_id = ${userId}
       AND ${options.hidden ? sql`e.dismissed_at IS NOT NULL` : visibleEvents()}
       ${whenFilter}
     ORDER BY ${order}
     LIMIT ${limit}
  `);
  type Raw = {
    id: string;
    title: string;
    starts_at: string | Date | null;
    ends_at: string | Date | null;
    timezone: string | null;
    venue: string | null;
    city: string | null;
    url: string | null;
    role: EventRole;
    source: EventSource;
    cover_image_url: string | null;
    theme_color: string | null;
    discovered_via: EventRecord["discoveredVia"];
    rsvp_status: EventRecord["rsvpStatus"];
    attendee_count: string | number;
    connected_count: string | number;
  };
  // `rowsOf` is the one place that reconciles neon-http (bare array) with pglite (`{ rows }`).
  const raw = rowsOf<Raw>(rows);
  return raw.map((r) => ({
    id: r.id,
    title: r.title,
    startsAt: r.starts_at ? new Date(r.starts_at) : null,
    endsAt: r.ends_at ? new Date(r.ends_at) : null,
    timezone: r.timezone,
    venue: r.venue,
    city: r.city,
    url: r.url,
    role: r.role,
    source: r.source,
    coverImageUrl: r.cover_image_url,
    themeColor: r.theme_color,
    discoveredVia: r.discovered_via,
    rsvpStatus: r.rsvp_status,
    // Postgres COUNT comes back as a string over the wire on one driver and a number on the
    // other; normalising here keeps every caller from having to know which.
    attendeeCount: Number(r.attendee_count),
    connectedCount: Number(r.connected_count),
  }));
}

export async function getEventForUser(
  userId: string,
  eventId: string
): Promise<EventRecord | null> {
  const db = await getDb();
  const row = await db.query.events.findFirst({
    where: and(eq(events.id, eventId), eq(events.userId, userId)),
  });
  return row ?? null;
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Throws unless `eventId` is one of `userId`'s events.
 *
 * The write paths below insert child rows (attendees, companies) that carry the caller's
 * `user_id` but ANOTHER row's `event_id`, and their `ON CONFLICT (event_id, …)` updates
 * reach rows that already exist on that event. So an event id taken from a client must be
 * proven the caller's before anything is written against it — a scoped WHERE on the child
 * row cannot do that.
 */
export async function assertEventOwnedBy(userId: string, eventId: string): Promise<void> {
  if (!UUID_SHAPE.test(eventId)) throw new EventNotFoundError();
  const db = await getDb();
  const [row] = await db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.id, eventId), eq(events.userId, userId)))
    .limit(1);
  if (!row) throw new EventNotFoundError();
}

/** A `UserFacingError`, so an action's caller sees the message rather than a digest. */
export class EventNotFoundError extends UserFacingError {
  constructor() {
    super("That event no longer exists");
    this.name = "EventNotFoundError";
  }
}

const ATTENDEE_COLUMNS = {
  email: "email",
  company: "company",
  title: "title",
  linkedinUrl: "linkedin_url",
  xHandle: "x_handle",
} as const;

/**
 * One detail of a roster row as `shown` allows. `recordMetAtEvent` copies the contact's details
 * onto the roster, so what is held on a contact could be read back off an event: a copied row
 * reads as the contact does now, and any other is blank while the contact's own is held.
 * `attendee` and `person` are what the query calls the two tables.
 */
export function attendeeColumn(
  shown: FieldColumn,
  key: keyof typeof ATTENDEE_COLUMNS,
  attendee = "event_attendees",
  person = "contacts"
): SQL<string | null> {
  const column = sql.identifier(ATTENDEE_COLUMNS[key]);
  const own = sql<string | null>`${sql.identifier(attendee)}.${column}`;
  if (shown === asStored) return own;
  const theirs = sql`${sql.identifier(person)}.${column}`;
  return sql`case when ${sql.identifier(attendee)}.source = 'capture' then ${shown(key, theirs, person)}
                  else ${shown(key, own, person)} end`;
}

export async function listRosterForUser(
  userId: string,
  eventId: string,
  { shown = asStored }: { shown?: FieldColumn } = {}
): Promise<RosterRow[]> {
  const db = await getDb();
  const rows = await db
    .select({
      id: eventAttendees.id,
      fullName: eventAttendees.fullName,
      email: attendeeColumn(shown, "email"),
      company: attendeeColumn(shown, "company"),
      title: attendeeColumn(shown, "title"),
      linkedinUrl: attendeeColumn(shown, "linkedinUrl"),
      xHandle: attendeeColumn(shown, "xHandle"),
      attendeeRole: eventAttendees.attendeeRole,
      source: eventAttendees.source,
      spokeTo: eventAttendees.spokeTo,
      contactId: eventAttendees.contactId,
      profileImageUrl: contacts.profileImageUrl,
    })
    .from(eventAttendees)
    .leftJoin(
      contacts,
      and(eq(contacts.id, eventAttendees.contactId), eq(contacts.userId, userId))
    )
    .where(and(eq(eventAttendees.eventId, eventId), eq(eventAttendees.userId, userId)))
    .orderBy(desc(eventAttendees.spokeTo), eventAttendees.fullName);

  return rows.map((r) => ({
    id: r.id,
    fullName: r.fullName,
    email: r.email,
    company: r.company,
    title: r.title,
    linkedinUrl: r.linkedinUrl,
    xHandle: r.xHandle,
    attendeeRole: r.attendeeRole,
    source: r.source,
    spokeTo: r.spokeTo === 1,
    contactId: r.contactId,
    profileImageUrl: r.profileImageUrl ?? null,
  }));
}

export type CreateEventInput = {
  title: string;
  startsAt?: Date | null;
  endsAt?: Date | null;
  timezone?: string | null;
  venue?: string | null;
  city?: string | null;
  url?: string | null;
  role?: EventRole;
  source?: EventSource;
  provider?: EventProviderId | null;
  providerEventId?: string | null;
  description?: string | null;
  organizerName?: string | null;
  organizerUrl?: string | null;
  attendanceMode?: EventRecord["attendanceMode"];
  coverImageUrl?: string | null;
  coverSourceUrl?: string | null;
  themeColor?: string | null;
  themeSource?: EventRecord["themeSource"];
  attendeeCount?: number | null;
  notes?: string | null;
  rsvpStatus?: EventRecord["rsvpStatus"];
};

/**
 * The last line before the driver: an Invalid Date reaching `.values()` throws `RangeError`
 * from inside drizzle as a 500 (audit M-04). Callers validate at the boundary
 * (`optionalClientDate`); this keeps a caller that forgot — a sync adapter, a script — from
 * failing a whole write over one unreadable time. Unreadable means "no time stated".
 */
function validDateOrNull(value: Date | null | undefined): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

export async function createEventForUser(
  userId: string,
  input: CreateEventInput
): Promise<EventRecord> {
  const db = await getDb();
  const [row] = await db
    .insert(events)
    .values({
      userId,
      title: input.title.trim(),
      startsAt: validDateOrNull(input.startsAt),
      endsAt: validDateOrNull(input.endsAt),
      timezone: input.timezone ?? null,
      venue: input.venue ?? null,
      city: input.city ?? null,
      url: input.url ?? null,
      role: input.role ?? "attended",
      source: input.source ?? "manual",
      provider: input.provider ?? null,
      providerEventId: input.providerEventId ?? null,
      description: input.description ?? null,
      organizerName: input.organizerName ?? null,
      organizerUrl: input.organizerUrl ?? null,
      attendanceMode: input.attendanceMode ?? null,
      coverImageUrl: input.coverImageUrl ?? null,
      coverSourceUrl: input.coverSourceUrl ?? null,
      themeColor: input.themeColor ?? null,
      themeSource: input.themeSource ?? null,
      attendeeCount: input.attendeeCount ?? null,
      notes: input.notes ?? null,
      rsvpStatus: input.rsvpStatus ?? null,
    })
    .returning();
  return row;
}

export async function updateEventForUser(
  userId: string,
  eventId: string,
  patch: Partial<CreateEventInput> & {
    enrichedAt?: Date | null;
    enrichError?: string | null;
    themeLocked?: number;
  }
): Promise<void> {
  const db = await getDb();
  // Identity columns are never an edit, whatever a caller let through.
  const { userId: _owner, id: _id, createdAt: _created, ...safe } = patch as typeof patch & {
    userId?: unknown;
    id?: unknown;
    createdAt?: unknown;
  };
  await db
    .update(events)
    .set({
      ...safe,
      ...("startsAt" in safe ? { startsAt: validDateOrNull(safe.startsAt) } : {}),
      ...("endsAt" in safe ? { endsAt: validDateOrNull(safe.endsAt) } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(events.id, eventId), eq(events.userId, userId)));
}

/** A cover Orbit stored itself (`src/lib/events/cover.ts`), as opposed to a remote image URL. */
export function isStoredEventCover(url: string | null | undefined): url is string {
  return Boolean(url && /^https:\/\/[^/]+\.blob\.vercel-storage\.com\/event-covers\//.test(url));
}

export async function deleteEventForUser(
  userId: string,
  eventId: string,
  deleteBlob: (url: string) => Promise<unknown> = (url) => del(url)
): Promise<void> {
  const db = await getDb();
  await markProjectsBeforeMailGoes(userId);
  // Attendees cascade; the contacts they were connected to are deliberately left alone.
  const [gone] = await db
    .delete(events)
    .where(and(eq(events.id, eventId), eq(events.userId, userId)))
    .returning();
  // The cover sits at a public, guessable path (`event-covers/<eventId>`) with nothing else
  // pointing at it, so it goes with its event (audit L-08). Best-effort: the event is gone
  // either way, and an orphaned object is a cost problem, not a reason to fail the delete.
  const cover = gone?.coverImageUrl;
  if (isStoredEventCover(cover)) {
    try {
      await deleteBlob(cover);
    } catch {
      // See above.
    }
  }
}

/**
 * The one write path for attendees, whatever produced them.
 *
 * Idempotent on `(event_id, identity_key)`: re-pasting a list, re-uploading a CSV, or a
 * provider re-sync all update the rows they already wrote instead of duplicating them. That
 * unique index is the whole mechanism — see `event_attendees_identity_uidx`.
 *
 * `contact_id` and `spoke_to` are conspicuously absent from the update set. They are the
 * human's answer to "did you actually talk to this person", and a re-sync must never revise
 * it. Scalars use COALESCE(excluded, existing) so a later, richer source fills blanks without
 * overwriting something already known — the same set-or-leave-alone rule
 * `bulkMergeContactsForUser` follows.
 *
 * One statement regardless of roster size.
 */
export async function upsertEventAttendees(
  userId: string,
  eventId: string,
  attendees: ParsedAttendee[],
  source: AttendeeSource
): Promise<number> {
  if (attendees.length === 0) return 0;
  await assertEventOwnedBy(userId, eventId);
  const db = await getDb();

  const values = attendees.map((a) => {
    // Computed here rather than in each parser, so every acquisition path — paste, CSV,
    // page, calendar, provider — produces the same cross-event identity for one person.
    const personKey = personKeyOf(a);
    return sql`(${eventId}::uuid, ${userId}, ${a.fullName}, ${a.email}, ${a.company}, ${a.title},
           ${a.linkedinUrl}, ${a.xHandle}, ${a.phone ?? null}, ${a.attendeeRole ?? null},
           ${source}, ${a.externalRef ?? null}, ${personKey?.kind ?? null},
           ${personKey?.value ?? null}, ${a.identityKey})`;
  });

  await db.execute(sql`
    INSERT INTO event_attendees
      (event_id, user_id, full_name, email, company, title, linkedin_url, x_handle, phone,
       attendee_role, source, external_ref, person_key_kind, person_key_value, identity_key)
    VALUES ${sql.join(values, sql`, `)}
    ON CONFLICT (event_id, identity_key) DO UPDATE SET
      full_name     = COALESCE(event_attendees.full_name, excluded.full_name),
      email         = COALESCE(event_attendees.email, excluded.email),
      company       = COALESCE(event_attendees.company, excluded.company),
      title         = COALESCE(event_attendees.title, excluded.title),
      linkedin_url  = COALESCE(event_attendees.linkedin_url, excluded.linkedin_url),
      x_handle      = COALESCE(event_attendees.x_handle, excluded.x_handle),
      phone         = COALESCE(event_attendees.phone, excluded.phone),
      attendee_role = COALESCE(event_attendees.attendee_role, excluded.attendee_role),
      -- Two columns the schema has always had and nothing ever wrote: the connectors compute
      -- an external ref and drop it, and a phone number only ever arrives from a provider.
      -- Both follow the fill-blanks rule, so a paste can never blank a provider's id.
      external_ref  = COALESCE(event_attendees.external_ref, excluded.external_ref),
      -- The one field that UPGRADES rather than filling a blank. A row that arrived as a
      -- name and later gains a LinkedIn URL should be recognised at the strong tier from
      -- then on — that is the whole point of the second read filling in the first.
      person_key_kind  = CASE WHEN excluded.person_key_kind IS NOT NULL
                               AND (event_attendees.person_key_kind IS NULL
                                    OR event_attendees.person_key_kind = 'name')
                              THEN excluded.person_key_kind
                              ELSE event_attendees.person_key_kind END,
      person_key_value = CASE WHEN excluded.person_key_kind IS NOT NULL
                               AND (event_attendees.person_key_kind IS NULL
                                    OR event_attendees.person_key_kind = 'name')
                              THEN excluded.person_key_value
                              ELSE event_attendees.person_key_value END,
      updated_at    = now()
  `);

  return attendees.length;
}

/** Toggle "I spoke to this person". Scoped by user, so an id from a client cannot cross owners. */
export async function setSpokeToForUser(
  userId: string,
  eventId: string,
  attendeeIds: string[],
  spokeTo: boolean
): Promise<void> {
  if (attendeeIds.length === 0) return;
  const db = await getDb();
  await db
    .update(eventAttendees)
    .set({ spokeTo: spokeTo ? 1 : 0, updatedAt: new Date() })
    .where(
      and(
        eq(eventAttendees.userId, userId),
        eq(eventAttendees.eventId, eventId),
        inArray(eventAttendees.id, attendeeIds)
      )
    );
}

/** Attendee rows by id, always re-read server-side rather than trusted from the client. */
export async function loadAttendeesForUser(
  userId: string,
  eventId: string,
  attendeeIds: string[]
) {
  if (attendeeIds.length === 0) return [];
  const db = await getDb();
  return db.query.eventAttendees.findMany({
    where: and(
      eq(eventAttendees.userId, userId),
      eq(eventAttendees.eventId, eventId),
      inArray(eventAttendees.id, attendeeIds)
    ),
  });
}

/**
 * Record which contact each attendee became, in one statement.
 *
 * `UPDATE ... FROM (VALUES ...)` rather than a loop: the ingest path already collapsed to
 * three statements per batch, and a per-row write here would put the round trips straight back.
 */
export async function linkAttendeesToContacts(
  userId: string,
  links: Array<{ attendeeId: string; contactId: string }>
): Promise<void> {
  if (links.length === 0) return;
  const db = await getDb();
  const values = links.map((l) => sql`(${l.attendeeId}::uuid, ${l.contactId}::uuid)`);
  await db.execute(sql`
    UPDATE event_attendees AS a
       SET contact_id = v.contact_id, converted_at = now(), spoke_to = 1, updated_at = now()
      FROM (VALUES ${sql.join(values, sql`, `)}) AS v(attendee_id, contact_id)
     WHERE a.id = v.attendee_id AND a.user_id = ${userId}
  `);
}

/** The rows `upsertEventAttendees` wrote, by the identity keys it was given (it returns a count). */
async function attendeeRowsByIdentityKey(userId: string, eventId: string, keys: string[]) {
  if (keys.length === 0) return [];
  const db = await getDb();
  return db
    .select({ id: eventAttendees.id, identityKey: eventAttendees.identityKey })
    .from(eventAttendees)
    .where(
      and(eq(eventAttendees.userId, userId), eq(eventAttendees.eventId, eventId), inArray(eventAttendees.identityKey, keys))
    );
}

export async function attendeeIdsByIdentityKey(userId: string, eventId: string, keys: string[]): Promise<string[]> {
  return (await attendeeRowsByIdentityKey(userId, eventId, keys)).map((r) => r.id);
}

/**
 * "Log who you met": mark the contacts a capture just saved as met at this event.
 *
 * A contact already on the roster — linked to it, or sharing its LinkedIn URL, email or exact
 * name with an unlinked row — is linked to that row, so a ticked guest never becomes a second
 * line. Everyone else is added (source `capture`) and linked. Either way the row ends with
 * `contact_id` set and `spoke_to = 1`, which is what "People you met", events-together and
 * repeat people all read.
 */
export async function recordMetAtEvent(userId: string, eventId: string, contactIds: string[]): Promise<number> {
  if (contactIds.length === 0) return 0;
  await assertEventOwnedBy(userId, eventId);
  const db = await getDb();
  const people = await db
    .select({
      id: contacts.id,
      fullName: contacts.fullName,
      email: contacts.email,
      linkedinUrl: contacts.linkedinUrl,
      xHandle: contacts.xHandle,
      company: contacts.company,
      title: contacts.title,
    })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), inArray(contacts.id, contactIds)));
  const roster = await db
    .select({
      id: eventAttendees.id,
      contactId: eventAttendees.contactId,
      fullName: eventAttendees.fullName,
      email: eventAttendees.email,
      linkedinUrl: eventAttendees.linkedinUrl,
    })
    .from(eventAttendees)
    .where(and(eq(eventAttendees.userId, userId), eq(eventAttendees.eventId, eventId)));

  const norm = (v: string | null | undefined) => v?.trim().toLowerCase().replace(/\s+/g, " ") || null;
  const taken = new Set<string>();
  const links: Array<{ attendeeId: string; contactId: string }> = [];
  const missing: typeof people = [];
  for (const person of people) {
    const row =
      roster.find((r) => r.contactId === person.id) ??
      roster.find(
        (r) =>
          !r.contactId &&
          !taken.has(r.id) &&
          ((norm(r.linkedinUrl) && norm(r.linkedinUrl) === norm(person.linkedinUrl)) ||
            (norm(r.email) && norm(r.email) === norm(person.email)) ||
            (norm(r.fullName) && norm(r.fullName) === norm(person.fullName)))
      );
    if (row) {
      taken.add(row.id);
      links.push({ attendeeId: row.id, contactId: person.id });
    } else {
      missing.push(person);
    }
  }

  const added: ParsedAttendee[] = [];
  const keyToContact = new Map<string, string>();
  for (const person of missing) {
    const identityKey = attendeeIdentityKey(person);
    if (!identityKey) continue;
    keyToContact.set(identityKey, person.id);
    added.push({ ...person, identityKey });
  }
  if (added.length) {
    await upsertEventAttendees(userId, eventId, added, "capture");
    for (const row of await attendeeRowsByIdentityKey(userId, eventId, [...keyToContact.keys()])) {
      links.push({ attendeeId: row.id, contactId: keyToContact.get(row.identityKey)! });
    }
  }
  await linkAttendeesToContacts(userId, links);
  return links.length;
}

/**
 * Correcting one attendee's details.
 *
 * The FIRST write in this module that overwrites a non-null attendee field. Everything else
 * fills blanks: `upsertEventAttendees` COALESCEs on conflict, so a bad parse — a title
 * swallowed into the name, an email on the wrong person — was permanent once stored.
 *
 * ## Why the identity key is recomputed rather than left alone
 *
 * `identity_key` is written once at parse time and is the ONLY thing that makes a re-import
 * idempotent (`ON CONFLICT (event_id, identity_key)`). Leaving it stale after an edit means
 * the next paste or provider sync computes a different key for the same human, misses the
 * conflict target, and inserts a second row. So it is recomputed here from the row's new
 * values, using the same `attendeeIdentityKey` every parser uses.
 *
 * Two edits are refused rather than guessed at, and both return a typed result instead of
 * throwing, because both are things a user can act on:
 *
 * - **`empty`** — nothing identifying is left. `attendeeIdentityKey` returns null and the
 *   column is NOT NULL, so there is no row to write.
 * - **`collision`** — another row on this event already holds the new key. That is two rows
 *   describing one person, and merging them is deliberately out of scope: folding two rows
 *   silently is how a wrong merge becomes unrecoverable. The conflicting row's id and name
 *   come back so the caller can name it and offer to delete one.
 *
 * The collision is detected with a SELECT rather than caught as a 23505, because an UPDATE
 * has no `ON CONFLICT` to fall back on and the caller needs the other row's name either way.
 * Both statements run inside one request; a racing insert would still raise, which is correct
 * — it is the same person arriving twice.
 */
export type UpdateAttendeeResult =
  | { ok: true }
  | { ok: false; reason: "empty" }
  | { ok: false; reason: "collision"; otherId: string; otherName: string | null }
  | { ok: false; reason: "missing" };

export type AttendeePatch = {
  fullName: string | null;
  email: string | null;
  company: string | null;
  title: string | null;
  linkedinUrl: string | null;
  xHandle: string | null;
  attendeeRole: AttendeeRole | null;
};

export async function updateAttendeeForUser(
  userId: string,
  attendeeId: string,
  patch: AttendeePatch
): Promise<UpdateAttendeeResult> {
  const db = await getDb();

  const [existing] = await db
    .select({ id: eventAttendees.id, eventId: eventAttendees.eventId })
    .from(eventAttendees)
    .where(and(eq(eventAttendees.userId, userId), eq(eventAttendees.id, attendeeId)))
    .limit(1);
  if (!existing) return { ok: false, reason: "missing" };

  const identityKey = attendeeIdentityKey(patch);
  if (!identityKey) return { ok: false, reason: "empty" };

  const [clash] = await db
    .select({ id: eventAttendees.id, fullName: eventAttendees.fullName })
    .from(eventAttendees)
    .where(
      and(
        eq(eventAttendees.eventId, existing.eventId),
        eq(eventAttendees.identityKey, identityKey),
        ne(eventAttendees.id, attendeeId)
      )
    )
    .limit(1);
  if (clash) {
    return { ok: false, reason: "collision", otherId: clash.id, otherName: clash.fullName };
  }

  // Recomputed for the same reason `identityKey` is: a correction that adds an email or a
  // LinkedIn URL changes who this row IS, and a stale cross-event key would keep the
  // corrected person filed under the old one.
  const personKey = personKeyOf(patch);
  await db
    .update(eventAttendees)
    .set({
      ...patch,
      identityKey,
      personKeyKind: personKey?.kind ?? null,
      personKeyValue: personKey?.value ?? null,
      updatedAt: new Date(),
    })
    .where(and(eq(eventAttendees.userId, userId), eq(eventAttendees.id, attendeeId)));
  return { ok: true };
}

/**
 * Remove one attendee from a roster.
 *
 * The first single-row delete in this module — until now the only way to drop a row was to
 * delete the whole event, which is why `parse-roster.ts` could describe junk rows as
 * something "the user then has to delete by hand" while offering no way to do it.
 *
 * Deletes the ROSTER row only. A connected attendee's contact and its
 * `evt:<event>:<contact>` interaction are left standing, exactly as `unlinkAttendeeForUser`
 * leaves them — removing someone from a guest list is not a statement that you never met
 * them. The UI has to say so; this function will not infer it.
 */
export async function deleteAttendeeForUser(
  userId: string,
  attendeeId: string
): Promise<void> {
  const db = await getDb();
  await db
    .delete(eventAttendees)
    .where(and(eq(eventAttendees.userId, userId), eq(eventAttendees.id, attendeeId)));
}

/** Undo one connection. Clears the link but never deletes the contact — see the UI copy. */
export async function unlinkAttendeeForUser(
  userId: string,
  attendeeId: string
): Promise<void> {
  const db = await getDb();
  await db
    .update(eventAttendees)
    .set({ contactId: null, convertedAt: null, spokeTo: 0, updatedAt: new Date() })
    .where(and(eq(eventAttendees.userId, userId), eq(eventAttendees.id, attendeeId)));
}

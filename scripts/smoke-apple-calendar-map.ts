/**
 * The Apple (iCloud) calendar connector's mapping and cursor rules.
 *
 * Pure tier: the connector issues no database statement, so every one of these runs against a
 * stubbed CalDAV `fetch` and no database at all — real `Response` objects, not a plain object
 * literal, because these go through `guardedFetchText` (see `smoke-caldav-client.ts`'s own
 * header comment on why that matters). Mirrors `smoke-outlook-calendar-map.ts`: the properties
 * that matter here are UID identity (never a provider-local id), recurrence expansion (Apple,
 * unlike Google/Graph, sends only the RRULE master and expects the client to expand it),
 * owner-supplied self detection (Apple has no per-attendee "self" flag either), a CalDAV
 * tombstone read from `fetchChanges`, and the cursor-adoption rule shared with every connector.
 *
 * NO fixture or stub response in this file may use status 429 or >=500 — see
 * `smoke-caldav-client.ts`'s header comment for why an exhausted retryable-status ladder is the
 * one path that can reach a real database even from a "pure" script.
 */
import {
  CalendarSyncTokenExpiredError,
  advanceCursor,
  fetchCalendarPage,
  fetchCalendarWindow,
  toNetworkEvents,
} from "../src/lib/connectors/apple-calendar";
import { parseIcsEvents } from "../src/lib/calendar-import";
import { CalDavRejectedError, type CalDavCredentials } from "../src/lib/caldav/client";
import { CALENDAR_QUERY_RESPONSE, CTAG_PROPFIND_RESPONSE } from "../src/lib/caldav/fixtures/index";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

/** A stub `fetch` that answers a queued list of responses in order and records each call's
 *  request BODY (or, for a request with none, the URL) — enough to assert on the sync-token a
 *  REPORT actually sent, same as `smoke-caldav-client.ts`'s richer `Call` shape but flattened to
 *  a single string per call, which is all these checks need. */
function stubFetch(steps: Array<Response | (() => Response)>) {
  const calls: string[] = [];
  const impl = (async (input: string | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push(typeof init?.body === "string" ? init.body : url);
    const i = calls.length - 1;
    const step = steps[Math.min(i, steps.length - 1)];
    if (!step) throw new Error(`stubFetch: no step queued for call ${i} (${url})`);
    return typeof step === "function" ? step() : step;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function xml(body: string, status = 207): Response {
  return new Response(body, { status, headers: { "content-type": "application/xml; charset=utf-8" } });
}

/** A definitive 4xx with no `valid-sync-token` precondition body — same shape as
 *  `smoke-caldav-client.ts`'s `forbidden()`. Means "this calendar/request was refused," never
 *  "resync." */
function forbidden(): Response {
  return new Response("", { status: 403, headers: { "content-type": "text/plain" } });
}

/** RFC 6578's `valid-sync-token` precondition — same shape as `smoke-caldav-client.ts`'s
 *  `staleSyncTokenRejected()`. The one 4xx shape that actually means "resync." */
function staleSyncTokenRejected(): Response {
  const body = `<?xml version="1.0" encoding="utf-8"?>\n<D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>`;
  return new Response(body, { status: 403, headers: { "content-type": "application/xml; charset=utf-8" } });
}

const CREDS: CalDavCredentials = { username: "jason@icloud.com", password: "app-specific-secret-do-not-log" };
const CALENDAR_URL = "https://caldav.icloud.com/1234567/calendars/home/";
const OWNER = "me@icloud.com";

const SINGLE_EVENT_ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Orbit Test Fixture//EN
BEGIN:VEVENT
UID:abc-123
DTSTAMP:20260301T120000Z
DTSTART:20260310T150000Z
DTEND:20260310T160000Z
SUMMARY:Coffee with Ada
ORGANIZER;CN=Me:mailto:me@icloud.com
ATTENDEE;CN=Ada Lovelace:mailto:ada@example.com
END:VEVENT
END:VCALENDAR
`;

/** A weekly master with no per-provider expansion (unlike Google/Graph, Apple never expands a
 *  recurrence server-side) — `fetchCalendarPage` must run it through `expandEvent` itself. */
const RECURRING_EVENT_ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Orbit Test Fixture//EN
BEGIN:VEVENT
UID:recurring-1
DTSTAMP:20260301T120000Z
DTSTART:20260310T150000Z
DTEND:20260310T160000Z
SUMMARY:Coffee with Ada
ORGANIZER;CN=Me:mailto:me@icloud.com
ATTENDEE;CN=Ada Lovelace:mailto:ada@example.com
RRULE:FREQ=WEEKLY;COUNT=4
END:VEVENT
END:VCALENDAR
`;

/** A single non-recurring resource, a changed recurring resource, and one removed resource
 *  reported as a bare top-level 404 — the same two changed/removed shapes RFC 6578 §3.6 allows,
 *  exercised together in one response, same as `SYNC_COLLECTION_RESPONSE` in
 *  `src/lib/caldav/fixtures/index.ts`. Both event resources let `page.events` — the connector's
 *  own real output, not a bare `parseIcsEvents` call — prove the frozen `cal:<uid>` /
 *  `cal:<uid>_<instant>` formula for both shapes. */
const SYNC_RESPONSE_WITH_RECURRENCE = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:response>
    <D:href>/1234567/calendars/home/abc-123.ics</D:href>
    <D:propstat>
      <D:prop>
        <D:getetag>"1-single"</D:getetag>
        <C:calendar-data>${SINGLE_EVENT_ICS}</C:calendar-data>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
  <D:response>
    <D:href>/1234567/calendars/home/recurring-1.ics</D:href>
    <D:propstat>
      <D:prop>
        <D:getetag>"1-rec"</D:getetag>
        <C:calendar-data>${RECURRING_EVENT_ICS}</C:calendar-data>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
  <D:response>
    <D:href>/1234567/calendars/home/gone-event.ics</D:href>
    <D:status>HTTP/1.1 404 Not Found</D:status>
  </D:response>
  <D:sync-token>https://caldav.icloud.com/1234567/calendars/home/sync/2</D:sync-token>
</D:multistatus>`;

const EMPTY_SYNC_RESPONSE = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:sync-token>https://caldav.icloud.com/1234567/calendars/home/sync/100</D:sync-token>
</D:multistatus>`;

/** A recurring master plus a RECURRENCE-ID override sharing one uid, IN THE SAME calendar-data
 *  blob — the shape a real CalDAV calendar-object resource takes (RFC 4791: every VEVENT for one
 *  uid lives in one resource). Regression coverage for the bug where the override arrived as a
 *  second, independent event with the SAME bare uid as the master's own DTSTART occurrence and
 *  last-one-wins overwrote it. */
const RECURRING_WITH_OVERRIDE_ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Orbit Test Fixture//EN
BEGIN:VEVENT
UID:recurring-override-1
DTSTAMP:20260301T120000Z
DTSTART:20260310T150000Z
DTEND:20260310T160000Z
SUMMARY:Coffee with Ada
ORGANIZER;CN=Me:mailto:me@icloud.com
ATTENDEE;CN=Ada Lovelace:mailto:ada@example.com
RRULE:FREQ=WEEKLY;COUNT=4
END:VEVENT
BEGIN:VEVENT
UID:recurring-override-1
RECURRENCE-ID:20260317T150000Z
DTSTAMP:20260301T120000Z
DTSTART:20260318T180000Z
DTEND:20260318T190000Z
SUMMARY:Coffee with Ada (rescheduled)
ORGANIZER;CN=Me:mailto:me@icloud.com
ATTENDEE;CN=Ada Lovelace:mailto:ada@example.com
END:VEVENT
END:VCALENDAR
`;

const SYNC_RESPONSE_WITH_OVERRIDE = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:response>
    <D:href>/1234567/calendars/home/recurring-override-1.ics</D:href>
    <D:propstat>
      <D:prop>
        <D:getetag>"1-rec-override"</D:getetag>
        <C:calendar-data>${RECURRING_WITH_OVERRIDE_ICS}</C:calendar-data>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
  <D:sync-token>https://caldav.icloud.com/1234567/calendars/home/sync/3</D:sync-token>
</D:multistatus>`;

/** `now` pinned so the 90-day-back/60-day-forward expansion window deterministically covers all
 *  four COUNT=4 weekly occurrences starting 2026-03-10. */
const NOW = new Date("2026-03-01T00:00:00Z");

async function main() {
  // --- Identity comes from the VEVENT UID, never a provider-local id ------------------------
  const [first] = parseIcsEvents(SINGLE_EVENT_ICS);
  check("uid comes from the VEVENT UID", first?.uid === "abc-123", String(first?.uid));

  const single = first!;
  check(
    "the external id base is unchanged for a single event",
    toNetworkEvents([single], [OWNER])[0]?.externalIdBase === "cal:abc-123",
    String(toNetworkEvents([single], [OWNER])[0]?.externalIdBase)
  );

  // --- A recurring master expands, and a CalDAV tombstone is counted, not returned -----------
  const { impl: pageImpl } = stubFetch([xml(SYNC_RESPONSE_WITH_RECURRENCE)]);
  const page = await fetchCalendarPage({
    creds: CREDS,
    calendarUrl: CALENDAR_URL,
    cursor: null,
    ownerEmail: OWNER,
    now: NOW,
    fetchImpl: pageImpl,
  });
  const recurringFamily = page.events.filter((e) => e.uid === "recurring-1" || e.uid.startsWith("recurring-1_"));
  check("a recurring master expands to 4 occurrences", recurringFamily.length === 4, `got ${recurringFamily.length}`);
  check(
    "the single event in the same page is not expanded — its uid is untouched",
    page.events.some((e) => e.uid === "abc-123")
  );
  // MUST FIX 3 ruling: the occurrence matching the master's own DTSTART keeps the bare uid;
  // only LATER occurrences carry the `_<instant>` suffix.
  check(
    "the DTSTART occurrence of a recurring master keeps its bare uid",
    page.events.some((e) => e.uid === "recurring-1")
  );
  check(
    "exactly the three LATER occurrences carry the suffixed uid",
    recurringFamily.filter((e) => e.uid.startsWith("recurring-1_")).length === 3
  );
  check("a deleted href counts as a tombstone", page.tombstones === 1, String(page.tombstones));
  check("selfEmails is the owner address, lowercased", page.selfEmails[0] === OWNER, page.selfEmails.join(","));

  // --- REGRESSION 1, through the CalDAV connector: a RECURRENCE-ID override replaces the
  //     occurrence it moved rather than colliding with the master's own DTSTART occurrence on
  //     the same bare uid. `apple-calendar.ts` inherits this from `expandIcsEvents` since it
  //     parses and expands each CalDAV calendar-object resource the same way the ICS
  //     subscription path does. -------------------------------------------------------------
  {
    const { impl } = stubFetch([xml(SYNC_RESPONSE_WITH_OVERRIDE)]);
    const overridePage = await fetchCalendarPage({
      creds: CREDS,
      calendarUrl: CALENDAR_URL,
      cursor: null,
      ownerEmail: OWNER,
      now: NOW,
      fetchImpl: impl,
    });
    const overrideFamily = overridePage.events.filter(
      (e) => e.uid === "recurring-override-1" || e.uid.startsWith("recurring-override-1_")
    );
    check(
      "a rescheduled instance produces exactly one row per occurrence, not a duplicate bare uid",
      overrideFamily.length === 4,
      overrideFamily.map((e) => e.uid).join(", ")
    );
    check(
      "every occurrence's uid is distinct",
      new Set(overrideFamily.map((e) => e.uid)).size === 4,
      overrideFamily.map((e) => e.uid).join(", ")
    );
    const untouchedMaster = overrideFamily.find((e) => e.uid === "recurring-override-1");
    check(
      "the master's own DTSTART occurrence survives, untouched by the override",
      untouchedMaster?.summary === "Coffee with Ada",
      untouchedMaster?.summary
    );
    const overriddenSlot = overrideFamily.find((e) => e.uid === "recurring-override-1_2026-03-17T15:00:00.000Z");
    check(
      "the overridden slot keeps the id of the occurrence it replaces",
      !!overriddenSlot,
      overrideFamily.map((e) => e.uid).join(", ")
    );
    check(
      "...but carries the override's own moved time and summary",
      overriddenSlot?.start?.toISOString() === "2026-03-18T18:00:00.000Z" &&
        overriddenSlot?.summary === "Coffee with Ada (rescheduled)",
      `${overriddenSlot?.start?.toISOString()} / ${overriddenSlot?.summary}`
    );
  }

  // --- The frozen `cal:<uid>` formula, proven through the connector's OWN output (page.events),
  //     not a bare parseIcsEvents call — an id prefix introduced inside fetchCalendarPage's own
  //     event loop would only be caught here. ------------------------------------------------
  const pageNetworkEvents = toNetworkEvents(page.events, [OWNER]);
  check(
    "the connector's own output keeps cal:<uid> for a single event",
    pageNetworkEvents.some((e) => e.externalIdBase === "cal:abc-123")
  );
  check(
    "the connector's own output suffixes a LATER expanded occurrence's id with its instant",
    pageNetworkEvents.some((e) => /^cal:recurring-1_/.test(e.externalIdBase))
  );
  check(
    "the connector's own output keeps the bare cal:<uid> for a recurring series' DTSTART occurrence",
    pageNetworkEvents.some((e) => e.externalIdBase === "cal:recurring-1")
  );

  // --- Apple, like Graph, has no per-attendee "self" flag — the owner is excluded by address --
  const participants = pageNetworkEvents.flatMap((e) => e.participants);
  check(
    "the owner is excluded from counterparts",
    !participants.some((p) => (p.email || "").toLowerCase() === OWNER)
  );
  check("a real counterpart survives", participants.some((p) => p.email === "ada@example.com"));

  // --- The owner's own PARTSTAT, on an invite that lists every guest's ------------------------
  const invite = (mine: string, theirs: string) =>
    toNetworkEvents(
      parseIcsEvents(
        ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:rsvp-1", "SUMMARY:Coffee with Ada", "DTSTART:20260310T150000Z", "DTEND:20260310T153000Z", `ATTENDEE;CN=Me;PARTSTAT=${mine}:mailto:${OWNER}`, `ATTENDEE;CN=Ada;PARTSTAT=${theirs}:mailto:ada@example.com`, "END:VEVENT", "END:VCALENDAR"].join("\n")
      ) as Parameters<typeof toNetworkEvents>[0],
      [OWNER]
    ).length;
  check("a meeting the owner declined is not logged", invite("DECLINED", "ACCEPTED") === 0);
  check("one they accepted is, whatever the guest said", invite("ACCEPTED", "DECLINED") === 1);

  // --- An incremental run sends the stored sync token, and CalDAV has no time-range window ----
  {
    const { impl, calls } = stubFetch([xml(EMPTY_SYNC_RESPONSE)]);
    await fetchCalendarPage({
      creds: CREDS,
      calendarUrl: CALENDAR_URL,
      cursor: { syncToken: "tok-abc" },
      ownerEmail: OWNER,
      now: NOW,
      fetchImpl: impl,
    });
    check(
      "an incremental run sends the stored sync token and no window",
      (calls[0]?.includes("tok-abc") ?? false) && !(calls[0]?.includes("time-range") ?? true)
    );
  }

  // --- RFC 6578's actual resync precondition, escaping from the FALLBACK path (not the
  //     sync-collection probe, which already absorbs and retries this itself), is the one 4xx
  //     shape that means "start over" — the CalDAV equivalent of Google's 410 / Graph's 410 ----
  {
    // A fresh ctag cursor skips straight to the fallback PROPFIND (no sync-collection probe at
    // all — see client.ts's cursor grammar), so a single response there is what this exercises.
    const ctagCursor = `ctag:${Date.now()}:99`;
    const { impl } = stubFetch([staleSyncTokenRejected()]);
    let err: unknown = null;
    try {
      await fetchCalendarPage({
        creds: CREDS,
        calendarUrl: CALENDAR_URL,
        cursor: { syncToken: ctagCursor },
        ownerEmail: OWNER,
        now: NOW,
        fetchImpl: impl,
      });
    } catch (e) {
      err = e;
    }
    check(
      "a stale-sync-token precondition from the fallback path is its own resync error",
      err instanceof CalendarSyncTokenExpiredError,
      String(err)
    );
  }

  // --- A DEFINITIVE rejection — no valid-sync-token precondition — is not a cursor problem. It
  //     must propagate as a real, counted failure, exactly like Microsoft's connector lets a
  //     non-410 4xx through as a plain Error, or the scheduler would resync forever against a
  //     calendar it can never actually read (this is the check that would have caught the bug
  //     where any 4xx here was folded into CalendarSyncTokenExpiredError). -------------------
  {
    const ctagCursor = `ctag:${Date.now()}:99`;
    const { impl } = stubFetch([forbidden()]);
    let err: unknown = null;
    try {
      await fetchCalendarPage({
        creds: CREDS,
        calendarUrl: CALENDAR_URL,
        cursor: { syncToken: ctagCursor },
        ownerEmail: OWNER,
        now: NOW,
        fetchImpl: impl,
      });
    } catch (e) {
      err = e;
    }
    check(
      "a bare rejection from the fallback path is a real failure, not CalendarSyncTokenExpiredError",
      !(err instanceof CalendarSyncTokenExpiredError),
      String(err)
    );
    check("...specifically, the CalDAV client's own CalDavRejectedError propagates", err instanceof CalDavRejectedError, String(err));
  }

  // --- The cursor rule shared by every connector: never adopt a token while pages remain ------
  check(
    "the cursor is never adopted while pages remain",
    advanceCursor(null, { ...page, nextPageToken: "more" }).syncToken === undefined
  );

  // --- SHOULD FIX 4: advanceCursor must persist the window it queried, so a later pass with an
  //     unchanged ctag AND a covered window can skip the calendar-query REPORT entirely — the
  //     short-circuit `caldav/client.ts`'s `windowCoveredByCursor` already implements, but which
  //     stayed unreachable in practice because nothing wrote `windowStart`/`windowEnd`. --------
  {
    const freshCtagCursor = `ctag:${Date.now()}:99`;
    // Pass 1: the calendar is already known to be ctag-fallback-only, but no window has been
    // persisted for it yet, so even though the ctag will turn out unchanged, the query still
    // has to run.
    const { impl: impl1 } = stubFetch([xml(CTAG_PROPFIND_RESPONSE), xml(CALENDAR_QUERY_RESPONSE)]);
    const page1 = await fetchCalendarPage({
      creds: CREDS,
      calendarUrl: CALENDAR_URL,
      cursor: { syncToken: freshCtagCursor },
      ownerEmail: OWNER,
      now: NOW,
      fetchImpl: impl1,
    });
    const cursor2 = advanceCursor({ syncToken: freshCtagCursor }, page1);
    check(
      "advanceCursor persists the window it queried against",
      typeof cursor2.windowStart === "string" && typeof cursor2.windowEnd === "string",
      JSON.stringify(cursor2)
    );

    // Pass 2: same `now` (so the identical window) and the ctag unchanged — the short-circuit
    // should fire, so only the ctag PROPFIND runs and the calendar-query REPORT never does.
    const { impl: impl2, calls } = stubFetch([xml(CTAG_PROPFIND_RESPONSE)]);
    await fetchCalendarPage({
      creds: CREDS,
      calendarUrl: CALENDAR_URL,
      cursor: cursor2,
      ownerEmail: OWNER,
      now: NOW,
      fetchImpl: impl2,
    });
    check(
      "a second pass with an unchanged ctag and a persisted, covering window issues no calendar-query",
      calls.length === 1,
      `${calls.length} call(s): ${calls.join(" | ")}`
    );
  }

  // --- The calendar_events window ----------------------------------------------------------
  {
    const WINDOW_ICS = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Orbit Test Fixture//EN
BEGIN:VEVENT
UID:weekly-1
DTSTART:20260309T150000Z
DTEND:20260309T153000Z
RRULE:FREQ=WEEKLY;COUNT=10
SUMMARY:Ada weekly
DESCRIPTION:Notes\\nJoin: https://us02web.zoom.us/j/999
ORGANIZER;CN=Ada:mailto:ada@example.com
ATTENDEE;CN=Ada;PARTSTAT=ACCEPTED:mailto:ada@example.com
ATTENDEE;CN=Me;PARTSTAT=DECLINED:mailto:${OWNER}
ATTENDEE;CUTYPE=ROOM;CN=Room 4:mailto:room4@example.com
END:VEVENT
BEGIN:VEVENT
UID:trip-1
DTSTART;VALUE=DATE:20260312
DTEND;VALUE=DATE:20260314
SUMMARY:Trip
END:VEVENT
BEGIN:VEVENT
UID:old-1
DTSTART:20260101T150000Z
DTEND:20260101T160000Z
SUMMARY:Long ago
END:VEVENT
BEGIN:VEVENT
UID:gone-1
DTSTART:20260311T150000Z
DTEND:20260311T160000Z
STATUS:CANCELLED
SUMMARY:Cancelled
END:VEVENT
END:VCALENDAR`;
    const multistatus = `<?xml version="1.0" encoding="utf-8"?>
<z:multistatus xmlns:z="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <z:response>
    <z:href>/1234567/calendars/home/w.ics</z:href>
    <z:propstat>
      <z:prop>
        <z:getetag>"1"</z:getetag>
        <C:calendar-data>${WINDOW_ICS}</C:calendar-data>
      </z:prop>
      <z:status>HTTP/1.1 200 OK</z:status>
    </z:propstat>
  </z:response>
</z:multistatus>`;
    const { impl, calls } = stubFetch([xml(multistatus)]);
    const rows = await fetchCalendarWindow({
      creds: CREDS,
      calendarUrl: CALENDAR_URL,
      ownerEmail: OWNER,
      from: new Date("2026-03-08T00:00:00Z"),
      to: new Date("2026-03-22T00:00:00Z"),
      fetchImpl: impl,
    });
    check("the window is one time-range REPORT", calls.length === 1 && /time-range start="20260308T000000Z"/.test(calls[0] ?? ""));
    const weekly = rows.filter((r) => r.seriesId === "weekly-1");
    check("a weekly series is expanded inside the window only", weekly.length === 2, rows.map((r) => r.providerEventId).join(","));
    check("each instance has its own id", new Set(weekly.map((r) => r.providerEventId)).size === 2);
    check("one-offs outside the window and cancelled ones are left out", !rows.some((r) => r.providerEventId === "old-1" || r.providerEventId === "gone-1"));
    const first = weekly[0];
    check(
      "attendees leave out the owner and the room",
      first?.attendees.length === 1 && first.attendees[0].email === "ada@example.com" && first.attendeeCount === 1,
      JSON.stringify(first?.attendees)
    );
    check("the owner's PARTSTAT is their answer", first?.selfResponse === "declined", String(first?.selfResponse));
    check("a Zoom link in the notes is the call", first?.conferenceKind === "zoom");
    check("a date-only start is all-day", rows.find((r) => r.providerEventId === "trip-1")?.allDay === true);
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll Apple Calendar mapping checks passed.");
}

main();

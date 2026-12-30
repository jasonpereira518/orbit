/**
 * The recurrence expander.
 *
 * Pure tier. `parseIcsEvents` has always ignored RRULE, so a weekly 1:1 in a subscribed feed
 * was recorded once, at its first occurrence. These checks pin the expansion — and the one
 * property that protects stored data: a NON-recurring event's uid must come out byte-identical,
 * because `cal:<uid>` is already written on every interaction Orbit has ever ingested.
 */
import {
  MAX_INTERVAL,
  expandEvent,
  expandIcsEvents,
  isOccurrenceUid,
  occurrenceUid,
  parseRRule,
  seriesUidOf,
  MAX_OCCURRENCES,
} from "../src/lib/recurrence";
import { parseIcsEvents, type ParsedCalendarEvent } from "../src/lib/calendar-import";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

function evt(start: string, over: Partial<ParsedCalendarEvent> = {}): ParsedCalendarEvent {
  return {
    uid: "u1",
    summary: "1:1 with Priya",
    description: "",
    location: "",
    start: new Date(start),
    end: new Date(new Date(start).getTime() + 30 * 60000),
    attendees: [{ name: "Priya", email: "priya@example.com" }],
    organizer: null,
    timezone: "America/New_York",
    ...over,
  };
}

const WINDOW = { from: new Date("2026-03-01T00:00:00Z"), to: new Date("2026-04-01T00:00:00Z") };

async function main() {
  // --- parseRRule ---
  const weekly = parseRRule("RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TU");
  check("parses FREQ and BYDAY", weekly?.freq === "WEEKLY" && weekly?.byDay.join() === "TU");
  check("defaults INTERVAL to 1", parseRRule("RRULE:FREQ=DAILY")?.interval === 1);
  check("reads COUNT", parseRRule("RRULE:FREQ=DAILY;COUNT=3")?.count === 3);
  check(
    "reads UNTIL as a real date",
    parseRRule("RRULE:FREQ=DAILY;UNTIL=20260315T000000Z")?.until?.toISOString() ===
      "2026-03-15T00:00:00.000Z"
  );
  check("returns null for junk", parseRRule("RRULE:FREQ=NEVER") === null);

  // --- expansion ---
  const every = expandEvent(evt("2026-03-03T14:00:00Z"), parseRRule("RRULE:FREQ=WEEKLY"), WINDOW);
  check("weekly fills the window", every.length === 5, `got ${every.length}`);
  check("first occurrence keeps the master's start", every[0]?.start?.toISOString() === "2026-03-03T14:00:00.000Z");

  const counted = expandEvent(evt("2026-03-03T14:00:00Z"), parseRRule("RRULE:FREQ=WEEKLY;COUNT=2"), WINDOW);
  check("COUNT stops expansion", counted.length === 2, `got ${counted.length}`);

  // NOTE: the plan's brief used UNTIL=20260318T000000Z here, which admits the Mar 17
  // occurrence (true count 3). Corrected per plan ruling to pin the Mar 10/Mar 17 boundary
  // with the count the brief intended (2).
  const untilled = expandEvent(
    evt("2026-03-03T14:00:00Z"),
    parseRRule("RRULE:FREQ=WEEKLY;UNTIL=20260311T000000Z"),
    WINDOW
  );
  check("UNTIL stops expansion", untilled.length === 2, `got ${untilled.length}`);

  // EXDATE matches by exact instant (RFC 5545) — this value is the DST-correct Mar 10
  // occurrence (13:00Z, not the naive 14:00Z a fixed-offset producer would write; see the
  // DST check just below for why).
  const skipped = expandEvent(evt("2026-03-03T14:00:00Z"), parseRRule("RRULE:FREQ=WEEKLY"), WINDOW, {
    exDates: [new Date("2026-03-10T13:00:00Z")],
  });
  check("EXDATE removes exactly one occurrence", skipped.length === 4, `got ${skipped.length}`);
  check(
    "EXDATE removes the Mar 10 occurrence specifically",
    !skipped.some((e) => e.start?.toISOString() === "2026-03-10T13:00:00.000Z")
  );

  // DST: America/New_York moves on 2026-03-08. A 09:00 local meeting stays 09:00 local,
  // which means its UTC hour changes from 14:00 to 13:00.
  check(
    "keeps local wall-clock across a DST change",
    every[1]?.start?.toISOString() === "2026-03-10T13:00:00.000Z",
    `got ${every[1]?.start?.toISOString()}`
  );

  const capped = expandEvent(evt("2026-03-01T00:00:00Z"), parseRRule("RRULE:FREQ=DAILY"), {
    from: new Date("2026-01-01T00:00:00Z"),
    to: new Date("2030-01-01T00:00:00Z"),
  });
  check("caps runaway rules", capped.length === MAX_OCCURRENCES, `got ${capped.length}`);

  // --- the occurrence cap must not be consumed by candidates before the window ---
  //
  // Regression pin for the bug where `n` was both the COUNT tally and the emit cap, and
  // incremented for every candidate EARLIER than `window.from` too — so a rolling
  // 90-days-back/60-forward window plus a DTSTART well in the past silently produced fewer
  // occurrences than the window should hold, or none at all, with no fallback (`expandEvent`
  // returns `[]` rather than the master). Anchored to a fixed "now" so the suite stays
  // deterministic.
  const ROLLING_NOW = new Date("2026-09-23T00:00:00Z");
  const ROLLING_WINDOW = {
    from: new Date(ROLLING_NOW.getTime() - 90 * 86400000),
    to: new Date(ROLLING_NOW.getTime() + 60 * 86400000),
  };
  function daysAgo(n: number): string {
    return new Date(ROLLING_NOW.getTime() - n * 86400000).toISOString();
  }
  function assertFillsWindow(label: string, occurrences: ParsedCalendarEvent[]) {
    const futureCount = occurrences.filter((e) => (e.start?.getTime() ?? 0) >= ROLLING_NOW.getTime()).length;
    check(`${label}: produces occurrences`, occurrences.length > 0, `got ${occurrences.length}`);
    check(
      `${label}: includes at least one FUTURE occurrence`,
      futureCount > 0,
      `${futureCount} of ${occurrences.length} are future`
    );
  }

  // A daily standup that started 400 days ago used to have zero future occurrences (the cap
  // was exhausted by the ~400 skipped-but-counted candidates before window.from).
  assertFillsWindow(
    "daily series, DTSTART 400 days back",
    expandEvent(evt(daysAgo(400)), parseRRule("RRULE:FREQ=DAILY"), ROLLING_WINDOW)
  );

  // A daily standup that started 500 days ago used to produce NOTHING at all.
  assertFillsWindow(
    "daily series, DTSTART 500 days back",
    expandEvent(evt(daysAgo(500)), parseRRule("RRULE:FREQ=DAILY"), ROLLING_WINDOW)
  );

  // A three-year-old MWF series used to vanish entirely too.
  assertFillsWindow(
    "weekly MWF series, DTSTART 3 years back",
    expandEvent(evt(daysAgo(3 * 365)), parseRRule("RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"), ROLLING_WINDOW)
  );

  // An eight-year-old weekly series, same failure.
  assertFillsWindow(
    "weekly series, DTSTART 8 years back",
    expandEvent(evt(daysAgo(8 * 365)), parseRRule("RRULE:FREQ=WEEKLY"), ROLLING_WINDOW)
  );

  // A runaway-old DTSTART (well before any realistic calendar) must still terminate quickly —
  // the independent iteration bound, not just the emit cap, is what stops it.
  {
    const t0 = Date.now();
    const ancient = expandEvent(
      evt("1970-01-05T14:00:00Z"),
      parseRRule("RRULE:FREQ=DAILY"),
      ROLLING_WINDOW
    );
    const elapsedMs = Date.now() - t0;
    assertFillsWindow("daily series, DTSTART in 1970", ancient);
    check("a 1970 DTSTART expands in well under a second", elapsedMs < 5000, `${elapsedMs}ms`);
  }

  // --- MONTHLY ---
  const SIX_MONTH_WINDOW = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-07-01T00:00:00Z") };

  const monthlyByMonthDay = expandEvent(
    evt("2026-01-15T14:00:00Z"),
    parseRRule("RRULE:FREQ=MONTHLY;BYMONTHDAY=15"),
    SIX_MONTH_WINDOW
  );
  check("MONTHLY BYMONTHDAY fills six months", monthlyByMonthDay.length === 6, `got ${monthlyByMonthDay.length}`);
  check(
    "MONTHLY BYMONTHDAY keeps the 15th every month, DST notwithstanding",
    monthlyByMonthDay.every((e) => e.start?.getUTCDate() === 15),
    monthlyByMonthDay.map((e) => e.start?.toISOString()).join(",")
  );

  // "Last Friday of the month": Jan 30, Feb 27, Mar 27, 2026 — crossing the same DST change.
  const lastFriday = expandEvent(
    evt("2026-01-30T14:00:00Z"),
    parseRRule("RRULE:FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1"),
    { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-04-01T00:00:00Z") }
  );
  check("MONTHLY BYDAY+BYSETPOS finds one Friday per month", lastFriday.length === 3, `got ${lastFriday.length}`);
  check(
    "MONTHLY BYDAY+BYSETPOS finds the LAST Friday each month",
    lastFriday.map((e) => e.start?.toISOString()).join(",") ===
      ["2026-01-30T14:00:00.000Z", "2026-02-27T14:00:00.000Z", "2026-03-27T13:00:00.000Z"].join(","),
    lastFriday.map((e) => e.start?.toISOString()).join(",")
  );

  // Google and Apple write "the second Tuesday" as BYDAY=2TU, with no BYSETPOS at all.
  const daysOf = (dtstart: string, rrule: string, to: string) =>
    expandEvent(evt(dtstart), parseRRule(`RRULE:${rrule}`), { from: new Date("2026-01-01T00:00:00Z"), to: new Date(to) })
      .map((e) => e.start?.toISOString().slice(5, 10))
      .join();
  const ordinalCases: Array<[string, string, string, string, string]> = [
    ["the second Tuesday", "2026-01-13T14:00:00Z", "FREQ=MONTHLY;BYDAY=2TU", "2026-05-01T00:00:00Z", "01-13,02-10,03-10,04-14"],
    ["the last Friday", "2026-01-30T14:00:00Z", "FREQ=MONTHLY;BYDAY=-1FR", "2026-05-01T00:00:00Z", "01-30,02-27,03-27,04-24"],
    ["the first and third Monday", "2026-01-05T14:00:00Z", "FREQ=MONTHLY;BYDAY=1MO,3MO", "2026-03-01T00:00:00Z", "01-05,01-19,02-02,02-16"],
    ["the first Monday and third Wednesday", "2026-01-05T14:00:00Z", "FREQ=MONTHLY;BYDAY=1MO,3WE", "2026-03-01T00:00:00Z", "01-05,01-21,02-02,02-18"],
    ["the second Tuesday, every other month", "2026-01-13T14:00:00Z", "FREQ=MONTHLY;INTERVAL=2;BYDAY=2TU", "2026-06-01T00:00:00Z", "01-13,03-10,05-12"],
    ["the second Tuesday, three times", "2026-01-13T14:00:00Z", "FREQ=MONTHLY;BYDAY=2TU;COUNT=3", "2026-07-01T00:00:00Z", "01-13,02-10,03-10"],
    ["a fifth Friday, only in months that have one", "2026-01-30T14:00:00Z", "FREQ=MONTHLY;BYDAY=5FR", "2026-08-01T00:00:00Z", "01-30,05-29,07-31"],
    ["every Tuesday of the month", "2026-01-06T14:00:00Z", "FREQ=MONTHLY;BYDAY=TU", "2026-02-01T00:00:00Z", "01-06,01-13,01-20,01-27"],
  ];
  for (const [label, dtstart, rrule, to, expected] of ordinalCases) {
    const got = daysOf(dtstart, rrule, to);
    check(`MONTHLY ${label}`, got === expected, got);
  }
  check("a numbered weekday on a WEEKLY rule means nothing: the master alone", daysOf("2026-01-13T14:00:00Z", "FREQ=WEEKLY;BYDAY=2TU", "2026-03-01T00:00:00Z") === "01-13");

  // Out of the documented subset (negative BYMONTHDAY — "last day of the month" — is real
  // RFC 5545 but not one this module implements): falls back to the master alone. The point
  // of this check is as much that it RETURNS at all as what it returns — a rule like this
  // used to be able to hang the generator forever.
  const negativeMonthDay = expandEvent(
    evt("2026-01-15T14:00:00Z"),
    parseRRule("RRULE:FREQ=MONTHLY;BYMONTHDAY=-1"),
    SIX_MONTH_WINDOW
  );
  check(
    "out-of-subset BYMONTHDAY=-1 returns the master alone",
    negativeMonthDay.length === 1 && negativeMonthDay[0]?.uid === "u1"
  );

  // BYSETPOS=6 is a supported rule SHAPE (MONTHLY + BYDAY + BYSETPOS) but no month has a 6th
  // Friday, so it can never match. isSupportedRule can't reject this by range the way it
  // rejects BYMONTHDAY; the generator's own empty-period bail-out is what stops this from
  // hanging, and this pins that it stops with zero occurrences rather than hanging or throwing.
  const neverMatchingSetPos = expandEvent(
    evt("2026-01-30T14:00:00Z"),
    parseRRule("RRULE:FREQ=MONTHLY;BYDAY=FR;BYSETPOS=6"),
    SIX_MONTH_WINDOW
  );
  check(
    "a BYSETPOS that can never match terminates with no occurrences",
    neverMatchingSetPos.length === 0,
    `got ${neverMatchingSetPos.length}`
  );

  // --- ids ---
  check(
    "a non-recurring event is returned untouched",
    expandEvent(evt("2026-03-03T14:00:00Z"), null, WINDOW)[0]?.uid === "u1"
  );
  check(
    "occurrences get a distinct, stable uid",
    occurrenceUid("u1", new Date("2026-03-10T13:00:00Z")) === "u1_2026-03-10T13:00:00.000Z"
  );
  check(
    "expanded occurrences carry occurrence uids",
    every[1]?.uid === occurrenceUid("u1", every[1]!.start!)
  );

  // --- MUST FIX 3 ruling: the occurrence matching the master's own DTSTART keeps the bare
  //     uid (it may already be stored under `cal:<uid>` from before expansion existed); only
  //     LATER occurrences carry the `_<instant>` suffix. `every`'s DTSTART (2026-03-03) sits
  //     inside WINDOW, so `every[0]` is that master occurrence.
  check(
    "the DTSTART occurrence keeps the master's bare uid, not a suffixed one",
    every[0]?.uid === "u1" && !isOccurrenceUid(every[0]!.uid)
  );
  check(
    "later occurrences are recognisable as occurrence-derived",
    isOccurrenceUid(every[1]!.uid)
  );
  check("isOccurrenceUid rejects a bare uid", !isOccurrenceUid("u1"));
  check(
    "isOccurrenceUid accepts exactly the shape occurrenceUid produces",
    isOccurrenceUid(occurrenceUid("u1", new Date("2026-03-10T13:00:00Z")))
  );

  // --- through the ICS parser ---
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:weekly-1",
    "SUMMARY:1:1 with Priya",
    "DTSTART;TZID=America/New_York:20260303T090000",
    "DTEND;TZID=America/New_York:20260303T093000",
    "RRULE:FREQ=WEEKLY;COUNT=3",
    "EXDATE;TZID=America/New_York:20260310T090000",
    "ATTENDEE;CN=Priya:mailto:priya@example.com",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const parsed = parseIcsEvents(ics);
  check("parser keeps the rule", parsed[0]?.rrule === "FREQ=WEEKLY;COUNT=3");
  check("parser keeps EXDATE", parsed[0]?.exDates?.length === 1);

  const fromFeed = expandEvent(parsed[0]!, parseRRule(`RRULE:${parsed[0]!.rrule}`), WINDOW, {
    exDates: parsed[0]!.exDates ?? [],
  });
  check("a weekly feed event yields its occurrences minus EXDATE", fromFeed.length === 2, `got ${fromFeed.length}`);

  // --- Outlook's zone names. The series follows New York's clocks (they change on 8 March 2026),
  //     and each repeat keeps the id it was logged under when the zone was read as UTC, so the
  //     next sync corrects the stored meeting instead of logging a second one. ---
  for (const zone of ["Eastern Standard Time", '"Eastern Standard Time"', '"America/New_York"']) {
    const outlook = expandIcsEvents(
      parseIcsEvents(
        [
          "BEGIN:VCALENDAR",
          "BEGIN:VEVENT",
          "UID:outlook-1",
          "SUMMARY:1:1 with Priya",
          `DTSTART;TZID=${zone}:20260303T090000`,
          `DTEND;TZID=${zone}:20260303T093000`,
          "RRULE:FREQ=WEEKLY;COUNT=4",
          `EXDATE;TZID=${zone}:20260317T090000`,
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:outlook-1",
          `RECURRENCE-ID;TZID=${zone}:20260324T090000`,
          "SUMMARY:1:1 with Priya (moved)",
          `DTSTART;TZID=${zone}:20260325T140000`,
          `DTEND;TZID=${zone}:20260325T143000`,
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:outlook-orphan",
          `RECURRENCE-ID;TZID=${zone}:20260311T100000`,
          "SUMMARY:Moved, without its series",
          `DTSTART;TZID=${zone}:20260312T100000`,
          "END:VEVENT",
          "END:VCALENDAR",
        ].join("\r\n")
      ),
      WINDOW
    );
    const outlookRows = outlook.map((e) => `${e.uid} ${e.start?.toISOString()}`).sort().join("\n");
    check(
      `a series in ${zone} meets at the right hour, under the ids it already had`,
      outlookRows ===
        [
          "outlook-1 2026-03-03T14:00:00.000Z",
          "outlook-1_2026-03-10T09:00:00.000Z 2026-03-10T13:00:00.000Z",
          "outlook-1_2026-03-24T09:00:00.000Z 2026-03-25T18:00:00.000Z",
          "outlook-orphan_2026-03-11T10:00:00.000Z 2026-03-12T14:00:00.000Z",
        ].join("\n"),
      `got\n${outlookRows}`
    );
  }

  // --- REGRESSION 1: RECURRENCE-ID overrides ---
  //
  // A real feed for a recurring meeting with one moved instance sends two VEVENTs sharing a
  // UID: the master (RRULE) and an override (RECURRENCE-ID — the ORIGINAL slot it replaces —
  // and no RRULE, carrying the moved time/summary/attendees). Before this fix `parseIcsEvents`
  // dropped RECURRENCE-ID entirely, so the override arrived as a second independent event with
  // the same uid and rrule=null: `expandEvent` returned it unchanged, and because ITS start
  // also happened to be a series occurrence, both it and the master's own expansion could
  // collide on the same bare `cal:<uid>` — last-one-wins, silently dropping the original
  // meeting. These checks pin `expandEvent`'s own `overrides` option first, then the same thing
  // end to end through `expandIcsEvents` and the real ICS parser.
  const overrideOfLater: ParsedCalendarEvent = {
    ...evt("2026-03-11T18:00:00Z", {
      summary: "Rescheduled 1:1 with Priya",
      attendees: [{ name: "Priya", email: "priya@example.com" }],
    }),
    recurrenceId: new Date("2026-03-10T13:00:00Z"), // the DST-correct instant `every[1]` sits at
  };
  const withOverride = expandEvent(evt("2026-03-03T14:00:00Z"), parseRRule("RRULE:FREQ=WEEKLY"), WINDOW, {
    overrides: [overrideOfLater],
  });
  check(
    "an override does not add an extra occurrence to the series",
    withOverride.length === 5,
    `got ${withOverride.length}`
  );
  const replacedLater = withOverride.find(
    (e) => e.uid === occurrenceUid("u1", new Date("2026-03-10T13:00:00Z"))
  );
  check(
    "the overridden occurrence keeps the id of the slot it replaces",
    !!replacedLater,
    withOverride.map((e) => e.uid).join(", ")
  );
  check(
    "and carries the override's own moved time",
    replacedLater?.start?.toISOString() === "2026-03-11T18:00:00.000Z",
    replacedLater?.start?.toISOString()
  );
  check("and the override's own summary", replacedLater?.summary === "Rescheduled 1:1 with Priya");
  check(
    "no separate event exists at the override's moved time under any other id",
    withOverride.filter((e) => e.start?.toISOString() === "2026-03-11T18:00:00.000Z").length === 1
  );

  // An override of the occurrence AT the master's own DTSTART — the exact collision the bug
  // report measured (a duplicate bare `cal:<uid>`) — must still keep the bare uid, not gain a
  // second bare-uid row.
  const overrideOfFirst: ParsedCalendarEvent = {
    ...evt("2026-03-04T09:00:00Z", { summary: "Moved first 1:1" }),
    recurrenceId: new Date("2026-03-03T14:00:00Z"),
  };
  const withFirstOverride = expandEvent(evt("2026-03-03T14:00:00Z"), parseRRule("RRULE:FREQ=WEEKLY"), WINDOW, {
    overrides: [overrideOfFirst],
  });
  check(
    "withFirstOverride still has 5 occurrences total, not a duplicate",
    withFirstOverride.length === 5,
    `got ${withFirstOverride.length}`
  );
  const bareRows = withFirstOverride.filter((e) => e.uid === "u1");
  check("an override of the DTSTART occurrence keeps exactly one bare-uid row", bareRows.length === 1);
  check(
    "and it carries the override's own moved time",
    bareRows[0]?.start?.toISOString() === "2026-03-04T09:00:00.000Z",
    bareRows[0]?.start?.toISOString()
  );

  // --- expandIcsEvents: grouping by uid, end to end through the real ICS parser ---
  const overrideIcs = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:series-1",
    "SUMMARY:Weekly Sync",
    "DTSTART:20260901T090000Z",
    "DTEND:20260901T093000Z",
    "RRULE:FREQ=WEEKLY;COUNT=4",
    "ATTENDEE;CN=Priya:mailto:priya@example.com",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:series-1",
    "RECURRENCE-ID:20260908T090000Z",
    "SUMMARY:Weekly Sync (moved)",
    "DTSTART:20260909T140000Z",
    "DTEND:20260909T143000Z",
    "ATTENDEE;CN=Priya:mailto:priya@example.com",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const overrideParsed = parseIcsEvents(overrideIcs);
  check("parser keeps RECURRENCE-ID on the override", overrideParsed.length === 2 && overrideParsed[1]?.recurrenceId?.toISOString() === "2026-09-08T09:00:00.000Z", String(overrideParsed[1]?.recurrenceId));
  check("the override carries no RRULE of its own", overrideParsed[1]?.rrule === null);
  check("the master carries no RECURRENCE-ID", overrideParsed[0]?.recurrenceId == null);

  const SEPT_WINDOW = { from: new Date("2026-08-01T00:00:00Z"), to: new Date("2026-10-01T00:00:00Z") };
  const overrideExpanded = expandIcsEvents(overrideParsed, SEPT_WINDOW);
  check(
    "a rescheduled instance produces exactly one row per occurrence, not a duplicate bare uid",
    overrideExpanded.length === 4,
    overrideExpanded.map((e) => e.uid).join(", ")
  );
  check(
    "every occurrence's id is distinct",
    new Set(overrideExpanded.map((e) => e.uid)).size === 4,
    overrideExpanded.map((e) => e.uid).join(", ")
  );
  const overriddenSlot = overrideExpanded.find((e) => e.uid === "series-1_2026-09-08T09:00:00.000Z");
  check(
    "the overridden slot keeps the id of the occurrence it replaces",
    !!overriddenSlot,
    overrideExpanded.map((e) => e.uid).join(", ")
  );
  check(
    "the overridden slot carries the override's own moved time",
    overriddenSlot?.start?.toISOString() === "2026-09-09T14:00:00.000Z",
    overriddenSlot?.start?.toISOString()
  );
  check("the overridden slot carries the override's own summary", overriddenSlot?.summary === "Weekly Sync (moved)");
  check(
    "the master's DTSTART occurrence keeps its bare uid, undisturbed",
    overrideExpanded.some((e) => e.uid === "series-1")
  );

  // An override whose master fell outside this batch (a page boundary, or a document that only
  // carries the override) has nothing to attach to — it must still surface, standalone, rather
  // than being silently dropped. REVIEW FINDING 1: it must NOT surface under its own bare uid
  // either — that's the SAME id the series' DTSTART occurrence would carry, so an in-range
  // orphan override sharing a batch with an out-of-window master would silently overwrite an
  // already-ingested DTSTART row (ingest.ts's last-one-wins onConflictDoUpdate). It is keyed on
  // `occurrenceUid(uid, recurrenceId)` instead — recurrenceId never moves across a reschedule,
  // so the id stays stable across syncs, and it only collides with a real DTSTART row in the
  // rare case where recurrenceId itself equals DTSTART, producing a visible duplicate rather
  // than a silent overwrite.
  const orphanOverride: ParsedCalendarEvent = {
    ...evt("2026-03-11T18:00:00Z", { uid: "orphan-1", summary: "Orphan override" }),
    recurrenceId: new Date("2026-03-10T13:00:00Z"),
  };
  const orphanResult = expandIcsEvents([orphanOverride], WINDOW);
  check(
    "an override with no master in the batch is emitted standalone rather than dropped",
    orphanResult.length === 1,
    orphanResult.map((e) => e.uid).join(", ")
  );
  check(
    "...under a SUFFIXED id keyed on its own recurrenceId, not its bare (series-colliding) uid",
    orphanResult[0]?.uid === occurrenceUid("orphan-1", new Date("2026-03-10T13:00:00Z")),
    orphanResult[0]?.uid
  );

  // Two orphan overrides of the SAME series in one batch (e.g. two rescheduled instances of a
  // recurring meeting whose master fell outside this page/window) must produce two DISTINCT
  // rows, not collide with each other the way they would under a shared bare uid.
  const orphanOverrideA: ParsedCalendarEvent = {
    ...evt("2026-03-11T18:00:00Z", { uid: "orphan-2", summary: "First reschedule" }),
    recurrenceId: new Date("2026-03-10T13:00:00Z"),
  };
  const orphanOverrideB: ParsedCalendarEvent = {
    ...evt("2026-03-19T18:00:00Z", { uid: "orphan-2", summary: "Second reschedule" }),
    recurrenceId: new Date("2026-03-17T13:00:00Z"),
  };
  const twoOrphansResult = expandIcsEvents([orphanOverrideA, orphanOverrideB], WINDOW);
  check(
    "two orphan overrides of one series produce two distinct rows, not one overwriting the other",
    twoOrphansResult.length === 2 && new Set(twoOrphansResult.map((e) => e.uid)).size === 2,
    twoOrphansResult.map((e) => e.uid).join(", ")
  );

  // --- seriesUidOf: the helper `postMeetingReminder`'s series-eligibility fix (REGRESSION 2)
  //     needs, to map an occurrence uid back to the series it belongs to. ---
  check("seriesUidOf returns a non-recurring uid unchanged", seriesUidOf("u1") === "u1");
  check(
    "seriesUidOf strips the occurrence suffix back to the series uid",
    seriesUidOf(occurrenceUid("u1", new Date("2026-03-10T13:00:00Z"))) === "u1"
  );
  check("seriesUidOf on the bare master uid is a no-op", seriesUidOf(every[0]!.uid) === "u1");

  // --- Runaway rules (audit H-03): a feed is user-supplied text, and one hostile line must
  //     not pin the sync worker. Every case below has a 2-second budget; the real bound is
  //     MAX_INTERVAL in isSupportedRule plus arithmetic stepMonths, so these finish in ms. ---
  const runawayMaster: ParsedCalendarEvent = {
    uid: "runaway",
    summary: "s",
    description: "",
    location: "",
    start: new Date("2026-01-15T10:00:00Z"),
    end: new Date("2026-01-15T11:00:00Z"),
    attendees: [],
    organizer: null,
    timezone: "UTC",
    rrule: null,
    exDates: null,
    recurrenceId: null,
  } as ParsedCalendarEvent;
  const window2026 = { from: new Date("2026-01-01"), to: new Date("2027-01-01") };
  for (const rule of [
    "FREQ=MONTHLY;INTERVAL=1000000000",
    "FREQ=YEARLY;INTERVAL=999999999999",
    "FREQ=DAILY;INTERVAL=1e300",
    "FREQ=WEEKLY;BYDAY=MO;INTERVAL=1000000",
    "FREQ=MONTHLY;BYMONTHDAY=31;INTERVAL=99999999",
    "FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1;INTERVAL=99999999",
  ]) {
    const t0 = Date.now();
    const out = expandEvent(runawayMaster, parseRRule(`RRULE:${rule}`), window2026);
    const ms = Date.now() - t0;
    check(`${rule} expands in under 2s (${ms}ms) and emits only the master`, ms < 2000 && out.length === 1 && out[0]!.uid === "runaway");
  }
  {
    const t0 = Date.now();
    const out = expandEvent(runawayMaster, parseRRule("RRULE:FREQ=MONTHLY;INTERVAL=1000"), window2026);
    check(`INTERVAL=${MAX_INTERVAL} (the ceiling) still expands (${Date.now() - t0}ms)`, out.length === 1 && Date.now() - t0 < 2000);
    const over = expandEvent(runawayMaster, parseRRule("RRULE:FREQ=MONTHLY;INTERVAL=1001"), window2026);
    check("INTERVAL above the ceiling returns the master alone", over.length === 1 && over[0]!.uid === "runaway");
  }
  {
    const t0 = Date.now();
    const out = expandEvent(
      { ...runawayMaster, start: new Date("1970-01-01T10:00:00Z"), end: new Date("1970-01-01T11:00:00Z") },
      parseRRule("RRULE:FREQ=DAILY"),
      { from: new Date("2100-01-01"), to: new Date("2100-02-01") }
    );
    check(`a 1970 DTSTART with a 2100 window gives up quickly (${Date.now() - t0}ms, ${out.length} rows)`, Date.now() - t0 < 2000);
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll recurrence checks passed.");
}

main();

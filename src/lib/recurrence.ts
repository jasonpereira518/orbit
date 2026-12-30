/**
 * Expanding recurring calendar events.
 *
 * Google and Microsoft expand recurrences server-side (`singleEvents`, `calendarView`), so
 * nothing needed this until CalDAV — which returns a master VEVENT plus its RRULE. The same
 * gap has always been live for subscribed ICS feeds: `parseIcsEvents` ignores RRULE, so a
 * weekly 1:1 was recorded once, at its first occurrence.
 *
 * Deliberately a SUBSET of RFC 5545: FREQ/INTERVAL/COUNT/UNTIL/BYDAY/BYMONTHDAY/BYSETPOS,
 * plus EXDATE. Anything else returns the master alone rather than guessing — being wrong
 * about when a meeting happened is worse than recording one of them.
 *
 * ## Expanding in the event's own zone
 *
 * A recurring meeting is a WALL-CLOCK commitment ("Tuesdays at 9am"), not a fixed UTC instant
 * repeated every N seconds. So each occurrence is built by taking the master's local
 * wall-clock time-of-day, stepping the CALENDAR date (a pure, DST-free operation — adding days
 * to a `Date.UTC` anchor never touches a real zone), and re-resolving that wall clock to an
 * instant with `fromWallClockInput`, the same function `calendar-import.ts` already uses for
 * `TZID` handling. That is what keeps a 09:00 meeting at 09:00 local across a DST change,
 * even though its UTC hour moves.
 */
import type { ParsedCalendarEvent } from "@/lib/calendar-import";
import { fromWallClockInput, toWallClockInput } from "@/lib/events/wall-clock";

/** A runaway or malformed rule must not be able to ingest an unbounded number of meetings. */
export const MAX_OCCURRENCES = 400;

/**
 * The largest `INTERVAL` this module will expand. RFC 5545 puts no ceiling on it, but no real
 * calendar repeats less often than every few hundred periods, and a feed is user-supplied
 * text: `INTERVAL=1000000000` used to spin `stepMonths` a billion times per candidate inside
 * the shared sync worker (audit H-03). Past this the rule is treated as unsupported — the
 * master stands alone, which is this module's answer to anything it will not guess at.
 */
export const MAX_INTERVAL = 1000;

export type RecurrenceRule = {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count: number | null;
  until: Date | null;
  byDay: string[];
  byMonthDay: number[];
  bySetPos: number[];
};

/** A pure calendar date — no time-of-day, no zone. Used only for stepping between candidates. */
type Civil = { y: number; mo: number; d: number };

const FREQS = new Set<RecurrenceRule["freq"]>(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]);
const WEEKDAY_INDEX: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}
function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

function civilKey(c: Civil): string {
  return `${pad4(c.y)}-${pad2(c.mo)}-${pad2(c.d)}`;
}

/** `UNTIL`'s value: a bare `YYYYMMDD` date, or the `YYYYMMDDTHHMMSSZ` form ICS actually writes. */
function parseUntil(raw: string): Date | null {
  const value = raw.trim();
  const utc = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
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
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (dateOnly) {
    // A bare DATE for UNTIL is inclusive of the whole day.
    return new Date(
      Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 23, 59, 59)
    );
  }
  return null;
}

export function parseRRule(line: string): RecurrenceRule | null {
  const colon = line.indexOf(":");
  const body = colon >= 0 ? line.slice(colon + 1) : line;
  const fields = new Map<string, string>();
  for (const part of body.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    const value = part.slice(eq + 1).trim();
    if (key) fields.set(key, value);
  }

  const freq = fields.get("FREQ");
  if (!freq || !FREQS.has(freq as RecurrenceRule["freq"])) return null;

  const intervalRaw = fields.get("INTERVAL");
  const parsedInterval = intervalRaw ? Number(intervalRaw) : 1;
  const interval = Number.isFinite(parsedInterval) && parsedInterval > 0 ? parsedInterval : 1;

  const countRaw = fields.get("COUNT");
  const parsedCount = countRaw ? Number(countRaw) : null;
  const count = parsedCount !== null && Number.isFinite(parsedCount) ? parsedCount : null;

  const untilRaw = fields.get("UNTIL");
  const until = untilRaw ? parseUntil(untilRaw) : null;

  const byDay = (fields.get("BYDAY") ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const byMonthDay = (fields.get("BYMONTHDAY") ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n !== 0);
  const bySetPos = (fields.get("BYSETPOS") ?? "")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n !== 0);

  return { freq: freq as RecurrenceRule["freq"], interval, count, until, byDay, byMonthDay, bySetPos };
}

/** The occurrence id shape. Non-recurring events never pass through here. */
export function occurrenceUid(uid: string, start: Date): string {
  return `${uid}_${start.toISOString()}`;
}

/**
 * The id of `event`'s repeat at `instant`. Outlook's zone names, and quoted ones, used to be read
 * as UTC, so a repeat at 9:00 "Eastern Standard Time" is stored under 09:00Z. Those ids stay, or the next sync would
 * log every such meeting a second time instead of correcting the time on the row it has.
 */
function occurrenceUidOf(event: ParsedCalendarEvent, instant: Date): string {
  const asUtc = event.onceReadAsUtc ? fromWallClockInput(toWallClockInput(instant, event.timezone), "UTC") : null;
  return occurrenceUid(event.uid, asUtc ?? instant);
}

/**
 * Whether `uid` carries the `_<instant>` suffix `occurrenceUid` produces — i.e. whether it
 * names an occurrence that was DERIVED by expansion, as opposed to a plain event's own uid or
 * a recurring series' master occurrence (which keeps its bare uid; see `expandEvent`'s own
 * comment on that ruling).
 *
 * NOT what a caller wants for "has this series already gotten its one post-meeting follow-up" —
 * that used to be `!isOccurrenceUid(uid)` (keep only the bare-uid master), which silently
 * suppressed every follow-up for a series whose DTSTART falls outside the sync window, since
 * such a series never emits a bare-uid occurrence at all. `seriesUidOf`, below, is what that
 * needs instead. This predicate is now just the plain id-shape check its own name says it is —
 * "was this specific uid synthesized by expansion" — kept for that (see the smoke suite) and
 * available to any future caller who genuinely needs exactly that, not series membership.
 */
const OCCURRENCE_SUFFIX = /_\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function isOccurrenceUid(uid: string): boolean {
  return OCCURRENCE_SUFFIX.test(uid);
}

/**
 * The series a uid belongs to — the same value for every occurrence `expandEvent` produced from
 * one master (bare or `_<instant>`-suffixed alike), and a non-recurring event's own uid
 * unchanged (it is its own series of one).
 *
 * Exists so a consumer can group occurrences back into series without reimplementing the id
 * grammar `occurrenceUid`/`isOccurrenceUid` already own — see `postMeetingReminder` in
 * `calendar-sync.ts`, which needs "the most recent past occurrence of each series" and would
 * otherwise have to parse the `_<instant>` suffix itself.
 */
export function seriesUidOf(uid: string): string {
  return uid.replace(OCCURRENCE_SUFFIX, "");
}

/**
 * The uid of each series' most recent PAST occurrence (ties: whichever is seen last) — the one
 * occurrence allowed to ask for a post-meeting follow-up.
 *
 * `isOccurrenceUid` alone (skip every synthesized occurrence, keep only the series' bare-uid
 * master) is not sufficient: an expansion window has a back edge, so a series whose DTSTART is
 * older than it never EMITS its master occurrence at all — every occurrence a caller sees for
 * that series carries a suffixed uid, and that check suppressed every one of them. That
 * satisfies "at most one per series" only in the degenerate, zero-follow-ups sense.
 *
 * A non-recurring event is its own series of one (`seriesUidOf` returns its uid unchanged), so
 * it is always the most recent of its series.
 */
export function latestPastOccurrences(events: Array<{ uid: string; start: Date | null }>, now: Date): Set<string> {
  const latest = new Map<string, { uid: string; at: number }>();
  for (const { uid, start } of events) {
    if (!start || start.getTime() > now.getTime()) continue;
    const series = seriesUidOf(uid);
    const current = latest.get(series);
    if (!current || start.getTime() >= current.at) latest.set(series, { uid, at: start.getTime() });
  }
  return new Set([...latest.values()].map((o) => o.uid));
}

/**
 * Whether `rule` is inside the subset this module actually knows how to expand.
 *
 * BYSETPOS only means something paired with BYDAY on a MONTHLY rule ("the last Friday"), and
 * a numbered BYDAY ("2TU", "-1FR") says the same thing another way, so it too is MONTHLY only.
 * BYMONTHDAY only means something on a MONTHLY rule, and never alongside BYDAY (two
 * conflicting ways of picking the day).
 *
 * Also rejects a BYMONTHDAY outside 1..31 (negative/"from the end of the month" values —
 * `-1` for "last day" — are real RFC 5545 but out of subset here) and a BYDAY code this
 * module doesn't know. Both matter beyond correctness: `monthlyByMonthDaySeries` and
 * `monthlyByDaySeries` walk forward a month at a time looking for a match, and a rule that
 * can never match would otherwise spin those generators forever with nothing to stop them —
 * this is the gate that keeps such a rule from ever reaching them.
 */
function isSupportedRule(rule: RecurrenceRule): boolean {
  const hasByDay = rule.byDay.length > 0;
  const hasByMonthDay = rule.byMonthDay.length > 0;
  const hasBySetPos = rule.bySetPos.length > 0;

  if (!Number.isFinite(rule.interval) || rule.interval < 1 || rule.interval > MAX_INTERVAL) return false;
  if (hasByDay && rule.byDay.some((d) => !(d in WEEKDAY_INDEX) && !(rule.freq === "MONTHLY" && parseByDay(d)))) return false;
  if (hasByMonthDay && rule.byMonthDay.some((d) => d < 1 || d > 31)) return false;

  if (hasByMonthDay && hasByDay) return false;
  if (hasByMonthDay && rule.freq !== "MONTHLY") return false;
  if (hasBySetPos && !(rule.freq === "MONTHLY" && hasByDay && !hasByMonthDay)) return false;
  if (hasByDay && rule.freq !== "WEEKLY" && rule.freq !== "MONTHLY") return false;
  return true;
}

/** A MONTHLY rule's BYDAY entry: "TU" is every Tuesday (nth 0), "2TU" the second, "-1FR" the last Friday. */
function parseByDay(code: string): { weekday: number; nth: number } | null {
  const m = /^([+-]?[1-5])?([A-Z]{2})$/.exec(code);
  const weekday = m ? WEEKDAY_INDEX[m[2]] : undefined;
  return m && weekday !== undefined ? { weekday, nth: Number(m[1] ?? 0) } : null;
}

function civilToUtcMs(c: Civil): number {
  return Date.UTC(c.y, c.mo - 1, c.d);
}
function utcMsToCivil(ms: number): Civil {
  const dt = new Date(ms);
  return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}
function daysInMonth(y: number, mo: number): number {
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

const DAY_MS = 86_400_000;

/**
 * Defense in depth for `monthlyByMonthDaySeries` / `monthlyByDaySeries`: `isSupportedRule`
 * should already keep a rule that can never match a day out of those generators, but a
 * generator that CAN spin forever on a bad rule is worse than one that gives up — 3 years of
 * consecutive empty months is well past any real "day N of the month" or "Nth weekday"
 * pattern ever going quiet that long.
 */
const MAX_EMPTY_MONTHLY_PERIODS = 36;

/**
 * `{ y, mo }` stepped forward by `interval` months, carrying the year on 12-month overflow.
 * Arithmetic, not a loop: a `while (nextMo > 12)` walked `interval / 12` times per step, which
 * for a hostile `INTERVAL` was the whole CPU budget of the sync worker.
 */
function stepMonths(y: number, mo: number, interval: number): { y: number; mo: number } {
  const zeroBased = mo - 1 + interval;
  return { y: y + Math.floor(zeroBased / 12), mo: (zeroBased % 12) + 1 };
}

/**
 * The first anchor at or after `notBeforeMs` on a fixed-period series, in one division.
 *
 * A standup whose DTSTART is years back used to be walked one candidate at a time from that
 * date to the window — tens of thousands of wall-clock resolutions (each an `Intl` call) per
 * sync, for occurrences the window was going to drop anyway. The master's own occurrence is
 * never skipped: the window's consumer keys dedupe on it, so it is yielded first when it
 * falls before the jump.
 */
function jumpTo(anchorMs: number, periodMs: number, notBeforeMs: number | undefined): number {
  if (notBeforeMs === undefined || notBeforeMs <= anchorMs) return anchorMs;
  const steps = Math.floor((notBeforeMs - anchorMs) / periodMs);
  return anchorMs + Math.max(0, steps) * periodMs;
}

function* dailySeries(rule: RecurrenceRule, start: Civil, notBeforeMs?: number): Generator<Civil> {
  const first = civilToUtcMs(start);
  let anchor = jumpTo(first, rule.interval * DAY_MS, notBeforeMs);
  if (anchor !== first) yield utcMsToCivil(first);
  while (true) {
    yield utcMsToCivil(anchor);
    anchor += rule.interval * DAY_MS;
  }
}

function* weeklySimpleSeries(rule: RecurrenceRule, start: Civil, notBeforeMs?: number): Generator<Civil> {
  const first = civilToUtcMs(start);
  let anchor = jumpTo(first, rule.interval * 7 * DAY_MS, notBeforeMs);
  if (anchor !== first) yield utcMsToCivil(first);
  while (true) {
    yield utcMsToCivil(anchor);
    anchor += rule.interval * 7 * DAY_MS;
  }
}

/** WEEKLY with an explicit BYDAY list: every listed weekday, in each `interval`-week bucket. */
function* weeklyByDaySeries(rule: RecurrenceRule, start: Civil): Generator<Civil> {
  const indices = [...new Set(rule.byDay.map((d) => WEEKDAY_INDEX[d]))]
    .filter((n): n is number => n !== undefined)
    .sort((a, b) => a - b);
  if (indices.length === 0) return;

  const startMs = civilToUtcMs(start);
  const startWeekday = new Date(startMs).getUTCDay();
  const weekStartMs = startMs - startWeekday * DAY_MS;

  let w = 0;
  while (true) {
    const bucketStart = weekStartMs + w * rule.interval * 7 * DAY_MS;
    for (const idx of indices) {
      const candidateMs = bucketStart + idx * DAY_MS;
      if (candidateMs < startMs) continue; // never emit before the master's own occurrence
      yield utcMsToCivil(candidateMs);
    }
    w++;
  }
}

/** MONTHLY with BYMONTHDAY: those day(s) of the month, every `interval` months. */
function* monthlyByMonthDaySeries(rule: RecurrenceRule, start: Civil): Generator<Civil> {
  const days = [...new Set(rule.byMonthDay)].sort((a, b) => a - b);
  const startMs = civilToUtcMs(start);
  let y = start.y;
  let mo = start.mo;
  let first = true;
  let emptyPeriods = 0;
  while (true) {
    let yielded = false;
    for (const day of days) {
      if (day < 1 || day > daysInMonth(y, mo)) continue;
      const candidateMs = Date.UTC(y, mo - 1, day);
      if (first && candidateMs < startMs) continue;
      yielded = true;
      yield { y, mo, d: day };
    }
    first = false;
    emptyPeriods = yielded ? 0 : emptyPeriods + 1;
    if (emptyPeriods > MAX_EMPTY_MONTHLY_PERIODS) return;
    ({ y, mo } = stepMonths(y, mo, rule.interval));
  }
}

/**
 * MONTHLY with BYDAY: every day of the month the entries name, then BYSETPOS (if any) picks
 * the Nth (or -1 = last) of those. "2TU" and "TU" with BYSETPOS=2 are the same day.
 */
function* monthlyByDaySeries(rule: RecurrenceRule, start: Civil): Generator<Civil> {
  const wanted = rule.byDay.map(parseByDay).filter((w) => w !== null);
  const startMs = civilToUtcMs(start);
  let y = start.y;
  let mo = start.mo;
  let first = true;
  let emptyPeriods = 0;
  while (true) {
    const matches: number[] = [];
    const total = daysInMonth(y, mo);
    for (let d = 1; d <= total; d++) {
      const weekday = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
      const nth = Math.ceil(d / 7);
      const nthFromEnd = -Math.ceil((total - d + 1) / 7);
      if (wanted.some((w) => w.weekday === weekday && (w.nth === 0 || w.nth === nth || w.nth === nthFromEnd))) matches.push(d);
    }
    const selected = new Set<number>(rule.bySetPos.length === 0 ? matches : []);
    for (const pos of rule.bySetPos) {
      const day = pos > 0 ? matches[pos - 1] : matches[matches.length + pos];
      if (day !== undefined) selected.add(day);
    }
    let yielded = false;
    for (const day of [...selected].sort((a, b) => a - b)) {
      const candidateMs = Date.UTC(y, mo - 1, day);
      if (first && candidateMs < startMs) continue;
      yielded = true;
      yield { y, mo, d: day };
    }
    first = false;
    emptyPeriods = yielded ? 0 : emptyPeriods + 1;
    // BYSETPOS values that a real month can never satisfy (e.g. BYSETPOS=6 — no month has a
    // 6th Friday) are a valid rule SHAPE, so isSupportedRule can't reject them by range the
    // way it does BYMONTHDAY. This bail-out is the actual guard for that case.
    if (emptyPeriods > MAX_EMPTY_MONTHLY_PERIODS) return;
    ({ y, mo } = stepMonths(y, mo, rule.interval));
  }
}

/** MONTHLY with no BY* rule: the same day-of-month as the master, skipping months too short. */
function* monthlySimpleSeries(rule: RecurrenceRule, start: Civil): Generator<Civil> {
  let y = start.y;
  let mo = start.mo;
  while (true) {
    if (start.d <= daysInMonth(y, mo)) yield { y, mo, d: start.d };
    ({ y, mo } = stepMonths(y, mo, rule.interval));
  }
}

/** YEARLY: the same month/day as the master, skipping years without it (Feb 29). */
function* yearlySimpleSeries(rule: RecurrenceRule, start: Civil): Generator<Civil> {
  let y = start.y;
  while (true) {
    if (start.d <= daysInMonth(y, start.mo)) yield { y, mo: start.mo, d: start.d };
    y += rule.interval;
  }
}

function civilDateSeries(rule: RecurrenceRule, start: Civil, notBeforeMs?: number): Generator<Civil> {
  switch (rule.freq) {
    case "DAILY":
      return dailySeries(rule, start, notBeforeMs);
    case "WEEKLY":
      return rule.byDay.length > 0 ? weeklyByDaySeries(rule, start) : weeklySimpleSeries(rule, start, notBeforeMs);
    case "MONTHLY":
      if (rule.byMonthDay.length > 0) return monthlyByMonthDaySeries(rule, start);
      if (rule.byDay.length > 0) return monthlyByDaySeries(rule, start);
      return monthlySimpleSeries(rule, start);
    case "YEARLY":
      return yearlySimpleSeries(rule, start);
  }
}

export function expandEvent(
  event: ParsedCalendarEvent,
  rule: RecurrenceRule | null,
  window: { from: Date; to: Date },
  opts: { exDates?: Date[]; cap?: number; overrides?: ParsedCalendarEvent[] } = {}
): ParsedCalendarEvent[] {
  // No rule, or no start: the event stands alone, uid untouched.
  if (!rule || !event.start) return [event];
  if (!isSupportedRule(rule)) return [event];

  const timezone = event.timezone ?? null;
  const wallStart = toWallClockInput(event.start, timezone);
  const startMatch = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(wallStart);
  if (!startMatch) return [event];
  const start: Civil = { y: Number(startMatch[1]), mo: Number(startMatch[2]), d: Number(startMatch[3]) };
  const hh = Number(startMatch[4]);
  const mm = Number(startMatch[5]);

  const durationMs = event.end ? event.end.getTime() - event.start.getTime() : null;
  const cap = Math.max(0, Math.min(opts.cap ?? MAX_OCCURRENCES, MAX_OCCURRENCES));
  // A series whose DTSTART sits inside the window was, before expansion existed, already
  // ingested once as `cal:<uid>` — that's what a non-recurring event still writes today, and
  // recurring ones did too until RRULE was expanded. Ruling: the occurrence whose start
  // equals the master's own DTSTART keeps that bare id; only LATER occurrences (which never
  // had a stored row before expansion) get the `_<instant>` suffix. That preserves dedupe
  // against everything already ingested. A downstream consumer that needs to group these back
  // into series — e.g. a post-meeting reminder, which wants at most one per series rather than
  // one per occurrence — uses `seriesUidOf`, not the bare/suffixed distinction alone: a series
  // whose DTSTART falls outside the window never emits a bare-uid occurrence at all, so
  // `seriesUidOf` is what lets that consumer still recognize every occurrence it DOES see as
  // belonging to one series.
  const masterMs = event.start.getTime();

  // EXDATE matches by exact instant, per RFC 5545. Task 3 builds these by parsing a real
  // EXDATE property through the same TZID-aware wall-clock resolution DTSTART gets, so by
  // the time a Date reaches here it is already the correct instant in the event's own zone —
  // no zone math needed at this end.
  const exDateTimes = new Set((opts.exDates ?? []).map((d) => d.getTime()));

  // Overrides: a VEVENT sharing this series' uid, carrying its own RECURRENCE-ID (the ORIGINAL
  // scheduled instant it replaces, not its own possibly-moved start) and no RRULE of its own.
  // Keyed by that original instant so the loop below can substitute one in place, by identity,
  // as it reaches the candidate it replaces — never emitted as an independent event, and never
  // duplicating the occurrence it overrides.
  const overrideByInstant = new Map<number, ParsedCalendarEvent>();
  for (const override of opts.overrides ?? []) {
    if (override.recurrenceId) overrideByInstant.set(override.recurrenceId.getTime(), override);
  }

  const results: ParsedCalendarEvent[] = [];
  // RFC 5545's COUNT tallies every candidate from DTSTART onward, regardless of the window —
  // it must NOT share a counter with the emit cap below. Coupling them used to mean a daily
  // standup that started well before `window.from` burned its cap on candidates the window
  // would drop anyway, leaving nothing (or nothing FUTURE) by the time the series reached
  // `window.from` at all.
  let count = 0;
  // A candidate earlier than `window.from` is skipped (`continue`, not counted against the
  // cap), so nothing bounds how many such candidates a runaway-old DTSTART produces on its
  // own — `dailySeries`/`weeklySimpleSeries`/`weeklyByDaySeries` are unconditional `while
  // (true)` generators with no bail-out of their own. This is that bound: independent of the
  // emit cap, so a 1970 DTSTART can't spin `fromWallClockInput` tens of thousands of times
  // before either the cap or `window.to` ever gets a chance to stop it.
  const MAX_CANDIDATE_ITERATIONS = 50_000;
  let iterations = 0;
  // A candidate past the window's own year can only be followed by later ones, so there is
  // nothing left to find; checked on the civil date, before any wall-clock resolution.
  const lastUsefulYear = window.to.getUTCFullYear() + 1;
  // Two days of slack on either side of the window, so no zone offset can push a candidate
  // the cheap civil-date checks dropped back inside it (or vice versa).
  const notBeforeMs = window.from.getTime() - 2 * DAY_MS;
  // The fixed-period jump skips candidates without counting them, so it is only safe for a
  // rule with no COUNT: a COUNT tallies every candidate from DTSTART, and a series jumped
  // past its own quota would emit occurrences that no longer exist.
  const jumpMs = rule.count === null ? notBeforeMs : undefined;
  const isMasterDate = (c: Civil) => c.y === start.y && c.mo === start.mo && c.d === start.d;
  for (const civil of civilDateSeries(rule, start, jumpMs)) {
    if (results.length >= cap) break;
    if (++iterations > MAX_CANDIDATE_ITERATIONS) break;
    if (!Number.isFinite(civil.y) || civil.y > lastUsefulYear) break;
    // Cheap pre-check on the civil date: a candidate well before the window never needs its
    // wall clock resolved. COUNT still has to see it (RFC 5545 counts from DTSTART), so it
    // is tallied here exactly as the full path below would tally it.
    if (civilToUtcMs(civil) < notBeforeMs && !isMasterDate(civil)) {
      count++;
      if (rule.count !== null && count > rule.count) break;
      continue;
    }

    const wall = `${civilKey(civil)}T${pad2(hh)}:${pad2(mm)}`;
    const instant = fromWallClockInput(wall, timezone);
    if (!instant) continue;

    if (rule.until && instant.getTime() > rule.until.getTime()) break;
    if (instant.getTime() >= window.to.getTime()) break; // dates only increase from here on

    count++;
    if (rule.count !== null && count > rule.count) break;

    if (instant.getTime() < window.from.getTime()) continue;
    if (exDateTimes.has(instant.getTime())) continue;

    // The id is always keyed to the ORIGINAL scheduled instant — the slot in the series this
    // occurrence occupies — regardless of whether an override moved its actual time. That is
    // what "keeping the id of the occurrence it replaces" means: a rescheduled instance must
    // dedupe against, and only against, the row already ingested for the slot it replaced.
    const uid = instant.getTime() === masterMs ? event.uid : occurrenceUidOf(event, instant);
    const override = overrideByInstant.get(instant.getTime());

    if (override) {
      // Substitute the override's own time/summary/attendees wholesale, but keep the id the
      // occurrence it replaces would have had. `rrule`/`exDates`/`recurrenceId` are cleared: the
      // emitted row is a plain occurrence now, not a rule-bearer.
      results.push({ ...override, uid, rrule: null, exDates: null, recurrenceId: null });
      continue;
    }

    results.push({
      ...event,
      start: instant,
      end: durationMs !== null ? new Date(instant.getTime() + durationMs) : event.end,
      uid,
    });
  }

  return results;
}

/**
 * Expand every event a parsed ICS document/feed produced, honouring RECURRENCE-ID overrides.
 *
 * `parseIcsEvents` returns one `ParsedCalendarEvent` per VEVENT block, and a recurring series
 * with a rescheduled instance is TWO such blocks sharing one `uid`: a master (RRULE, no
 * RECURRENCE-ID) and an override (RECURRENCE-ID, no RRULE — the moved time, and usually a
 * changed summary/attendees). Calling `expandEvent` on each block independently is wrong: the
 * override would surface as its own extra event at the moved time, while the master's expansion
 * still emits an untouched occurrence at the slot the override replaces — two rows for one
 * meeting, one of them stale, and (worse) both wanting the SAME id when the override happens to
 * fall on the series' own DTSTART.
 *
 * So events are grouped by uid first. The one event per uid that carries no `recurrenceId` is
 * that series' master (a plain, non-recurring event is simply a series of one — `expandEvent`
 * already returns that unchanged); every other event sharing the uid is handed to `expandEvent`
 * as an override, which substitutes it in place of the occurrence it replaces rather than
 * emitting it a second time. An override whose uid matches no master in this batch — the master
 * fell outside whatever page or CalDAV resource produced this batch — has nothing to attach to;
 * it is still a real meeting that happened, so it is emitted standalone rather than dropped, but
 * NOT under its own literal (bare) uid: that is the same id the series' DTSTART occurrence would
 * carry, and a feed whose window catches an in-range override while its master's DTSTART sits
 * outside it would otherwise silently overwrite that already-ingested DTSTART row (or, with two
 * orphan overrides of one series in the same batch, have the second overwrite the first) rather
 * than merely lose the override's series context. So an orphan override is keyed on
 * `occurrenceUid(uid, recurrenceId)` instead — `recurrenceId` is the stable anchor a reschedule
 * never moves, and the rare case where that happens to equal the master's own DTSTART produces a
 * visible, fixable duplicate rather than a silent overwrite.
 */
export function expandIcsEvents(
  parsedEvents: ParsedCalendarEvent[],
  window: { from: Date; to: Date },
  opts: { cap?: number } = {}
): ParsedCalendarEvent[] {
  const masters = new Map<string, ParsedCalendarEvent>();
  const overridesByUid = new Map<string, ParsedCalendarEvent[]>();
  // Two non-override blocks sharing a uid is a malformed feed (real ICS never does this) — the
  // first is kept as the series' master and any later one stands alone rather than being
  // silently dropped.
  const standalone: ParsedCalendarEvent[] = [];

  for (const event of parsedEvents) {
    if (event.recurrenceId) {
      const list = overridesByUid.get(event.uid);
      if (list) list.push(event);
      else overridesByUid.set(event.uid, [event]);
      continue;
    }
    if (!masters.has(event.uid)) masters.set(event.uid, event);
    else standalone.push(event);
  }

  const out: ParsedCalendarEvent[] = [...standalone];
  for (const [uid, master] of masters) {
    const overrides = overridesByUid.get(uid) ?? [];
    overridesByUid.delete(uid);
    const rule = master.rrule ? parseRRule(`RRULE:${master.rrule}`) : null;
    out.push(
      ...expandEvent(master, rule, window, {
        exDates: master.exDates ?? undefined,
        overrides,
        cap: opts.cap,
      })
    );
  }
  // Real overrides whose uid matched no master in this batch — see the function's own comment
  // for why each is re-keyed on its `recurrenceId` (`occurrenceUidOf`) rather than kept bare.
  for (const leftover of overridesByUid.values()) {
    for (const override of leftover) {
      out.push({
        ...override,
        uid: override.recurrenceId ? occurrenceUidOf(override, override.recurrenceId) : override.uid,
      });
    }
  }

  return out;
}

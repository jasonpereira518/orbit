/**
 * Calendar-day helpers.
 *
 * These live here rather than in `@/lib/suggested-reminder-utils` (which still
 * re-exports them) because that module imports `node:crypto` and so cannot be
 * pulled into a client component. Date formatting is needed on both sides.
 */

import { atLocalNoon } from "@/lib/interaction-date";

/** Formats a Date as YYYY-MM-DD in the *local* calendar, never UTC. */
export function isoDay(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Parses YYYY-MM-DD at local noon. Never `new Date(iso)`, which parses as UTC and can
 * land on the previous calendar day for western timezones.
 *
 * Noon rather than midnight so that a DST transition — which moves the clock by an
 * hour, not twelve — cannot push the value onto an adjacent day either.
 */
export function isoDayToLocalNoon(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

/**
 * Whether a date-like value is a bare calendar day (`YYYY-MM-DD`) rather than a
 * full timestamp. Date inputs (`<input type="date">`) always submit this shape,
 * and it is the shape that must go through `isoDayToLocalNoon`.
 */
export function isCalendarDayString(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

/**
 * Parses whatever a form or API hands us into a Date, without the UTC-midnight trap.
 *
 * A bare `YYYY-MM-DD` is interpreted in the user's own calendar; anything else
 * (an ISO timestamp, an RFC string) is left to the platform parser, which is
 * unambiguous once a time and offset are present.
 */
export function parseDueDateInput(value: string): Date {
  const trimmed = value.trim();
  return isCalendarDayString(trimmed)
    ? isoDayToLocalNoon(trimmed)
    : new Date(trimmed);
}

/** Start of the local calendar day containing `d`. */
export function startOfLocalDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

/**
 * `d` moved by `n` local calendar days and pinned to local noon. Uses `setDate`, not
 * millisecond arithmetic, so a DST transition inside the span cannot shift the day.
 */
export function addLocalDaysAtNoon(d: Date, n: number) {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return atLocalNoon(out);
}

/** `d` moved by `days` UTC calendar days; time of day is kept. For floating all-day feeds. */
export function addUtcDays(d: Date, days: number) {
  const out = new Date(d);
  out.setUTCDate(out.getUTCDate() + days);
  return out;
}

/**
 * Elapsed 24-hour periods from `from` to `to`, FLOORED (negative when `to` is earlier).
 * Pure millisecond arithmetic: not calendar-aware, so a DST day counts as 23 or 25 hours.
 * Use `calendarDaysBetween` for calendar days; this one is for "how many full days old".
 */
export function daysBetweenFloor(from: Date, to: Date): number {
  return Math.floor((to.getTime() - from.getTime()) / 86_400_000);
}

/**
 * Whole calendar days from `from` to `to`, ignoring clock time.
 *
 * Compares day boundaries rather than subtracting milliseconds and flooring, so a
 * reminder due at 09:00 today reads as 0 days from 17:00 today — not -1 — and
 * "due today" never has to be recovered from a rounding artifact.
 */
export function calendarDaysBetween(from: Date, to: Date) {
  const a = startOfLocalDay(from).getTime();
  const b = startOfLocalDay(to).getTime();
  return Math.round((b - a) / 86_400_000);
}

/**
 * The one place a due date becomes words.
 *
 * Four surfaces formatted due dates and all four disagreed. The reminder card and the
 * dashboard row each compared timestamps and then floored the age up with
 * `Math.max(1, ...)`, so anything due earlier today read "Overdue 1 day" — a reminder set
 * for this morning, and eight follow-ups generated three seconds ago, all claimed to be a
 * day late. The dashboard had a "Due today" branch that was unreachable because the
 * overdue check ran first. The notification panel dropped the word "Overdue" entirely and
 * rendered a bare "8 months ago", which reads as a past event rather than a missed
 * deadline.
 *
 * `tone` is returned rather than a class name so each surface keeps its own styling.
 */
export type DueTone = "overdue" | "today" | "upcoming";

export function formatDueLabel(
  due: Date | string | null | undefined,
  now: Date = new Date()
): { text: string; tone: DueTone; days: number } | null {
  if (!due) return null;
  const d = due instanceof Date ? due : new Date(due);
  if (Number.isNaN(d.getTime())) return null;

  const days = calendarDaysBetween(now, d);

  if (days < 0) {
    const n = Math.abs(days);
    return {
      text: n === 1 ? "Overdue 1 day" : `Overdue ${n} days`,
      tone: "overdue",
      days,
    };
  }
  if (days === 0) return { text: "Due today", tone: "today", days };
  if (days === 1) return { text: "Due tomorrow", tone: "upcoming", days };
  if (days < 7) return { text: `Due in ${days} days`, tone: "upcoming", days };
  if (days < 14) return { text: "Due next week", tone: "upcoming", days };

  // Beyond a fortnight the exact day stops being the useful unit; months read better.
  const months = Math.round(days / 30);
  if (days < 60) return { text: `Due in ${Math.round(days / 7)} weeks`, tone: "upcoming", days };
  return { text: `Due in ${months} months`, tone: "upcoming", days };
}

/**
 * The absolute date to show alongside a relative label.
 *
 * Two reminders on the same calendar day rendered "Due in about 4 hours" and "Due in
 * about 24 hours", which made a list of them unreadable. Pairing the relative phrase with
 * a real date fixes that without losing the at-a-glance urgency.
 */
export function formatAbsoluteDay(
  due: Date | string | null | undefined,
  options: { locale?: string; timeZone?: string } = {}
): string | null {
  if (!due) return null;
  const d = due instanceof Date ? due : new Date(due);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(options.locale, {
    month: "short",
    day: "numeric",
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  });
}

/**
 * The same day, formatted identically on a server and in any browser.
 *
 * `toLocaleDateString` with no arguments reads the RUNTIME's locale and timezone, and those
 * differ between the two: "Sep 15" against "15 Sep", and — the worse half — a timestamp late
 * on the 15th in UTC is the 16th in UTC+2, so the two renders disagree about the DAY. Any
 * component that server-renders this text and then hydrates gets a mismatch, which is
 * exactly the bug `RelativeTime` was built to fix and then reintroduced through this helper.
 *
 * Pinned to en-US/UTC so both sides agree by construction. It is a placeholder, not the
 * answer: the correct day depends on where the reader is, which only the browser knows, so
 * every caller swaps to `formatAbsoluteDay` after mount.
 */
export function formatAbsoluteDayUtc(due: Date | string | null | undefined): string | null {
  return formatAbsoluteDay(due, { locale: "en-US", timeZone: "UTC" });
}

// ---------------------------------------------------------------------------------------
// House date formats (docs/brand.md): the one place a date becomes "Mon, Nov 2".
//
// Pinned to en-US so the month always leads and the words match the rest of the app, on the
// server and in any browser. `toLocaleString` rather than `Intl.DateTimeFormat#format`
// because a bad value reads "Invalid Date" instead of throwing. Newer ICU puts a narrow
// no-break space before AM/PM; it is swapped for a plain one so server and browser agree.
// ---------------------------------------------------------------------------------------

type DateInput = Date | string | number;
type HouseOptions = { now?: Date; timeZone?: string };

const DAY = { weekday: "short", month: "short", day: "numeric" } as const;
const TIME = { hour: "numeric", minute: "2-digit" } as const;

function house(value: DateInput, parts: Intl.DateTimeFormatOptions, { now = new Date(), timeZone }: HouseOptions) {
  const d = new Date(value);
  const yearOf = (x: Date) => x.toLocaleDateString("en-US", { year: "numeric", timeZone });
  const year = parts.month && yearOf(d) !== yearOf(now) ? ({ year: "numeric" } as const) : {};
  return d.toLocaleString("en-US", { ...parts, ...year, timeZone }).replace(/ /g, " ");
}

/** "Mon, Nov 2". The year is added when it is not this year: "Mon, Nov 2, 2026". */
export function formatDay(value: DateInput, options: HouseOptions = {}): string {
  return house(value, DAY, options);
}

/** "Monday, November 2", for the one heading that names today. Takes the day itself, YYYY-MM-DD. */
export function formatToday(ymd: string): string {
  return new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
}

/** "November", or "Nov" when short: the month alone, for a chart's axis. Never a year. */
export function formatMonthName(value: DateInput, { short = false, timeZone }: { short?: boolean; timeZone?: string } = {}): string {
  return new Date(value).toLocaleDateString("en-US", { month: short ? "short" : "long", timeZone });
}

/** "Mon, Nov 2, 8:50 AM", with the year by the same rule as `formatDay`. */
export function formatDayTime(value: DateInput, options: HouseOptions = {}): string {
  return house(value, { ...DAY, ...TIME }, options);
}

/** "8:50 AM". */
export function formatTime(value: DateInput, options: Pick<HouseOptions, "timeZone"> = {}): string {
  return house(value, TIME, options);
}

/** "November", with the year by the same rule as `formatDay`: "November 2025". */
export function formatMonth(value: DateInput, options: HouseOptions = {}): string {
  return house(value, { month: "long" }, options);
}

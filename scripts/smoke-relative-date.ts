/**
 * The relative-date grammar, pinned to a fixed anchor so every rule is checked against a
 * known calendar. No network, no DB.
 * Run: npx tsx scripts/smoke-relative-date.ts
 */
import { resolveRelativeDate } from "../src/lib/relative-date";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}
function iso(d: Date | null | undefined) {
  if (!d) return "null";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Tuesday 2026-09-01, 9:30 local — not noon, so the noon pin is exercised.
const ANCHOR = new Date(2026, 8, 1, 9, 30, 0, 0);

const table: Array<[phrase: string, expectedIso: string, basis: string, rule: string]> = [
  ["tomorrow", "2026-09-02", "relative", "tomorrow"],
  ["in 3 days", "2026-09-04", "relative", "in-n-units"],
  ["in two weeks", "2026-09-15", "relative", "in-n-units"],
  ["in a couple of weeks", "2026-09-15", "relative", "in-n-units"],
  ["in a few days", "2026-09-04", "relative", "in-n-units"],
  ["in 2 months", "2026-11-01", "relative", "in-n-units"],
  ["Friday", "2026-09-04", "relative", "weekday"],
  ["next Friday", "2026-09-04", "relative", "weekday"],
  ["this Tuesday", "2026-09-08", "relative", "weekday"], // strictly after the anchor Tuesday
  ["next week", "2026-09-07", "relative", "next-week"],
  ["next month", "2026-10-01", "relative", "next-month"],
  ["end of the week", "2026-09-04", "relative", "end-of-week"],
  ["EOW", "2026-09-04", "relative", "end-of-week"],
  ["end of month", "2026-09-30", "relative", "end-of-month"],
  ["eom", "2026-09-30", "relative", "end-of-month"],
  ["end of the quarter", "2026-09-30", "relative", "end-of-quarter"],
  ["end of year", "2026-12-31", "relative", "end-of-year"],
  ["Q4", "2026-10-01", "relative", "quarter"],
  ["Q3", "2027-07-01", "relative", "quarter"], // Q3 2026 already started → next year
  ["after the holidays", "2027-01-02", "relative", "after-holidays"],
  ["soon", "2026-09-15", "vague", "vague"],
  ["at some point", "2026-09-15", "vague", "vague"],
  ["when you get a chance", "2026-09-15", "vague", "vague"],
  ["next time", "2026-09-15", "vague", "vague"],
  // The ways a person writes a deadline: a preposition in front, a time of day behind.
  ["by Friday", "2026-09-04", "relative", "weekday"],
  ["before next Friday", "2026-09-04", "relative", "weekday"],
  ["Friday morning", "2026-09-04", "relative", "weekday"],
  ["next Tuesday at 3pm", "2026-09-08", "relative", "weekday"],
  ["Thursday, 10:30 am", "2026-09-03", "relative", "weekday"],
  ["3pm on Friday", "2026-09-04", "relative", "weekday"],
  ["this coming Monday", "2026-09-07", "relative", "weekday"],
  ["tomorrow morning", "2026-09-02", "relative", "tomorrow"],
  ["first thing tomorrow", "2026-09-02", "relative", "tomorrow"],
  ["today", "2026-09-01", "relative", "today"],
  ["tonight", "2026-09-01", "relative", "today"],
  ["by end of day", "2026-09-01", "relative", "today"],
  ["this week", "2026-09-04", "relative", "this-week"],
  ["later this week", "2026-09-04", "relative", "this-week"],
  ["by the end of the week", "2026-09-04", "relative", "end-of-week"],
  ["early next week", "2026-09-07", "relative", "next-week"],
  ["sometime next week", "2026-09-07", "relative", "next-week"],
  ["end of next week", "2026-09-11", "relative", "end-of-next-week"],
  ["late next week", "2026-09-11", "relative", "end-of-next-week"],
  ["this weekend", "2026-09-05", "relative", "weekend"],
  ["by the end of the month", "2026-09-30", "relative", "end-of-month"],
  ["later this month", "2026-09-30", "relative", "this-month"],
  ["end of next month", "2026-10-31", "relative", "end-of-month"],
  ["two weeks from now", "2026-09-15", "relative", "in-n-units"],
  ["a week from today", "2026-09-08", "relative", "in-n-units"],
  ["within two weeks", "2026-09-15", "relative", "in-n-units"],
  ["in about a month", "2026-10-01", "relative", "in-n-units"],
  ["in the next few days", "2026-09-04", "relative", "in-n-units"],
  ["in January", "2027-01-01", "relative", "month"],
  ["by early October", "2026-10-01", "relative", "month"],
  ["mid-October", "2026-10-15", "relative", "month"],
  ["end of January", "2027-01-31", "relative", "month"],
  ["in September", "2026-09-30", "relative", "month"], // said in September: before it is over
  ["early September", "2026-09-10", "relative", "month"],
];

for (const [phrase, expected, basis, rule] of table) {
  const r = resolveRelativeDate(phrase, ANCHOR);
  check(`"${phrase}" → ${expected}`, r !== null && iso(r.date) === expected, iso(r?.date));
  check(`  basis ${basis}`, r?.basis === basis, r?.basis);
  check(`  rule ${rule}`, r?.rule === rule, r?.rule);
  check(`  pinned to noon`, r?.date.getHours() === 12, String(r?.date.getHours()));
}

// Unknown phrasing is a null, never a guess.
check('"Sept 2" is not relative', resolveRelativeDate("Sept 2", ANCHOR) === null);
check('"the deck" is null', resolveRelativeDate("the deck", ANCHOR) === null);
check('"last week" is null (past)', resolveRelativeDate("last week", ANCHOR) === null);
// A window said while it is open ends when it ends; once over, its day is past and callers say so.
check('"early January" said on the 1st is that early January', iso(resolveRelativeDate("by early January", new Date(2027, 0, 1, 12))?.date) === "2027-01-10");
check('"mid December" said on the 28th is over', iso(resolveRelativeDate("mid December", new Date(2026, 11, 28, 12))?.date) === "2026-12-20");
check('"late December" said on the 28th is not', iso(resolveRelativeDate("late December", new Date(2026, 11, 28, 12))?.date) === "2026-12-31");
for (const phrase of ["last Friday", "this morning", "by the 15th", "by", "at 3pm", "may", "march", "Friday or Monday", "every Friday", "before the offsite", "in a fortnight"]) {
  check(`"${phrase}" is null`, resolveRelativeDate(phrase, ANCHOR) === null, iso(resolveRelativeDate(phrase, ANCHOR)?.date));
}
// End of the week said on a weekend is the coming Friday, and "next week" is still the week after.
check('"this week" said on a Saturday is that Friday next', iso(resolveRelativeDate("this week", new Date(2026, 8, 5, 12))?.date) === "2026-09-11");
check('"end of next week" said on a Sunday', iso(resolveRelativeDate("end of next week", new Date(2026, 8, 6, 12))?.date) === "2026-09-11");

// Vague window is configurable.
{
  const r = resolveRelativeDate("soon", ANCHOR, { defaultWindowDays: 7 });
  check("vague window honors defaultWindowDays", iso(r?.date) === "2026-09-08", iso(r?.date));
}

// Month arithmetic clamps instead of overflowing: Jan 31 + 1 month is Feb 28, not Mar 3.
{
  const jan31 = new Date(2026, 0, 31, 12);
  const r = resolveRelativeDate("in 1 month", jan31);
  check("in 1 month from Jan 31 → Feb 28", iso(r?.date) === "2026-02-28", iso(r?.date));
}

// Case and surrounding whitespace do not matter.
check("case-insensitive", iso(resolveRelativeDate("  Next FRIDAY ", ANCHOR)?.date) === "2026-09-04");

console.log("\nsmoke-relative-date: all checks passed");

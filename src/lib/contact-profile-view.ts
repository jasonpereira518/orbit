import { formatAbsoluteDayUtc, formatDay, formatMonthName } from "@/lib/dates";
import { metContextLabel } from "@/lib/met-context";
import { bucketForDay, daysBetweenYmd, dueDayOf, ymdInZone } from "@/lib/reminder-due-bucket";

/**
 * What a person's page says about them, worked out from their rows. Pure, and safe in the
 * browser. "Today" is always the viewer's own day (YYYY-MM-DD), so the server and the browser
 * write the same words.
 */

const text = (value: string | null | undefined) => value?.trim() || null;

/** "Partnerships Lead at OpenAI", or whichever half there is. */
export function roleLine(person: { title: string | null; company: string | null }): string | null {
  const title = text(person.title);
  const company = text(person.company);
  if (!title || !company) return title ?? company;
  const words = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  return words(title).includes(words(company)) ? title : `${title} at ${company}`;
}

/** "2024 to now", "2020 to 2024", "2020", or "" when undated. */
export function yearRange(role: { startYear: number | null; endYear: number | null; isCurrent: boolean }): string {
  const { startYear: start, endYear: end } = role;
  if (role.isCurrent) return start ? `${start} to now` : "Now";
  if (start && end && start !== end) return `${start} to ${end}`;
  return String(start ?? end ?? "");
}

/** How you met: the story first, then what kind of meeting it was and the day. */
export function howMetParts(
  met: { metContext: string | null; dateMet: Date | string | null; howMet: string | null },
  { today }: { today: string }
): { text: string; meta: string | null } | null {
  // The day is a date without a time, so it is read as one: UTC, never the server's own zone.
  const day =
    met.dateMet && !Number.isNaN(new Date(met.dateMet).getTime())
      ? formatDay(met.dateMet, { now: new Date(`${today}T12:00:00Z`), timeZone: "UTC" })
      : null;
  const [lead, ...rest] = [text(met.howMet), metContextLabel(met.metContext), day].filter((part) => part !== null);
  return lead ? { text: lead, meta: rest.join(" · ") || null } : null;
}

const month = (ymd: string, weeksAgo: number, short = false) =>
  formatMonthName(Date.parse(`${ymd}T12:00:00Z`) - weeksAgo * 7 * 86_400_000, { short, timeZone: "UTC" });

/**
 * The health line in words. `points` is one score a week ending today; a 0 is a week before
 * the first touch, so the line starts at `start`, the first week that has a score.
 */
export function healthTrend(points: number[], today: string): { change: string; from: string; to: string; start: number } {
  const last = points.length - 1;
  const start = Math.max(0, points.findIndex((p) => p > 0));
  const since = month(today, last - start);
  const moved = points[last] - points[start];
  const change =
    start > 0
      ? `First in touch in ${since}`
      : moved === 0
        ? `The same as in ${since}`
        : `${moved > 0 ? "Up" : "Down"} ${Math.abs(moved)} since ${since}`;
  return { change, from: month(today, last, true), to: month(today, 0, true), start };
}

/** A calendar day in the house wording. Noon, so no zone can move it. */
const dayWords = (ymd: string, today: string) =>
  formatDay(`${ymd}T12:00:00Z`, { now: new Date(`${today}T12:00:00Z`), timeZone: "UTC" });

/**
 * An entry's day: short for the timeline's narrow date column, with its full wording beside it.
 * Always the viewer's own day. `dueDayOf` is for reminders only: it reads midnight UTC as a
 * date without a time, and a meeting can start then (7pm in New York).
 */
export function timelineDay(at: Date | string, { today, tz }: { today: string; tz: string }): { label: string; full: string; year: string } {
  const ymd = ymdInZone(new Date(at), tz);
  return {
    label: ymd === today ? "Today" : (formatAbsoluteDayUtc(`${ymd}T12:00:00Z`) ?? ""),
    full: dayWords(ymd, today),
    year: ymd.slice(0, 4),
  };
}

type StepItem = { id: string; text: string; interactionId: string; interactionDate: Date | string; reminderId: string | null };
type StepReminder = { id: string; title: string; description: string | null; dueDate: Date | string | null; status: string };

export type ProfileNextStep = {
  kind: "reminder" | "item";
  id: string;
  title: string;
  /** A reminder's own note. */
  detail: string | null;
  /** "Overdue 12 days", "Due Tue, Dec 29", or for a step from your notes, the day of the note. */
  when: string | null;
  overdue: boolean;
  /** The timeline entry it came from. */
  interactionId: string | null;
};

/**
 * What is still open with someone: their open reminders and the steps found in your notes, as
 * one list. A step that became a reminder is listed once, as the reminder, which has the date.
 */
export function profileNextSteps({
  items,
  reminders,
  today,
  tz,
}: {
  items: StepItem[];
  reminders: StepReminder[];
  today: string;
  tz: string;
}): ProfileNextStep[] {
  const open = reminders
    .filter((r) => r.status === "pending")
    .map((r) => ({ ...r, day: dueDayOf(r.dueDate, tz) }))
    // Undated ones sort after every date there is.
    .sort((a, b) => ((a.day ?? "~") < (b.day ?? "~") ? -1 : a.day === b.day ? 0 : 1));
  const listed = new Set(open.map((r) => r.id));
  const noteOf = new Map(items.flatMap((i) => (i.reminderId ? [[i.reminderId, i.interactionId] as const] : [])));

  return [
    ...open.map((r): ProfileNextStep => {
      const bucket = bucketForDay(r.day, today);
      const late = r.day ? daysBetweenYmd(r.day, today) : 0;
      return {
        kind: "reminder",
        id: r.id,
        title: r.title,
        detail: text(r.description),
        when: !r.day
          ? null
          : bucket === "overdue"
            ? `Overdue ${late} ${late === 1 ? "day" : "days"}`
            : `Due ${bucket === "today" || bucket === "tomorrow" ? bucket : dayWords(r.day, today)}`,
        overdue: bucket === "overdue",
        interactionId: noteOf.get(r.id) ?? null,
      };
    }),
    ...items
      .filter((i) => !i.reminderId || !listed.has(i.reminderId))
      .map((i): ProfileNextStep => ({
        kind: "item",
        id: i.id,
        title: i.text,
        detail: null,
        when: `From ${dayWords(ymdInZone(new Date(i.interactionDate), tz), today)}`,
        overdue: false,
        interactionId: i.interactionId,
      })),
  ];
}

/** Reminders that are done or dismissed, each with the day the open list gave it. */
export function finishedReminders(
  reminders: StepReminder[],
  { today, tz }: { today: string; tz: string }
): Array<{ id: string; title: string; when: string | null }> {
  return reminders
    .filter((r) => r.status !== "pending")
    .map((r) => {
      const day = dueDayOf(r.dueDate, tz);
      return { id: r.id, title: r.title, when: day && `Was due ${dayWords(day, today)}` };
    });
}

/**
 * The dashboard's one ranked "Today" list, merged from four sources. This file only ranks
 * them; the page loads and shapes them. Pure, so `scripts/smoke-dashboard-today.ts` can pin
 * the order without a database.
 *
 * Order: meetings by start time, then follow-ups and reminders that are due (most overdue
 * first), then at most two suggestions to fill what's left. A person shows once: the first,
 * higher-ranked row for a contact wins. Days are the user's local days (`dueDayOf`), never
 * UTC or the browser's: a reminder due at 11pm local is today, not tomorrow.
 */
import { addDaysYmd, dueDayOf, ymdInZone } from "@/lib/reminder-due-bucket";

export type TodayCandidate = {
  kind: "meeting" | "follow-up" | "reminder" | "suggestion";
  key: string;
  contactId: string | null;
  /** A meeting's start, or a follow-up's or reminder's due date. Suggestions have none. */
  at: Date | null;
};

export const TODAY_LIMIT = 5;
const MAX_SUGGESTIONS = 2;

export function rankToday<T extends TodayCandidate>(
  candidates: readonly T[],
  now: Date,
  tz: string
): { items: T[]; moreThisWeek: number } {
  const today = ymdInZone(now, tz);
  const weekEnd = addDaysYmd(today, 7);

  const meetings = candidates
    .filter((c) => c.kind === "meeting" && c.at)
    .sort((a, b) => a.at!.getTime() - b.at!.getTime());
  const dated = candidates
    .filter((c) => c.kind === "follow-up" || c.kind === "reminder")
    .map((c) => ({ c, day: dueDayOf(c.at, tz) }))
    .filter((d): d is { c: T; day: string } => d.day !== null);
  // Stable sort: same-day items keep the order their source ranked them in.
  const due = dated.filter((d) => d.day <= today).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const later = dated.filter((d) => d.day > today && d.day <= weekEnd);
  const suggestions = candidates.filter((c) => c.kind === "suggestion");

  const seen = new Set<string>();
  const items: T[] = [];
  const take = (c: T) => {
    if (items.length >= TODAY_LIMIT || (c.contactId && seen.has(c.contactId))) return false;
    if (c.contactId) seen.add(c.contactId);
    items.push(c);
    return true;
  };
  for (const m of meetings) take(m);
  for (const d of due) take(d.c);
  let picked = 0;
  for (const s of suggestions) if (picked < MAX_SUGGESTIONS && take(s)) picked++;

  // What's left of this week, one per person, never someone already in the list.
  const shown = new Set(items.map((c) => c.key));
  let moreThisWeek = 0;
  for (const c of [...meetings, ...due.map((d) => d.c), ...later.map((d) => d.c)]) {
    if (shown.has(c.key) || (c.contactId && seen.has(c.contactId))) continue;
    if (c.contactId) seen.add(c.contactId);
    moreThisWeek++;
  }
  return { items, moreThisWeek };
}

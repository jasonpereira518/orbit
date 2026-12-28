/**
 * The rules of the morning message: when it may go, which due items it may mention, and what
 * the push says. No database: the caller loads the items and sends the result.
 *
 * Days are YYYY-MM-DD strings on the person's own calendar and are compared as days, never as
 * instants. An item carries no name or title, so the text cannot put one on a lock screen.
 */
import { IMPORTANT_TIER } from "@/lib/due-counts";
import type { PushPayload } from "@/lib/push";
import { localClock } from "@/lib/radar/digest";
import { daysBetweenYmd } from "@/lib/reminder-due-bucket";

export const MORNING_WINDOW = { fromHour: 8, toHour: 11 } as const;
export const MORNING_LIMIT = 3;
export const MAX_DAYS_LATE = 14;
export const MENTION_AGAIN_AFTER_DAYS = 3;
export const MAX_MENTIONS = 2;
export const MORNING_URL = "/dashboard?from=morning";

export type MorningItem = {
  itemId: string;
  contactId: string | null;
  tier: number;
  at: Date;
  dueDay: string; // YYYY-MM-DD, the person's own calendar
  promisedDay: string | null; // set only for something they said they would do
};
export type Mention = { itemId: string; dueDay: string; times: number; lastDay: string };

export function inMorningWindow(now: Date, tz: string): boolean {
  const { hour } = localClock(now, tz);
  return hour >= MORNING_WINDOW.fromHour && hour < MORNING_WINDOW.toHour;
}

/** Whether what has already been said about this due day keeps the item out today. */
function mentionedEnough(item: MorningItem, mentions: readonly Mention[], today: string): boolean {
  return mentions.some(
    (m) =>
      m.itemId === item.itemId &&
      m.dueDay === item.dueDay &&
      (m.times >= MAX_MENTIONS || daysBetweenYmd(m.lastDay, today) < MENTION_AGAIN_AFTER_DAYS),
  );
}

function byImportance(a: MorningItem, b: MorningItem): number {
  return a.tier - b.tier || a.at.getTime() - b.at.getTime() || (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
}

export function pickMorningItems(items: readonly MorningItem[], mentions: readonly Mention[], today: string): MorningItem[] {
  const eligible = items.filter((item) => {
    const late = daysBetweenYmd(item.dueDay, today);
    return item.tier <= IMPORTANT_TIER && late >= 0 && late <= MAX_DAYS_LATE && !mentionedEnough(item, mentions, today);
  });
  // One per person, their best; an item with no person stands alone.
  const people = new Set<string>();
  const onePerPerson = eligible.sort(byImportance).filter((item) => {
    if (item.contactId === null) return true;
    if (people.has(item.contactId)) return false;
    people.add(item.contactId);
    return true;
  });
  return onePerPerson.slice(0, MORNING_LIMIT);
}

// Formatted in UTC, so the server's zone can never move a calendar day.
const weekdayFmt = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" });
const monthDayFmt = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
const onDay = (fmt: Intl.DateTimeFormat, ymd: string) => fmt.format(new Date(`${ymd}T00:00:00Z`));

function promisedWhen(day: string, today: string): string {
  const ago = daysBetweenYmd(day, today);
  if (ago <= 0) return "today";
  if (ago === 1) return "yesterday";
  if (ago <= 6) return `on ${onDay(weekdayFmt, day)}`;
  if (ago <= 13) return "last week";
  return `on ${onDay(monthDayFmt, day)}`;
}

function waitingSince(day: string, today: string): string {
  const ago = daysBetweenYmd(day, today);
  if (ago === 1) return "yesterday";
  return onDay(ago <= 6 ? weekdayFmt : monthDayFmt, day);
}

/** The oldest promise, else the longest late item, else nothing to add. */
function morningBody(items: readonly MorningItem[], today: string): string {
  const single = items.length === 1;
  const [promised] = items.flatMap((i) => i.promisedDay ?? []).sort();
  if (promised) return `${single ? "It’s" : "One is"} a promise you made ${promisedWhen(promised, today)}.`;
  const [late] = items.map((i) => i.dueDay).filter((day) => day < today).sort();
  if (late) return `${single ? "It’s" : "One has"} been waiting since ${waitingSince(late, today)}.`;
  return single ? "Tap to see it." : "Tap to see them.";
}

/** What the push says. Called with one or more items. */
export function morningPushText(items: readonly MorningItem[], today: string): PushPayload {
  return {
    title: `${items.length} ${items.length === 1 ? "thing" : "things"} for today`,
    body: morningBody(items, today),
    url: MORNING_URL,
    kind: "morning",
  };
}

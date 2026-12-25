/**
 * How the Reminders page arranges the rows the server sent: which one goes on the card above the
 * list, how the rest are grouped, and the line under each title. Pure, and shared by the server's
 * first paint and the client's optimistic one.
 */
import { firstNameOf, saysWho } from "@/lib/names/parse";
import { bucketForDay, DUE_BUCKET_LABELS, type DueBucket } from "@/lib/reminder-due-bucket";
import type { ReminderRow } from "@/lib/reminders-page";

/**
 * The most overdue one, for the card above the list. `leads` is the server's answer, the first few,
 * so every view has it; once one is dealt with (`gone`), the next takes its place at once rather
 * than leaving a gap until the server replies.
 */
export function nextUp(
  leads: readonly ReminderRow[],
  items: readonly ReminderRow[],
  gone: Pick<ReadonlySet<string>, "has">,
  today: string
): ReminderRow | null {
  let first: ReminderRow | null = null;
  for (const row of [...leads, ...items]) {
    if (gone.has(row.id) || !isLate(row, today)) continue;
    if (!first || dueOrder(row) < dueOrder(first)) first = row;
  }
  return first;
}

/** The order `queryRemindersPage` sorts by. */
const dueOrder = (row: ReminderRow) => `${row.dueDay}|${row.dueDate}|${row.id}`;

/** Something finished is not late, whatever its day. */
export const isLate = (row: ReminderRow, today: string) =>
  row.status === "pending" && bucketForDay(row.dueDay, today) === "overdue";

/**
 * A reminder dealt with on this page, until the server's answer shows it. A `sent` message closes
 * its reminder only once the email has gone, so that mark outlives a refresh. `hidden` is one with
 * no row of its own to fold away: it was on the card.
 */
export type Dealt = { state: "running" | "settled" | "sent"; hidden: boolean };

/**
 * The rows the list shows. The one on the card is said once, up there, and when it is dealt with it
 * must not drop back into the list at its old day.
 */
export function belowCard(items: ReminderRow[], cardId: string | null, dealt: ReadonlyMap<string, Dealt>): ReminderRow[] {
  return items.filter((row) => row.id !== cardId && !dealt.get(row.id)?.hidden);
}

/** How many of those the server's overdue count still includes. `loaded` is every row it sent. */
export function lateGone(dealt: ReadonlyMap<string, Dealt>, loaded: readonly ReminderRow[], today: string): number {
  const listed = new Set(loaded.filter((row) => isLate(row, today)).map((row) => row.id));
  return [...dealt].filter(([id, { state }]) => state !== "sent" || listed.has(id)).length;
}

/** `bucket` is null for Done's one group. */
export type ReminderGroup = { bucket: DueBucket | null; items: ReminderRow[] };

/** Consecutive rows in the same due bucket. The rows keep the order the server gave them. */
export function groupReminders(items: ReminderRow[], today: string, { flat = false } = {}): ReminderGroup[] {
  if (flat) return items.length ? [{ bucket: null, items }] : [];
  const groups: ReminderGroup[] = [];
  for (const item of items) {
    const bucket = bucketForDay(item.dueDay, today);
    const last = groups[groups.length - 1];
    if (last?.bucket === bucket) last.items.push(item);
    else groups.push({ bucket, items: [item] });
  }
  return groups;
}

export function groupLabel(bucket: DueBucket, { leadShown }: { leadShown: boolean }): string {
  if (bucket === "overdue" && leadShown) return "Also overdue";
  return bucket === "today" ? "Due today" : DUE_BUCKET_LABELS[bucket];
}

/** Who a reminder is about, when its title does not say. */
export function unnamed(row: ReminderRow): string | null {
  return row.contactName && !saysWho(row.title, firstNameOf(row.contactName)) ? row.contactName : null;
}

/** The line under a row's title: the story if there is one, else who it is about, else its list. */
export function rowStory(row: ReminderRow, listName: string | null): string | null {
  const story = row.description?.trim();
  const who = row.contactName;
  const about = story
    ? [unnamed(row), story].filter(Boolean).join(". ")
    : who
      ? `${who}${row.contactLastTouchAgo ? `, last in touch ${row.contactLastTouchAgo}` : ""}`
      : listName;
  return [row.category === "waiting_on" && "Waiting on them", about].filter(Boolean).join(". ") || null;
}

/** The same for the card, in whole sentences: it has room for both the story and the last contact. */
export function leadStory(row: ReminderRow, listName: string | null): string | null {
  const story = row.description?.trim();
  const sentences = [
    story && (/[.!?…]$/.test(story) ? story : `${story}.`),
    row.contactLastTouchAgo && `Last in touch ${row.contactLastTouchAgo}.`,
  ].filter(Boolean);
  return sentences.join(" ") || (listName ? `In ${listName}.` : null);
}

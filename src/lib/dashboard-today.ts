/**
 * The dashboard's one Today list, put together from the day's meetings and what is due. Pure:
 * `loadTodayDue` (due-counts.ts) ranks what is due, most important first and then longest
 * overdue, one row per person; this only decides what fits and what is left over.
 *
 * Order: meetings still to come by time, at most two, then what is due. A person shows once, so
 * something due with someone you meet today rides on that meeting's row (`also`) rather than
 * taking a second one or disappearing.
 */
import type { ReminderActionKind } from "@/db/schema";

export const TODAY_LIMIT = 5;
export const TODAY_MEETINGS = 2;

type Meeting = {
  id: string;
  /** Who the row names. Not every guest: ten people in a call must not hide ten due things. */
  contactId: string | null;
  /** Set when the meeting is one Orbit keeps, which is itself a reminder. */
  reminderId: string | null;
  at: Date;
};
type Due = { kind: "reminder" | "follow-up"; id: string; contactId: string | null };

export type RankedRow<M, D> = { kind: "meeting"; meeting: M; also: D | null } | { kind: "due"; due: D };

export function rankToday<M extends Meeting, D extends Due>({
  meetings,
  due,
  dueTotal,
}: {
  meetings: readonly M[];
  /** Ranked, one per person, and only the first few: `dueTotal` is how many there are in all. */
  due: readonly D[];
  dueTotal: number;
}): { rows: RankedRow<M, D>[]; more: number } {
  const shown = [...meetings].sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, TODAY_MEETINGS);
  const kept = new Set(meetings.map((m) => m.reminderId).filter(Boolean));
  const rest = due.filter((d) => !(d.kind === "reminder" && kept.has(d.id)));

  const rows: RankedRow<M, D>[] = shown.map((meeting) => {
    const i = meeting.contactId ? rest.findIndex((d) => d.contactId === meeting.contactId) : -1;
    return { kind: "meeting", meeting, also: i < 0 ? null : rest.splice(i, 1)[0] };
  });
  // Whatever left `rest` is on the page already, as a meeting or riding on one.
  const placed = due.length - rest.length;
  const own = rest.slice(0, TODAY_LIMIT - rows.length);
  rows.push(...own.map((d) => ({ kind: "due" as const, due: d })));

  return { rows, more: Math.max(0, dueTotal - placed - own.length) + (meetings.length - shown.length) };
}

/** The one button on a due row: write to them, or just tick it off. */
export function rowAction(d: {
  kind: Due["kind"];
  contactId: string | null;
  actionKind: ReminderActionKind | null;
}): "write" | "done" {
  if (!d.contactId) return "done";
  return d.kind === "follow-up" || d.actionKind === "email" || d.actionKind === "follow_up" ? "write" : "done";
}

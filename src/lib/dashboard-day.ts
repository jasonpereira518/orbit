/**
 * What the top of the dashboard shows: the sentence, its button, the people in the sky and the
 * Today rows. Pure, and one result on purpose: built from the ranked due list and today's
 * meetings together, so the sentence can never name someone the list does not.
 */
import type { ReminderActionKind, ReminderPriority } from "@/db/schema";
import { formatToday } from "@/lib/dates";
import { rankToday, rowAction, TODAY_MEETINGS, type RankedRow } from "@/lib/dashboard-today";
import type { TodayDue, TodayDueItem } from "@/lib/due-counts";
import { firstNameOf } from "@/lib/names/parse";
import { dashboardHeadline, type Headline } from "@/lib/page-headline";
import { lastInTouchLabel } from "@/lib/relative-date";
import { dueDayOf, dueLabelFor } from "@/lib/reminder-due-bucket";
import type { TodayMeeting } from "@/lib/today-meetings";

export type DayPerson = { id: string; name: string; first: string; photo: string | null };

export type DueRow = {
  kind: "reminder" | "follow-up";
  id: string;
  contactId: string | null;
  title: string;
  sub: string | null;
  when: string;
  overdue: boolean;
  priority: ReminderPriority | null;
  person: DayPerson | null;
  action: "write" | "done";
  /** What Edit opens with. Follow-ups are a date on a person, so they have nothing to edit. */
  reminder: {
    description: string | null;
    dueDate: Date;
    listId: string | null;
    actionKind: ReminderActionKind;
    noteBatchId: string | null;
  } | null;
};

export type TodayRow = RankedRow<TodayMeeting, DueRow>;

/** The one button beside the sentence. */
export type Lead =
  | { do: "due"; row: DueRow }
  | { do: "prepare"; href: string }
  | { do: "reach"; person: DayPerson }
  | { do: "add" };

export type DashboardDay = {
  /** "Tuesday, December 22", in the viewer's zone. */
  date: string;
  headline: Headline;
  lead: Lead;
  /** Due people first; `waiting` is the gold ring, on the people the sentence counts. */
  faces: { person: DayPerson; waiting: boolean }[];
  rows: TodayRow[];
  more: number;
  /** On a clear day, what comes due next. */
  next: string | null;
  /** Nobody added yet. */
  fresh: boolean;
};

/** What this needs from the dashboard bundle (`getDashboardData`). */
export type DayData = {
  stats: { totalContacts: number };
  today: Pick<TodayDue, "items" | "total" | "people" | "tasks" | "next" | "first"> & { tz: string; day: string };
  contactById: ReadonlyMap<string, Named & { lastInteractionAt?: Date | null }>;
  suggestions: readonly { relatedContactIds: string[] | null }[];
  recentContacts: readonly Named[];
};
type Named = { id: string; fullName: string; preferredName?: string | null; avatarUrl?: string | null };

export const MAX_FACES = 9;

export function dayPerson(c: Named): DayPerson {
  const name = c.preferredName?.trim() || c.fullName;
  return { id: c.id, name, first: firstNameOf(name), photo: c.avatarUrl ?? null };
}

/** "Read Sarah’s essay" already says who; "Send the deck" does not. */
function saysWho(title: string, person: DayPerson): boolean {
  return title.toLowerCase().split(/[^\p{L}\p{N}]+/u).includes(person.first.toLowerCase());
}

function dueRow(item: TodayDueItem, { today, contactById }: DayData, now: Date): DueRow {
  const contact = item.contactId ? contactById.get(item.contactId) : undefined;
  const person = contact ? dayPerson(contact) : null;
  const due = dueLabelFor(dueDayOf(item.at, today.tz), today.day);
  const story = item.description?.trim() || (contact?.lastInteractionAt ? lastInTouchLabel(contact.lastInteractionAt, now) : null);
  return {
    kind: item.kind,
    id: item.id,
    contactId: item.contactId,
    title: item.title,
    sub: [person && !saysWho(item.title, person) && person.name, item.waitingOnThem && "Waiting on them", story].filter(Boolean).join(". ") || null,
    when: due?.text ?? "Today",
    overdue: due?.bucket === "overdue",
    priority: item.priority,
    person,
    action: rowAction(item),
    reminder:
      item.kind === "reminder"
        ? { description: item.description, dueDate: item.at, listId: item.listId, actionKind: item.actionKind ?? "task", noteBatchId: item.noteBatchId }
        : null,
  };
}

function nextLine(next: TodayDue["next"], { tz, day }: DayData["today"]): string | null {
  const dueDay = next && dueDayOf(next.at, tz);
  const label = dueDay ? dueLabelFor(dueDay, day) : null;
  if (!next || !dueDay || !label) return null;
  const when =
    label.bucket === "week"
      ? new Date(`${dueDay}T00:00:00Z`).toLocaleString("en-US", { weekday: "long", timeZone: "UTC" })
      : label.bucket === "later"
        ? label.text
        : label.text.toLowerCase();
  return `Next is ${when}: ${next.title}`;
}

export function dashboardDay({
  data,
  meetings,
  showDue,
  now,
}: {
  data: DayData;
  meetings: TodayMeeting[];
  /** Off when an operator hides Reminders and follow-ups: the meetings stay. */
  showDue: boolean;
  now: Date;
}): DashboardDay {
  const { today, contactById } = data;
  const due = showDue ? today.items.map((i) => dueRow(i, data, now)) : [];
  const first = due[0];
  const waiting = due.flatMap((d) => d.person ?? []);
  const suggested = data.suggestions.flatMap((s) => {
    const c = contactById.get(s.relatedContactIds?.[0] ?? "");
    return c ? [dayPerson(c)] : [];
  });
  // The sentence counts the important people when there are any. The rows come most important first,
  // after the ones the morning message named, which were important when it was sent.
  const counted = today.people + today.tasks > 0 ? today.people : due.length;
  const ringed = new Set(due.flatMap((d) => d.contactId ?? []).slice(0, counted));
  const everyone = [...waiting, ...suggested, ...data.recentContacts.map(dayPerson)];
  const faces = [...new Map(everyone.map((p) => [p.id, p])).values()].slice(0, MAX_FACES);
  // One the list shows (the loader sorts them by time) and that has not begun.
  const prepare = meetings.slice(0, TODAY_MEETINGS).find((m) => m.prep && m.time !== "Now")?.prep;
  const reach = suggested[0] ?? faces[0];

  return {
    date: formatToday(today.day),
    headline: dashboardHeadline({
      today: today.day,
      contacts: data.stats.totalContacts,
      people: showDue ? today.people : 0,
      tasks: showDue ? today.tasks : 0,
      due: showDue ? today.total : null,
      meetings: meetings.length,
      first: first ? { title: first.title, person: first.person?.first ?? null, day: dueDayOf(today.items[0].at, today.tz)! } : null,
    }),
    lead: first
      ? { do: "due", row: first }
      : prepare
        ? { do: "prepare", href: prepare }
        : reach
          ? { do: "reach", person: reach }
          : { do: "add" },
    faces: faces.map((person) => ({ person, waiting: ringed.has(person.id) })),
    ...rankToday({ meetings, due, dueTotal: showDue ? today.total : 0, first: new Set(today.first) }),
    next: showDue ? nextLine(today.next, today) : null,
    fresh: data.stats.totalContacts === 0,
  };
}

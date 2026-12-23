/**
 * The one sentence a page opens with, and the line under it.
 *
 * Pure: it words counts the page already has and never reads anything itself. The counts and
 * `first` must come from the same ranked result as the list below the sentence (the tiers in
 * `due-counts.ts`), so the two cannot disagree. Voice: calm, no jokes, no "!" (docs/brand.md).
 */
import type { ReminderActionKind } from "@/db/schema";
import { daysBetweenYmd } from "@/lib/reminder-due-bucket";

export type Headline = { title: string; sub: string };

export type DashboardDay = {
  /** The viewer's day, YYYY-MM-DD (`ymdInZone`). */
  today: string;
  contacts: number;
  /** Different people behind the due things that matter (`IMPORTANT_TIER` and under). */
  people: number;
  /** Due things that matter and are about nobody, such as "Renew passport". */
  tasks: number;
  /** Everything due, whether it matters much or not. Null when the page may not say what is due. */
  due: number | null;
  /** Meetings still to come today. */
  meetings: number;
  /** The top of the ranked list: its title, who it is about, and the day it was due. */
  first: { title: string; person: string | null; day: string } | null;
};

const WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
/** "Three", and "12" once a word would be slower to read than the number. */
export const countWord = (n: number) => WORDS[n] ?? n.toLocaleString("en-US");

function dueWords(day: string, today: string): string {
  const days = daysBetweenYmd(day, today);
  return days <= 0 ? "due today" : days === 1 ? "due yesterday" : `due ${days} days ago`;
}

export function dashboardHeadline(day: DashboardDay): Headline {
  const { people, tasks, due, meetings, first } = day;

  if (people + tasks > 0) {
    const things = people + tasks;
    const title =
      tasks > 0
        ? `${countWord(things)} ${things === 1 ? "thing needs" : "things need"} you today`
        : people === 1
          ? `${first?.person ?? "One person"} is waiting to hear from you`
          : `${countWord(people)} people are waiting to hear from you`;
    return {
      title,
      sub: first ? `First up: ${first.title.trim().replace(/\.+$/, "")}, ${dueWords(first.day, day.today)}.` : "",
    };
  }
  if (due) {
    return {
      title: "Nothing urgent today",
      sub: `${countWord(due)} smaller ${due === 1 ? "thing is" : "things are"} due when you have time.`,
    };
  }
  if (meetings > 0) {
    return {
      title: `You have ${countWord(meetings).toLowerCase()} ${meetings === 1 ? "meeting" : "meetings"} today`,
      sub: due === null ? "" : "Nothing else is due today.",
    };
  }
  if (day.contacts === 0) {
    return {
      title: "Your orbit starts with one person",
      sub: "Add someone you met recently. Notes, a photo or your voice all work.",
    };
  }
  if (due === null) return { title: "Reach out to someone today", sub: "" };
  return { title: "You’re all caught up", sub: "Nothing is due today." };
}

export type RemindersDay = {
  overdue: number;
  /** Due today, and not late yet. */
  dueToday: number;
  /** Everything not done, dated or not. */
  open: number;
  done: number;
  /** The most overdue one, which is on the card under the sentence. */
  first: { person: string | null; actionKind: ReminderActionKind; waitingOnThem: boolean } | null;
};

const things = (n: number, rest: string) => `${countWord(n)} ${n === 1 ? "thing is" : "things are"} ${rest}`;

export function remindersHeadline({ overdue, dueToday, open, done, first }: RemindersDay): string {
  // A missed meeting is counted: nobody is waiting for a message about it.
  if (first?.person && first.actionKind !== "meet") {
    if (first.waitingOnThem) return `You’re still waiting on ${first.person}`;
    return `${first.person} is still waiting ${first.actionKind === "task" ? "on you" : "to hear from you"}`;
  }
  if (overdue > 0) return things(overdue, "overdue");
  if (dueToday > 0) return things(dueToday, "due today");
  if (open > 0) return "Nothing is due today";
  return done > 0 ? "You’re all caught up" : "Nothing to remember yet";
}

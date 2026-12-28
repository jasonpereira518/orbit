/**
 * The one sentence a page opens with, and the line under it.
 *
 * Pure: it words counts the page already has and never reads anything itself. The counts and
 * `first` must come from the same ranked result as the list below the sentence (the tiers in
 * `due-counts.ts`), so the two cannot disagree. Voice: calm, no jokes, no "!" (docs/brand.md).
 */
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
  /** Everything due, whether it matters much or not. */
  due: number;
  /** Meetings still to come today. */
  meetings: number;
  /** The top of the ranked list: its title, who it is about, and the day it was due. */
  first: { title: string; person: string | null; day: string } | null;
};

const WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const count = (n: number) => WORDS[n] ?? n.toLocaleString("en-US");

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
        ? `${count(things)} ${things === 1 ? "thing needs" : "things need"} you today`
        : people === 1
          ? `${first?.person ?? "One person"} is waiting to hear from you`
          : `${count(people)} people are waiting to hear from you`;
    return {
      title,
      sub: first ? `First up: ${first.title.trim().replace(/\.+$/, "")}, ${dueWords(first.day, day.today)}.` : "",
    };
  }
  if (due > 0) {
    return {
      title: "Nothing urgent today",
      sub: `${count(due)} smaller ${due === 1 ? "thing is" : "things are"} due when you have time.`,
    };
  }
  if (meetings > 0) {
    return {
      title: `You have ${count(meetings).toLowerCase()} ${meetings === 1 ? "meeting" : "meetings"} today`,
      sub: "Nothing else is due today.",
    };
  }
  if (day.contacts === 0) {
    return {
      title: "Your orbit starts with one person",
      sub: "Add someone you met recently. Notes, a photo or your voice all work.",
    };
  }
  return { title: "You’re all caught up", sub: "Nothing is due today." };
}

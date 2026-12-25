/**
 * The sentences the capture flow opens each step with. Pure, like `page-headline.ts`: it words
 * what the page already has. Voice: calm, no jokes, no "!" (docs/brand.md).
 */
const WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const count = (n: number) => WORDS[n] ?? String(n);

/** "Nina" from "Nina Okafor"; a person with no name yet is "this person". */
export function firstNameOf(name: string | null | undefined): string {
  return name?.trim().split(/\s+/)[0] || "this person";
}

/** "Nina", "Nina and Daniel", "Nina, Daniel and Priya". */
export function joinNames(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Over the person being checked: how many there are, and who is next. */
export function reviewHeadline({ name, index, total }: { name: string; index: number; total: number }): string {
  const who = firstNameOf(name);
  if (total === 1) return `Check ${who} before saving`;
  if (index === 0) return `${count(total)} people. Check ${who} first.`;
  if (index === total - 1) return `Last one. Check ${who}.`;
  return `Now check ${who}. ${count(total - index - 1)} more after this.`;
}

/** The button that keeps everyone and saves: "Save Nina", "Save both", "Save all 5". */
export function saveAllLabel(names: readonly string[]): string {
  if (names.length === 1) return `Save ${firstNameOf(names[0])}`;
  return names.length === 2 ? "Save both" : `Save all ${names.length}`;
}

/** Start over, once some of the people have been saved: they stay, and the toast says so. */
export function discardedMessage(names: readonly string[]): string {
  if (!names.length) return "Capture discarded";
  const who = names.length > 3 ? `The ${names.length} people you saved` : joinNames(names.map(firstNameOf));
  return `Capture discarded. ${who} ${names.length === 1 ? "stays" : "stay"} in your contacts.`;
}

/** In place of what was kept about somebody, once their save was undone. */
export function takenBackLine(outcome: "removed" | "restored" | "kept"): string {
  if (outcome === "removed") return "Taken out of your contacts.";
  if (outcome === "restored") return "Back to how this profile was before.";
  return "Undone, except what has changed since. This profile stays.";
}

export function savedHeadline({
  names,
  takenBack = 0,
  created,
  updated,
  reminders,
}: {
  /** Who is still saved. */
  names: readonly string[];
  /** How many were undone on this page. */
  takenBack?: number;
  created: number;
  updated: number;
  reminders: number;
}): { title: string; sub: string } {
  const who = names.length === 1 ? names[0] : names.length > 3 ? `${count(names.length)} people` : joinNames(names.map(firstNameOf));
  const title = !names.length ? (takenBack ? "No one was added" : "Saved") : `${who} ${names.length === 1 ? "is" : "are"} ${created ? "in your orbit" : "up to date"}`;
  const parts = [
    created ? `${count(created).toLowerCase()} ${created === 1 ? "person" : "people"} added` : null,
    updated ? `${count(updated).toLowerCase()} ${updated === 1 ? "profile" : "profiles"} updated` : null,
    reminders ? `${count(reminders).toLowerCase()} ${reminders === 1 ? "reminder" : "reminders"} set` : null,
  ].filter((p): p is string => Boolean(p));
  const line = joinNames(parts);
  return { title, sub: line ? `${line[0].toUpperCase()}${line.slice(1)}.` : "" };
}

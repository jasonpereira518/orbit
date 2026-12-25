/**
 * Whether two written school names mean the same school. Pure.
 *
 * Shown to people as a fact ("Fellow Stanford alum"), so a doubtful pair is not a match:
 * shared initials alone ("University of Michigan", "University of Miami") prove nothing, and a
 * state system is not its campuses.
 */

/** Words that vary between spellings and carry no identity. */
const FILLER = new Set(["the", "of", "at", "and", "for", "a"]);
const KIND = new Set(["university", "college", "institute"]);

function wordsOf(name: string): string[] {
  return name
    .replace(/\([A-Z]{2,6}\)/g, " ") // "Massachusetts Institute of Technology (MIT)"
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !FILLER.has(word));
}

function matches(short: string[], long: string[]): boolean {
  if (short.length === 0) return false;
  const [name, full] = [short.join(" "), long.join(" ")];
  if (name === full) return true;
  // "MIT": written as one word, against initials that include the "University" or "Institute".
  if (short.length === 1 && long.length > 1 && short[0].length >= 3 && short[0] === long.map((word) => word[0]).join("")) return true;
  // "Stanford", "Michigan": the name without the kind of place it is.
  if (!short.some((word) => KIND.has(word)) && name === long.filter((word) => !KIND.has(word)).join(" ")) return true;
  // "Stanford University Graduate School of Business": a school inside the same university.
  return short.length > 1 && full.startsWith(`${name} `) && long.slice(short.length).includes("school") && !long.includes("high");
}

export function sameSchool(a: string, b: string): boolean {
  const [left, right] = [wordsOf(a), wordsOf(b)];
  return matches(left, right) || matches(right, left);
}

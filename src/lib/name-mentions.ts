import { mentionsWord } from "@/lib/search-tokens";

/** The lowercased names a text is searched for when deciding "mentioned together". */
export function nameAliases(c: { fullName: string; preferredName?: string | null }): string[] {
  const names = new Set<string>();
  const full = c.fullName.trim();
  const preferred = (c.preferredName || "").trim();
  if (full.length >= 3) names.add(full.toLowerCase());
  if (preferred.length >= 3) names.add(preferred.toLowerCase());
  const parts = full.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const last = parts[parts.length - 1];
    if (last.length >= 4) names.add(last.toLowerCase());
  }
  return [...names];
}

/** Always capitalised, and the month when a date or a word like these is beside it: "in May", "June 5". */
const MONTHS = new Set(["april", "may", "june", "august"]);
const BEFORE_A_MONTH = /(?:\b(?:in|by|since|until|till|early|mid|late|next|last|this|the|of|during|around|before|after)|\d(?:st|nd|rd|th)?)[\s-]+$/i;

/**
 * Names that open a sentence as ordinary words: "Will send the deck", "Long chat", "Price is fair".
 * ponytail: a word missing here still links the two people; add it when one turns up.
 */
const OPENS_A_SENTENCE = new Set([
  "bank", "banks", "best", "bill", "black", "book", "brown", "case", "chance", "chase", "church", "cook", "cross",
  "dawn", "day", "days", "drew", "early", "faith", "field", "fields", "fine", "food", "frank", "free", "glad", "gold",
  "good", "grace", "grant", "gray", "great", "green", "hand", "hands", "happy", "hard", "head", "hill", "home",
  "hope", "house", "hunt", "joy", "just", "keen", "keep", "kind", "large", "late", "law", "light", "little", "long",
  "love", "major", "mark", "marks", "miles", "money", "moon", "more", "nice", "noble", "north", "page", "park",
  "parks", "pool", "post", "power", "powers", "price", "pride", "quick", "read", "rich", "rose", "rush", "sales",
  "sharp", "short", "silver", "small", "smart", "south", "spring", "star", "stark", "still", "stone", "street",
  "strong", "summer", "summers", "swift", "trip", "true", "wall", "ward", "waters", "weeks", "west", "white", "wild",
  "will", "winter", "winters", "wise", "wood", "woods", "work", "worth", "young",
]);
/** Not the full stop of "Dr. Long" or "W. Long". */
const SENTENCE_START =
  /(?:^|\n|[!?:;•*#…)\]–—\p{So}-]|(?<!\b(?:mr|mrs|ms|dr|prof|sr|jr|rev|rep|sen|gov|gen|st|[a-z]))\.)[\s"'“‘”(\uFE0F]*$/iu;

/**
 * Whether `text` names somebody by `alias` (`lower` is the text lower-cased). A full name is one
 * however it is written. One word may be an ordinary one, "a long chat" for Wei Long, so it
 * has to be written as a name: with a capital that is not only there to open the sentence.
 */
export function mentionsName(text: string, lower: string, alias: string): boolean {
  return mentionsWord(lower, alias, (at) => {
    // Lower-casing "İ" adds a letter, and the two no longer line up.
    if (/\s/.test(alias) || text.length !== lower.length) return true;
    if (text[at] !== text[at].toUpperCase()) return false;
    const before = text.slice(Math.max(0, at - 10), at);
    if (MONTHS.has(alias) && (BEFORE_A_MONTH.test(before) || /^\s+\d/.test(text.slice(at + alias.length, at + alias.length + 3)))) return false;
    return !((OPENS_A_SENTENCE.has(alias) || MONTHS.has(alias)) && SENTENCE_START.test(before));
  });
}

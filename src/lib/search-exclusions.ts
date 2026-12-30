/**
 * Whom a people search leaves out: "engineers not at Stripe", "recruiters except Google".
 *
 * Read off the text before anything else looks at it. Left in, "Stripe" is one more word to look
 * for, and the search returns the very people it was told to skip. Chat sends whole questions
 * through here, so whatever is not plainly that is left as it was typed: a search that shows too
 * many people is better than one that hides the person who was asked for.
 *
 * A leaf, like `search-request.ts`: nothing here may import anything that reaches `@/db`.
 */
import { parseSearchRequest, wordsInFull, type RequestWord } from "@/lib/search-request";

export type Exclusions = {
  /** What was typed, without them: "engineers". */
  query: string;
  /** The words of each, so [Google] and [Meta] for "not at Google or Meta". Whoever has one of these is left out. */
  without: RequestWord[][];
  /** The rest asks for nobody in particular: "people not at Google" is everyone else. */
  everyoneElse: boolean;
};

const LEAVES_OUT = new Set(["not", "except", "excluding", "outside", "isn't", "aren't", "don't", "doesn't"]);
/** Lists what it leaves out, and so goes on after a comma: "except Google, Meta and Apple". */
const LISTS = new Set(["except", "excluding"]);
/** Between such a word and what it leaves out: "not *working at* Google". */
const BETWEEN = new Set([
  "a", "an", "any", "around", "at", "based", "currently", "for", "from", "in", "live", "lives", "living", "located",
  "near", "of", "the", "with", "work", "worked", "working", "works",
]);
/** "Except *the ones who are* at Google". */
const THOSE = new Set([...BETWEEN, "anyone", "are", "ones", "people", "that", "those", "who"]);
/** "Not at Google *anymore*", which says nothing more. */
const LATELY = new Set(["anymore", "now", "right", "today", "yet"]);
/** What is left out ends here: "not at Stripe *in* London". */
const NEXT_PART = new Set([
  ...LATELY, "around", "at", "based", "but", "can", "could", "for", "from", "i", "in", "near", "should", "since", "that", "to", "we", "who", "with",
]);
const JOINS = new Set(["and", "or", "nor"]);
/** "I have *not* met", and "whom I do *not* know": what happened, and not who somebody is. */
const HELPING = new Set(["can", "could", "did", "do", "does", "had", "has", "have", "i", "i'm", "should", "we", "will", "would"]);
/** "Not only engineers" are engineers too, and "not sure" is about whoever asks. */
const NOT_THAT = new Set([
  "all", "always", "certain", "even", "just", "many", "much", "necessarily", "only", "really", "simply", "so", "sure", "to", "too", "very", "yet",
]);
/** After these comes a name: "editors at Outside", "founder of Not Boring". */
const NAME_NEXT = new Set(["at", "from", "joined", "of"]);
/** Somebody known outside of these may be anywhere. */
const NO_PLACE = new Set(["church", "class", "office", "school", "work"]);
/** "Why isn't Ana replying?" is about Ana, and "are there any engineers not at Google?" asks for people. */
const ABOUT_SOMEBODY = /^\s*(?:why|how|where|when|is|isn['’]t|are|aren['’]t|was|were|did|didn['’]t|does|doesn['’]t|has|have)\s+(?!(?:many|there|any|anyone|anybody|i|you|we)\b)/i;

/** A search reads no more than this either (`parseSearchRequest`). */
const MAX_CHARS = 1000;

const meantBy = (text: string) => {
  const request = parseSearchRequest(text);
  return request.onlyAsking ? [] : wordsInFull(request.words);
};

/** What is left out by the word at `i`, and where that ends. Null when it leaves out nothing, or that is not plain. */
function readFrom(typed: string[], i: number): { without: RequestWord[][]; end: number } | null {
  const plain = (at: number) => (typed[at] ?? "").toLowerCase().replaceAll("’", "'").replace(/[.?!]+$/, "");
  const [before, word] = [plain(i - 1), plain(i)];
  if (!LEAVES_OUT.has(word) || NOT_THAT.has(plain(i + 1)) || NAME_NEXT.has(before)) return null;
  const isTheir = (at: number) => ["who", "that"].includes(plain(at));
  if (word === "not" && HELPING.has(before) && !(/^do(es)?$/.test(before) && isTheir(i - 2))) return null;
  if ((word === "don't" || word === "doesn't") && !isTheir(i - 1)) return null;
  // "A not for profit".
  if (word === "not" && plain(i + 1) === "for" && plain(i + 2).startsWith("profit")) return null;

  const skipped = LISTS.has(word) ? THOSE : word === "outside" ? new Set(["of", "the"]) : BETWEEN;
  let start = i + 1;
  while (skipped.has(plain(start))) start++;
  // "Those who invest in crypto" is not said of a place or an employer.
  if (start > i + 1 && isTheir(start - 1)) return null;
  if (word === "outside" && NO_PLACE.has(plain(start))) return null;
  const saidOf = word === "outside" ? "in" : typed.slice(i + 1, start).filter((_, at) => BETWEEN.has(plain(i + 1 + at))).join(" ");
  const says = (at: number) => typed[at] !== undefined && typed[at] !== "," && !NEXT_PART.has(plain(at)) && meantBy(typed[at]).length > 0;
  if (!says(start)) return null;

  /** "Not at Google, Meta or Apple" goes on after the comma, and "not at Google, founders" does not. */
  const goesOn = (comma: number) => {
    for (let at = comma + 1; at < typed.length && !NEXT_PART.has(plain(at)) && !LEAVES_OUT.has(plain(at)); at++)
      if (plain(at) === "or" || plain(at) === "nor") return true;
    return false;
  };
  const meant = (phrase: string[]) => meantBy(`${saidOf} ${phrase.join(" ")}`);
  const phrases: string[][] = [[]];
  let end = start;
  while (end < typed.length) {
    const next = plain(end);
    // "Boston, MA" is one place.
    if (next === "," && /^[a-z]{2}$/.test(plain(end + 1)) && !JOINS.has(plain(end + 1)) && meant(phrases.at(-1)!)[0]?.cue === "near") {
      end += 2;
      continue;
    }
    if (JOINS.has(next) || (next === "," && (LISTS.has(word) || goesOn(end)))) {
      let after = end;
      while (typed[after] === "," || JOINS.has(plain(after))) after++;
      // "Or at Meta" is left out as well, and "and in London" is where they should be.
      if (/^n?or$/.test(plain(after - 1))) while (skipped.has(plain(after))) after++;
      if (!says(after)) break;
      phrases.push([]);
      end = after;
      continue;
    }
    if (next === "," || NEXT_PART.has(next) || LEAVES_OUT.has(next)) break;
    phrases.at(-1)!.push(typed[end++]);
  }
  const last = plain(end - 1);
  while (LATELY.has(plain(end))) end++;

  // With nothing between, "not" is as often in a name, "Not Boring Capital", or in a sentence.
  if (start === i + 1 && word !== "outside") {
    const isSaidOfThem = word !== "not" || ["are", "but", "is"].includes(before);
    if (i === 0 || /^\p{Lu}\p{Ll}/u.test(typed[i]) || !(isSaidOfThem || /[^s]s$/.test(last))) return null;
  }
  const without = phrases.map(meant).filter((words) => words.length > 0);
  // "Outside counsel" and "outside sales" are jobs, and "outside Boston" is a place.
  if (word === "outside" && plain(i + 1) !== "of" && without[0]?.[0].cue !== "near") return null;
  return without.length ? { without, end } : null;
}

export function splitExclusions(query: string): Exclusions {
  const typed = ABOUT_SOMEBODY.test(query) ? [] : (query.slice(0, MAX_CHARS).match(/,|[^\s,]+/g) ?? []);
  const kept: string[] = [];
  const without: RequestWord[][] = [];
  for (let i = 0; i < typed.length; ) {
    const found = readFrom(typed, i);
    if (found) {
      without.push(...found.without);
      i = found.end;
    } else kept.push(typed[i++]);
  }
  if (!without.length) return { query, without, everyoneElse: false };
  // "Investors, but" and "people who are" are what is left before "not".
  const rest = kept.join(" ").replaceAll(" ,", ",").replace(/(?:[\s,]+(?:but|and|or|who|that|is|are|do|does))*[\s,?]*$/i, "");
  // "My friends" are people, where "friends" alone may be a word of a name.
  const everyoneElse = [rest, `my ${rest}`].some((text) => {
    const { onlyAsking, words } = parseSearchRequest(text);
    return onlyAsking || words.every((word) => word.light);
  });
  // A VC is an investor, and "investors excluding VCs" still asks for investors.
  const asked = new Set(parseSearchRequest(rest).words.map((word) => word.stem));
  const isAsked = (form: string) => parseSearchRequest(form).words.every((word) => asked.has(word.stem));
  return {
    query: rest,
    without: without.map((words) => words.map((word) => ({ ...word, alts: word.alts.filter((form) => !isAsked(form)) }))),
    everyoneElse,
  };
}

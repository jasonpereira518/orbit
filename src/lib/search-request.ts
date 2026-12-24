/**
 * What someone typed into the people search, as the few words worth matching.
 *
 * A word that carries no meaning makes the wrong people look right, and a dropped word that
 * did carry some loses the right person. The words are also placed inside a `to_tsquery`
 * string, so no quote or operator may survive the split.
 *
 * A leaf, like `search-tokens.ts`: nothing here may import anything that reaches `@/db`.
 */
import { LEGAL_SUFFIXES, normalizeCompanyKey } from "@/lib/company-name";
import { carriesMeaning, describesNext, JOB_ENDING, readInContext, type Cue, type Known, type TypedWord } from "@/lib/search-cues";
import { FTS_STOPWORDS } from "@/lib/search-tokens";
import {
  ANYONE, ASKERS_WORDS, CRAFTS, FOUND_BY_START, GENERAL_WORDS, GOAL_WORDS, KEEPS_ENDING, KNOWN_AS, NAMES_ALONE, NEEDS,
  NEVER_A_NAME, NOT_PLURAL, PART_OF_PLACE, PEOPLE_OF, PLACES_IN,
  REQUEST_FILLER, SAME_PLACE, SAME_ROOT, SAME_WORK, SAYS_HOW_GOOD, SAYS_NOT_WHO, SAYS_WHO, SHORT_FILLER, SHORT_STATES,
  SPANS_OF_TIME, SPELLED_RIGHT, STARTS_ASKING, VERBS_IN_E, WHOLE_WORDS, WIDER_WORK,
} from "@/lib/search-vocabulary";

export type RequestWord = {
  /** As typed, lower case. */
  text: string;
  stem: string;
  /** True when the stem has 4+ letters: match it as a prefix. */
  prefix: boolean;
  /** Other ways of saying it: "venture capital" for "vc", or "vc" for that phrase typed out. */
  alts: string[];
  /** Whoever sees to what the word is, for something people need: a vet for "my dog". They come after whoever has the word. */
  who?: string[];
  /** `who` are places, for those who live there: Germany for "any Germans". */
  whoLives?: true;
  /** The whole need, where it takes several words to say: "raise money" for each of the two. */
  need?: string;
  /**
   * What other words start with that it is found by as well: "direct" for "directors". Whoever
   * has only such a word has no form of this one, and comes after everyone who does.
   */
  alike?: string;
  /** The stem as company names are stored; null for "inc", "llc"… */
  orgStem: string | null;
  cue?: Cue;
  /**
   * For a word of a place, its part of the whole name: a third for each of "Salt Lake City".
   * Counted in full, the town would outweigh the job asked for there.
   */
  share?: number;
  /**
   * A word that mostly says nothing ("someone with a *background* in tax"). It finds nobody while
   * there are others, and only settles who comes first among people who match those.
   */
  light?: true;
  /** What `cue` says of it is only a guess, which may add to what a match is worth and takes nothing away. */
  unsure?: true;
  /** Part of a longer name, so no person: "Boston" of "Boston College alumni". */
  inName?: true;
  /**
   * `alts` are of the state that the word may be short for: "MA" may be a degree as well. Beside
   * other words those count for little, however many states there are.
   */
  guessed?: true;
};

export type SearchRequest = {
  words: RequestWord[];
  looksLikeName: boolean;
  /** Every word was dropped, so `words` holds only the whole phrase, which few would match. */
  onlyAsking?: true;
  /** A whole sentence that says nothing of who is meant: "who should I talk to this week". */
  forAnyone?: true;
};

/** The most words that are looked for. */
export const MAX_WORDS = 8;
/** Fewer may be the start of a sentence that goes on to say who: "who can help". */
const MIN_SENTENCE = 4;
/** Far more than anyone types. A pasted page is read no further, or it would take seconds. */
const MAX_LENGTH = 1000;
const MAX_NAME_WORDS = 4;

/**
 * A word, with any contraction stuck to the end of it: "who've", "wouldn't've". Letters joined by
 * an ampersand are one word, since each means nothing alone: "AT&T", "R&D".
 */
const WORD =
  /((?<![\p{L}\p{M}\p{N}])[\p{L}\p{N}]{1,2}(?:&[\p{L}\p{N}]{1,2})+(?![\p{L}\p{M}\p{N}&])|[\p{L}\p{M}\p{N}]+)((?:(?:(?<=n)['’‘]t|['’‘](?:ve|re|ll|d|m|s))(?![\p{L}\p{M}\p{N}]))*)/giu;

/** "U.S." or "Ph.D.", and also "J.R.", which `withoutDots` leaves alone. */
const DOTTED = /(?<![\p{L}\p{M}\p{N}])(?:\p{L}{1,2}\.)+\p{L}{1,2}(?![\p{L}\p{M}\p{N}])\.?/gu;

/** What a word is followed by in the name of a site. */
const SITE = /^\.(?:com|org|net|io|co|ai|app|dev)(?![\p{L}\p{M}\p{N}])/iu;

/** Before a word that was not typed. Nothing is typed with it, as it is in no word. */
const NOTED = "\u0001";
const HOW_KNOWN = KNOWN_AS.map(([asked, noted]) => ({
  asked: new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${asked.source})(?![\\p{L}\\p{M}\\p{N}])`, "giu"),
  noted: NOTED + noted,
}));

const ARTICLES = ["a", "an", "the"];

/** Whether a stem finds every longer word it starts, and not only itself. */
export function isStart(stem: string): boolean {
  return !WHOLE_WORDS.has(stem) && letterCount(stem) >= 4;
}

/** Marks are left out, so an accent never turns one letter into two. */
function letterCount(word: string): number {
  return [...word.replace(/\p{M}/gu, "")].length;
}

/** The words that count in full: all but the light ones, or every one when there are no others. */
export function wordsInFull(words: RequestWord[]): RequestWord[] {
  const full = words.filter((word) => !word.light);
  return full.length ? full : words;
}

/** What the vocabulary has on its single words. */
const KNOWN_WORDS = new Map<string, Known>();

/** An abbreviation as the vocabulary has it, which is without its dots. */
function withoutDots(typed: string): string {
  return typed.replace(DOTTED, (match) => {
    const letters = match.replaceAll(".", "");
    const word = letters.toLowerCase();
    return KNOWN_WORDS.has(word) ? `${letters.toUpperCase()} ` : match;
  });
}

function typedWords(query: string): TypedWord[] {
  // Composed first, so an accent typed as a separate mark reads the same as one that is not.
  const composed = HOW_KNOWN.reduce(
    (text, { asked, noted }) => text.replace(asked, noted), withoutDots(query.normalize("NFC").replaceAll(NOTED, " "))
  );
  const mixedCase = /\p{Ll}/u.test(composed);
  const found = [...composed.matchAll(WORD)]
    // A mark on its own, such as the one trailing an emoji, is not a word.
    .filter(([, word]) => /[\p{L}\p{N}]/u.test(word));
  return found.map(({ 0: { length }, 1: word, 2: ending, index }, i) => {
    const text = word.toLowerCase().normalize("NFC").replaceAll("&", " ");
    const inCapitals = mixedCase && word === word.toUpperCase();
    return {
      text,
      negated: /['’‘]t/i.test(ending),
      isName:
        SITE.test(composed.slice(index + length)) ||
        (text === "it" && (i === 0 || inCapitals)) ||
        (text === "us" && (inCapitals || found.length === 1 || found[i - 1]?.[1].toLowerCase() === "the")),
      isHowKnown: composed[index - 1] === NOTED,
      hyphened: composed[index - 1] === "-" || composed[index + length] === "-",
      afterComma: composed.slice(0, index).trimEnd().endsWith(","),
    };
  });
}

/** Whether a short query may be a name. General words do not stop it: "Pooja More" is one. */
function mayBeName(typed: TypedWord[]): boolean {
  if (typed.length > MAX_NAME_WORDS) return false;
  if (typed.every(({ text }) => REQUEST_FILLER.has(text))) return typed.every(({ text }) => NAMES_ALONE.has(text));
  return typed.every(({ text, negated }, i) => {
    if (negated) return false;
    if (REQUEST_FILLER.has(text)) return !NEVER_A_NAME.has(text) && !(i === 0 && STARTS_ASKING.has(text));
    return !FTS_STOPWORDS.has(text);
  });
}

/** What is named after these: "who works for Grab". The last ones name only what is said of the person, not of the asker. */
const NAMES_NEXT = new Set(["about", "as", "by", "for", "of", "on"]);
const NAMES_THEIRS = new Set([...NAMES_NEXT, "does", "knows", "to", "with"]);
const SETS_TIME = new Set(["another", "any", "every", "next", "some", "the", "these", "this"]);

/**
 * Whether a request asks for people, and nothing in it says which. The ways of being in touch say
 * nothing where they are the asker's: "who should *I* call", "the right person *to* call". What
 * somebody does, has or is says who they are, and so does whatever may do either.
 */
function asksForAnyone(all: TypedWord[]): boolean {
  if (all.length < MIN_SENTENCE || !all.some(({ text }) => ANYONE.has(text))) return false;
  // "Good for me to meet" is good to meet.
  const isForMe = (i: number) => all[i]?.text === "for" && ["me", "us"].includes(all[i + 1]?.text);
  const typed = all.filter((_, i) => !isForMe(i) && !isForMe(i - 1));
  let isAskers = false;
  return typed.every(({ text, negated, isName }, i) => {
    const [before = "", after = ""] = [typed[i - 1]?.text, typed[i + 1]?.text];
    const lead = ARTICLES.includes(before) ? typed[i - 2]?.text : before;
    if (ANYONE.has(text)) isAskers = false;
    else if (["i", "we", "worth"].includes(text) || (text === "to" && (ANYONE.has(before) || SAYS_HOW_GOOD.has(before)))) isAskers = true;
    if (negated || isName || (SAYS_WHO.has(text) && after !== "touch")) return false;
    // The only one of the smallest words that a company may be called by.
    if (FTS_STOPWORDS.has(text) && text !== "contact") return true;
    if (SPANS_OF_TIME.has(text)) return SETS_TIME.has(before);
    if (isAskers ? NAMES_NEXT.has(lead) && SAYS_NOT_WHO.has(text) : NAMES_THEIRS.has(lead)) return false;
    if (SAYS_HOW_GOOD.has(text)) {
      const next = typed.find((word, at) => at > i && !SAYS_HOW_GOOD.has(word.text))?.text ?? "";
      return isAskers || next === "to" || ANYONE.has(next) || (text === "right" && after === "now");
    }
    if (GOAL_WORDS.has(text)) return ["my", "our"].includes(before);
    if (ASKERS_WORDS.has(text)) return isAskers;
    return [REQUEST_FILLER, SHORT_FILLER, ANYONE, SAYS_NOT_WHO].some((words) => words.has(text));
  });
}

function stemOf(word: string): string {
  if (word.includes(" ")) return word;
  // "business" and "process" keep their last "s", and no other ending can follow one.
  if (word.endsWith("ss") || NOT_PLURAL.has(word)) return word;
  const man = word.replace(/men$/, "man");
  if (man !== word && KNOWN_WORDS.has(man)) return man;
  const one = word.replace(/(?<=ch|sh|x)es$|s$/, "");
  if (one.length < word.length - 1) return one;
  if (KEEPS_ENDING.has(one) || WHOLE_WORDS.has(one)) return one;
  const endingInY = word.replace(/ies$/, "y");
  if (KEEPS_ENDING.has(endingInY)) return endingInY;
  // "Biology" and "biologist", "economics" and "economist", "photography" and "photographer".
  const science = /^(.{2,}(?:olog|onom|iatr|graph))(?:ists?|y|ies|ics?|ical|icians?|ers?)$/.exec(word);
  if (science) return science[1];
  // "Post" is whole, so "poster" is as well, or it would be no more than a post.
  const cut = withoutEnding(word);
  if (WHOLE_WORDS.has(cut)) return one;
  // "Bakery" finds "bakeries", and "negotiate" whoever does it. In short words more would start like that.
  const losesLast = /^.{4,}[^aeiou]y$|^.{4,}ate$|^.{3,}[iy][sz]e$/.test(word) || VERBS_IN_E.has(word);
  return cut === word && losesLast ? word.slice(0, -1) : cut;
}

function withoutEnding(word: string): string {
  const cut = word.replace(/(ings?|ers?|ors?|ies|es|ed|s)$/, "");
  if (letterCount(cut) >= 4) return cut;
  // A short word ending in "s" is a plural only if enough is left ("labs"), or what is left
  // is a known short form ("vcs"). Otherwise it is the word itself: "aws", "gas", "ios".
  const singular = word.replace(/s$/, "");
  return letterCount(singular) >= 3 || KNOWN_WORDS.has(singular) ? singular : word;
}

/** The most other forms any word is looked for by. Each costs query time. */
const MAX_FORMS = 6;

const ROOTS = new Map(SAME_ROOT.flatMap((family) => family.map((form): [string, readonly string[]] => [form, family])));

/** The forms of a word that looking for its stem does not find. */
export function relativesOf(word: string, stem: string, prefix: boolean): string[] {
  return (ROOTS.get(word) ?? []).filter((form) => ![word, stem, `${stem}s`].includes(form) && !(prefix && form.startsWith(stem)));
}

/** What is left of a word without its ending, where that finds more than its stem does. */
function whatItStartsLike(word: string, stem: string, prefix: boolean): string | undefined {
  if (!FOUND_BY_START.has(stem)) return undefined;
  const start = withoutEnding(word);
  return prefix && start.startsWith(stem) ? undefined : start;
}

/** Each run of one letter as one letter: which of them is doubled is what people get wrong most. */
const undoubled = (word: string) => word.replace(/(.)\1+/gu, "$1");
/** Every word of the vocabulary, and for each first letter the longer ones that start with it, undoubled. */
const SPELLED = new Set<string>();
const SPELLED_LIKE = new Map<string, Map<string, string>>();
/** A shorter word is one letter off too many others. */
const MIN_MISSPELLED = 6;

/** Whether one letter is missing, too many or wrong, or two are changed about. */
function isOneOff(typed: string, word: string): boolean {
  let same = 0;
  while (same < typed.length && typed[same] === word[same]) same++;
  const [a, b] = [typed.slice(same), word.slice(same)];
  return a.slice(1) === b || a === b.slice(1) || a.slice(1) === b.slice(1) || `${a[1]}${a[0]}${a.slice(2)}` === b;
}

/** The word we know that somebody may have meant by one that we do not. */
function misspelled(word: string, stem: string): string | undefined {
  const one = word.replace(/s$/, "");
  const isRight = [SPELLED, GENERAL_WORDS, SPELLED_RIGHT].some((words) => words.has(word) || words.has(one));
  if (one.length < MIN_MISSPELLED || isRight) return undefined;
  const typed = [undoubled(word), undoubled(one)];
  const known = [...(SPELLED_LIKE.get(word[0]) ?? [])];
  const [, meant] = known.find(([other]) => typed.includes(other)) ??
    known.find(([other]) => typed.some((letters) => isOneOff(letters, other))) ?? [];
  // Its stem finds that one already, or it is the word itself.
  return meant?.startsWith(stem) ? undefined : meant;
}

/** As many forms as a word may have, one from each list in turn, so that a long list leaves none out. */
function inTurn(lists: string[][]): string[] {
  const longest = Math.max(...lists.map((list) => list.length));
  const turns = Array.from({ length: longest }, (_, i) => lists.flatMap((list) => list[i] ?? []));
  return [...new Set(turns.flat())].slice(0, MAX_FORMS);
}

/** What the lists hold for each term, itself included. */
const LISTED = new Map<string, string[]>();
for (const group of [...SAME_WORK, ...SAME_PLACE]) {
  for (const term of group) LISTED.set(term, [...(LISTED.get(term) ?? []), ...group]);
}
for (const [term, forms] of [...Object.entries(WIDER_WORK), ...Object.entries(PLACES_IN)]) {
  LISTED.set(term, [...(LISTED.get(term) ?? []), ...forms]);
}

type Need = { asked: string; who: readonly string[]; isPlace?: true };

/** Who sees to each thing in `NEEDS`, and where the people of a place are. Phrases go by their stems. */
const SEEN_TO_BY = new Map<string, Need>();
let longestNeed = 1;

/** Every other way of saying a term, without those that would find nothing the others do not. */
export function otherForms(term: string): string[] {
  const forms = [...new Set(LISTED.get(term))].filter((form) => form !== term);
  const isIn = (part: string, whole: string) => part !== whole && ` ${whole} `.includes(` ${part} `);
  return forms.filter((form) => !isIn(term, form) && !forms.some((other) => isIn(other, form)));
}

const isAgent = (word: string) => /(?:e|o)rs?$/.test(word);

/**
 * The vocabulary as it is looked up. Phrases go by their stems, since people mostly type the
 * plural ("product managers"), and someone who "manages products" is one of them too.
 */
const KNOWN_PHRASES = new Map<string, Known>();
const PHRASES_VERB_FIRST = new Map<string, Known>();
let longestPhrase = 1;
/** For each short state, its name and the places in it. */
const STATE_FORMS = new Map<string, string[]>();

function readVocabulary(): void {
  const lists = [SAME_WORK, Object.entries(WIDER_WORK), SAME_PLACE, Object.entries(PLACES_IN), NEEDS, PEOPLE_OF, SAME_ROOT];
  for (const word of lists.flat(3).flatMap((term) => term.split(" "))) {
    SPELLED.add(word);
    if (word.length < MIN_MISSPELLED) continue;
    if (!SPELLED_LIKE.has(word[0])) SPELLED_LIKE.set(word[0], new Map());
    SPELLED_LIKE.get(word[0])!.set(undoubled(word), word);
  }
  for (const [short, state] of Object.entries(SHORT_STATES)) {
    STATE_FORMS.set(short, [state, ...otherForms(state)].slice(0, MAX_FORMS));
  }
  const needs = NEEDS.map(([asked, who]) => ({ asked, who }));
  const people = PEOPLE_OF.map(([asked, place]) => ({ asked, who: [place, ...(PLACES_IN[place] ?? [])], isPlace: true as const }));
  for (const { asked, ...rest } of [...needs, ...people]) {
    for (const one of asked) {
      const parts = one.split(" ");
      longestNeed = Math.max(longestNeed, parts.length);
      SEEN_TO_BY.set(parts.length > 1 ? parts.map(stemOf).join(" ") : one, { asked: one, ...rest });
    }
  }
  const places = new Set([...SAME_PLACE.flat(), ...Object.keys(PLACES_IN), ...Object.values(PLACES_IN).flat()]);
  for (const term of new Set([...SAME_WORK.flat(), ...Object.keys(WIDER_WORK), ...places])) {
    const parts = term.split(" ");
    const known = { forms: otherForms(term), isPlace: places.has(term), isPhrase: parts.length > 1, isCraft: Object.hasOwn(CRAFTS, term) };
    if (!known.isPhrase) {
      KNOWN_WORDS.set(term, known);
      continue;
    }
    longestPhrase = Math.max(longestPhrase, parts.length);
    const stems = parts.map(stemOf);
    KNOWN_PHRASES.set(stems.join(" "), known);
    // "Drives trucks" is a truck driver, but nothing about "Work & Co" is a co-worker.
    if (parts.length === 2 && isAgent(parts[1]) && parts[0] !== "co") PHRASES_VERB_FIRST.set(`${stems[1]} ${stems[0]}`, known);
  }
}

/** What a place follows: "in CA", "from CA". */
const BEFORE_PLACE = new Set(["around", "from", "in", "near"]);

/**
 * Whether the word before may be the town that the state at `i` is said of: a place we know, or
 * before a comma a single word we do not, as in "Cambridge, MA" and neither "Sarah Chen, MA" nor
 * "designers, MA". Before a state that is never anything else any word we do not know: "Buffalo NY".
 */
function isAfterTown(typed: TypedWord[], i: number, found: Array<Known | undefined>): boolean {
  if (i === 0 || found[i - 1]) return found[i - 1]?.isPlace === true;
  const { text } = typed[i - 1];
  if (!carriesMeaning(typed, i - 1) || PART_OF_PLACE.has(text)) return false;
  const isAlone = i === 1 || !carriesMeaning(typed, i - 2);
  return found[i]?.isPlace === true || (typed[i].afterComma && isAlone && !JOB_ENDING.test(text));
}

/**
 * The state that a word may be short for after a town or one of those. "In IA" may be internal
 * audit, "from VA" a hospital's people and "Boston MD" a doctor, so this adds to what is looked for
 * and takes nothing from the word itself. "In" before one more word is said of that: "in PA school".
 */
function maybeState(typed: TypedWord[], i: number, found: Array<Known | undefined>): string[] {
  const forms = STATE_FORMS.get(typed[i].text);
  if (!forms || isAfterTown(typed, i, found)) return forms ?? [];
  const next = typed[i + 1]?.text;
  if (next && !FTS_STOPWORDS.has(next)) return [];
  const isJoined = ["and", "or"].includes(typed[i - 1]?.text) && i > 1 && (found[i - 2]?.isPlace || maybeState(typed, i - 2, found).length);
  return BEFORE_PLACE.has(typed[i - 1]?.text) || isJoined ? forms : [];
}

/** For each typed word, what is known of it, or of the longest phrase it is part of. */
function lookUp(typed: TypedWord[], stems: string[]): Array<Known | undefined> {
  const found: Array<Known | undefined> = typed.map(() => undefined);
  for (let start = 0; start < typed.length; ) {
    let length = Math.min(longestPhrase, typed.length - start);
    // Of one word only "at t" and the like can be a phrase.
    while (length > 0 && !KNOWN_PHRASES.has(stems.slice(start, start + length).join(" "))) length--;
    if (length > 0) {
      found.fill(KNOWN_PHRASES.get(stems.slice(start, start + length).join(" ")), start, start + length);
      start += length;
      continue;
    }
    const word = typed[start].text;
    // "Drives a truck"
    const object = ARTICLES.includes(typed[start + 1]?.text) ? start + 2 : start + 1;
    const doer = isAgent(word) ? undefined : PHRASES_VERB_FIRST.get(`${stems[start]} ${stems[object]}`);
    if (doer) {
      found[start] = found[object] = doer;
      start = object + 1;
      continue;
    }
    // The singular is tried as well because stemming takes "investors" past "investor".
    const key = [word, stems[start], word.replace(/s$/, "")].find((k) => KNOWN_WORDS.has(k));
    found[start++] = key === undefined ? undefined : KNOWN_WORDS.get(key);
  }
  return found;
}

/**
 * For each typed word, the need it says by itself or together with its neighbours. It only adds to
 * what the word is found by. Before another word it is no need, but says of what kind that one is:
 * a tax lawyer is a lawyer, and a dog walker no vet.
 */
function needsIn(typed: TypedWord[], stems: string[]): Array<Need | undefined> {
  const found: Array<Need | undefined> = typed.map(() => undefined);
  // Stemming takes "pictures" and "raises" past "picture" and "raise".
  const without = typed.map(({ text }) => text.replace(/ies$/, "y").replace(/(?<=x|ch|sh|ss)es$|(?<=[^s])s$/, ""));
  const stemsWithout = without.map(stemOf);
  const needAt = (start: number, end: number) => {
    const keys = end - start > 1
      ? [stems, stemsWithout].map((words) => words.slice(start, end).join(" "))
      // "Londoners" are of a place, and "the Nordics" are one.
      : KNOWN_WORDS.get(typed[start].text)?.isPlace ? [] : [typed[start].text, stems[start], without[start]];
    return keys.map((key) => SEEN_TO_BY.get(key)).find(Boolean);
  };
  for (let start = 0; start < typed.length; start++) {
    let end = Math.min(start + longestNeed, typed.length);
    while (end > start && !needAt(start, end)) end--;
    if (end === start) continue;
    // "Head of design" has the word that is described after an "of".
    const last = typed.findLastIndex(({ text }, i) => i < end && (i === start || !FTS_STOPWORDS.has(text)));
    if (!describesNext(typed, last)) found.fill(needAt(start, end), start, end);
    start = end - 1;
  }
  return found;
}

function orgStemOf(word: string, stem: string): string | null {
  // "Limited" stems to "limit", and "corps" to "corp".
  if (LEGAL_SUFFIXES.has(word)) return null;
  return [stem, word].map(normalizeCompanyKey).find((key) => key && !LEGAL_SUFFIXES.has(key)) ?? null;
}

readVocabulary();

/**
 * As much of a query as is read, without the word it would end in the middle of. A hundred
 * letters on end are no word but text written without spaces, and those are kept.
 */
function startOf(query: string): string {
  if (query.length <= MAX_LENGTH) return query;
  // Not half of a letter that takes two.
  const start = query.slice(0, MAX_LENGTH).replace(/[\uD800-\uDBFF]$/, "");
  const isCut = /^['’‘&.-]*[\p{L}\p{M}\p{N}]/u.test(query.slice(start.length));
  const rest = isCut ? start.replace(/(?<![\p{L}\p{M}\p{N}'’‘&.-])[\p{L}\p{M}\p{N}'’‘&.-]{1,100}$/u, "") : start;
  return /[\p{L}\p{N}]/u.test(rest) ? rest : start;
}

export function parseSearchRequest(text: string): SearchRequest {
  const query = startOf(text);
  const typed = typedWords(query);
  const stems = typed.map((word) => stemOf(word.text));
  const known = lookUp(typed, stems);
  const needs = needsIn(typed, stems);
  const looksLikeName = mayBeName(typed);
  const inContext = readInContext(typed, known, looksLikeName);
  const forAnyone = asksForAnyone(typed) && { forAnyone: true as const };

  const byStem = new Map<string, RequestWord>();
  const formsOf = new Map<RequestWord, string[][]>();
  const placeNames = new Map<Known, RequestWord[]>();
  typed.forEach(({ text }, i) => {
    const { cue, unsure, inName, isOrg } = inContext[i];
    // Who works at Visa or lives near Covent Garden is asked for by a name.
    const isName = cue && (cue !== "in" || inContext[i - 1]?.cue === "near");
    const need = isName ? undefined : needs[i];
    // "India" as the start of a word would be Indiana.
    const isPlace = known[i]?.isPlace === true && !need;
    // Of "find a job" no word says much, and the need does.
    const isAllLight = need?.asked.includes(" ") && !typed.some((_, j) => needs[j] === need && inContext[j].worth === "full");
    const worth = isAllLight && inContext[i].worth === "light" ? "full" : inContext[i].worth;
    if (worth === "dropped") return;
    // "Law students" asks for no lawyer, nor "photography studios" for a photographer.
    const isKind = (known[i]?.isCraft || text.endsWith("graphy")) && describesNext(typed, i);
    const stem = isPlace ? text : isKind ? withoutEnding(text) : stems[i];
    const isEmployer = isPlace && (cue === "org" || cue === "past" || cue === "alum");
    const state = maybeState(typed, i, known);
    const guessed = state.length > 0 && (!known[i] || isAfterTown(typed, i, known));
    // Who works at Bank of America is not whoever is in New York, but who went to Texas may be in Austin.
    const forms = isKind || (isEmployer && isOrg && !unsure) ? [] : known[i]?.forms ?? state;
    const prefix = !isPlace && !stem.includes(" ") && isStart(stem);
    const others = [...relativesOf(text, stem, prefix), ...forms].filter((form) => form !== text);
    const alts = [...new Set(others)].slice(0, MAX_FORMS);
    const who = need?.who.filter((form) => !alts.includes(form)).slice(0, MAX_FORMS - alts.length) ?? [];
    const alike = whatItStartsLike(text, stem, prefix) ?? (known[i] || need ? undefined : misspelled(text, stem));
    const same = byStem.get(stem);
    if (same && !same.light) {
      if (worth === "light") return;
      // Of "New Mexico, New Jersey or New York" the "new" may be in any of them.
      const lists = [...formsOf.get(same)!, alts];
      formsOf.set(same, lists);
      same.alts = inTurn(lists).filter((form) => form !== same.text);
      if (guessed) same.guessed = true;
      if (same.cue !== (cue ?? undefined)) {
        // "Harper at Harper" is a person as much as a company.
        delete same.cue;
        delete same.unsure;
        delete same.inName;
      } else if (same.unsure && !unsure) {
        // Of "Johnson & Johnson" the first is what "at" was said of, and so the name is.
        delete same.unsure;
        if (inName) same.inName = true;
        else delete same.inName;
      }
      return;
    }
    const word: RequestWord = {
      text,
      stem,
      prefix,
      alts,
      orgStem: orgStemOf(text, stem),
      ...(who.length && { who }),
      ...(who.length && need?.isPlace && { whoLives: true as const }),
      ...(need?.asked.includes(" ") && { need: need.asked }),
      ...(alike && { alike }),
      ...(cue && { cue }),
      ...(worth === "light" && { light: true }),
      ...(cue && unsure && { unsure: true }),
      ...(cue && inName && { inName: true }),
      ...(guessed && { guessed: true }),
    };
    byStem.set(stem, word);
    formsOf.set(word, [alts]);
    const place = isPlace && !isEmployer && known[i];
    if (place) placeNames.set(place, [...(placeNames.get(place) ?? []), word]);
  });
  for (const name of placeNames.values()) {
    if (name.length > 1) for (const word of name) word.share = 1 / name.length;
  }
  // The light words get what room the others leave.
  const all = [...byStem.values()];
  const full = all.filter((word) => !word.light).slice(0, MAX_WORDS);
  const light = all.filter((word) => word.light).slice(0, MAX_WORDS - full.length);
  const words = all.filter((word) => full.includes(word) || light.includes(word));
  if (words.length) return { words, looksLikeName, ...forAnyone };

  // Every word was dropped ("Contact"), so the phrase itself is all there is to go on.
  const phrase = normalizeCompanyKey(query.normalize("NFC"));
  if (!phrase) return { words: [], looksLikeName: false };
  return {
    words: [{ text: phrase, stem: phrase, prefix: false, alts: [], orgStem: orgStemOf(phrase, phrase) }],
    looksLikeName,
    onlyAsking: true,
    ...forAnyone,
  };
}

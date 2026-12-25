/**
 * The order of a people search: how well each person fits what was typed, then a small nudge
 * for who is worth reaching out to.
 *
 * Fit comes from which words matched and where. Meaning can only raise it. Closeness and the
 * user's goals are kept too small to lift anyone past one more matched word.
 *
 * A leaf, like `search-request.ts`: nothing here may import anything that reaches `@/db`.
 */
import { nameTokens } from "@/lib/names/key";
import { isLoneLetter } from "@/lib/search-cues";
import { wordsInFull, type RequestWord, type SearchRequest } from "@/lib/search-request";
import { FTS_STOPWORDS } from "@/lib/search-tokens";
import { DESCRIBES_GRADUATES, partOfOtherJobs } from "@/lib/search-vocabulary";

export type Candidate = {
  id: string;
  /** Per request word, 0 to 1. */
  places: number[];
  /** The best match among chat's extra terms. */
  extra: number;
  /** `nameLikeness`, 0 when the request does not look like a name. */
  likeness: number;
  /** Meaning match. */
  similarity: number | null;
  closeness: number | null;
  goalMatch: number;
  /** Position in the order this one replaces. */
  tieRank: number;
  /** Has nothing of some word, and only sees to what it is. */
  seesTo?: boolean;
};

const NAME_THRESHOLD = 0.6;
/** How like a name its beginning is, and a name typed with an initial. */
const STARTED_NAME = 0.95;
/** A name with every word typed and others besides: only a hair behind the name itself. */
const LONGER_NAME = 0.99;
/** A name alone never quite counts as matching every word. */
const NAME_FIT = 0.98;
/** Similarity below the floor means nothing; this much above it means all it can. */
export const MEANING_FLOOR = 0.25;
const MEANING_RANGE = 0.45;
/** How much of what a person lacks meaning can make up. */
const MEANING_SHARE = 0.5;
const CONTEXT_CAP = 0.12;
/** The lowest place any match gets; the word statement takes its own lowest from here. */
export const WEAKEST_PLACE = 0.6;
/** Keeps context strictly below what the weakest matched word adds. */
const BELOW = 0.99;
/**
 * What a word is worth that only starts like the one typed, as "direction" does like "directors",
 * to whoever has another word of the request: a VP of Art Direction comes before an art teacher,
 * whatever the closeness. That is a third of the context, and the context at most 0.594 of the
 * lightest word (`contextCap`), so it adds less than 0.198 of any word. A goal met as well may tip it.
 */
export const LOOKS_ALIKE = 0.2;
/**
 * And to whoever has none of the words that count in full. That finds them and no more: a Salesforce administrator is
 * not in sales, and comes after an account executive who is found by meaning.
 */
export const ONLY_LOOKS_ALIKE = 0.003;

/** 0 to `max`, with 0 for anything that is not a number. */
const clamp = (value: number | null, max = 1) =>
  value !== null && Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0;

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/**
 * The share of the request's weight the person matched. An extra term may raise one word, the
 * one where that helps most.
 *
 * Each choice is added up in full rather than as a difference from the plain sum, so that
 * rounding can never put someone with a word behind someone without it.
 */
function wordsShare(places: number[], extra: number, weights: number[]): number {
  const w = weights.map((weight) => clamp(weight, Number.MAX_SAFE_INTEGER));
  const total = sum(w);
  if (!total) return 0;
  const p = w.map((_, i) => clamp(places[i] ?? 0));
  const raised = clamp(extra);
  const best = Math.max(...w.map((_, raise) => sum(w.map((weight, i) => weight * (i === raise ? Math.max(p[i], raised) : p[i])))));
  return best / total;
}

const meaningOf = (similarity: number | null) =>
  similarity !== null && Number.isFinite(similarity) ? clamp((similarity - MEANING_FLOOR) / MEANING_RANGE) : 0;

/** The two ways of matching what was typed: by its words, and as a name. */
function matchOf(c: Candidate, weights: number[]): { words: number; named: number } {
  const likeness = clamp(c.likeness);
  return {
    words: wordsShare(c.places, c.extra, weights),
    named: likeness >= NAME_THRESHOLD ? NAME_FIT * likeness : 0,
  };
}

/** Meaning makes up part of what is left, so more of it never takes anything away. */
const withMeaning = (value: number, similarity: number | null) =>
  value + Math.max(0, 1 - value) * MEANING_SHARE * meaningOf(similarity);

export function fitOf(c: Candidate, weights: number[]): number {
  const { words, named } = matchOf(c, weights);
  return withMeaning(Math.max(words, named), c.similarity);
}

/**
 * The most closeness and goals together can add: less than matching one more word. `least` is
 * what the lightest word that counts in full weighs. Measured by a light word instead, context
 * would come to nothing in most sentences, since they have one ("someone *like* a baker").
 */
export function contextCap(weights: number[], least = Math.min(...weights)): number {
  const total = sum(weights.map((weight) => clamp(weight, Number.MAX_SAFE_INTEGER)));
  const one = clamp(least, Number.MAX_SAFE_INTEGER);
  return total ? Math.min(CONTEXT_CAP, (BELOW * WEAKEST_PLACE * one) / total) : CONTEXT_CAP;
}

/**
 * Best first. `least` is as in `contextCap`. Whoever only sees to some word gets no context, or a
 * close vet would come before a dog's owner who matches a little less of the rest. It settles no
 * more than who comes first of those who are equal, after whoever has the word.
 */
export function orderCandidates(
  cs: Candidate[],
  weights: number[],
  useContext: boolean,
  least?: number
): Array<{ id: string; fit: number; score: number }> {
  const cap = useContext ? contextCap(weights, least) : 0;
  // A near name is a guess, so context must not carry it past the name typed in full.
  const nameCap = Math.min(cap, BELOW * (1 - NAME_FIT));
  const rank = (c: Candidate) => (Number.isFinite(c.tieRank) ? c.tieRank : Number.MAX_SAFE_INTEGER);
  return cs
    .map((c) => {
      const { words, named } = matchOf(c, weights);
      const known = useContext ? (2 * clamp(c.goalMatch) + clamp(c.closeness, 100) / 100) / 3 : 0;
      const [context, among] = c.seesTo ? [0, known] : [known, 2];
      const score = withMeaning(Math.max(words + cap * context, named + nameCap * context), c.similarity);
      return { id: c.id, fit: fitOf(c, weights), score, among, likeness: clamp(c.likeness), tieRank: rank(c) };
    })
    .sort((a, b) =>
      b.score - a.score || b.likeness - a.likeness || b.among - a.among || a.tieRank - b.tieRank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(({ id, fit, score }) => ({ id, fit, score }));
}

/**
 * Whoever may be among the first `limit` once all is known of them, where `atBest` is the most
 * that can turn out. More only ever raises somebody, so who comes after `limit` others even at
 * their best is after them in any case, and need not be read about.
 */
export function contenders<C extends Candidate>(
  cs: C[],
  limit: number,
  atBest: (c: C) => Candidate,
  ...[weights, useContext, least]: [weights: number[], useContext: boolean, least?: number]
): C[] {
  if (cs.length <= limit) return cs;
  const last = orderCandidates(cs, weights, useContext, least)[limit - 1].id;
  const order = orderCandidates(cs.map((c) => (c.id === last ? c : atBest(c))), weights, useContext, least).map(({ id }) => id);
  const kept = new Set(order.slice(0, order.indexOf(last) + 1));
  return cs.filter(({ id }) => kept.has(id));
}

/**
 * Lower case without accents. Only the marks Latin, Greek and Cyrillic letters carry are
 * dropped: in Japanese, Thai or Hindi a mark is part of the letter or word.
 */
function fold(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC");
}

/**
 * For goals, which follow the search in keeping the marks that `nameTokens` drops, so that a
 * word in another script is not matched by a different one.
 */
function wordsOf(text: string): string[] {
  return fold(text).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
}

function letterPairs(chars: string[]): string[] {
  return chars.slice(1).map((char, i) => chars[i] + char);
}

/** The Dice coefficient of two words' letter pairs. A one-letter word has none. */
function wordLikeness(a: string, b: string): number {
  if (a === b) return 1;
  const pairs = letterPairs([...a]);
  const others = letterPairs([...b]);
  if (!pairs.length || !others.length) return 0;
  const left = [...others];
  let shared = 0;
  for (const pair of pairs) {
    const at = left.indexOf(pair);
    if (at < 0) continue;
    left.splice(at, 1);
    shared++;
  }
  return (2 * shared) / (pairs.length + others.length);
}

/** Lone letters typed beside a word of a name are initials: the "r" of "priya r". */
function splitInitials(typed: string[]): { parts: string[]; initials: string[] } {
  const parts = typed.filter((word) => !isLoneLetter(word));
  return parts.length ? { parts, initials: typed.filter(isLoneLetter) } : { parts: typed, initials: [] };
}

/** How many of the initials start a word of the name that no other typed word has taken. */
function initialsFound(initials: string[], parts: string[], words: string[]): number {
  const free = [...words];
  for (const part of parts) {
    const alike = free.map((word) => wordLikeness(part, word));
    const best = Math.max(0, ...alike);
    if (best) free.splice(alike.indexOf(best), 1);
  }
  let found = 0;
  for (const initial of initials) {
    const at = free.findIndex((word) => word.startsWith(initial));
    if (at < 0) continue;
    free.splice(at, 1);
    found++;
  }
  return found;
}

/**
 * Whether a name has the parts of it that are not among the words that count in full: an initial,
 * or a surname like Best or More that says nothing elsewhere. Null when there is no such part.
 * The others have to be in it too: "series b" is not asking for a Bob.
 */
export function nameRestMatcher(query: string, words: RequestWord[]): ((name: string) => boolean) | null {
  const { parts, initials } = splitInitials(nameTokens(query));
  const lookedFor = new Set(wordsInFull(words).flatMap((word) => nameTokens(word.text)));
  if (!initials.length && parts.every((part) => lookedFor.has(part))) return null;
  return (name) => {
    const words = nameTokens(name);
    return (
      parts.every((part) => words.some((word) => word.startsWith(part))) &&
      initialsFound(initials, parts, words) === initials.length
    );
  };
}

/** Whether a name is all that was typed, whichever part of it comes first: "Do Thao" for Thao Do. */
export function wholeNameMatcher(query: string): (name: string) => boolean {
  const partsOf = (text: string) => nameTokens(text).sort().join(" ");
  const typed = partsOf(query);
  return (name) => partsOf(name) === typed;
}

/** How much a query reads like this name, 0 to 1, allowing for typos. */
export function nameLikeness(query: string, name: string): number {
  const typed = nameTokens(query);
  const words = nameTokens(name);
  if (!typed.length || !words.length) return 0;
  const whole = typed.join(" ");
  const full = words.join(" ");
  if (whole === full) return 1;
  if ([...whole].length >= 2 && [full, ...words].some((part) => part.startsWith(whole))) return STARTED_NAME;
  const { parts, initials } = splitInitials(typed);
  const alike = sum(parts.map((a) => Math.max(...words.map((b) => wordLikeness(a, b)))));
  if (initials.length) {
    return Math.min(STARTED_NAME, (alike + initialsFound(initials, parts, words)) / typed.length);
  }
  return Math.min(words.length > typed.length ? LONGER_NAME : 1, alike / typed.length);
}

/** Without `notes`, which can be long. Whether they have a goal's words is asked of the database. */
export type PersonText = {
  title?: string | null;
  company?: string | null;
  school?: string | null;
  industry?: string | null;
  location?: string | null;
  howMet?: string | null;
  aiSummary?: string | null;
  tags?: string[];
};

/** Enough words to show a goal fits; a longer goal is not held to all of them. */
const WORDS_TO_MATCH = 3;

/**
 * What a goal's word is worth that only the notes have, beside 1 for one in a title or any other
 * field. "Grew up in Brazil" is why to ask someone about an office there, though not who they are.
 */
const NOTED = 0.5;

/**
 * The words of some fields with a space either side of each, and a bar between fields, so that a
 * phrase is only found within one of them.
 */
function textOf(fields: Array<string | null | undefined>): string {
  // One pass over everything, which is several times quicker than one for each field.
  const words = fold(fields.map((field) => field ?? "").join("|")).replace(/[^\p{L}\p{M}\p{N}|]+/gu, " ");
  return ` ${words.replaceAll("|", " | ")} `;
}

/** What to look for in a text to find one word, by the search's own rule. */
function needlesOf({ text, stem, prefix, alts }: RequestWord): string[] {
  const needle = (term: string, ending = " ") => {
    const phrase = wordsOf(term).join(" ");
    return phrase ? [` ${phrase}${ending}`] : [];
  };
  const [start] = prefix ? needle(stem, "") : [];
  const stemmed = prefix ? [] : [...needle(stem), ...needle(`${stem}s`)];
  const all = [...new Set([...needle(text), ...stemmed, ...alts.flatMap((other) => needle(other))])];
  // Whatever begins with a prefix stem is found by looking for the stem, so is not looked for again.
  return start ? [start, ...all.filter((other) => !other.startsWith(start))] : all;
}

const mentions = (text: string, needles: string[]) => needles.some((needle) => text.includes(needle));

/**
 * `match` gets who it is about and, for each of `words`, "1" if the notes have it (`saidInNotes`).
 * `most` is the most it gives anybody: 0 where there is no goal to meet.
 */
export type GoalMatcher = { words: RequestWord[]; most: 0 | 1; match: (person: PersonText, inNotes?: string) => number };

/**
 * How well a person answers one of the user's goals or projects, 0 to 1. Words the request
 * already has are left out, since fit counts them.
 *
 * What somebody can do for a goal is often only in the notes: who grew up in Brazil, who ran a
 * card launch. The notes are not brought back for it, since a caller may have left them out and
 * the order must not depend on that. The statement that reads the profiles looks for the words.
 *
 * The goals are prepared once, for every person to be checked against.
 */
export function goalMatcher(goals: SearchRequest[], request: SearchRequest): GoalMatcher {
  const prepare = (word: RequestWord) => ({
    word,
    stem: fold(word.stem),
    text: ` ${wordsOf(word.text).join(" ")} `,
    needles: needlesOf(word),
    who: (word.who ?? []).map((one) => [one, ...partOfOtherJobs(one)].map((phrase) => ` ${wordsOf(phrase).join(" ")} `)),
  });
  const asked = wordsInFull(request.words).map(prepare);
  const isAsked = (word: ReturnType<typeof prepare>) =>
    asked.some((other) =>
      other.stem === word.stem || mentions(word.text, other.needles) || mentions(other.text, word.needles));
  // "Find a new job" is little without its light word, and a longer goal does not need them.
  const wordsOfGoal = ({ words }: SearchRequest) => {
    const full = wordsInFull(words);
    return full.length < WORDS_TO_MATCH ? words : full;
  };
  const prepared = goals
    .map((goal) =>
      wordsOfGoal(goal)
        // "IT" as a goal would otherwise find the "it" of any sentence.
        .filter((word) => !FTS_STOPWORDS.has(word.text))
        .map(prepare)
        .filter((word) => !isAsked(word)))
    .filter((words) => words.length);
  const sought = prepared.flat().filter(({ who }) => who.length);
  const [byWork, byHome] = [sought.some(({ word }) => !word.whoLives), sought.some(({ word }) => word.whoLives)];
  // "Got a new dog. Good job on the slides" has nothing to do with finding a new job.
  const forNotes = prepared.flat().filter(({ word }) => !word.light && !DESCRIBES_GRADUATES.has(word.text));
  const placeInNotes = new Map(forNotes.map((word, i) => [word, i]));
  return {
    words: forNotes.map(({ word }) => word),
    most: prepared.length ? 1 : 0,
    match: (person, inNotes = "") => {
      if (!prepared.length) return 0;
      const { title, company, school, industry, location, howMet, aiSummary, tags = [] } = person;
      const text = textOf([title, company, school, industry, location, howMet, aiSummary, ...tags]);
      // Where the search looks for whoever sees to it: what they do in one text, and each tag. Few goals ask for it.
      const textsOf = (...fields: typeof title[]) =>
        textOf([fields.join(" "), ...tags].map((field) => field.replaceAll("|", " "))).split("|");
      const [work, home] = [byWork ? textsOf(title, industry) : [], byHome ? textsOf(location) : []];
      const seesTo = ({ word, who }: (typeof forNotes)[number]) =>
        (word.whoLives ? home : work).some((some) => who.some(([one, ...others]) => some.includes(one) && !mentions(some, others)));
      const worth = (word: (typeof forNotes)[number]) => {
        if (mentions(text, word.needles) || seesTo(word)) return 1;
        return inNotes[placeInNotes.get(word) ?? -1] === "1" ? NOTED : 0;
      };
      return prepared.reduce(
        (best, words) => Math.max(best, Math.min(1, sum(words.map(worth)) / Math.min(WORDS_TO_MATCH, words.length))), 0
      );
    },
  };
}

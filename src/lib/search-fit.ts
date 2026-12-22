/**
 * The order of a people search: how well each person fits what was typed, then a small nudge
 * for who is worth reaching out to.
 *
 * Fit comes from which words matched and where. Meaning can only raise it. Closeness and the
 * user's goals are kept too small to lift anyone past one more matched word.
 *
 * A leaf, like `search-request.ts`: nothing here may import anything that reaches `@/db`.
 */
import type { RequestWord, SearchRequest } from "@/lib/search-request";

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
};

const NAME_THRESHOLD = 0.6;
/** A name alone never quite counts as matching every word. */
const NAME_FIT = 0.98;
/** Similarity below the floor means nothing; this much above it means all it can. */
const MEANING_FLOOR = 0.25;
const MEANING_RANGE = 0.45;
/** How much of what a person lacks meaning can make up. */
const MEANING_SHARE = 0.5;
const CONTEXT_CAP = 0.12;
/** The lowest place any match gets. */
const WEAKEST_PLACE = 0.6;
/** Keeps context strictly below what the weakest matched word adds. */
const BELOW = 0.99;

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

export function fitOf(c: Candidate, weights: number[]): number {
  const likeness = clamp(c.likeness);
  const named = likeness >= NAME_THRESHOLD ? NAME_FIT * likeness : 0;
  const base = Math.max(wordsShare(c.places, c.extra, weights), named);
  return base + (1 - base) * MEANING_SHARE * meaningOf(c.similarity);
}

/** The most closeness and goals together can add. */
export function contextCap(weights: number[]): number {
  const w = weights.map((weight) => clamp(weight, Number.MAX_SAFE_INTEGER));
  const total = sum(w);
  return total ? Math.min(CONTEXT_CAP, (BELOW * WEAKEST_PLACE * Math.min(...w)) / total) : CONTEXT_CAP;
}

export function orderCandidates(
  cs: Candidate[],
  weights: number[],
  useContext: boolean
): Array<{ id: string; fit: number; score: number }> {
  const cap = useContext ? contextCap(weights) : 0;
  const rank = (c: Candidate) => (Number.isFinite(c.tieRank) ? c.tieRank : Number.MAX_SAFE_INTEGER);
  return cs
    .map((c) => {
      const fit = fitOf(c, weights);
      const context = (2 * clamp(c.goalMatch) + clamp(c.closeness, 100) / 100) / 3;
      // Meaning shrinks what one more matched word adds, so it has to shrink context with it.
      const score = fit + (1 - MEANING_SHARE * meaningOf(c.similarity)) * cap * context;
      return { id: c.id, fit, score, tieRank: rank(c) };
    })
    .sort((a, b) => b.score - a.score || a.tieRank - b.tieRank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(({ id, fit, score }) => ({ id, fit, score }));
}

/**
 * Lower case without accents. Only the marks Latin, Greek and Cyrillic letters carry are
 * dropped: in Japanese, Thai or Hindi a mark is part of the letter or word.
 */
function fold(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC");
}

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

/** How much a query reads like this name, 0 to 1, allowing for typos. */
export function nameLikeness(query: string, name: string): number {
  const typed = wordsOf(query);
  const words = wordsOf(name);
  if (!typed.length || !words.length) return 0;
  const whole = typed.join(" ");
  const full = words.join(" ");
  if (whole === full) return 1;
  if ([...whole].length >= 2 && [full, ...words].some((part) => part.startsWith(whole))) return 0.95;
  return sum(typed.map((a) => Math.max(...words.map((b) => wordLikeness(a, b))))) / typed.length;
}

/** Without `notes`: ranking never reads them, so callers need not load them. */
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
 * A person's words with a space either side of each, and a bar between fields and tags, so that
 * a phrase is only found within one of them.
 */
function textOf(person: PersonText): string {
  const { title, company, school, industry, location, howMet, aiSummary, tags = [] } = person;
  const fields = [title, company, school, industry, location, howMet, aiSummary, ...tags];
  return ` ${fields.map((field) => wordsOf(field ?? "").join(" ")).join(" | ")} `;
}

/** The same rule as the search, so that "art" is in "arts" and not in "startup". */
function mentions(text: string, { text: typed, stem, prefix, alts }: RequestWord): boolean {
  const has = (term: string, ending = " ") => {
    const phrase = wordsOf(term).join(" ");
    return phrase !== "" && text.includes(` ${phrase}${ending}`);
  };
  return has(typed) || (prefix ? has(stem, "") : has(stem) || has(`${stem}s`)) || alts.some((alt) => has(alt));
}

/**
 * How well a person answers one of the user's goals or projects, 0 to 1. Words the request
 * already has are left out, since fit counts them.
 */
export function goalMatch(person: PersonText, goals: SearchRequest[], request: SearchRequest): number {
  const asked = new Set(request.words.map((word) => fold(word.stem)));
  const text = textOf(person);
  return goals.reduce((best, goal) => {
    const words = goal.words.filter((word) => !asked.has(fold(word.stem)));
    if (!words.length) return best;
    const matched = words.filter((word) => mentions(text, word)).length;
    return Math.max(best, Math.min(1, matched / Math.min(WORDS_TO_MATCH, words.length)));
  }, 0);
}

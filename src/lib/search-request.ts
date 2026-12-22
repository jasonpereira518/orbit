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
import { FTS_STOPWORDS } from "@/lib/search-tokens";

export type RequestWord = {
  /** As typed, lower case. */
  text: string;
  stem: string;
  /** True when the stem has 4+ letters: match it as a prefix. */
  prefix: boolean;
  /** Short forms, e.g. "venture capital". */
  alts: string[];
  /** The stem as company names are stored; null for "inc", "llc"… */
  orgStem: string | null;
};

export type SearchRequest = { words: RequestWord[]; looksLikeName: boolean };

const MAX_WORDS = 8;
const MAX_NAME_WORDS = 4;

/**
 * Looked up by the word, its stem and its singular. General work vocabulary only, and every
 * value plain lower-case words.
 */
export const SHORT_FORMS: Readonly<Record<string, readonly string[]>> = {
  ai: ["artificial intelligence"],
  ceo: ["chief executive officer"],
  cfo: ["chief financial officer"],
  cio: ["chief information officer"],
  cmo: ["chief marketing officer"],
  coo: ["chief operating officer"],
  cto: ["chief technology officer"],
  hr: ["human resources"],
  ml: ["machine learning"],
  ops: ["operations"],
  pe: ["private equity"],
  phd: ["doctorate"],
  pm: ["product manager", "project manager"],
  pr: ["public relations"],
  qa: ["quality assurance"],
  rag: ["retrieval augmented generation"],
  sre: ["site reliability"],
  swe: ["software engineer"],
  ui: ["user interface"],
  ux: ["user experience"],
  vc: ["venture capital"],
  vp: ["vice president"],
  alum: ["alumni"],
  alumni: ["alum"],
  // One way only: a request is read a word at a time, so "venture capital" is never one key.
  investor: ["venture capital"],
  journalist: ["reporter"],
  reporter: ["journalist"],
  tech: ["technology"],
  technology: ["tech"],
};

/** The words of asking for someone, which say nothing about who. */
export const REQUEST_FILLER: ReadonlySet<string> = new Set([
  "advice", "anyone", "anybody", "best", "connect", "contact", "contacts", "find", "help",
  "intro", "introduce", "introduction", "know", "looking", "meet", "need", "network",
  "people", "person", "please", "recommend", "show", "someone", "somebody", "suggest",
  "talk", "want", "work", "works",
]);

/** Kept apart from `FTS_STOPWORDS`, whose other readers already ignore words this short. */
const SHORT_FILLER: ReadonlySet<string> = new Set([
  "or", "if", "so", "us", "no", "up", "as", "by",
]);

/** A single character of these is often a whole word or name. */
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Marks are left out, so an accent never turns one letter into two. */
function letterCount(word: string): number {
  return [...word.replace(/\p{M}/gu, "")].length;
}

function carriesMeaning(word: string): boolean {
  if (/^\p{L}\p{M}*$/u.test(word) && !UNSPACED_SCRIPT.test(word)) return false;
  return !FTS_STOPWORDS.has(word) && !REQUEST_FILLER.has(word) && !SHORT_FILLER.has(word);
}

function stemOf(word: string): string {
  const cut = word.replace(/(ings?|ers?|ors?|ies|es|ed|s)$/, "");
  return letterCount(cut) >= 4 ? cut : word.replace(/s$/, "");
}

function shortForms(word: string, stem: string): string[] {
  // The singular is tried as well because stemming takes "investors" past "investor".
  const key = [word, stem, word.replace(/s$/, "")].find((k) => Object.hasOwn(SHORT_FORMS, k));
  return key ? [...SHORT_FORMS[key]] : [];
}

function orgStemOf(word: string, stem: string): string | null {
  const key = normalizeCompanyKey(stem);
  // The word is checked too: "limited" stems to "limit".
  if (!key || LEGAL_SUFFIXES.has(word) || LEGAL_SUFFIXES.has(key)) return null;
  return key;
}

export function parseSearchRequest(query: string): SearchRequest {
  // Composed first, so an accent typed as a separate mark reads the same as one that is not.
  const lower = query.toLowerCase().normalize("NFC");
  const typed = lower
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    // A mark on its own, such as the one trailing an emoji, is not a word.
    .filter((t) => /[\p{L}\p{N}]/u.test(t));

  const byStem = new Map<string, RequestWord>();
  for (const text of typed.filter(carriesMeaning)) {
    const stem = stemOf(text);
    if (byStem.has(stem)) continue;
    byStem.set(stem, {
      text,
      stem,
      prefix: letterCount(stem) >= 4,
      alts: shortForms(text, stem),
      orgStem: orgStemOf(text, stem),
    });
  }
  const words = [...byStem.values()].slice(0, MAX_WORDS);

  if (words.length) {
    const nothingDropped = words.length === typed.length;
    return { words, looksLikeName: nothingDropped && typed.length <= MAX_NAME_WORDS };
  }

  // Every word was dropped ("AT&T"), so the phrase itself is all there is to go on.
  const phrase = normalizeCompanyKey(lower);
  if (!phrase) return { words: [], looksLikeName: false };
  return {
    words: [{ text: phrase, stem: phrase, prefix: false, alts: [], orgStem: orgStemOf(phrase, phrase) }],
    looksLikeName: false,
  };
}

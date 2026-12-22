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
  /** Other ways of saying it: "venture capital" for "vc", or "vc" for that phrase typed out. */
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

/**
 * Words of asking that are also ordinary parts of names, as in "Mark Best" or "Network
 * Solutions". They are still dropped as words, but do not stop a query reading as a name.
 */
const FOUND_IN_NAMES: ReadonlySet<string> = new Set([
  "best", "connect", "contact", "network", "show", "work", "works",
]);

/** Ends in "s" without being a plural. */
const NOT_PLURAL: ReadonlySet<string> = new Set(["news"]);

/** A word, with any contraction stuck to the end of it: "who've", "wouldn't've". */
const WORD =
  /([\p{L}\p{M}\p{N}]+)((?:(?:(?<=n)['’‘]t|['’‘](?:ve|re|ll|d|m|s))(?![\p{L}\p{M}\p{N}]))*)/giu;

/** A single character of these is often a whole word or name. */
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Marks are left out, so an accent never turns one letter into two. */
function letterCount(word: string): number {
  return [...word.replace(/\p{M}/gu, "")].length;
}

type TypedWord = {
  text: string;
  /** What is left of "don't" or "isn't": not a word anyone meant. */
  negated: boolean;
  /** Typed as "IT" among lower-case words, or first: the field rather than the pronoun. */
  field: boolean;
};

function typedWords(query: string): TypedWord[] {
  // Composed first, so an accent typed as a separate mark reads the same as one that is not.
  const composed = query.normalize("NFC");
  const mixedCase = /\p{Ll}/u.test(composed);
  return [...composed.matchAll(WORD)]
    // A mark on its own, such as the one trailing an emoji, is not a word.
    .filter(([, word]) => /[\p{L}\p{N}]/u.test(word))
    .map(([, word, ending], i) => {
      const text = word.toLowerCase().normalize("NFC");
      return {
        text,
        negated: /['’‘]t/i.test(ending),
        field: text === "it" && (i === 0 || (word === "IT" && mixedCase)),
      };
    });
}

function carriesMeaning({ text, negated, field }: TypedWord): boolean {
  if (negated) return false;
  if (field) return true;
  if (/^\p{L}\p{M}*$/u.test(text) && !UNSPACED_SCRIPT.test(text)) return false;
  return !FTS_STOPWORDS.has(text) && !REQUEST_FILLER.has(text) && !SHORT_FILLER.has(text);
}

function countsAgainstName({ text, negated }: TypedWord): boolean {
  if (negated) return true;
  return !FOUND_IN_NAMES.has(text) && (FTS_STOPWORDS.has(text) || REQUEST_FILLER.has(text));
}

function stemOf(word: string): string {
  // "business" and "process" keep their last "s", and no other ending can follow one.
  if (word.endsWith("ss") || NOT_PLURAL.has(word)) return word;
  const cut = word.replace(/(ings?|ers?|ors?|ies|es|ed|s)$/, "");
  if (letterCount(cut) >= 4) return cut;
  // A short word ending in "s" is a plural only if enough is left ("labs"), or what is left
  // is a known short form ("vcs"). Otherwise it is the word itself: "aws", "gas", "ios".
  const singular = word.replace(/s$/, "");
  return letterCount(singular) >= 3 || Object.hasOwn(SHORT_FORMS, singular) ? singular : word;
}

function shortForms(word: string, stem: string): string[] {
  // The singular is tried as well because stemming takes "investors" past "investor".
  const key = [word, stem, word.replace(/s$/, "")].find((k) => Object.hasOwn(SHORT_FORMS, k));
  return key ? [...SHORT_FORMS[key]] : [];
}

/**
 * For each typed word, the short forms of any phrase it is part of, so that "venture capital"
 * typed in full also finds a profile that says "VC". Words are compared on their stems, since
 * people mostly type the plural ("product managers"). They are read before any is dropped, so
 * a phrase with something in between is not that phrase.
 */
function phraseForms(typed: TypedWord[]): string[][] {
  const found = typed.map((): string[] => []);
  const stems = typed.map((word) => stemOf(word.text));
  for (const [key, values] of Object.entries(SHORT_FORMS)) {
    for (const value of values) {
      const phrase = value.split(" ").map(stemOf);
      if (phrase.length < 2) continue;
      for (let start = 0; start + phrase.length <= typed.length; start++) {
        if (!phrase.every((stem, i) => stems[start + i] === stem)) continue;
        for (let i = 0; i < phrase.length; i++) found[start + i].push(key);
      }
    }
  }
  return found;
}

function orgStemOf(word: string, stem: string): string | null {
  const key = normalizeCompanyKey(stem);
  // The word is checked too: "limited" stems to "limit".
  if (!key || LEGAL_SUFFIXES.has(word) || LEGAL_SUFFIXES.has(key)) return null;
  return key;
}

export function parseSearchRequest(query: string): SearchRequest {
  const typed = typedWords(query);
  const forms = phraseForms(typed);
  const looksLikeName = typed.length <= MAX_NAME_WORDS && !typed.some(countsAgainstName);

  const byStem = new Map<string, RequestWord>();
  typed.forEach((word, i) => {
    if (!carriesMeaning(word)) return;
    const { text } = word;
    const stem = stemOf(text);
    const kept = byStem.get(stem);
    if (kept) {
      kept.alts = [...new Set([...kept.alts, ...forms[i]])];
      return;
    }
    byStem.set(stem, {
      text,
      stem,
      prefix: letterCount(stem) >= 4,
      alts: [...new Set([...shortForms(text, stem), ...forms[i]])],
      orgStem: orgStemOf(text, stem),
    });
  });
  const words = [...byStem.values()].slice(0, MAX_WORDS);
  if (words.length) return { words, looksLikeName };

  // Every word was dropped ("AT&T"), so the phrase itself is all there is to go on.
  const phrase = normalizeCompanyKey(query.normalize("NFC"));
  if (!phrase) return { words: [], looksLikeName: false };
  return {
    words: [{ text: phrase, stem: phrase, prefix: false, alts: [], orgStem: orgStemOf(phrase, phrase) }],
    looksLikeName,
  };
}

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

/**
 * What the small words before a word say it is, for a match in the right place to count for more:
 * - `org`, somewhere people belong, and not a person: "at Harper", "went to Brown".
 * - `in`, a place or a field, and not a person: "in Paris", "in sales".
 * - `near`, a place: "near Paris", "based in Paris".
 * - `past`, somewhere people no longer are: "used to work at Harper", "ex-Harper".
 */
export type Cue = "org" | "in" | "near" | "past";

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
  cue?: Cue;
};

export type SearchRequest = {
  words: RequestWord[];
  looksLikeName: boolean;
  /** Every word was one of asking, so `words` holds only the whole phrase, which few would match. */
  onlyAsking?: true;
};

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
  // Other forms of the same.
  "connected", "connecting", "connection", "connections", "finding", "helped", "helpful",
  "helping", "helps", "introductions", "intros", "knew", "meeting", "meets", "met", "needed",
  "needs", "recommendation", "recommendations", "recommended", "suggestion", "suggestions",
  "talking", "wanted", "wants", "worked", "working",
  // Getting hold of someone, and what for.
  "answer", "answers", "ask", "asking", "chat", "chatting", "discuss", "feedback", "get", "got",
  "learn", "look", "looks", "question", "questions", "reach", "remember", "see", "seeking",
  "speak", "speaks", "tell", "think", "trying", "understand", "understands",
  // Someone good at it, or fond of it.
  "able", "enjoy", "enjoys", "good", "great", "interested", "knowledgeable", "like", "likes",
  "love", "loves", "relevant", "right", "skilled", "top", "useful", "willing", "worth",
  // Whoever it is.
  "called", "everybody", "everyone", "folks", "guys", "individuals", "list", "named", "nobody",
  "whoever", "whos",
]);

/**
 * Said of any job, company or place, or joining a sentence together. Apart from the words of
 * asking because no company is called one of these: "at Focus" is one, "at a company" is not.
 */
export const GENERAL_WORDS: ReadonlySet<string> = new Set([
  "associated", "attended", "attends", "background", "based", "companies", "company", "degree",
  "department", "doing", "done", "employee", "employees", "employer", "employers", "experience", "experienced", "expert",
  "expertise", "experts", "firm", "firms", "goes", "going", "gone", "graduated", "handles",
  "industries", "industry", "involved", "job", "jobs", "joined", "lived", "lives", "located",
  "organisation", "organisations", "organization", "organizations", "position", "positions",
  "profession", "professionals", "region", "related", "responsible", "role", "roles", "sector",
  "specialise", "specialised", "specialises", "specialising", "specialize", "specialized",
  "specializes", "specializing", "studied", "team", "use", "uses", "using", "went", "years",
  "about", "actually", "after", "again", "all", "already", "also", "always", "am", "among",
  "another", "any", "anything", "anywhere", "because", "before", "between", "both", "currently",
  "during", "each", "either", "else", "elsewhere", "even", "ever", "every", "everything", "few",
  "he", "her", "here", "him", "his", "into", "just", "kind", "kinds", "lately", "lot", "lots",
  "many", "maybe", "might", "more", "most", "much", "must", "near", "nearby", "not", "now",
  "often", "only", "other", "others", "perhaps", "previously", "really", "recently", "regarding",
  "several", "she", "some", "something", "somewhere", "sort", "sorts", "still", "stuff", "such",
  "than", "then", "there", "thing", "things", "through", "today", "too", "until", "usually",
  "very", "via", "while", "within", "without",
]);

const DETERMINERS: ReadonlySet<string> = new Set(["a", "an", "any", "every", "some", "that", "the", "this"]);
const PRONOUNS: ReadonlySet<string> = new Set(["he", "i", "it", "she", "that", "they", "this", "we", "which", "who", "you"]);
const WHERE: ReadonlySet<string> = new Set(["around", "at", "by", "here", "in", "near", "nearby", "there"]);

/** Words that say nothing only right after one of these: "the guy who", "who will be", "in charge". */
const FILLER_AFTER: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["charge", new Set(["in"])],
  ["gal", DETERMINERS],
  ["girl", DETERMINERS],
  ["guy", DETERMINERS],
  ["lady", DETERMINERS],
  ["living", new Set(["a"])],
  ["man", DETERMINERS],
  ["may", PRONOUNS],
  ["one", new Set(["the"])],
  ["touch", new Set(["in"])],
  ["will", PRONOUNS],
  ["woman", DETERMINERS],
]);

/** The same, right before one of these: "lives in", and not "live music". */
const FILLER_BEFORE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["call", new Set(["about", "for", "if", "when"])],
  ["catch", new Set(["up"])],
  ["focus", new Set(["on"])],
  ["focused", new Set(["on"])],
  ["focuses", new Set(["on"])],
  ["focusing", new Set(["on"])],
  ["go", new Set(["to"])],
  ["live", WHERE],
  ["living", WHERE],
  ["out", new Set(["to"])],
  ["turn", new Set(["to"])],
]);

/** "The wine space", "the Boston area": after a field or a place these add nothing to it. */
const KIND_OF_PLACE: ReadonlySet<string> = new Set(["area", "arena", "field", "scene", "space", "world"]);

/** Kept apart from `FTS_STOPWORDS`, whose other readers already ignore words this short. */
const SHORT_FILLER: ReadonlySet<string> = new Set([
  "or", "if", "so", "us", "no", "up", "as", "by",
]);

/**
 * Words of asking that are also ordinary parts of names, as in "Mark Best" or "Network
 * Solutions". They are still dropped as words, but do not stop a query reading as a name.
 */
const FOUND_IN_NAMES: ReadonlySet<string> = new Set([
  "best", "connect", "contact", "good", "he", "jobs", "kind", "list", "love", "network", "see",
  "show", "still", "work", "works", "worth",
]);

/** "Works for", "went to", "lives in" and "moved to": the verb decides what the next word means. */
const WORKING: ReadonlySet<string> = new Set(["intern", "interned", "work", "worked", "working", "works"]);
const GOING: ReadonlySet<string> = new Set(["go", "goes", "going", "gone", "went"]);
const BELONGING: ReadonlySet<string> = new Set(["attended", "attends", "joined"]);
const EMPLOYERS: ReadonlySet<string> = new Set(["companies", "employers", "firms", "organisations", "organizations"]);
const LIVING: ReadonlySet<string> = new Set(["based", "live", "lived", "lives", "living", "located"]);
const MOVING: ReadonlySet<string> = new Set(["moved", "moving", "relocated", "relocating"]);

/** Said of somewhere people no longer are. "Used to" and "left" are read by `endsWhatFollows`. */
const NO_LONGER: ReadonlySet<string> = new Set(["ex", "former", "formerly", "previously"]);
/** At the end these say the same of everything before them: "who was at Harper before?" */
const NO_LONGER_LAST: ReadonlySet<string> = new Set(["before", "formerly", "previously"]);
const NOT_A_VERB_AFTER: ReadonlySet<string> = new Set(["at", "for", "from", "in", "of", "on", "the", "to"]);
/** What comes after one of these is true today. */
const TODAY: ReadonlySet<string> = new Set(["currently", "now", "that", "which", "who"]);
/** "Former manager" says how the user knows someone, and may well be in their notes. */
const KNOWN_FROM: ReadonlySet<string> = new Set([
  "boss", "classmate", "client", "colleague", "coworker", "flatmate", "manager", "neighbor", "neighbour", "roommate",
  "teammate",
]);
/** What is said of a word holds past these: "at the University of Sterling", "in greater Boston". */
const JOINING: ReadonlySet<string> = new Set(["a", "an", "and", "both", "either", "greater", "of", "or", "the"]);

/** Ends in "s" without being a plural. */
const NOT_PLURAL: ReadonlySet<string> = new Set(["news"]);

/**
 * A word, with any contraction stuck to the end of it: "who've", "wouldn't've". Letters joined by
 * an ampersand are one word, since each means nothing alone: "AT&T", "R&D".
 */
const WORD =
  /((?<![\p{L}\p{M}\p{N}])[\p{L}\p{N}]{1,2}(?:&[\p{L}\p{N}]{1,2})+(?![\p{L}\p{M}\p{N}&])|[\p{L}\p{M}\p{N}]+)((?:(?:(?<=n)['’‘]t|['’‘](?:ve|re|ll|d|m|s))(?![\p{L}\p{M}\p{N}]))*)/giu;

/** "U.S." or "Ph.D.", and also "J.R.", which `withoutDots` leaves alone. */
const DOTTED = /(?<![\p{L}\p{M}\p{N}])(?:\p{L}{1,2}\.)+\p{L}{1,2}(?![\p{L}\p{M}\p{N}])\.?/gu;

/** A single character of these is often a whole word or name. */
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Marks are left out, so an accent never turns one letter into two. */
function letterCount(word: string): number {
  return [...word.replace(/\p{M}/gu, "")].length;
}

/** An initial, say. In a script without spaces one character is often a whole word. */
export function isLoneLetter(word: string): boolean {
  return /^\p{L}\p{M}*$/u.test(word) && !UNSPACED_SCRIPT.test(word);
}

type TypedWord = {
  text: string;
  /** What is left of "don't" or "isn't": not a word anyone meant. */
  negated: boolean;
  /** A pronoun typed as a name for something: IT the field, or the US. */
  notPronoun: boolean;
  /** Part of a longer word, as "in" is of "in-house" and "ex" of "ex-Harper". */
  hyphened: boolean;
};

/** An abbreviation as it is listed here, which is without its dots. */
function withoutDots(typed: string): string {
  return typed.replace(DOTTED, (match) => {
    const letters = match.replaceAll(".", "");
    const word = letters.toLowerCase();
    return word === "us" || Object.hasOwn(SHORT_FORMS, word) ? `${letters.toUpperCase()} ` : match;
  });
}

function typedWords(query: string): TypedWord[] {
  // Composed first, so an accent typed as a separate mark reads the same as one that is not.
  const composed = withoutDots(query.normalize("NFC"));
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
      notPronoun:
        (text === "it" && (i === 0 || inCapitals)) ||
        (text === "us" && (inCapitals || found[i - 1]?.[1].toLowerCase() === "the")),
      hyphened: composed[index - 1] === "-" || composed[index + length] === "-",
    };
  });
}

function carriesMeaning(typed: TypedWord[], i: number): boolean {
  const { text, negated, notPronoun } = typed[i];
  if (negated) return false;
  if (notPronoun) return true;
  if (isLoneLetter(text) || FTS_STOPWORDS.has(text) || REQUEST_FILLER.has(text)) return false;
  if (GENERAL_WORDS.has(text) || SHORT_FILLER.has(text)) return false;
  return !FILLER_AFTER.get(text)?.has(typed[i - 1]?.text) && !FILLER_BEFORE.get(text)?.has(typed[i + 1]?.text);
}

/** What the words around the word at `i` say of those after it, or null when it is no such word. */
function cueOf(typed: TypedWord[], i: number): Cue | null {
  if (typed[i].hyphened) return null;
  const before = typed[i - 1]?.text ?? "";
  switch (typed[i].text) {
    case "at":
    case "from":
      return "org";
    case "for":
      return WORKING.has(before) ? "org" : null;
    case "to":
      return GOING.has(before) ? "org" : MOVING.has(before) ? "near" : null;
    case "in":
      return LIVING.has(before) ? "near" : "in";
    case "around":
      return "in";
    case "near":
      return "near";
    case "like":
      return EMPLOYERS.has(before) ? "org" : null;
    default:
      return BELONGING.has(typed[i].text) && (typed[i + 1]?.text ?? "in") !== "in" ? "org" : null;
  }
}

/**
 * Whether the word at `i` says that what follows is over. Not when what follows is a job or
 * someone the user knows: nothing records those as past, but notes do ("Former teacher"), so
 * there "former" is a word to look for.
 */
function endsWhatFollows(typed: TypedWord[], i: number, isKnown: (i: number) => boolean): boolean {
  const { text, hyphened } = typed[i];
  const next = typed[i + 1];
  if (!next) return false;
  if (text === "used") return next.text === "to";
  // "Who left Harper", and neither "Left Field Labs" nor "the left bank".
  if (text === "left") return i > 0 && !hyphened && !NOT_A_VERB_AFTER.has(typed[i - 1].text) && carriesMeaning(typed, i + 1);
  if (!NO_LONGER.has(text) || ["my", "our"].includes(typed[i - 1]?.text)) return false;
  const subject = typed.findIndex((word, at) => at > i && !JOINING.has(word.text));
  return subject < 0 || !(KNOWN_FROM.has(typed[subject].text.replace(/(?<!s)s$/, "")) || isKnown(subject));
}

/**
 * For each typed word, whether it is one to look for, and what the words before it say of it.
 * `isKnown` tells a word of `SHORT_FORMS`, a job or a field, from a name, and `inPhrase` a word
 * that is part of such a phrase, which it is not dropped from: "user experience".
 */
function readInContext(
  typed: TypedWord[],
  isKnown: (i: number) => boolean,
  inPhrase: (i: number) => boolean
): Array<{ kept: boolean; cue: Cue | null }> {
  const last = typed.length - 1;
  const endsInPast = last > 0 && NO_LONGER_LAST.has(typed[last].text);
  let cue: Cue | null = null;
  /** Set while what is told is over, as after "used to". */
  let over = endsInPast;
  /** The last word that mattered was "at", or "for" after "works". */
  let right = false;
  let keptLast = false;
  return typed.map(({ text }, i) => {
    const afterKept = keptLast;
    keptLast = false;
    if (endsWhatFollows(typed, i, isKnown)) {
      over = true;
      cue = text === "used" ? null : "past";
      return { kept: false, cue: null };
    }
    if (TODAY.has(text) && !endsInPast) {
      over = false;
      cue = null;
    }
    const given = over && text === "of" ? "org" : cueOf(typed, i);
    if (given) {
      // Where someone used to live is not where they are, and nothing says so but their notes.
      cue = !over ? given : given === "org" ? "past" : null;
      right = text === "at" || text === "for";
      return { kept: false, cue: null };
    }
    // One side of "near Paris and sells insurance" is no place.
    if (JOINING.has(text) && !(text === "and" && cue === "near")) return { kept: false, cue: null };
    // "At Best Buy": nobody asks for anyone's best there, or their contact.
    const named = right && REQUEST_FILLER.has(text) && text !== "work";
    right = false;
    const adds = !(afterKept && (cue === "in" || cue === "near") && KIND_OF_PLACE.has(text));
    const kept = inPhrase(i) || ((named || (carriesMeaning(typed, i) && adds)) && !(endsInPast && i === last));
    if (!kept) cue = null;
    keptLast = kept;
    // "Bristol-based": a place, unless it is "plant-based", so nothing else is worth less for it.
    const isBase = typed[i + 1]?.text === "based" && !WHERE.has(typed[i + 2]?.text);
    return { kept, cue: cue ?? (isBase ? "in" : null) };
  });
}

function countsAgainstName({ text, negated }: TypedWord): boolean {
  if (negated) return true;
  return !FOUND_IN_NAMES.has(text) && (FTS_STOPWORDS.has(text) || REQUEST_FILLER.has(text) || GENERAL_WORDS.has(text));
}

function stemOf(word: string): string {
  if (word.includes(" ")) return word;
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
  const stems = typed.map((word) => stemOf(word.text));
  const inPhrase = (i: number) => forms[i].length > 0;
  const isKnown = (i: number) => inPhrase(i) || shortForms(typed[i].text, stems[i]).length > 0;
  const inContext = readInContext(typed, isKnown, inPhrase);

  const byStem = new Map<string, RequestWord>();
  typed.forEach(({ text }, i) => {
    const { kept, cue } = inContext[i];
    if (!kept) return;
    const stem = stems[i];
    const same = byStem.get(stem);
    if (same) {
      same.alts = [...new Set([...same.alts, ...forms[i]])];
      // "Harper at Harper" is a person as much as a company.
      if (same.cue !== (cue ?? undefined)) delete same.cue;
      return;
    }
    byStem.set(stem, {
      text,
      stem,
      prefix: !stem.includes(" ") && letterCount(stem) >= 4,
      alts: [...new Set([...shortForms(text, stem), ...forms[i]])],
      orgStem: orgStemOf(text, stem),
      ...(cue && { cue }),
    });
  });
  const words = [...byStem.values()].slice(0, MAX_WORDS);
  if (words.length) return { words, looksLikeName };

  // Every word was dropped ("Contact"), so the phrase itself is all there is to go on.
  const phrase = normalizeCompanyKey(query.normalize("NFC"));
  if (!phrase) return { words: [], looksLikeName: false };
  return {
    words: [{ text: phrase, stem: phrase, prefix: false, alts: [], orgStem: orgStemOf(phrase, phrase) }],
    looksLikeName,
    onlyAsking: true,
  };
}

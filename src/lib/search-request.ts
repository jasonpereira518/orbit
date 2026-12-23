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
import { PLACES_IN, SAME_PLACE, SAME_ROOT, SAME_WORK, WIDER_WORK } from "@/lib/search-vocabulary";

/**
 * What the small words before a word say it is, for a match in the right place to count for more:
 * - `org`, somewhere people belong, and not a person: "at Harper", "went to Brown".
 * - `in`, a place or a field, and not a person: "in Paris", "in sales".
 * - `near`, a place: "near Paris", "based in Paris".
 * - `past`, somewhere people no longer are: "used to work at Harper", "ex-Harper".
 * - `alum`, somewhere people once were, and may be still: "Harper alumni", "went to Harper".
 */
export type Cue = "org" | "in" | "near" | "past" | "alum";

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
  /** A place that is only part of a longer name, as in "at Bank of America" and "Boston College alumni". */
  inName?: true;
};

export type SearchRequest = {
  words: RequestWord[];
  looksLikeName: boolean;
  /** Every word was dropped, so `words` holds only the whole phrase, which few would match. */
  onlyAsking?: true;
};

const MAX_WORDS = 8;
/** Far more than anyone types. A pasted page is read no further, or it would take seconds. */
const MAX_LENGTH = 1000;
const MAX_NAME_WORDS = 4;

/** The words of asking for someone, which say nothing about who. These are not looked for. */
export const REQUEST_FILLER: ReadonlySet<string> = new Set([
  "advice", "anyone", "anybody", "best", "connect", "contact", "contacts", "find", "help",
  "intro", "introduce", "introduction", "know", "looking", "meet", "need", "network",
  "people", "person", "please", "recommend", "show", "someone", "somebody", "suggest",
  "talk", "want", "work", "works",
]);

/**
 * Words that mostly say nothing: said of any job, company or place, of asking, or joining a
 * sentence together. Each is also part of some name or title ("Via", "Associated Bank",
 * "experience designer"), so they are looked for lightly rather than dropped.
 */
export const GENERAL_WORDS: ReadonlySet<string> = new Set([
  // Asking
  "connected", "connecting", "connection", "connections", "finding", "helped", "helpful",
  "helping", "helps", "introductions", "intros", "knew", "meeting", "meets", "met", "needed",
  "needs", "recommendation", "recommendations", "recommended", "suggestion", "suggestions",
  "talking", "wanted", "wants", "worked", "working",
  // Getting hold of someone, and what for.
  "answer", "answers", "ask", "asking", "chat", "chatting", "discuss", "feedback", "get", "got",
  "learn", "look", "looks", "name", "question", "questions", "reach", "remember", "see", "seeking",
  "speak", "speaks", "tell", "think", "trying", "understand", "understands",
  // Someone good at it, or fond of it.
  "able", "enjoy", "enjoys", "good", "great", "interested", "knowledgeable", "like", "likes",
  "love", "loves", "relevant", "right", "skilled", "top", "useful", "willing", "worth",
  // Whoever it is.
  "called", "everybody", "everyone", "folks", "guys", "individuals", "list", "named", "nobody",
  "whoever", "whos",
  // Any job, company or place
  "associated", "attended", "attends", "background", "based", "companies", "company", "degree",
  "department", "doing", "done", "employee", "employees", "employer", "employers", "experience",
  "experienced", "expert", "expertise", "experts", "firm", "firms", "goes", "going", "gone",
  "graduated", "handles", "industries", "industry", "involved", "job", "jobs", "joined", "lived",
  "lives", "located",
  "organisation", "organisations", "organization", "organizations", "position", "positions",
  "profession", "professionals", "region", "related", "responsible", "role", "roles", "sector",
  "specialise", "specialised", "specialises", "specialising", "specialize", "specialized",
  "specializes", "specializing", "studied", "team", "use", "uses", "using", "went", "years",
  "about", "actually", "after", "again", "all", "already", "also", "always", "am", "among",
  "another", "any", "anything", "anywhere", "because", "before", "between", "both", "currently",
  "during", "each", "either", "else", "elsewhere", "even", "ever", "every", "everything", "few",
  "he", "her", "here", "him", "his", "into", "just", "kind", "kinds", "lately", "lot", "lots",
  "many", "maybe", "might", "more", "most", "much", "must", "near", "nearby", "not", "now",
  "often", "only", "other", "others", "own", "perhaps", "previously", "really", "recently",
  "regarding", "several", "she", "some", "something", "somewhere", "sort", "sorts", "still", "stuff", "such",
  "than", "then", "there", "thing", "things", "through", "today", "too", "until", "usually",
  "very", "via", "while", "within", "without",
]);

/** General words that start no name even right after "at" or "left": "at another firm", "left recently". */
const STARTS_NO_NAME: ReadonlySet<string> = new Set([
  "a", "after", "all", "already", "an", "another", "any", "before", "both", "each", "either", "elsewhere", "every", "few",
  "here", "lately", "many", "more", "most", "much", "now", "other", "others", "recently", "several", "some", "such", "that",
  "the", "there", "this", "today",
]);

const DETERMINERS: ReadonlySet<string> = new Set(["a", "an", "any", "every", "some", "that", "the", "this"]);
const PRONOUNS: ReadonlySet<string> = new Set(["he", "i", "it", "she", "that", "they", "this", "we", "which", "who", "you"]);
const WHERE: ReadonlySet<string> = new Set(["around", "at", "by", "here", "in", "near", "nearby", "there"]);

/** General words only right after one of these: "the guy who", "who will be", "in charge". */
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

/** "The wine space", "the Boston area": after a field or a place these add little to it. */
const KIND_OF_PLACE: ReadonlySet<string> = new Set(["area", "arena", "field", "scene", "space", "world"]);

/** Kept apart from `FTS_STOPWORDS`, whose other readers already ignore words this short. */
const SHORT_FILLER: ReadonlySet<string> = new Set([
  "or", "if", "so", "us", "no", "up", "as", "by",
]);

/** Words of asking that can be all there is of a name: "Contact" is a company. */
const NAMES_ALONE: ReadonlySet<string> = new Set(["best", "connect", "contact", "network", "show", "work", "works"]);
/** Words of asking that nobody and nothing is called. The others are also names: "Mark Best", "Help Scout". */
const NEVER_A_NAME: ReadonlySet<string> = new Set([
  "anybody", "anyone", "contacts", "introduce", "introduction", "please", "recommend", "somebody", "someone", "suggest",
]);
/** "Find designers" is asking, and "Ann Need" is a name. */
const STARTS_ASKING: ReadonlySet<string> = new Set(["find", "know", "need", "want"]);
/** Beside a company these are more often what is asked of it: "who at Quill works in sales". */
const VERBS_OF_ASKING: ReadonlySet<string> = new Set(["find", "know", "looking", "meet", "need", "want", "work", "works"]);
/** The others may be part of its name: "Best Buy", "Harbor Network". */
const isNounOfAsking = (text: string) => REQUEST_FILLER.has(text) && !NEVER_A_NAME.has(text) && !VERBS_OF_ASKING.has(text);

/** "Works for", "went to", "lives in" and "moved to": the verb decides what the next word means. */
const WORKING: ReadonlySet<string> = new Set(["intern", "interned", "work", "worked", "working", "works"]);
const GOING: ReadonlySet<string> = new Set(["go", "goes", "going", "gone", "went"]);
const STUDYING: ReadonlySet<string> = new Set(["graduated", "studied"]);
/** "Tufts grads", and "graduates of Tufts". */
const ALUMNI: ReadonlySet<string> = new Set([
  "alum", "alumna", "alumni", "alumnus", "alums", "grad", "grads", "graduate", "graduates",
]);
/** Said of graduates, and of nobody's school: "new grads", "recent Tufts grads". */
const DESCRIBES_GRADUATES: ReadonlySet<string> = new Set([
  "current", "experienced", "fellow", "fresh", "future", "good", "great", "helpful", "interested", "local", "new",
  "recent", "relevant", "skilled", "top", "useful", "young",
]);
/** What someone graduated from or with, and a school only with its name: "college grads". */
const KIND_OF_DEGREE: ReadonlySet<string> = new Set([
  "bachelor", "bachelors", "college", "degree", "doctoral", "master", "masters", "mba", "phd", "school", "undergrad",
  "undergraduate", "university",
]);
const EMPLOYEES: ReadonlySet<string> = new Set(["employee", "employees"]);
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
const NOT_PLURAL: ReadonlySet<string> = new Set(["news", "physics", "sales"]);

/**
 * What is left of these without their ending starts other words: "office", "Juniper", "mental".
 * The forms of them that this misses are in `SAME_ROOT`.
 */
export const KEEPS_ENDING: ReadonlySet<string> = new Set([
  "barber", "cancer", "career", "center", "contractor", "counsellor", "counselor", "customer",
  "director", "engineer", "former", "founder", "house", "housing", "junior", "mentor", "officer",
  "party", "pastor", "plane", "reporter", "senior", "singer", "state", "store", "study", "tailor",
  "trade", "trader", "trading",
]);
/** These start other words as they are: "doctorate", "mechanical", "production", "Salesforce". */
export const WHOLE_WORDS: ReadonlySet<string> = new Set([
  "author", "doctor", "intern", "mechanic", "physics", "product", "sales",
]);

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

/** The words that count in full: all but the light ones, or every one when there are no others. */
export function wordsInFull(words: RequestWord[]): RequestWord[] {
  const full = words.filter((word) => !word.light);
  return full.length ? full : words;
}

/** What the vocabulary has on its single words. */
const KNOWN_WORDS = new Map<string, Known>();

type TypedWord = {
  text: string;
  /** What is left of "don't" or "isn't": not a word anyone meant. */
  negated: boolean;
  /** Typed as the name of something: IT the field, the US, Name.com. */
  isName: boolean;
  /** Part of a longer word, as "in" is of "in-house" and "ex" of "ex-Harper". */
  hyphened: boolean;
};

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
      isName:
        SITE.test(composed.slice(index + length)) ||
        (text === "it" && (i === 0 || inCapitals)) ||
        (text === "us" && (inCapitals || found.length === 1 || found[i - 1]?.[1].toLowerCase() === "the")),
      hyphened: composed[index - 1] === "-" || composed[index + length] === "-",
    };
  });
}

type Worth = "dropped" | "light" | "full";

/** What the word at `i` is worth looking for, whatever is said of it. */
function worthOf(typed: TypedWord[], i: number): Worth {
  const { text, negated, isName } = typed[i];
  if (negated) return "dropped";
  if (isName) return "full";
  if (isLoneLetter(text) || FTS_STOPWORDS.has(text) || REQUEST_FILLER.has(text) || SHORT_FILLER.has(text)) return "dropped";
  const isGeneral =
    // "The Met" is a museum.
    (GENERAL_WORDS.has(text) && !(text === "met" && typed[i - 1]?.text === "the")) ||
    FILLER_AFTER.get(text)?.has(typed[i - 1]?.text) ||
    FILLER_BEFORE.get(text)?.has(typed[i + 1]?.text);
  return isGeneral ? "light" : "full";
}

const carriesMeaning = (typed: TypedWord[], i: number) => worthOf(typed, i) === "full";

/** The "Inc" of "Via Inc", which few people write and company names are stored without. */
const isSuffix = (typed: TypedWord[], i: number) =>
  i > 0 && i < typed.length && LEGAL_SUFFIXES.has(typed[i].text) && !GENERAL_WORDS.has(typed[i].text) && !FTS_STOPWORDS.has(typed[i - 1].text);

/** What the words around the word at `i` say of those after it, or null when it is no such word. */
function cueOf(typed: TypedWord[], i: number): Cue | null {
  if (typed[i].hyphened) return null;
  const before = typed[i - 1]?.text ?? "";
  switch (typed[i].text) {
    case "at":
    case "from":
      return STUDYING.has(before) || ALUMNI.has(before) ? "alum" : "org";
    case "for":
      return WORKING.has(before) ? "org" : null;
    case "to":
      return GOING.has(before) ? "alum" : MOVING.has(before) ? "near" : null;
    case "attended":
      return "alum";
    case "joined":
      return (typed[i + 1]?.text ?? "in") !== "in" ? "org" : null;
    case "in":
      return LIVING.has(before) ? "near" : "in";
    case "around":
      return "in";
    case "near":
      // "Near Protocol employees" are not people nearby.
      return i === 0 && (EMPLOYEES.has(typed.at(-1)!.text) || ALUMNI.has(typed.at(-1)!.text)) ? null : "near";
    case "like":
      return EMPLOYERS.has(before) ? "org" : null;
    default:
      return ALUMNI.has(typed[i].text) && typed[i + 1]?.text === "of" ? "alum" : null;
  }
}

/**
 * Whether the word at `i` says that what follows is over. Not when what follows is a job or
 * someone the user knows: nothing records those as past, but notes do ("Former teacher"), so
 * there "former" is a word to look for.
 */
function endsWhatFollows(typed: TypedWord[], i: number, known: Array<Known | undefined>): boolean {
  const { text, hyphened } = typed[i];
  const next = typed[i + 1];
  if (!next) return false;
  if (text === "used") return next.text === "to";
  // "Who left Harper", and neither "Left Field Labs" nor "the left bank".
  if (text === "left") return i > 0 && !hyphened && !NOT_A_VERB_AFTER.has(typed[i - 1].text) && worthOf(typed, i + 1) !== "dropped";
  if (!NO_LONGER.has(text) || ["my", "our"].includes(typed[i - 1]?.text)) return false;
  const subject = typed.findIndex((word, at) => at > i && !JOINING.has(word.text));
  return subject < 0 || !(KNOWN_FROM.has(typed[subject].text.replace(/(?<!s)s$/, "")) || (known[subject] && !known[subject].isPlace));
}

/** The place at `i` goes on into a name that is no place: Durham University, the Berlin team. */
function startsLongerName(typed: TypedWord[], i: number, known: Array<Known | undefined>): boolean {
  let next = i + 1;
  while (next < typed.length && known[next] === known[i]) next++;
  if (next >= typed.length) return false;
  // "From the Oslo area", and not "from Boston Area Transit".
  const isArea = typed[next].text === "area" && !(next + 1 < typed.length && carriesMeaning(typed, next + 1));
  return !isArea && (typed[next].text === "team" || carriesMeaning(typed, next));
}

/** Whether the place at `i` ends a longer name: "from the University of Texas", "from Air France". */
function endsLongerName(typed: TypedWord[], read: Read[], i: number, known: Array<Known | undefined>, cue: Cue): boolean {
  let before = i - 1;
  while (before >= 0 && (known[before] === known[i] || OF_THE.has(typed[before].text))) before--;
  return read[before]?.cue === cue;
}

type Read = {
  worth: Worth;
  cue: Cue | null;
  /** Part of a name that has other words too. */
  inName?: boolean;
  /** Said to be an employer or a school outright, as "from" and "went to" do not. */
  isOrg?: boolean;
};

const OF_THE: ReadonlySet<string> = new Set(["of", "the"]);

/**
 * The words just before the one at `i` that name one thing: "Harbor Network" of "good Harbor
 * Network alumni", and "Bank" and "America" of "Bank of America employees". None in "new grads".
 * The words that turn out to describe, or to be part of the name after all, are made light.
 */
function nameBefore(typed: TypedWord[], read: Read[], i: number): Read[] {
  const before: number[] = [];
  for (let at = i - 1; at >= 0; at--) {
    const { text, negated } = typed[at];
    if (before.length && OF_THE.has(text)) continue;
    // "Any Best Buy employees?"
    if (before.length && !negated && isNounOfAsking(text)) read[at].worth = "light";
    if (read[at].worth === "dropped" || read[at].cue || STARTS_NO_NAME.has(text) || NO_LONGER.has(text)) break;
    before.unshift(at);
  }
  while (before.length && DESCRIBES_GRADUATES.has(typed[before[0]].text)) read[before.shift()!].worth = "light";
  if (before.every((at) => KIND_OF_DEGREE.has(typed[at].text))) return [];
  const words = before.filter((at) => !isSuffix(typed, at)).map((at) => read[at]);
  const first = words.findIndex(({ worth }) => worth === "full");
  return first < 0 ? words : words.slice(first);
}

/**
 * For each typed word, what it is worth looking for, and what the words before it say of it.
 * `known` is what the vocabulary has on each. It tells a job from a name, and a place from a field.
 *
 * A word read for what it says of the next one ("former", "alumni") is still looked for lightly,
 * since it may have been part of a name after all.
 */
function readInContext(typed: TypedWord[], known: Array<Known | undefined>, looksLikeName: boolean): Read[] {
  const read: Read[] = [];
  const last = typed.length - 1;
  const endsInPast = last > 0 && NO_LONGER_LAST.has(typed[last].text);
  let cue: Cue | null = null;
  /** Set while what is told is over, as after "used to". */
  let over = endsInPast;
  /** The last word that mattered was "at", or "for" after "works". */
  let right = false;
  /** The last word that mattered was one like "at" or "from", which a name comes after. */
  let nameNext = false;
  /** "Ex-Harper bakers" bake today, so the next word is the only one it is said of. */
  let onlyNext = false;
  /** "From" is said of a place as much as of a company, and "went to" as much as of a school. */
  let mayBePlace = false;
  typed.forEach(({ text }, i) => {
    const worth = worthOf(typed, i);
    const atMostLight = worth === "dropped" ? worth : "light";
    read.push({ worth: atMostLight, cue: null });
    const afterKept = i > 0 && read[i - 1].worth === "full";
    // "At Near Protocol" and "from Former Studio", and not "from near Boston".
    const startsName = nameNext && worth !== "dropped" && !STARTS_NO_NAME.has(text) && !(WHERE.has(text) && known[i + 1]?.isPlace);
    if (!startsName && endsWhatFollows(typed, i, known)) {
      over = true;
      cue = text === "used" ? null : "past";
      onlyNext = NO_LONGER.has(text);
      right = mayBePlace = false;
      // "Who left Via" and "ex-Via", and not "ex-employees of Quill".
      nameNext = text === "left" || (text === "ex" && !NOT_A_VERB_AFTER.has(typed[i + 2]?.text));
      return;
    }
    if (!startsName && TODAY.has(text) && !endsInPast) {
      over = false;
      cue = null;
    }
    let given = startsName ? null : over && text === "of" ? "org" : cueOf(typed, i);
    // "Who studied in Paris" and "went to school in Boston" say nothing of where they are now.
    if (given === "in" && (cue === "alum" || STUDYING.has(typed[i - 1]?.text))) given = "alum";
    if (given) {
      // "Who left Harper and joined Quill" is there now.
      if (text === "joined" && !endsInPast) over = false;
      // Where someone used to live is not where they are, and nothing says so but their notes.
      cue = !over ? given : given === "org" || given === "alum" ? "past" : null;
      onlyNext = false;
      right = text === "at" || text === "for";
      nameNext = NOT_A_VERB_AFTER.has(text) && (given === "org" || given === "alum");
      mayBePlace = text === "from" || text === "to" || text === "in";
      return;
    }
    // "Tufts grads" and "Quill employees", and neither "graduate students" nor "employee relations".
    if ((ALUMNI.has(text) || EMPLOYEES.has(text)) && !(typed[i + 1] && carriesMeaning(typed, i + 1))) {
      const name = nameBefore(typed, read, i);
      // "Former Quill alumni" has said it already.
      if (name.length || (afterKept && read[i - 1].cue)) {
        const said: Read = { worth: "full", cue: ALUMNI.has(text) ? "alum" : "org", inName: name.length > 1, isOrg: true };
        for (const word of name) Object.assign(word, said);
        cue = null;
        return;
      }
    }
    if (REQUEST_FILLER.has(text) && worth === "dropped" && !typed[i].negated && !NEVER_A_NAME.has(text)) {
      const isLast = i === last;
      const isPeople = isLast && (text === "people" || text === "person");
      // "Do you know Kim Best?", "at Harbor Network in Leeds".
      const endsName = afterKept && (isLast || (read[i - 1].cue !== null && isNounOfAsking(text)));
      if ((looksLikeName || nameNext || endsName) && !isPeople) read[i].worth = "light";
    }
    // "At the company" and "from another firm" name neither, but "at another bank" is one.
    if (STARTS_NO_NAME.has(text)) {
      right = nameNext = false;
      return;
    }
    // One side of "near Paris and sells insurance" is no place.
    if (JOINING.has(text) && !(text === "and" && cue === "near")) return;
    if (isSuffix(typed, i) && read[i - 1].worth === "full") {
      read[i] = { worth: "light", cue };
      return;
    }
    // "At Via", "at Best Buy" and "Work & Co": a name, whatever it means elsewhere. "At work" is none.
    const isName =
      (nameNext && worth === "light") ||
      (right && REQUEST_FILLER.has(text) && (text !== "work" || (i < last && carriesMeaning(typed, i + 1)))) ||
      isSuffix(typed, i + 1);
    right = nameNext = false;
    const adds = !(afterKept && ["in", "near"].includes(read[i - 1].cue ?? "") && KIND_OF_PLACE.has(text));
    // "User experience" is not somebody's experience, but the "of" in "chief of staff" is still "of".
    const inPhrase = known[i]?.isPhrase && !FTS_STOPWORDS.has(text) && !isLoneLetter(text);
    const kept = inPhrase || ((isName || (worth === "full" && adds)) && !(endsInPast && i === last));
    if (!kept) {
      // Of "ex-Just Eat" the small word is part of what is over, and is not the whole of it.
      if (cue === "past" && read[i].worth === "light") read[i].cue = cue;
      else cue = null;
      return;
    }
    // "Keswick-based": a place, unless it is "plant-based".
    const isBase = !cue && typed[i + 1]?.text === "based" && !WHERE.has(typed[i + 2]?.text);
    // "Went to Michigan" may be either, and "from Boston" is a place unless that is part of a name.
    const inName =
      (cue === "org" || cue === "alum" || cue === "past") &&
      (startsLongerName(typed, i, known) || endsLongerName(typed, read, i, known, cue));
    const isPlace = known[i]?.isPlace && (isBase || cue === "in" || (mayBePlace && cue === "org" && !inName));
    read[i] = { worth: "full", cue: isPlace ? "near" : isBase ? "in" : cue, inName, isOrg: !mayBePlace };
    // All of "ex-Just Eat", since "just" is not who somebody worked for.
    if (onlyNext && !(worth !== "full" && typed[i + 1] && carriesMeaning(typed, i + 1))) {
      cue = null;
      over = onlyNext = false;
    }
  });
  return read;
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

function stemOf(word: string): string {
  if (word.includes(" ")) return word;
  // "business" and "process" keep their last "s", and no other ending can follow one.
  if (word.endsWith("ss") || NOT_PLURAL.has(word)) return word;
  const one = word.replace(/(?<=ch|sh|x)es$|s$/, "");
  if (one.length < word.length - 1) return one;
  if (KEEPS_ENDING.has(one) || WHOLE_WORDS.has(one)) return one;
  const endingInY = word.replace(/ies$/, "y");
  if (KEEPS_ENDING.has(endingInY)) return endingInY;
  // "Biology" and "biologist", "economics" and "economist", "psychiatry" and "psychiatrist".
  const science = /^(.{2,}(?:olog|onom|iatr))(?:ists?|y|ies|ics?|ical|icians?|ers?)$/.exec(word);
  if (science) return science[1];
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
function relativesOf(word: string, stem: string, prefix: boolean): string[] {
  return (ROOTS.get(word) ?? []).filter((form) => ![word, stem, `${stem}s`].includes(form) && !(prefix && form.startsWith(stem)));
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

/** Every other way of saying a term, without those that would find nothing the others do not. */
export function otherForms(term: string): string[] {
  const forms = [...new Set(LISTED.get(term))].filter((form) => form !== term);
  const isIn = (part: string, whole: string) => part !== whole && ` ${whole} `.includes(` ${part} `);
  return forms.filter((form) => !isIn(term, form) && !forms.some((other) => isIn(other, form)));
}

type Known = {
  /** The other ways of saying it. */
  forms: string[];
  isPlace: boolean;
  /** Its words mean something only together: "user experience". */
  isPhrase: boolean;
};

const isAgent = (word: string) => /(?:e|o)rs?$/.test(word);

/**
 * The vocabulary as it is looked up. Phrases go by their stems, since people mostly type the
 * plural ("product managers"), and someone who "manages products" is one of them too.
 */
const KNOWN_PHRASES = new Map<string, Known>();
const PHRASES_VERB_FIRST = new Map<string, Known>();
let longestPhrase = 1;

function readVocabulary(): void {
  const places = new Set([...SAME_PLACE.flat(), ...Object.keys(PLACES_IN), ...Object.values(PLACES_IN).flat()]);
  for (const term of new Set([...SAME_WORK.flat(), ...Object.keys(WIDER_WORK), ...places])) {
    const parts = term.split(" ");
    const known = { forms: otherForms(term), isPlace: places.has(term), isPhrase: parts.length > 1 };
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
    const object = ["a", "an", "the"].includes(typed[start + 1]?.text) ? start + 2 : start + 1;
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

function orgStemOf(word: string, stem: string): string | null {
  const key = normalizeCompanyKey(stem);
  // The word is checked too: "limited" stems to "limit".
  if (!key || LEGAL_SUFFIXES.has(word) || LEGAL_SUFFIXES.has(key)) return null;
  return key;
}

readVocabulary();

/** As much of a query as is read, without the word it would end in the middle of. */
function startOf(query: string): string {
  return query.length > MAX_LENGTH ? query.slice(0, MAX_LENGTH).replace(/\s+\S*$/, "") : query;
}

export function parseSearchRequest(text: string): SearchRequest {
  const query = startOf(text);
  const typed = typedWords(query);
  const looksLikeName = mayBeName(typed);
  const stems = typed.map((word) => stemOf(word.text));
  const known = lookUp(typed, stems);
  const inContext = readInContext(typed, known, looksLikeName);

  const byStem = new Map<string, RequestWord>();
  const formsOf = new Map<RequestWord, string[][]>();
  const placeNames = new Map<Known, RequestWord[]>();
  typed.forEach(({ text }, i) => {
    const { worth, cue, inName, isOrg } = inContext[i];
    if (worth === "dropped") return;
    // "India" as the start of a word would be Indiana.
    const isPlace = known[i]?.isPlace === true;
    const stem = isPlace ? text : stems[i];
    const isEmployer = isPlace && (cue === "org" || cue === "past" || cue === "alum");
    // Who works at Air Canada is not whoever is in Toronto, but who went to Texas may be in Austin.
    const forms = isEmployer && isOrg ? [] : known[i]?.forms ?? [];
    const prefix = !isPlace && !stem.includes(" ") && !WHOLE_WORDS.has(stem) && letterCount(stem) >= 4;
    const others = [...relativesOf(text, stem, prefix), ...forms].filter((form) => form !== text);
    const alts = [...new Set(others)].slice(0, MAX_FORMS);
    const same = byStem.get(stem);
    if (same && !same.light) {
      if (worth === "light") return;
      // Of "New Mexico, New Jersey or New York" the "new" may be in any of them.
      const lists = [...formsOf.get(same)!, alts];
      formsOf.set(same, lists);
      same.alts = inTurn(lists).filter((form) => form !== same.text);
      // "Harper at Harper" is a person as much as a company.
      if (same.cue !== (cue ?? undefined)) delete same.cue;
      return;
    }
    const word: RequestWord = {
      text,
      stem,
      prefix,
      alts,
      orgStem: orgStemOf(text, stem),
      ...(cue && { cue }),
      ...(worth === "light" && { light: true }),
      ...(isEmployer && inName && { inName: true }),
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

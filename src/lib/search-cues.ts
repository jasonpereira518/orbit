/**
 * What the small words of a people search say of the others: that "Harper" is where someone used
 * to work, that "Boston" is only part of a school's name, or that a word says nothing at all.
 *
 * `readInContext` goes over the words once, from the first to the last. Each kind of small word
 * has a rule of its own below, and `Reading` is what one word leaves behind for the next.
 *
 * A leaf, like `search-request.ts`: nothing here may import anything that reaches `@/db`.
 */
import { LEGAL_SUFFIXES } from "@/lib/company-name";
import { FTS_STOPWORDS } from "@/lib/search-tokens";
import {
  ALUMNI, DESCRIBES_GRADUATES, EMPLOYEES, EMPLOYERS, FILLER_AFTER, FILLER_BEFORE, GENERAL_WORDS, GOING, JOBS, JOINING,
  KIND_OF_DEGREE, KIND_OF_PLACE, KNOWN_FROM, LIVING, MOVING, NEVER_A_NAME, NO_LONGER, NO_LONGER_LAST, NOT_A_VERB_AFTER,
  OF_THE, PART_OF_PLACE, REQUEST_FILLER, SHORT_FILLER, STARTS_NO_NAME, STUDYING, TODAY, VERBS_OF_ASKING, WHERE, WORKING,
} from "@/lib/search-vocabulary";

/**
 * What the small words before a word say it is, for a match in the right place to count for more:
 * - `org`, somewhere people belong, and not a person: "at Harper", "went to Brown".
 * - `in`, a place or a field, and not a person: "in Paris", "in sales".
 * - `near`, a place: "near Paris", "based in Paris".
 * - `past`, somewhere people no longer are: "used to work at Harper", "ex-Harper".
 * - `alum`, somewhere people once were, and may be still: "Harper alumni", "went to Harper".
 */
export type Cue = "org" | "in" | "near" | "past" | "alum";

export type TypedWord = {
  text: string;
  /** What is left of "don't" or "isn't": not a word anyone meant. */
  negated: boolean;
  /** Typed as the name of something: IT the field, the US, Name.com. */
  isName: boolean;
  /** Part of a longer word, as "in" is of "in-house" and "ex" of "ex-Harper". */
  hyphened: boolean;
};

/** What the vocabulary has on a word, or on the phrase it is part of. */
export type Known = {
  /** The other ways of saying it. */
  forms: string[];
  isPlace: boolean;
  /** Its words mean something only together: "user experience". */
  isPhrase: boolean;
};

export type Read = {
  worth: Worth;
  cue: Cue | null;
  /** Part of a name that has other words too. */
  inName?: boolean;
  /** Said to be an employer or a school outright, as "from" and "went to" do not. */
  isOrg?: boolean;
};

/** A single character of these is often a whole word or name. */
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** An initial, say. In a script without spaces one character is often a whole word. */
export function isLoneLetter(word: string): boolean {
  return /^\p{L}\p{M}*$/u.test(word) && !UNSPACED_SCRIPT.test(word);
}

/** Words of asking that are often part of a company's name, unlike the verbs: "Best Buy", "Harbor Network". */
const isNounOfAsking = (text: string) => REQUEST_FILLER.has(text) && !NEVER_A_NAME.has(text) && !VERBS_OF_ASKING.has(text);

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

/** How most words for a job or a line of work end: "bakers", "editor", "artist", "chairwoman", "marketing". */
const JOB_ENDING = /(?:[eo]r|ist|yst|ian|ant|m[ae]n)s?$|\p{L}{4}ing$/u;

/** The word at `i` is for a job, or for a line of work. */
function isJobAt(typed: TypedWord[], i: number, known: Array<Known | undefined>): boolean {
  const { text } = typed[i];
  return (known[i] && !known[i].isPlace) || JOBS.has(text) || JOBS.has(text.replace(/s$/, "")) || JOB_ENDING.test(text);
}

/**
 * Where the name that starts at `i` ends, for "ex" and "former" to say nothing of what follows:
 * before the job in "ex-Goldman Sachs bankers", and before the "in" of "ex-Harper in London".
 * `isName` is set where even a general word there is a name.
 */
function endOfName(typed: TypedWord[], i: number, known: Array<Known | undefined>, isName: boolean): number {
  // "Via" of "ex-Via employees" is all of the name, and "Just" of "ex-Just Eat" only its start.
  let isNamed = isName && !(i + 1 < typed.length && carriesMeaning(typed, i + 1));
  for (let at = i; at < typed.length; at++) {
    const { text } = typed[at];
    // The first word is the name whatever it looks like, as Harper does, unless it is what
    // somebody was: "former members of Quill".
    if (at > i && (isJobAt(typed, at, known) || (text === "of" && isJobAt(typed, at - 1, known)))) return at;
    if (JOINING.has(text) || isSuffix(typed, at)) continue;
    const isFull = carriesMeaning(typed, at);
    if (at > i && isNamed && !isFull) return at;
    isNamed ||= isFull;
  }
  return typed.length;
}

/** A place, or what says which part of the place after it: both words of "central London". */
function isPlaceAt(typed: TypedWord[], i: number, known: Array<Known | undefined>): boolean {
  let at = i;
  while (at < typed.length && !known[at] && PART_OF_PLACE.has(typed[at].text)) at++;
  return known[at]?.isPlace === true;
}

/**
 * The place at `i` goes on into a name that is no place: Durham University, the Berlin team.
 * Another place after it, as in "Austin, Texas", does not make it one.
 */
function startsLongerName(typed: TypedWord[], i: number, known: Array<Known | undefined>): boolean {
  let next = i + 1;
  while (next < typed.length && isPlaceAt(typed, next, known)) next++;
  if (next >= typed.length) return false;
  // "From the Oslo area", and not "from Boston Area Transit".
  const isArea = typed[next].text === "area" && !(next + 1 < typed.length && carriesMeaning(typed, next + 1));
  return !isArea && (typed[next].text === "team" || carriesMeaning(typed, next));
}

/** Whether the place at `i` ends a longer name: "from the University of Texas", "from Air France". */
function endsLongerName(typed: TypedWord[], read: Read[], i: number, known: Array<Known | undefined>, cue: Cue): boolean {
  let before = i - 1;
  while (before >= 0 && (isPlaceAt(typed, before, known) || OF_THE.has(typed[before].text))) before--;
  return read[before]?.cue === cue;
}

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

type Reading = {
  typed: TypedWord[];
  known: Array<Known | undefined>;
  looksLikeName: boolean;
  /** "Who was at Harper before?", where the last word is said of everything. */
  endsInPast: boolean;
  /** What has been made of the words so far. */
  read: Read[];
  /** What is said of the next word that matters. */
  cue: Cue | null;
  /** Set while what is told is over, as after "used to". */
  over: boolean;
  /** The last word that mattered was "at", or "for" after "works". */
  right: boolean;
  /** The last word that mattered was one like "at" or "from", which a name comes after. */
  nameNext: boolean;
  /** Where what "ex" is said of ends, since "ex-Harper bakers" bake today. */
  nameEnds: number | null;
  /** "From" is said of a place as much as of a company, and "went to" as much as of a school. */
  mayBePlace: boolean;
};

const comesAfterKept = ({ read }: Reading, i: number) => i > 0 && read[i - 1].worth === "full";
const comesBeforeMeaning = ({ typed }: Reading, i: number) => i + 1 < typed.length && carriesMeaning(typed, i + 1);

/** "At Near Protocol" and "from Former Studio" go on into a name, and "from near Boston" does not. */
function startsName({ typed, known, nameNext }: Reading, i: number): boolean {
  const { text } = typed[i];
  return nameNext && worthOf(typed, i) !== "dropped" && !STARTS_NO_NAME.has(text) && !(WHERE.has(text) && known[i + 1]?.isPlace);
}

/** "Used to", "left" and "ex": what follows is over. */
function readPast(so: Reading, i: number): boolean {
  if (!endsWhatFollows(so.typed, i, so.known)) return false;
  const { text } = so.typed[i];
  so.over = true;
  so.cue = text === "used" ? null : "past";
  so.right = so.mayBePlace = false;
  // "Who left Via" and "ex-Via", and not "ex-employees of Quill".
  so.nameNext = text === "left" || (text === "ex" && !NOT_A_VERB_AFTER.has(so.typed[i + 2]?.text));
  so.nameEnds = NO_LONGER.has(text) ? endOfName(so.typed, i + 1, so.known, so.nameNext) : null;
  return true;
}

/** "Now", and "who": what follows is true today, whatever came before. */
function readToday(so: Reading, i: number): void {
  if (!TODAY.has(so.typed[i].text) || so.endsInPast) return;
  so.over = false;
  so.cue = null;
}

/** "At", "from", "in" and "near": what kind of thing follows. */
function readCue(so: Reading, i: number): boolean {
  const { text } = so.typed[i];
  // The "of" inside "ex-Bank of America".
  if (text === "of" && so.nameEnds && comesAfterKept(so, i)) return false;
  let given = so.over && text === "of" ? "org" : cueOf(so.typed, i);
  if (!given) return false;
  // "Who studied in Paris" and "went to school in Boston" say nothing of where they are now.
  if (given === "in" && (so.cue === "alum" || STUDYING.has(so.typed[i - 1]?.text))) given = "alum";
  // "Who left Harper and joined Quill" is there now.
  if (text === "joined" && !so.endsInPast) so.over = false;
  const isOrg = given === "org" || given === "alum";
  // Where someone used to live is not where they are, and nothing says so but their notes.
  so.cue = !so.over ? given : isOrg ? "past" : null;
  so.nameEnds = null;
  so.right = text === "at" || text === "for";
  so.nameNext = isOrg && NOT_A_VERB_AFTER.has(text);
  so.mayBePlace = text === "from" || text === "to" || text === "in";
  return true;
}

/** "Tufts grads" and "Quill employees", and neither "graduate students" nor "employee relations". */
function readWhose(so: Reading, i: number): boolean {
  const { text } = so.typed[i];
  if (!(ALUMNI.has(text) || EMPLOYEES.has(text)) || comesBeforeMeaning(so, i)) return false;
  const name = nameBefore(so.typed, so.read, i);
  // "Former Quill alumni" has said it already.
  if (!name.length && !(comesAfterKept(so, i) && so.read[i - 1].cue)) return false;
  const said: Read = { worth: "full", cue: ALUMNI.has(text) ? "alum" : "org", inName: name.length > 1, isOrg: true };
  for (const word of name) Object.assign(word, said);
  so.cue = null;
  return true;
}

/** A word of asking is looked for after all where it may be part of a name. */
function readAsking(so: Reading, i: number): void {
  const { text, negated } = so.typed[i];
  if (!REQUEST_FILLER.has(text) || negated || worthOf(so.typed, i) !== "dropped" || NEVER_A_NAME.has(text)) return;
  const isLast = i === so.typed.length - 1;
  if (isLast && (text === "people" || text === "person")) return;
  // "Do you know Kim Best?", "at Harbor Network in Leeds".
  const endsName = comesAfterKept(so, i) && (isLast || (so.read[i - 1].cue !== null && isNounOfAsking(text)));
  if (so.looksLikeName || so.nameNext || endsName) so.read[i].worth = "light";
}

/** Words that stand between a cue and what it is said of. */
function readBetween(so: Reading, i: number): boolean {
  const { text } = so.typed[i];
  // "At the company" and "from another firm" name neither, but "at another bank" is one.
  if (STARTS_NO_NAME.has(text)) {
    so.right = so.nameNext = false;
    return true;
  }
  // One side of "near Paris and sells insurance" is no place, and "at Greater Giving" is a name.
  const isApart = (text === "and" && so.cue === "near") || (text === "greater" && so.nameNext && !isPlaceAt(so.typed, i, so.known));
  if (JOINING.has(text) && !isApart) return true;
  if (!isSuffix(so.typed, i) || so.read[i - 1].worth !== "full") return false;
  so.read[i] = { worth: "light", cue: so.cue };
  return true;
}

/** Whether the word at `i` is there to be looked for in full. */
function isMeant(so: Reading, i: number): boolean {
  const { typed, known, read, endsInPast } = so;
  const { text } = typed[i];
  // "User experience" is not somebody's experience, but the "of" in "chief of staff" is still "of".
  if (known[i]?.isPhrase && !FTS_STOPWORDS.has(text) && !isLoneLetter(text)) return true;
  if (endsInPast && i === typed.length - 1) return false;
  const worth = worthOf(typed, i);
  // "The Boston area", "the wine space".
  const adds = !(comesAfterKept(so, i) && ["in", "near"].includes(read[i - 1].cue ?? "") && KIND_OF_PLACE.has(text));
  // "At Via", "at Best Buy" and "Work & Co": a name, whatever it means elsewhere. "At work" is none.
  return (
    (worth === "full" && adds) ||
    (so.nameNext && worth === "light") ||
    (so.right && REQUEST_FILLER.has(text) && (text !== "work" || comesBeforeMeaning(so, i))) ||
    isSuffix(typed, i + 1)
  );
}

/** Any other word, which is what the cue before it was said of. */
function readMeant(so: Reading, i: number): void {
  const { typed, known, read, cue, mayBePlace } = so;
  const meant = isMeant(so, i);
  so.right = so.nameNext = false;
  if (!meant) {
    // Of "ex-Just Eat" the small word is part of what is over, and is not the whole of it.
    if (cue === "past" && read[i].worth === "light") read[i].cue = cue;
    else so.cue = null;
    return;
  }
  // "Keswick-based": a place, unless it is "plant-based".
  const isBase = !cue && typed[i + 1]?.text === "based" && !WHERE.has(typed[i + 2]?.text);
  // "Went to Michigan" may be either, and "from Boston" is a place unless that is part of a name.
  const inName =
    (cue === "org" || cue === "alum" || cue === "past") &&
    (startsLongerName(typed, i, known) || endsLongerName(typed, read, i, known, cue));
  const isPlace = isPlaceAt(typed, i, known) && (isBase || cue === "in" || (mayBePlace && cue === "org" && !inName));
  read[i] = { worth: "full", cue: isPlace ? "near" : isBase ? "in" : cue, inName, isOrg: !mayBePlace };
}

/**
 * For each typed word, what it is worth looking for, and what the words before it say of it.
 * `known` is what the vocabulary has on each. It tells a job from a name, and a place from a field.
 *
 * A word read for what it says of the next one ("former", "alumni") is still looked for lightly,
 * since it may have been part of a name after all.
 */
export function readInContext(typed: TypedWord[], known: Array<Known | undefined>, looksLikeName: boolean): Read[] {
  const endsInPast = typed.length > 1 && NO_LONGER_LAST.has(typed.at(-1)!.text);
  const so: Reading = {
    typed, known, looksLikeName, endsInPast,
    read: [], cue: null, over: endsInPast, right: false, nameNext: false, nameEnds: null, mayBePlace: false,
  };
  typed.forEach((_, i) => {
    so.read.push({ worth: worthOf(typed, i) === "dropped" ? "dropped" : "light", cue: null });
    if (i === so.nameEnds) {
      so.cue = so.nameEnds = null;
      so.over = false;
    }
    if (!startsName(so, i)) {
      if (readPast(so, i)) return;
      readToday(so, i);
      if (readCue(so, i)) return;
    }
    if (readWhose(so, i)) return;
    readAsking(so, i);
    if (!readBetween(so, i)) readMeant(so, i);
  });
  return so.read;
}

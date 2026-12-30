/**
 * Reads whether a note takes an offer back: "Coffee with Ada. She can no longer introduce me to Priya."
 *
 * No model call. A wrong yes would close an offer that still stands, and what turns a sentence
 * round is mostly beside it: "... Scratch that, she just emailed Priya", "Heard from Grace. She can
 * no longer ...". So the whole note has to be one plain and final sentence, after a meeting with
 * that person if it names one, and every name in it has to belong to the offer. Anything longer
 * goes unread, and the person can always close or reopen an offer by hand.
 *
 * English only, like the referral test in `opportunity-kinds.ts`.
 */
import type { OpportunityKind } from "@/db/schema";
import { FTS_STOPWORDS } from "@/lib/search-tokens";

export type ReadableOffer = { kind: OpportunityKind; label: string };

type Family = {
  kind: OpportunityKind;
  /** "She can no longer ..." */
  act?: string;
  /** "She backed out of ..." */
  acting?: string;
  /** "The ... fell through" */
  noun?: string;
  /** Whether the noun is hers to make or drop. She may leave a panel that still wants you on it. */
  hers?: true;
  /** Whether the noun could be about anything, so the offer has to have been called that. */
  common?: true;
  /** Whether it is an opening, which gets filled. One that "fell through" may have been her own. */
  opening?: true;
};
const FAMILIES: readonly Family[] = [
  {
    kind: "introduction",
    act: "(?:introduce|intro|connect) (?:me|us)|put (?:me|us) in touch",
    acting: "(?:introducing|connecting) (?:me|us)|putting (?:me|us) in touch",
    noun: "intro|introduction",
    hers: true,
  },
  {
    kind: "referral",
    act: "(?:refer|recommend|vouch for) (?:me|us)|(?:forward|pass|send|share|submit) (?:on |along )?my (?:resume|cv|application|name)(?: along| on)?|put in a good word",
    acting: "(?:referring|recommending|vouching for) (?:me|us)",
    noun: "referral",
    hers: true,
  },
  { kind: "mentor", act: "(?:mentor|coach|advise) (?:me|us)|be my mentor", acting: "(?:mentoring|coaching|advising) (?:me|us)" },
  { kind: "investor", act: "invest(?: in (?:me|us))?", acting: "investing(?: in (?:me|us))?", noun: "investment", hers: true, common: true },
  { kind: "internship", noun: "internship", opening: true },
  { kind: "job", act: "hire me", acting: "hiring me", noun: "role|position|job|opening", opening: true },
  { kind: "speaker", noun: "panel|podcast|keynote", common: true },
  { kind: "customer", noun: "pilot", hers: true, common: true },
  { kind: "collaboration", noun: "partnership|collaboration", hers: true, common: true },
];

const WORD = String.raw`[\p{L}\p{N}][\p{L}\p{N}'&-]*`;
const NAME = `${WORD}(?: ${WORD}){0,3}?`;
const WHO = `(?<who>${NAME})`;
const toWhom = (by: string) => `(?: (?:${by}) (?<whom>${WORD}(?: ${WORD}){0,5}?))?`;
const TO_WHOM = toWhom("to|with|for|at");
/** Not "with": the intro with Priya is the call. */
const OF_WHAT = toWhom("to|at");
/** "Coffee with Ada today." Anybody else in it, and "she" may be them. */
const MEETING =
  `(?:(?:(?:coffee|lunch|dinner|breakfast|drinks|call|chat|meeting|zoom|catch-?up)(?: with (?<met>${NAME}))?` +
  `|(?:met|saw|called|met with|met up with|caught up with|spoke (?:to|with)|talked (?:to|with)|heard from) (?<met2>${NAME}))` +
  String.raw`(?: today| yesterday)?(?:[.!:,;]\s*|\n| [-–—] ))?`;
const LEAD = "(?:(?:unfortunately|sadly|update|fyi)[,:]? )?";
const REPORT = `(?:(?<teller>${NAME}) (?:said|told me|confirmed|let me know)(?: that)? )?`;
const FIRMLY = ",? (?:anymore|any more|any longer|after all)";
const NO_LONGER = "(?:(?:can|could|will) no longer(?: be able to)?|(?:is|are) no longer (?:able|willing|going) to|no longer wants? to)";
const CANNOT =
  "(?:(?:can't|cant|cannot|can not|won't|will not)(?: be able to)?|(?:isn't|is not|aren't|are not) (?:able|willing|going) to|(?:doesn't|does not|don't|do not) want to)";
const GAVE_UP = "(?:has |have )?(?:backed out of|pulled out of|decided against)";
const WITHDREW = "(?:has |have )?(?:withdrew|withdrawn|took back|taken back|rescinded|retracted)";
const FELL_THROUGH =
  "(?:fell through|(?:has |have )?fallen through|(?:is|was) off the table|is no longer (?:happening|on offer|possible)|(?:was|has been) (?:withdrawn|rescinded))";
const FILLED = "(?:(?:is|was|has been|has already been) filled|is no longer (?:open|available))";

type Form = { family: Family; re: RegExp };
const FORMS: readonly Form[] = FAMILIES.flatMap((family) => {
  const { act, acting, noun, hers, opening } = family;
  const form = (body: string): Form => ({ family, re: new RegExp(`^${MEETING}(?<said>${LEAD}${REPORT}${body})[.!]*$`, "iu") });
  const the = "(?:(?:the|that) )";
  const named = `(?<which>${WORD}(?: ${WORD}){0,2}? )??(?<noun>${noun})`;
  const acts = [act, hers && `(?:make|do) ${the}${named}`].filter(Boolean).join("|");
  const actings = [acting, hers && `${the}${named}`].filter(Boolean).join("|");
  return [
    ...(acts ? [form(`${WHO} ${NO_LONGER} (?:${acts})${TO_WHOM}(?:${FIRMLY})?`), form(`${WHO} ${CANNOT} (?:${acts})${TO_WHOM}${FIRMLY}`)] : []),
    ...(actings ? [form(`${WHO} ${GAVE_UP} (?:${actings})${TO_WHOM}`)] : []),
    ...(act ? [form(`${WHO} ${WITHDREW} (?:her|his|their|the|that) offer to (?:${act})${TO_WHOM}`)] : []),
    ...(hers ? [form(`${WHO} ${WITHDREW} ${the}${named}${TO_WHOM}`)] : []),
    ...(noun && !opening ? [form(`${the}?${named}${OF_WHAT} ${FELL_THROUGH}(?:${FIRMLY})?`)] : []),
    ...(opening
      ? [
          form(`${the}?${named}${OF_WHAT} ${FILLED}`),
          form(`they(?:'ve| have)? (?:already )?filled ${the}${named}`),
          // Only by the name it was offered under.
          form(`${the}?${named.replace("??", "")} (?:${FELL_THROUGH}|(?:was|has been) cancell?ed)`),
        ]
      : []),
  ];
});

/** Longer than any note that says only this. */
const LONGEST = 300;

const tidy = (text: string) =>
  text
    .replace(/[’‘]/g, "'")
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .join("\n");

type Reading = {
  family: Family;
  said: string;
  /** Everyone the note has as the person it is about: who was met, who said so, who will not. */
  people: string[];
  /** The words that say which offer: to "Priya at Stripe", the "Stripe" intro. */
  whom: string | null;
  which: string | null;
  noun: string | null;
};

/** What a note takes back, if that is all it says. */
function readingOf(note: string): Reading | null {
  if (note.trim().length > LONGEST) return null;
  const text = tidy(note);
  for (const { family, re } of FORMS) {
    const g = re.exec(text)?.groups;
    if (!g) continue;
    const given = (...parts: (string | undefined)[]) => parts.filter((part): part is string => Boolean(part));
    return {
      family,
      said: g.said.toLowerCase(),
      people: given(g.met, g.met2, g.teller, g.who),
      whom: g.whom ?? null,
      which: g.which ?? null,
      noun: g.noun?.toLowerCase() ?? null,
    };
  }
  return null;
}

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const JOINERS = new Set(["the", "at", "from", "over", "in", "of"]);
/** In a label these say when, never which offer: "intro to Priya next week". */
const WHEN =
  /^(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tonight|tomorrow|now|next|this|last|week|month|year|until|before|after|by|once|when|if|yet|again|soon|\d+|january|february|march|july|august|september|october|november|december)$/;
/** The words an offer can be known by. */
const ownWords = (label: string) => new Set(words(label).filter((word) => !FTS_STOPWORDS.has(word) && !WHEN.test(word)));

/** A label for more than one thing, or for somebody known by somebody else. */
const MANIFOLD = /\b(?:and|or)\b|[&/,+]|['’]s\b/i;

/** Whether the words a note uses for an offer are this one's, and name all of it. */
function isNamed({ family, whom, which }: Reading, label: string): boolean {
  if (!whom && !which) return true;
  if (MANIFOLD.test(label)) return false;
  const named = (said: string) => words(said).filter((word) => !JOINERS.has(word));
  const within = (said: string, part: string) => named(said).length > 0 && named(said).every((word) => ownWords(part).has(word));
  // "Intro to a friend of Priya" is not one to Priya, nor a "junior role under the senior PM" a senior one.
  const object = /\bto (?:(?:the|a|an|her|his|their) )?(.+)$/i.exec(label)?.[1];
  if (whom && !(within(whom, label) && (!object || words(object)[0] === named(whom)[0]))) return false;
  const opening = family.opening ? label.split(new RegExp(`\\b(?:${family.noun})\\b`, "i"))[0] : label;
  return !which || within(which, opening);
}

/** What any offer of a kind may be called, which tells no two of them apart. */
const GENERIC =
  /^(?:intros?|introduc\w+|connect\w*|refer\w*|recommend\w*|vouch\w*|resume|cv|mentor\w*|coach\w*|advis\w+|invest\w*|internships?|roles?|positions?|jobs?|openings?|hir\w+|panel|podcast|keynote|talk|pilot|partnership|collaborat\w+)$/;

/**
 * One offer noted twice: the same kind of thing, and one label says no more than the other does.
 * Two openings on one team are often called nearly the same, so those have to match.
 */
export function isSameOffer(a: ReadableOffer, b: ReadableOffer): boolean {
  if (a.kind !== b.kind) return false;
  if (words(a.label).join(" ") === words(b.label).join(" ")) return true;
  if (FAMILIES.some((family) => family.opening && family.kind === a.kind) || MANIFOLD.test(a.label) || MANIFOLD.test(b.label)) return false;
  const about = (label: string) => [...ownWords(label)].filter((word) => !GENERIC.test(word));
  const [one, two] = [about(a.label), about(b.label)].sort((x, y) => x.length - y.length);
  return one.length > 0 && one.every((word) => two.includes(word));
}

/**
 * The offers a note takes back, and the words that do it. `names` are the full and the preferred
 * name of the person it is about.
 *
 * Give it that person's ended offers too. "The intro fell through" said again may be about the
 * one already closed, so words that could mean two different offers take back neither.
 */
export function offersTakenBack<T extends ReadableOffer>(
  note: string,
  offers: readonly T[],
  names: readonly (string | null | undefined)[]
): { offer: T; said: string }[] {
  const reading = readingOf(note);
  if (!reading) return [];
  const { family, said, people, noun } = reading;
  // Not the last name alone: "Kim" may be somebody else than Grace Kim.
  const known = new Set(["she", "he", "they", ...names.flatMap((name) => (name ? [words(name).join(" "), words(name)[0]] : []))]);
  if (!people.every((name) => known.has(words(name).join(" ")))) return [];
  // "He said she can no longer" is about two people.
  if (new Set(people.map((name) => name.toLowerCase()).filter((name) => /^(?:she|he|they)$/.test(name))).size > 1) return [];
  const meant = offers.filter(
    ({ kind, label }) => kind === family.kind && !(family.common && noun && !words(label).includes(noun)) && isNamed(reading, label)
  );
  return meant.every((offer) => meant.every((other) => isSameOffer(offer, other))) ? meant.map((offer) => ({ offer, said })) : [];
}

/** Whether a note holds these very words, as `offersTakenBack` gives them. */
export const saysAlready = (note: string, said: string) => tidy(note).toLowerCase().includes(said);

/** Whether a note could take anything back at all: the check that saves everyone else a read. */
export const mayTakeBack = (note: string) => readingOf(note) !== null;

/** Whether the words an offer was read from do nothing but refuse one, so it must not be stored. */
export const isTakeBack = (excerpt: string) => readingOf(excerpt) !== null;

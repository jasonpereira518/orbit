/**
 * Everyone who matches any word of a people search, with how well and where each word matched.
 *
 * A match can sit in the contact's own text (`search_tsv`), in a tag, or in stored history,
 * which holds employers and schools. One statement reads all three, because a word's weight
 * depends on how many people it matches in any of them, and nobody can be ranked without it.
 *
 * It scores twice. The first pass knows only roughly where each word matched, which is cheap
 * enough to find out for everyone. Only the best few hundred get the second, which looks closely.
 * Both rank the same way, adding up weight times place word by word, so a crowd that mentions a
 * word in its notes cannot push out the few who have it as their employer.
 *
 * Where there are no more than a few hundred people at all, everyone gets the closer look, and
 * the statement has no first pass (`fitsCloserLook`).
 */
import type { SQL } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { LEGAL_SUFFIXES, normalizeCompanyKey } from "@/lib/company-name";
import { contactChanges, lastContactCount, rememberAtLeast, rememberContactCount, rememberedContactCount } from "@/lib/contact-count-memo";
import { escapeLike } from "@/lib/contact-search-rank";
import { LOOKS_ALIKE, ONLY_LOOKS_ALIKE, WEAKEST_PLACE } from "@/lib/search-fit";
import type { Cue } from "@/lib/search-cues";
import { relativesOf, wordsInFull, type RequestWord, type SearchRequest } from "@/lib/search-request";
import { partOfOtherJobs } from "@/lib/search-vocabulary";
import { sql, toSql, type SqlText } from "@/lib/sql-text";

export type WordHit = {
  id: string;
  /** For the rule that puts names first, which has to hold before anyone's profile is read. */
  fullName: string;
  preferredName: string | null;
  closeness: number | null;
  /** Per request word, 0 to 1: how well and where it matched. */
  places: number[];
  /** Per request word: they have nothing of it, and only see to what it is. */
  seesTo: boolean[];
  /** The best match among chat's extra terms, 0 to 0.85. */
  extra: number;
  /** A word or extra term is in their text or a tag. */
  viaText: boolean;
  /** A word or extra term is an organization in their work history. */
  viaHistory: boolean;
  /** They are at such an organization now. */
  current: boolean;
  /** The year they last left one; null when they are still there or no year is stored. */
  leftIn: number | null;
};

const MAX_HITS = 200;
/** How many people get the second, closer look. */
const SHORTLIST = 400;
const MAX_EXTRA_TERMS = 4;
/** So that a word nearly everyone matches still counts for something. */
const MIN_WEIGHT = 0.5;
/**
 * What a light word weighs, as a share of the least any other word does. Enough that among
 * designers at a company the "experience designer" asked for comes before one who is closer.
 */
const LIGHT_SHARE = 0.2;
/** And all of them together: never as much as one word that means something. */
const LIGHT_TOTAL = 0.5;

/**
 * What a match is worth. `search_tsv` labels: A name; B company, school, title; C email,
 * location, how met, industry, opportunities; D summary and notes. "Stem" is another form of
 * the word, "short" another way of saying it. A word that only starts like it is worth the same
 * wherever it stands and whatever was said of the word (`LOOKS_ALIKE`).
 */
const PLACE = {
  exactInA: 1,
  exactInB: 0.97,
  tag: 0.97,
  currentJob: 0.97,
  exactInC: 0.9,
  stemInAB: 0.9,
  shortInAB: 0.85,
  shortInTag: 0.85,
  shortInC: 0.85,
  pastJob: 0.85,
  stemInC: 0.81,
  exactInD: 0.7,
  other: WEAKEST_PLACE,
} as const;

type Places = Record<keyof typeof PLACE, number>;

/** For where people are now, or the field they are in, when that is not what was asked about. */
const ONLY_MENTIONED = { exactInC: PLACE.exactInD, shortInC: PLACE.exactInD, stemInC: PLACE.other };

/**
 * What a match is worth for a word something was said of. The place that was asked for is worth
 * the most, and a name the least: whoever asks who is at Jasper, in Paris or near Lincoln means
 * no person of that name. Labels cannot tell a company from a title, or a location from an
 * industry, so "in" takes nothing from a title. Where people live now is neither what they left
 * nor where they studied.
 */
const SAID: Record<Cue, Places> = {
  org: { ...PLACE, exactInB: 1, currentJob: 1 },
  in: { ...PLACE, exactInC: 1, stemInC: 0.9 },
  near: { ...PLACE, exactInC: 1, stemInC: 0.9, exactInB: 0.7, currentJob: 0.7, stemInAB: 0.7, shortInAB: 0.7, pastJob: 0.7 },
  alum: { ...PLACE, ...ONLY_MENTIONED, pastJob: 1 },
  past: { ...PLACE, ...ONLY_MENTIONED, pastJob: 1, tag: 0.9, exactInB: 0.7, currentJob: 0.7, stemInAB: 0.7, shortInAB: 0.7 },
};

/** What the request says of a word, which decides what each place is worth for it. */
type Said = Pick<RequestWord, "cue" | "unsure" | "inName">;

/** Of each place, the more it is worth in one or the other. */
const better = (a: Places, b: Places) =>
  Object.fromEntries(Object.entries(a).map(([place, worth]) => [place, Math.max(worth, b[place as keyof Places])])) as Places;

/**
 * What a name is worth where it is a guess that one was typed, as "Sarah" of "ex-Harper Sarah"
 * is. More than a mention of it, and less than what was asked for: of "in Santa Barbara" the town,
 * and no Barbara who lives elsewhere. After "from" a town is worth 0.9 and a mention 0.7, so this
 * leaves closeness too little to carry a mention past the name where three words count, or the
 * name past the town where two do. No value does both for longer requests.
 */
const GUESSED_NAME = 0.825;

function placesFor({ cue, unsure, inName }: Said): Places {
  if (!cue) return PLACE;
  if (unsure) return { ...better(SAID[cue], PLACE), exactInA: GUESSED_NAME };
  // Who studied elsewhere and lives in Boston is not what "Boston College" asks for.
  return inName ? { ...SAID[cue], ...ONLY_MENTIONED } : SAID[cue];
}
/** Whether it may be somebody's name, as "Sarah" of "ex-Harper Sarah" is. */
const mayBePerson = ({ cue, unsure, inName }: Said) => !cue || (unsure === true && !inName);
/** Whether a past job is the best match there is, better even than a current one. */
const leftIsBest = (said: Said) => placesFor(said).pastJob === 1;
/** The labels of a person's name and role, or of the role alone where something was said of the word. */
const roleLabels = (said: Said) => (said.cue ? "B" : "AB");

/**
 * Longer than any real word or company name. Without a limit a pasted page reaches Postgres as
 * one phrase, which overflows its stack, and a word over 2 KB is left out of a phrase, which
 * then matches on the words around it.
 */
const MAX_TERM_LENGTH = 100;

/**
 * A cleaned word or phrase. `prefix` also takes the longer words it starts. `notName` leaves out
 * names, as every other way of saying a word does: Sam Baker is not a pastry chef.
 */
type Term = { phrase: string; prefix: boolean; notName?: boolean };

/**
 * Letters, digits and single spaces only, so nothing in a term can end the quotes it is put in
 * or act as an operator. The words were split that way already; extra terms come from a model.
 */
function clean(value: string): string {
  return value
    .slice(0, MAX_TERM_LENGTH)
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

function asWritten(phrase: string): Term[] {
  return phrase ? [{ phrase, prefix: false }] : [];
}

/** As written, or with an "s". */
function wholeWord(phrase: string): Term[] {
  return phrase ? [...asWritten(phrase), ...asWritten(`${phrase}s`)] : [];
}

function startOfWord(phrase: string): Term[] {
  return phrase ? [{ phrase, prefix: true }] : [];
}

/** Everything `b` finds, `a` finds as well. */
function covers(a: Term, b: Term): boolean {
  if (a.notName && !b.notName) return false;
  return a.prefix ? b.phrase.startsWith(a.phrase) : !b.prefix && a.phrase === b.phrase;
}

/** Without the terms that another one covers, which would only be checked twice. */
function distinct(terms: Term[]): Term[] {
  return terms.filter(
    (term, i) => !terms.some((other, j) => i !== j && covers(other, term) && (j < i || !covers(term, other)))
  );
}

/**
 * The terms that match one request word, or all the extra terms together. `who` finds whoever sees
 * to it, in their title, field and tags (`seesTo`), or whoever lives there with `whoLives`: that is
 * worth the least there is. `alike` finds what only starts like the
 * word, in a text, a tag or the name of an employer. `orgForm` finds a form of the word in an
 * employer's name, which says no more of them than a mention does: a receptionist at Apex Trading
 * is no trader.
 */
type Matcher = {
  exact: Term[]; stem: Term[]; short: Term[]; shortInTag: Term[]; who: Term[]; org: Term[]; orgForm: Term[]; alike: Term[];
  whoLives?: boolean;
} & Said;

const inText = (m: Matcher) => [...m.exact, ...m.stem, ...m.short];
const inTag = (m: Matcher) => [...m.exact, ...m.stem];

function matcherOf(word: RequestWord): Matcher {
  const form = word.prefix ? startOfWord : wholeWord;
  const stem = clean(word.stem);
  const others = word.alts.map(clean);
  const org = normalizeCompanyKey(clean(word.orgStem ?? ""));
  const orgForms = relativesOf(word.text, word.stem, word.prefix).map((other) => normalizeCompanyKey(clean(other))).filter(picksOutCompany);
  return {
    cue: word.cue,
    unsure: word.unsure,
    inName: word.inName,
    exact: asWritten(clean(word.text)),
    stem: form(stem),
    short: others.flatMap(asWritten).map((term) => ({ ...term, notName: true })),
    shortInTag: others.flatMap(wholeWord),
    who: (word.who ?? []).map(clean).flatMap(asWritten),
    whoLives: word.whoLives,
    alike: startOfWord(clean(word.alike ?? "")),
    // Company names are stored without the letters outside a to z. What that leaves of "Über"
    // also starts "Berkeley", so a stem it changed only counts as a whole word. The word itself
    // is looked for too, since a stem cut short ("Müll" of "Müller", "fox" of "Foxes Den") is not
    // a whole word.
    org: !org || (org === stem && word.prefix)
      ? form(org)
      : [org, normalizeCompanyKey(clean(word.text))].filter((key) => key === stem || picksOutCompany(key)).flatMap(wholeWord),
    orgForm: orgForms.flatMap(asWritten),
  };
}

/** On its own "inc" picks out no company, and neither does the "l" left of "Él". */
function picksOutCompany(key: string): boolean {
  return key.replaceAll(" ", "").length >= 2 && !LEGAL_SUFFIXES.has(key);
}

/** An extra term is another way of saying something, so it matches the way a short form does. */
function extraMatcherOf(expansionTerms: string[], wordMatchers: Matcher[]): Matcher {
  // One whose every word already finds a word of the request says nothing new, and would pass
  // for another word the person lacks. "Venture capital" is one too where "vc" was typed.
  const known = wordMatchers.flatMap(inText);
  const isRepeat = (term: string) =>
    known.some(({ phrase }) => phrase === term) ||
    term.split(" ").every((phrase) => known.some((other) => covers(other, { phrase, prefix: false })));
  const terms = [...new Set(expansionTerms.map(clean))]
    // "C++" leaves a lone letter, which is mostly found as somebody's initial.
    .filter((term) => term && !isRepeat(term) && !/^[a-z]$/.test(term))
    .slice(0, MAX_EXTRA_TERMS);
  return {
    exact: [],
    stem: [],
    short: terms.flatMap(asWritten),
    shortInTag: terms.flatMap(wholeWord),
    who: [],
    org: terms.map(normalizeCompanyKey).filter(picksOutCompany).flatMap(wholeWord),
    orgForm: [],
    alike: [],
  };
}

/** `vector` holds one of the terms, under one of `labels` when given. */
function says(vector: SqlText, terms: Term[], labels = ""): SqlText {
  const query = distinct(terms)
    .flatMap(({ phrase, prefix, notName }) => {
      const allowed = notName ? (labels || "ABCD").replace("A", "") : labels;
      if (notName && !allowed) return [];
      const flags = `${prefix ? "*" : ""}${allowed}`;
      return flags ? `'${phrase}':${flags}` : `'${phrase}'`;
    })
    .join(" | ");
  if (!query) return sql`false`;
  return sql`${vector} @@ to_tsquery('simple', ${query})`;
}

/** As `says`, but where a term is only part of somebody else's job, as "investor" is of "investor relations". */
function saysOfJob(vector: SqlText, who: Term[]): SqlText {
  const meant = who.map(({ phrase }) => [`'${phrase}'`, ...partOfOtherJobs(phrase).map((job) => `!'${job}'`)].join(" & "));
  return sql`${vector} @@ to_tsquery('simple', ${meant.map((one) => `(${one})`).join(" | ")})`;
}

/**
 * Whether they see to it. What an employer is called, a relative does or somebody met them through
 * is not what they do themselves. The labels are looked at first, as they cost less.
 */
function seesTo({ who, whoLives }: Matcher): SqlText {
  const field = whoLives ? sql`contacts.location` : sql`concat_ws(' ', contacts.title, contacts.industry)`;
  return sql`(${says(sql`contacts.search_tsv`, who, whoLives ? "C" : "BC")} and ${saysOfJob(sql`to_tsvector('simple', ${field})`, who)})`;
}

/**
 * A "1" or "0" for each word, in order: whether somebody's notes or summary have it or a form of it.
 *
 * Postgres keeps the index of long notes packed and unpacks it at every look, so the looks are at
 * a copy, which "offset 0" has made once a person.
 */
export function saidInNotes(words: RequestWord[]): SQL<string> {
  if (!words.length) return toSql(sql`('')`);
  const found = words.map((word) => sql`case when ${says(sql`notes.words`, inText(matcherOf(word)), "D")} then '1' else '0' end`);
  return toSql(sql`(select ${sql.join(found, sql` || `)} from (select ts_filter(contacts.search_tsv, '{d}') as words offset 0) notes)`);
}

/**
 * The organization is one of the terms or has one in it, from the start of a word: "art" is in
 * "art house" and not in "startup ventures". `job.org` has a space at each end, so the first
 * and last words need no patterns of their own.
 */
function worksAt(terms: Term[]): SqlText {
  if (!terms.length) return sql`false`;
  const patterns = distinct(terms).map(({ phrase, prefix }) => `% ${escapeLike(phrase)}${prefix ? "" : " "}%`);
  return sql`(${sql.join(patterns.map((pattern) => sql`job.org like ${pattern}`), sql` or `)})`;
}

/**
 * A quick look that lets through everyone `worksAt` does, and a few more. Nearly every row
 * fails it, which spares them the padding and the closer checks.
 */
function mayWorkAt(terms: Term[]): SqlText {
  if (!terms.length) return sql`false`;
  const phrases = distinct(terms.map(({ phrase }) => ({ phrase, prefix: true }))).map(({ phrase }) => phrase);
  return sql`(${sql.join(phrases.map((phrase) => sql`organization_normalized like ${`%${escapeLike(phrase)}%`}`), sql` or `)})`;
}

const num = (value: number) => sql.raw(String(value));
const col = (name: string, i: number) => sql.raw(`${name}${i}`);
/**
 * Who matched what is kept in bit masks: bit i for request word i, and the bit after the last
 * for the extra terms. A request has at most 9 words, 8 typed and a place that was only
 * filtered on, so they fit an integer.
 */
const bit = (i: number) => 1 << i;
const has = (mask: string, bits: number) => sql.raw(`(${mask} & ${bits}) > 0`);

/**
 * "rough" is three such masks in one integer, for the words found in a detail or past job, in a
 * role, tag or current job, and in a name. Each is as wide as a full request and its extra terms.
 *
 * A word something was said of leaves its bit for a name unset, since a name is then worth less
 * than the notes. Where a past job is worth as much as anything, as after "used to work at", that
 * bit is for one as well. A tag goes with the roles, or with the details where a role is worth
 * less than a tag, as after "near".
 */
const MASK_WIDTH = 10;
const inDetail = (i: number) => bit(i);
const inRole = (i: number) => bit(i + MASK_WIDTH);
const inName = (i: number) => bit(i + 2 * MASK_WIDTH);

const tagIsDetail = (said: Said) => placesFor(said).tag > placesFor(said).exactInB;

/**
 * What the best match is worth in each, best first. After "in" the best detail is worth more than
 * a role, but another way of saying it less, so neither is put first until both are looked at.
 */
function roughPlaces(i: number, said: Said): Array<[place: number, bits: number]> {
  const { exactInA, exactInB, exactInC, pastJob, tag } = placesFor(said);
  const detail = Math.max(exactInC, leftIsBest(said) ? 0 : pastJob, tagIsDetail(said) ? tag : 0);
  const tiers: Array<[number, number]> = [
    [leftIsBest(said) ? pastJob : exactInA, inName(i)],
    [said.cue === "in" ? detail : exactInB, inRole(i)],
    [detail, inDetail(i)],
  ];
  return tiers.sort(([a], [b]) => b - a);
}

/** A bit for each matcher whose terms match. One without terms is left out of the statement. */
function bitsOf(matchers: Matcher[], termsOf: (m: Matcher) => Term[], matches: (terms: Term[], m: Matcher) => SqlText): SqlText {
  const bits = matchers.flatMap((m, i) =>
    termsOf(m).length ? [sql`case when ${matches(termsOf(m), m)} then ${num(bit(i))} else 0 end`] : []
  );
  return bits.length ? sql`(${sql.join(bits, sql` | `)})` : sql`0`;
}

type Step = [place: number, applies: SqlText];

/**
 * The best place whose condition holds, or `otherwise`. The first that holds decides, so the
 * order has to follow the values. Among equals the first given is checked first.
 */
function bestOf(steps: Step[], otherwise: number): SqlText {
  const inOrder = steps.filter(([place]) => place > otherwise).sort(([a], [b]) => b - a);
  return sql`${sql.join(inOrder.map(([place, applies]) => sql`when ${applies} then ${num(place)}`), sql` `)} else ${num(otherwise)}`;
}

/** Where to read about somebody: the masks, all of their text, and what is in "B" but for the company. */
type Source = { row: string; text: SqlText; role: SqlText };
const TOP: Source = { row: "top", text: sql`top.search_tsv`, role: sql`concat_ws(' ', top.school, top.title)` };
const MATCHED: Source = { row: "matched", text: sql`contacts.search_tsv`, role: sql`concat_ws(' ', contacts.school, contacts.title)` };

/** What a word that only starts alike is worth in a row of masks. `full` are the bits of the words that count in full. */
const alikeIn = (row: string, full: number) =>
  sql`case when ${has(`(${row}.hit & ~${row}.faint)`, full)} then ${num(LOOKS_ALIKE)} else ${num(ONLY_LOOKS_ALIKE)} end`;

/** The highest place that applies to one matcher, or 0 for someone it does not match. `full` is as in `alikeIn`. */
function placeOf(m: Matcher, i: number, full: number, { row, text, role }: Source = TOP): SqlText {
  const place = placesFor(m);
  const inLabels = (worth: number, terms: Term[], labels: string): Step[] =>
    terms.length ? [[worth, says(text, terms, labels)]] : [];
  const inTitle = (worth: number, terms: Term[]): Step[] =>
    terms.length ? [[worth, says(sql`to_tsvector('simple', ${role})`, terms)]] : [];
  // "Sachs" of "ex-Goldman Sachs" may turn out to be a job or a name, but not where they are today.
  const isNoCompany = m.cue === "past" && m.unsure;
  const inRole = isNoCompany
    ? [
        ...inTitle(place.exactInB, m.exact),
        ...inTitle(place.stemInAB, m.stem),
        ...inTitle(place.shortInAB, m.short),
        ...inLabels(SAID.past.exactInB, inText(m), "B"),
      ]
    : [
        ...inLabels(place.exactInB, m.exact, "B"),
        ...inLabels(place.stemInAB, m.stem, roleLabels(m)),
        ...inLabels(place.shortInAB, m.short, roleLabels(m)),
      ];
  // The bits come first, being quicker to check than text.
  return sql`case when not ${has(`${row}.hit`, bit(i))} then 0 when ${has(`${row}.faint`, bit(i))} then ${alikeIn(row, full)} ${bestOf(
    [
      [place.tag, has(`${row}.tagged`, bit(i))],
      [isNoCompany ? SAID.past.currentJob : place.currentJob, has(`${row}.now_at`, bit(i))],
      [place.shortInTag, has(`${row}.tagged_short`, bit(i))],
      [place.pastJob, has(`${row}.was_at`, bit(i))],
      // A name that is guessed at counts the same in any form of the word.
      ...(mayBePerson(m) ? inLabels(place.exactInA, m.cue ? [...m.exact, ...m.stem] : m.exact, "A") : []),
      ...inRole,
      ...inLabels(place.exactInC, m.exact, "C"),
      ...inLabels(place.shortInC, m.short, "C"),
      ...inLabels(place.stemInC, m.stem, "C"),
      // Whoever has the word in any form comes before who only sees to it.
      ...inLabels(place.exactInD, m.who.length ? inText(m) : m.exact, "D"),
    ],
    place.other
  )} end`;
}

/**
 * Whether an account is known to have so few people that everyone can have the closer look.
 *
 * One pass over them is quicker than two, and finds the same people in the same order. A count
 * that is out of date costs time and never a person: however many there are by now, all are read,
 * and counted for the next search.
 */
export function fitsCloserLook(userId: string): boolean {
  const people = lastContactCount(userId);
  return people !== undefined && people <= SHORTLIST;
}

/**
 * Up to 200 people, best first, and one weight per request word in the same order.
 *
 * `filter` is a condition on `contacts`. `credited` are the indexes of the words it already
 * guarantees: everyone passing it matches those in full, even with nothing else to show for
 * it. `expansionTerms` never change a place or a weight. They are reported in `extra`, and count
 * towards the order by raising one word the person lacks or has only weakly.
 *
 * `everyone` is for an account that `fitsCloserLook`. Its `names`, a select from the contacts in
 * `everyone`, is then answered beside the words, in `named`, for the price of one statement.
 */
export async function wordsArm(
  userId: string,
  request: SearchRequest,
  options: { filter: SQL | null; credited: number[]; expansionTerms: string[]; everyone?: { names: SQL | null } }
): Promise<{ hits: WordHit[]; weights: number[]; named: unknown[] }> {
  if (!request.words.length) return { hits: [], weights: [], named: [] };
  const { filter, everyone } = options;

  const full = new Set(wordsInFull(request.words));
  // A light word is looked for as typed, and in the forms of it: an "alum" is one of the "alumni".
  // Other ways of saying it would cost more than it can settle.
  const words = request.words.map((word) =>
    full.has(word) ? word : { ...word, alts: relativesOf(word.text, word.stem, word.prefix), who: undefined, alike: undefined });
  const isLight = request.words.map((word) => !full.has(word));
  const wordMatchers = words.map(matcherOf);
  const extraMatcher = extraMatcherOf(options.expansionTerms, wordMatchers);
  const hasExtra = extraMatcher.short.length > 0;
  const matchers = hasExtra ? [...wordMatchers, extraMatcher] : wordMatchers;
  const extraBit = bit(words.length);
  const allBits = 2 * extraBit - 1;
  // Without a filter nothing is guaranteed.
  const creditedBits = words.reduce(
    (bits, _, i) => (filter && options.credited.includes(i) ? bits | bit(i) : bits),
    0
  );
  /** The words whose tags are a detail, not a role. */
  const detailTags = words.reduce((bits, word, i) => (tagIsDetail(word) ? bits | bit(i) : bits), 0);
  /** The words whose past jobs are the best place, not a detail. */
  const leftBits = words.reduce((bits, word, i) => (leftIsBest(word) ? bits | bit(i) : bits), 0);
  /** The words that count in full. */
  const fullBits = words.reduce((bits, _, i) => (isLight[i] ? bits : bits | bit(i)), 0);
  /** The words the filter does not answer. */
  const asked = words.flatMap((_, i) => (creditedBits & bit(i) ? [] : [i]));
  /** Those someone has to match to count as found by what was typed. */
  const askedInFull = asked.filter((i) => !isLight[i]);
  /**
   * Whatever finds people. A light word finds nobody. It counts for whoever the others find,
   * wherever it stands: a plumber tagged "recommended" has both words of "recommended plumbers".
   */
  const finders = matchers.filter((_, i) => !isLight[i]);
  const lightOnes = matchers.filter((_, i) => isLight[i]);
  const bitsWhere = (light: boolean) => matchers.reduce((bits, _, i) => (!!isLight[i] === light ? bits | bit(i) : bits), 0);
  const finderBits = bitsWhere(false);
  const forEachWord = (part: (i: number) => SqlText, separator: SqlText) =>
    sql.join(words.map((_, i) => part(i)), separator);

  // Without a filter a tag or job counts whoever's contact it is on, since checking costs a lookup
  // for each. "top" leaves out anyone from another account, so the most a stray link can do is
  // move a weight or, in "ahead", take up a place on the shortlist.
  const inFilter = (contactId: SqlText) => (filter ? sql`join allowed on allowed.id = ${contactId}` : sql``);
  const known = rememberedContactCount(userId);
  const changesBefore = contactChanges();
  /** Counts the people of the account: where nobody did in the last minute, or where they are all read anyway. */
  const count = everyone ? sql`(select count(*) from everyone)` : known === undefined ? sql`(select people from network)` : null;
  const total =
    // One word is the whole request whatever it weighs.
    words.length === 1 ? sql`0` : filter && !everyone ? sql`(select count(*) from allowed)` : count ?? sql`${known}`;
  const tsv = sql`contacts.search_tsv`;
  const labelled = (m: Matcher, labels: string) => says(sql`found.search_tsv`, inText(m), labels);
  /** The highest rough place of each word in someone's text. A credited one counts in full anyway. */
  const roughInText = [
    ...asked.map((i) => {
      const m = wordMatchers[i];
      const role = mayBePerson(m)
        ? sql`when ${labelled(m, "AB")} then case when ${labelled(m, "A")} then ${num(inName(i))} else ${num(inRole(i))} end`
        : sql`when ${labelled(m, "B")} then ${num(inRole(i))}`;
      const detail = sql`when ${labelled(m, "C")} then ${num(inDetail(i))}`;
      const { exactInB, exactInC } = placesFor(m);
      // A detail worth no more than a mention is one, and needs no bit.
      const best = exactInC <= PLACE.exactInD ? role : exactInC > exactInB ? sql`${detail} ${role}` : sql`${role} ${detail}`;
      return sql`case when not ${has("found.said", bit(i))} then 0 ${best} else 0 end`;
    }),
    // An extra term is worth the same in a name as in a role, and in a detail as in the notes.
    ...(hasExtra
      ? [sql`case when ${has("found.said", extraBit)} and ${labelled(extraMatcher, "AB")} then ${num(inRole(words.length))} else 0 end`]
      : []),
  ];
  const lightShare = Math.min(LIGHT_SHARE, LIGHT_TOTAL / isLight.filter(Boolean).length);
  /** The words that say together what somebody needs: "raise money". */
  const inNeed = (i: number) => words.flatMap(({ need }, j) => (j === i || (need && need === words[i].need && !isLight[j]) ? [j] : []));
  /**
   * A word weighs what it is rare, and a light one a small part of the least of the others. Those
   * of one need weigh the same, or a rare "raise" in a title would come before an investor.
   */
  const rarityOf = (i: number) => sql`((${sql.join(inNeed(i).map((j) => col("r", j)), sql` + `)}) / ${num(inNeed(i).length)})`;
  /**
   * What was asked for beside a word and the need it is part of, but for the light words. A goal is
   * mostly about what the need is for, "raise money for my app that helps nurses", so of its words
   * only those count that say where somebody is: "get a job at Stripe".
   */
  const beside = (i: number) =>
    words.flatMap(({ goal, cue }, j) =>
      isLight[j] || inNeed(i).includes(j) || goal !== words[i].goal || (goal !== undefined && !cue) ? [] : [j]);
  const leastRare = (some: number[]) => sql`least(${sql.join(some.map((j) => col("r", j)), sql`, `)})`;
  const weightOf = (i: number) =>
    isLight[i]
      ? sql`${num(lightShare)} * ${leastRare([i, ...words.flatMap((_, j) => (isLight[j] ? [] : [j]))])}`
      // However rare a "job" is, and wherever it is said, it says less than the company it is at.
      : words[i].raised && beside(i).length
        ? sql`least(${col("r", i)}, ${num(PLACE.other)} * ${leastRare(beside(i))})`
        : sql`${num(words[i].share ?? 1)} * ${rarityOf(i)}`;
  /**
   * What only seeing to a word is worth. A need is one word however many it takes to say, and never
   * the one that says most, so that whoever is at the company comes before whoever could find
   * somebody a job there.
   */
  const seen = words.flatMap(({ who }, i) => (who && !(creditedBits & bit(i)) ? [i] : []));
  /** Which words somebody has nothing of and only sees to, where there is any to see to. */
  const onlySees = seen.length ? sql`, only_sees` : sql``;
  const needPlace = (i: number) => {
    const own = sql.join(inNeed(i).map((j) => col("w", j)), sql` + `);
    return sql`${num(PLACE.other)} * least(${sql.join([sql`1`, ...beside(i).map((j) => sql`${col("w", j)} / ${num(words[j].share ?? 1)} / (${own})`)], sql`, `)})`;
  };
  /** How many people have a word. Whoever only sees to it makes it no less rare, but one that is seen to is not unheard of. */
  const peopleWith = (i: number) => {
    const all = sql`coalesce(sum(people) filter (where ${has("hit", bit(i))}), 0)`;
    if (!seen.includes(i)) return all;
    return sql`greatest(coalesce(sum(people) filter (where ${has("(hit & ~only_sees)", bit(i))}), 0), least(1, ${all}))`;
  };
  const orNeed = (row: string, i: number, place: SqlText) =>
    seen.includes(i) ? sql`case when ${has(`${row}.only_sees`, bit(i))} then ${col("weights.s", i)} else ${place} end` : place;
  const roughPlace = (i: number) =>
    creditedBits & bit(i)
      ? sql`1`
      : sql`case ${sql.join(
          roughPlaces(i, words[i]).map(([place, bits]) => sql`when ${has("rough", bits)} then ${num(place)}`),
          sql` `
        )} when ${has("faint", bit(i))} then ${alikeIn("combinations", fullBits)} when ${has("hit", bit(i))} then ${num(PLACE.exactInD)} else 0 end`;
  /**
   * The place of a word. The states that "MA" and the like may be short for count, all of them
   * together, for less than any other word does, so that "Laura Kim in MA" is Laura Kim, and no
   * Laura in Boston. The letters count in full.
   */
  const finalPlace = (i: number) => {
    const place = placeOf(wordMatchers[i], i, fullBits);
    const others = words.flatMap((word, j) => (j === i || isLight[j] || word.guessed ? [] : [col("weights.w", j)]));
    if (!words[i].guessed || !others.length) return place;
    const most = LIGHT_TOTAL / words.filter((word) => word.guessed).length;
    const { exact, stem } = wordMatchers[i];
    const isTyped = sql`${has("(top.tagged | top.now_at | top.was_at)", bit(i))} or ${says(sql`top.search_tsv`, [...exact, ...stem])}`;
    return sql`least(${place}, case when ${isTyped} then 1 else ${num(most)} * least(${sql.join(others, sql`, `)}) / ${col("weights.w", i)} end)`;
  };
  const roughExtra = hasExtra
    ? sql`case when ${has("rough", inRole(words.length) | inDetail(words.length))} then ${num(PLACE.shortInAB)}
          when ${has("hit", extraBit)} then ${num(PLACE.other)} else 0 end`
    : sql`0`;

  // Both passes rank by the same two things, over a row of places. First, whether anything that
  // was typed matched, rather than only the filter or an extra term.
  const typedIn = (row: string) =>
    sql`greatest(${sql.join([sql`0`, ...askedInFull.map((i) => col(`${row}.p`, i))], sql`, `)}) > 0`;
  // Then weight times place, word by word. An extra term may raise one word, the one where
  // that helps most. Each choice is added up in full rather than as a difference from the plain
  // sum, so that rounding can never put someone with a word behind someone without it.
  const sumIn = (row: string, raised = -1) =>
    forEachWord((i) => {
      const place = col(`${row}.p`, i);
      return sql`${i === raised ? sql`greatest(${place}, ${sql.raw(row)}.extra)` : place} * ${col("w", i)}`;
    }, sql` + `);
  const scoreIn = (row: string) =>
    hasExtra ? sql`greatest(${forEachWord((i) => sumIn(row, i), sql`, `)})` : sumIn(row);

  // The first pass takes "Marketing" for "mark" and "Venture Capital" for "VC". Where the
  // shortlist ends among people it ranks as equals, the places the second pass would give in a
  // name or role decide who gets in. That reads text again, so only those equals are asked.
  // It settles nothing else, so a crowd can still keep out the few with the word itself: when
  // the crowd ranks above them (450 people named Johnson and one at John Deere, for "john"), or
  // when all of them have it only in a detail or the notes.
  const closerPlace = (i: number) => {
    // After these a detail or a past job may be worth more than a role, so every place has to be told apart.
    if (words[i].cue === "in" || tagIsDetail(words[i]) || leftIsBest(words[i])) return placeOf(wordMatchers[i], i, fullBits, MATCHED);
    const { exact, stem, short } = wordMatchers[i];
    const place = placesFor(wordMatchers[i]);
    const role = roleLabels(wordMatchers[i]);
    // A tag or a current job is worth as much in any form of the word.
    const steps: Step[] = [
      [place.tag, has("matched.tagged", bit(i))],
      [place.currentJob, has("matched.now_at", bit(i))],
      [place.exactInB, says(tsv, exact, role)],
    ];
    if (short.length) {
      steps.push([place.shortInTag, has("matched.tagged_short", bit(i))], [place.stemInAB, says(tsv, stem, role)]);
    }
    // Whoever is left has another form of the word, or a short form where it has any.
    const otherwise = short.length ? place.shortInAB : place.stemInAB;
    return sql`case when not ${has("matched.rough", inName(i) | inRole(i))} then 0 ${bestOf(steps, otherwise)} end`;
  };
  const closerScore = askedInFull.length
    ? sql`case when scored.upto > ${num(SHORTLIST)} then ${sql.join(
        askedInFull.map((i) => sql`${closerPlace(i)} * weights.${col("w", i)}`),
        sql` + `
      )} end desc, `
    : sql``;

  /**
   * A row for each tag and job that has one of these words, whose bits are `bits`, as in
   * `rowsOfHits`. `among` joins the people to look at.
   */
  const rowsOfLinks = (some: Matcher[], bits: number, among: (contactId: SqlText) => SqlText) => sql`
      select link.contact_id as id, 0 as said, tag.tagged, tag.tagged_short, 0 as now_at, 0 as was_at, null::int as left_in,
        0 as rough, tag.alike, 0 as alike_at, 0 as form_at, tag.sees
      from tag_matches tag join contact_tags link on link.tag_id = tag.id ${among(sql`link.contact_id`)}
      where ${has("(tag.tagged | tag.tagged_short | tag.alike | tag.sees)", bits)}
      union all
      select job.contact_id, 0, 0, 0,
        case when job.is_current then found.bits else 0 end,
        case when job.is_current then 0 else found.bits end,
        -- An employer whose name only starts like a word, or has a form of it, is no job they left.
        case when found.bits > 0 then job.end_year end, 0, 0, found.alike, found.form, 0
      from (
        -- "offset 0" has the padded name made once a row rather than once a pattern.
        select contact_id, is_current, end_year, ' ' || organization_normalized || ' ' as org
        from contact_experiences where user_id = ${userId} and ${mayWorkAt(some.flatMap((m) => [...m.org, ...m.orgForm, ...m.alike]))} offset 0
      ) job
      cross join lateral (
        select ${bitsOf(matchers, (m) => m.org, worksAt)} as bits, ${bitsOf(matchers, (m) => m.alike, worksAt)} as alike,
          ${bitsOf(matchers, (m) => m.orgForm, worksAt)} as form
      ) found
      ${among(sql`job.contact_id`)}
      where ${has("(found.bits | found.alike | found.form)", bits)}`;

  /** What a text has of all the words: three masks, `said`, `alike` and `sees`. */
  const inOwnText = {
    said: bitsOf(matchers, inText, (terms) => says(tsv, terms)),
    alike: bitsOf(matchers, (m) => m.alike, (terms) => says(tsv, terms)),
    sees: bitsOf(matchers, (m) => m.who, (_, m) => seesTo(m)),
  };
  /** A text has one of these words, or may see to one: `seesTo` looks closer. */
  const mayHave = (some: Matcher[]) => says(tsv, some.flatMap((m) => [...inText(m), ...m.who, ...m.alike]));

  /**
   * A row for each text, tag and job that has one of these words, whose bits are `bits`. In
   * order: id, said, tagged, tagged_short, now_at, was_at, left_in, rough, alike, alike_at,
   * form_at, sees. `alike` and `alike_at` are for what only starts like a word, in a text or tag and
   * in an employer's name, `form_at` for a form of a word in an employer's name, and `sees` for
   * whoever sees to it.
   * `among` joins the people to look at, and `amongTexts` those whose text to read.
   */
  const rowsOfHits = (some: Matcher[], bits: number, among: (contactId: SqlText) => SqlText, amongTexts = among) => sql`
      select found.id, found.said, 0 as tagged, 0 as tagged_short, 0 as now_at, 0 as was_at, null::int as left_in,
        ${roughInText.length ? sql.join(roughInText, sql` | `) : sql`0`} as rough, found.alike, 0 as alike_at, 0 as form_at, found.sees
      from (
        -- "offset 0" has "said" worked out once a row rather than wherever it is used.
        select contacts.id, contacts.search_tsv, ${
          // With one matcher and only one way to be found by it, the "where" has already asked.
          matchers.length === 1 && !matchers[0].alike.length && !matchers[0].who.length ? sql`1` : inOwnText.said
        } as said, ${inOwnText.alike} as alike, ${inOwnText.sees} as sees
        from contacts ${amongTexts(sql`contacts.id`)}
        where contacts.user_id = ${userId} and ${mayHave(some)} offset 0
      ) found${some.some((m) => m.who.length) ? sql` where (found.said | found.alike | found.sees) > 0` : sql``}
      union all${rowsOfLinks(some, bits, among)}`;

  /** What the masks of a person come to, where `all` puts those of their rows together. */
  const outcome = (all: (masks: SqlText) => SqlText) => {
    const others = sql`said | tagged | tagged_short | now_at | was_at | form_at`;
    return sql`${all(sql`alike_at | form_at`)} as other_at,
        ${all(sql`${others} | alike | alike_at | sees`)} | ${num(creditedBits)} as hit,
        -- The words they have nothing of but one that starts alike.
        ${all(sql`alike | alike_at`)} & ~(${all(sql`${others} | sees`)} | ${num(creditedBits)}) as faint${
          seen.length ? sql`, ${all(sql`sees`)} & ~(${all(others)} | ${num(creditedBits)}) as only_sees` : sql``
        }`;
  };

  /** "matched" is who has what, and "combinations" how many people have the same. */
  const firstPass = () => sql`, hits as (${rowsOfHits(finders, finderBits, inFilter)}
      ${creditedBits ? sql`union all select id, 0, 0, 0, 0, 0, null, 0, 0, 0, 0, 0 from allowed` : sql``}
    )${
      lightOnes.length
        ? sql`, people as materialized (
      select id, bit_or(said) as said from hits group by id
    ), light_hits as (${rowsOfHits(
      lightOnes,
      bitsWhere(true),
      (contactId) => sql`join people on people.id = ${contactId}`,
      // A text that has one of the other words was read for the light ones as well.
      (contactId) => sql`join people on people.id = ${contactId} and people.said = 0`
    )}
    )`
        : sql``
    }, matched as materialized (
      select id,
        bit_or(rough | ((${detailTags ? sql`((tagged | tagged_short) & ${num(allBits & ~detailTags)})` : sql`tagged | tagged_short`} | now_at) << ${num(MASK_WIDTH)}) | was_at${
          detailTags ? sql` | ((tagged | tagged_short) & ${num(detailTags)})` : sql``
        }${
          leftBits ? sql` | ((was_at & ${num(leftBits)}) << ${num(2 * MASK_WIDTH)})` : sql``
        }) as rough,
        bit_or(said) as said, bit_or(tagged) as tagged, bit_or(tagged_short) as tagged_short,
        bit_or(now_at) as now_at, bit_or(was_at) as was_at, bit_or(alike) as alike, bit_or(sees) as sees,
        case when bit_or(now_at) = 0 then max(left_in) end as left_in, ${outcome((masks) => sql`bit_or(${masks})`)}
      from ${lightOnes.length ? sql`(select * from hits union all select * from light_hits) hits` : sql`hits`} group by id
    ), combinations as materialized (
      select hit, rough, faint${onlySees}, count(*) as people from matched group by hit, rough, faint${onlySees}
    )`;
  /** "top" is who gets the closer look. */
  const shortlist = () => sql`, scored as materialized (
      -- "ahead" is how many people come before everyone with these places, and "upto" counts
      -- them and their equals too.
      select *, coalesce(sum(people) over (
        order by typed desc, score desc groups between unbounded preceding and 1 preceding
      ), 0) as ahead, sum(people) over (order by typed desc, score desc) as upto
      from (
        select hit, rough, faint${onlySees}, people, ${typedIn("roughly")} as typed, ${scoreIn("roughly")} as score
        from (
          select combinations.*, ${roughExtra} as extra, ${forEachWord((i) => sql`${orNeed("combinations", i, roughPlace(i))} as ${col("p", i)}`, sql`, `)}
          from combinations${seen.length ? sql` cross join weights` : sql``}
        ) roughly, weights
      ) ranked
    ), top as materialized (
      -- Contacts are joined only here, for those who can still make the shortlist.
      select matched.*, contacts.closeness, contacts.search_tsv, contacts.full_name, contacts.preferred_name,
        contacts.school, contacts.title
      from scored join matched using (hit, rough, faint${onlySees})
      join contacts on contacts.id = matched.id and contacts.user_id = ${userId}${asked.length ? sql` cross join weights` : sql``}
      where scored.ahead < ${num(SHORTLIST)}
      order by scored.typed desc, scored.score desc, ${closerScore}contacts.closeness desc nulls last, matched.id
      limit ${num(SHORTLIST)}
    )`;
  /** Everyone at once, in place of both: "top" is whoever is found. */
  const inOnePass = () => sql`, everyone as materialized (
      select contacts.id, contacts.closeness, contacts.search_tsv, contacts.full_name, contacts.preferred_name,
        contacts.company, contacts.school, contacts.title, contacts.industry, contacts.location
      from contacts where contacts.user_id = ${userId}${filter ? sql` and (${filter})` : sql``}
    ), links as materialized (
      select id, bit_or(tagged) as tagged, bit_or(tagged_short) as tagged_short, bit_or(now_at) as now_at, bit_or(was_at) as was_at,
        bit_or(alike) as alike, bit_or(alike_at) as alike_at, bit_or(form_at) as form_at, bit_or(sees) as sees, max(left_in) as left_in,
        bit_or(tagged | tagged_short | now_at | was_at | alike | alike_at | form_at | sees) & ${num(finderBits)} as finders
      from (${rowsOfLinks(matchers, allBits, () => sql``)}
      ) link group by id
    ), top as materialized (
      select id, closeness, search_tsv, full_name, preferred_name, school, title, said, tagged, tagged_short, now_at, was_at, alike, sees,
        case when now_at = 0 then left_in end as left_in, ${outcome((masks) => sql`(${masks})`)}
      from (
        select contact_id as id, contacts.closeness, contacts.search_tsv, contacts.full_name, contacts.preferred_name, contacts.school,
          contacts.title, ${inOwnText.said} as said, coalesce(tagged, 0) as tagged, coalesce(tagged_short, 0) as tagged_short,
          coalesce(now_at, 0) as now_at, coalesce(was_at, 0) as was_at, coalesce(alike, 0) | ${inOwnText.alike} as alike,
          coalesce(alike_at, 0) as alike_at, coalesce(form_at, 0) as form_at, coalesce(sees, 0) | ${inOwnText.sees} as sees,
          left_in, finders
        from (
          -- As in "saidInNotes", the index is copied once for the many looks at it.
          select links.*, contacts.id as contact_id, contacts.closeness, ts_filter(contacts.search_tsv, '{a,b,c,d}') as search_tsv,
            contacts.full_name, contacts.preferred_name, contacts.school, contacts.title, contacts.industry, contacts.location
          from everyone contacts left join links on links.id = contacts.id${
            creditedBits ? sql`` : sql`
          where finders > 0 or ${mayHave(finders)}`
          } offset 0
        ) contacts offset 0
      ) found${creditedBits ? sql`` : sql` where finders > 0 or (said | alike | sees) > 0`}
    )`;

  const statement = sql`
    with ${
      filter && !everyone
        ? sql`allowed as materialized (
      select contacts.id from contacts where contacts.user_id = ${userId} and (${filter})
    ), `
        : sql``
    }${
      count && !filter && !everyone ? sql`network as materialized (select count(*) as people from contacts where contacts.user_id = ${userId}), ` : sql``
    }tag_matches as materialized (
      select tag.id, ${bitsOf(matchers, inTag, (terms) => says(sql`tag.words`, terms))} as tagged,
        ${bitsOf(matchers, (m) => m.shortInTag, (terms) => says(sql`tag.words`, terms))} as tagged_short,
        ${bitsOf(matchers, (m) => m.alike, (terms) => says(sql`tag.words`, terms))} as alike,
        ${bitsOf(matchers, (m) => m.who, (terms) => saysOfJob(sql`tag.words`, terms))} as sees
      -- Postgres reads "vc/angel" and "vc.angel" as one word each, a path and a host.
      from (select id, to_tsvector('simple', translate(name, '/.', '  ')) as words from tags where user_id = ${userId}) tag
      where ${says(sql`tag.words`, matchers.flatMap((m) => [...inTag(m), ...m.shortInTag, ...m.alike, ...m.who]))}
    )${everyone ? inOnePass() : firstPass()}, weights as materialized (
      ${seen.length ? sql`select *, ${sql.join(seen.map((i) => sql`${needPlace(i)} as ${col("s", i)}`), sql`, `)} from (` : sql``}select ${forEachWord((i) => sql`${weightOf(i)} as ${col("w", i)}`, sql`, `)}
      from (
        select ${forEachWord(
          (i) => sql`greatest(${num(MIN_WEIGHT)}, ln(1 + (total - ${col("n", i)} + 0.5) / (${col("n", i)} + 0.5)))::float8 as ${col("r", i)}`,
          sql`, `
        )}
        from (
          select ${total}::float8 as total, ${forEachWord(
            (i) => sql`${peopleWith(i)}::float8 as ${col("n", i)}`,
            sql`, `
          )}
          from ${everyone ? sql`(select *, 1 as people from top) one` : sql`combinations`}
        ) counted
      ) rarity${seen.length ? sql`) weighed` : sql``}
    )${everyone ? sql`` : shortlist()}, placed as materialized (
      select top.id, top.full_name, top.preferred_name, top.closeness, top.left_in,
        top.sees${onlySees}, (top.said | top.tagged | top.tagged_short | top.alike | top.sees) > 0 as via_text,
        (top.now_at | top.was_at | top.other_at) > 0 as via_history, top.now_at > 0 as current,
        ${hasExtra ? sql`least(${placeOf(extraMatcher, words.length, fullBits)}, ${num(PLACE.shortInAB)})` : sql`0`} as extra,
        ${forEachWord((i) => sql`${creditedBits & bit(i) ? sql`1` : orNeed("top", i, finalPlace(i))} as ${col("p", i)}`, sql`, `)}
      from top cross join weights
    )
    -- Counting without a group gives one row even over nobody, so "weights" always has its row,
    -- with a column per request word. The hits are one value beside it, null when there are none.
    select weights.*, (
      select json_agg(best) from (
        select placed.* from placed
        order by ${typedIn("placed")} desc, ${scoreIn("placed")} desc,
          placed.closeness desc nulls last, placed.left_in desc nulls first, placed.id
        limit ${num(MAX_HITS)}
      ) best
    ) as hits${everyone?.names ? sql`, (select json_agg(named) from (${everyone.names}) named) as named` : sql``}${
      count && (everyone || !filter) ? sql`, ${count} as people` : sql``
    }
    from weights
  `;
  const result = await (await getDb()).execute(toSql(statement));

  type Row = Pick<WordHit, "id" | "closeness" | "extra" | "current"> &
    Record<`p${number}`, number> & {
      sees: number;
      only_sees?: number;
      full_name: string;
      preferred_name: string | null;
      via_text: boolean;
      via_history: boolean;
      left_in: number | null;
    };
  type Answer = Record<`${"w" | "s"}${number}`, number> & { hits: Row[] | null; named?: unknown[] | null; people?: number };
  const [row] = rowsOf<Answer>(result);
  if (row.people !== undefined) {
    // Those who pass a filter are not all there are, but may be too many to go on in one pass.
    if (!filter) rememberContactCount(userId, Number(row.people), changesBefore);
    else if (Number(row.people) > SHORTLIST) rememberAtLeast(userId, Number(row.people));
  }
  const needs = [...new Map(seen.map((i) => [inNeed(i)[0], { whole: inNeed(i), place: Number(row[`s${i}`]) }])).values()];
  /**
   * Of a need of several words a person has either the words or the need, whichever is worth more.
   * With one of the words in a title and the need for the other, "Investor, money markets" would
   * come before whoever's notes say that they raised money.
   */
  const read = (hit: Row): Pick<WordHit, "places" | "seesTo"> => {
    const places = words.map((_, i) => hit[`p${i}`]);
    const seesTo = words.map((_, i) => ((hit.only_sees ?? 0) & bit(i)) > 0);
    for (const { whole, place } of needs.filter((need) => need.whole.some((i) => hit.sees & bit(i)))) {
      const said = whole.map((i) => (seesTo[i] ? 0 : places[i]));
      const isNeed = said.reduce((sum, one) => sum + one, 0) < place * whole.length;
      whole.forEach((i, at) => {
        places[i] = isNeed ? place : said[at];
        seesTo[i] = isNeed;
      });
    }
    return { places, seesTo };
  };
  return {
    hits: (row.hits ?? []).map((hit) => ({
      id: hit.id,
      fullName: hit.full_name,
      preferredName: hit.preferred_name,
      closeness: hit.closeness,
      ...read(hit),
      extra: hit.extra,
      viaText: hit.via_text,
      viaHistory: hit.via_history,
      current: hit.current,
      leftIn: hit.left_in,
    })),
    weights: words.map((_, i) => Number(row[`w${i}`])),
    named: row.named ?? [],
  };
}

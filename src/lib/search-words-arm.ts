/**
 * Everyone who matches any word of a people search, with how well and where each word matched.
 *
 * A match can sit in the contact's own text (`search_tsv`), in a tag, or in stored history,
 * which holds employers and schools. One statement reads all three, because a word's weight
 * depends on how many people it matches in any of them, and nobody can be ranked without it.
 *
 * It scores twice. The first pass adds up the weights of the words each person matches, which is
 * cheap enough to do for everyone. Only the best few hundred get the second, which looks at where
 * each word matched. Among equals the first pass keeps a name, role or tag ahead of a mention in
 * the notes, and then whoever is closer, so a crowd cannot push the right person out of reach.
 */
import { sql, type SQL } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { LEGAL_SUFFIXES, normalizeCompanyKey } from "@/lib/company-name";
import { escapeLike } from "@/lib/contact-search-rank";
import type { RequestWord, SearchRequest } from "@/lib/search-request";

export type WordHit = {
  id: string;
  closeness: number | null;
  /** Per request word, 0 to 1: how well and where it matched. */
  places: number[];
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
 * What a match is worth. `search_tsv` labels: A name; B company, school, title; C email,
 * location, how met, industry, opportunities; D summary and notes. "Stem" is another form of
 * the word, "short" another way of saying it.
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
  pastJob: 0.85,
  stemInC: 0.81,
  exactInD: 0.7,
  other: 0.6,
} as const;

/**
 * Longer than any real word or company name. Without a limit a pasted page reaches Postgres as
 * one phrase, which overflows its stack, and a word over 2 KB is left out of a phrase, which
 * then matches on the words around it.
 */
const MAX_TERM_LENGTH = 100;

/** A cleaned word or phrase. `prefix` also takes the longer words it starts. */
type Term = { phrase: string; prefix: boolean };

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

/** The terms that match one request word, or all the extra terms together. */
type Matcher = { exact: Term[]; stem: Term[]; short: Term[]; shortInTag: Term[]; org: Term[] };

function matcherOf(word: RequestWord): Matcher {
  const form = word.prefix ? startOfWord : wholeWord;
  const short = word.alts.map(clean);
  return {
    exact: asWritten(clean(word.text)),
    stem: form(clean(word.stem)),
    short: short.flatMap(asWritten),
    shortInTag: short.flatMap(wholeWord),
    org: form(normalizeCompanyKey(clean(word.orgStem ?? ""))),
  };
}

/** An extra term is another way of saying something, so it matches the way a short form does. */
function extraMatcherOf(expansionTerms: string[]): Matcher {
  const terms = expansionTerms
    .slice(0, MAX_EXTRA_TERMS)
    .map(clean)
    // "C++" leaves a lone letter, which is mostly found as somebody's initial.
    .filter((term) => !/^[a-z]$/.test(term));
  // On its own "inc" picks out no company, and neither does the "l" left of "Él".
  const orgs = terms.map(normalizeCompanyKey).filter((key) => key.length >= 2 && !LEGAL_SUFFIXES.has(key));
  return {
    exact: [],
    stem: [],
    short: terms.flatMap(asWritten),
    shortInTag: terms.flatMap(wholeWord),
    org: orgs.flatMap(wholeWord),
  };
}

const inText = (m: Matcher) => [...m.exact, ...m.stem, ...m.short];
const inTag = (m: Matcher) => [...m.exact, ...m.stem];

/** `vector` holds one of the terms, under one of `labels` when given. */
function says(vector: SQL, terms: Term[], labels = ""): SQL {
  if (!terms.length) return sql`false`;
  const query = terms
    .map(({ phrase, prefix }) => {
      const flags = `${prefix ? "*" : ""}${labels}`;
      return flags ? `'${phrase}':${flags}` : `'${phrase}'`;
    })
    .join(" | ");
  return sql`${vector} @@ to_tsquery('simple', ${query})`;
}

/**
 * The organization is one of the terms or has one in it, from the start of a word: "art" is in
 * "art house" and not in "startup ventures". `job.org` has a space at each end, so the first
 * and last words need no patterns of their own.
 */
function worksAt(terms: Term[]): SQL {
  if (!terms.length) return sql`false`;
  const patterns = terms.map(({ phrase, prefix }) => `% ${escapeLike(phrase)}${prefix ? "" : " "}%`);
  return sql`(${sql.join(patterns.map((pattern) => sql`job.org like ${pattern}`), sql` or `)})`;
}

const num = (value: number) => sql.raw(String(value));
const col = (name: string, i: number) => sql.raw(`${name}${i}`);
/**
 * Who matched what is kept in bit masks: bit i for request word i, and the bit after the last
 * for the extra terms. A request has at most 8 words, so they fit an integer.
 */
const bit = (i: number) => 1 << i;
const has = (mask: string, bits: number) => sql.raw(`(${mask} & ${bits}) > 0`);

function bitsOf(matchers: Matcher[], matches: (m: Matcher) => SQL): SQL {
  return sql`(${sql.join(
    matchers.map((m, i) => sql`case when ${matches(m)} then ${num(bit(i))} else 0 end`),
    sql` | `
  )})`;
}

/** The highest place that applies to one matcher, or 0 for someone it does not match. */
function placeOf(m: Matcher, i: number): SQL {
  const tsv = sql`contacts.search_tsv`;
  const steps: Array<[place: number, applies: SQL]> = [
    [PLACE.exactInA, says(tsv, m.exact, "A")],
    [PLACE.exactInB, says(tsv, m.exact, "B")],
    [PLACE.tag, has("top.tagged", bit(i))],
    [PLACE.currentJob, has("top.now_at", bit(i))],
    [PLACE.exactInC, says(tsv, m.exact, "C")],
    [PLACE.stemInAB, says(tsv, m.stem, "AB")],
    [PLACE.shortInAB, says(tsv, m.short, "AB")],
    [PLACE.shortInTag, has("top.tagged_short", bit(i))],
    [PLACE.pastJob, has("top.was_at", bit(i))],
    [PLACE.stemInC, says(tsv, m.stem, "C")],
    [PLACE.exactInD, says(tsv, m.exact, "D")],
  ];
  // The first condition that holds decides, so the order has to follow the values.
  steps.sort(([a], [b]) => b - a);
  return sql`case when not ${has("top.hit", bit(i))} then 0 ${sql.join(
    steps.map(([place, applies]) => sql`when ${applies} then ${num(place)}`),
    sql` `
  )} else ${num(PLACE.other)} end`;
}

/**
 * Up to 200 people, best first, and one weight per request word in the same order.
 *
 * `filter` is a condition on `contacts`. `credited` are the indexes of the words it already
 * guarantees: everyone passing it matches those in full, even with nothing else to show for
 * it. `expansionTerms` never change a place or a weight; they are reported in `extra`.
 */
export async function wordsArm(
  userId: string,
  request: SearchRequest,
  options: { filter: SQL | null; credited: number[]; expansionTerms: string[] }
): Promise<{ hits: WordHit[]; weights: number[] }> {
  const { words } = request;
  if (!words.length) return { hits: [], weights: [] };
  const { filter } = options;

  const wordMatchers = words.map(matcherOf);
  const extraMatcher = extraMatcherOf(options.expansionTerms);
  const matchers = [...wordMatchers, extraMatcher];
  const wordBits = bit(words.length) - 1;
  const extraBit = bit(words.length);
  // Without a filter nothing is guaranteed.
  const creditedBits = words.reduce(
    (bits, _, i) => (filter && options.credited.includes(i) ? bits | bit(i) : bits),
    0
  );
  const forEachWord = (part: (i: number) => SQL, separator: SQL) =>
    sql.join(words.map((_, i) => part(i)), separator);

  // Whose tags and jobs count. contact_tags has no user_id of its own, so the contact's keeps a
  // stray link to someone else's contact out of the counts as well as out of the results.
  const ownedBy = (contactId: SQL) =>
    filter
      ? sql`join allowed person on person.id = ${contactId}`
      : sql`join contacts person on person.id = ${contactId} and person.user_id = ${userId}`;
  const total =
    // One word is the whole request whatever it weighs, so its people are not worth counting.
    words.length === 1
      ? sql`0`
      : filter
        ? sql`(select count(*) from allowed)`
        : sql`(select count(*) from contacts where contacts.user_id = ${userId})`;
  const anyWord = wordMatchers.flatMap(inText);
  const tsv = sql`contacts.search_tsv`;

  const db = await getDb();
  const result = await db.execute(sql`
    with ${
      filter
        ? sql`allowed as materialized (
      select contacts.id, contacts.closeness from contacts where contacts.user_id = ${userId} and (${filter})
    ), `
        : sql``
    }tag_matches as materialized (
      select tag.id, ${bitsOf(matchers, (m) => says(sql`tag.words`, inTag(m)))} as tagged,
        ${bitsOf(matchers, (m) => says(sql`tag.words`, m.shortInTag))} as tagged_short
      -- Postgres reads "vc/angel" and "vc.angel" as one word each, a path and a host.
      from (select id, to_tsvector('simple', translate(name, '/.', '  ')) as words from tags where user_id = ${userId}) tag
      where ${says(sql`tag.words`, matchers.flatMap((m) => [...inTag(m), ...m.shortInTag]))}
    ), hits as (
      -- "strength" is the best place any word matched: 3 a name, 2 a role, tag or current job,
      -- 1 a detail or past job, 0 the notes. It only orders people whose words weigh the same.
      select contacts.id, contacts.closeness, ${bitsOf(matchers, (m) => says(tsv, inText(m)))} as said,
        0 as tagged, 0 as tagged_short, 0 as now_at, 0 as was_at, null::int as left_in,
        case when ${says(tsv, anyWord, "A")} then 3 when ${says(tsv, anyWord, "B")} then 2
          when ${says(tsv, anyWord, "C")} then 1 else 0 end as strength
      from contacts ${filter ? sql`join allowed on allowed.id = contacts.id` : sql``}
      where contacts.user_id = ${userId} and ${says(tsv, matchers.flatMap(inText))}
      union all
      select person.id, person.closeness, 0, tag.tagged, tag.tagged_short, 0, 0, null,
        case when ${has("(tag.tagged | tag.tagged_short)", wordBits)} then 2 else 0 end
      from tag_matches tag join contact_tags link on link.tag_id = tag.id ${ownedBy(sql`link.contact_id`)}
      union all
      select person.id, person.closeness, 0, 0, 0,
        case when job.is_current then found.bits else 0 end, case when job.is_current then 0 else found.bits end,
        job.end_year, case when not ${has("found.bits", wordBits)} then 0 when job.is_current then 2 else 1 end
      from (
        -- "offset 0" has the padded name made once a row rather than once a pattern.
        select contact_id, is_current, end_year, ' ' || organization_normalized || ' ' as org
        from contact_experiences where user_id = ${userId} offset 0
      ) job
      cross join lateral (select ${bitsOf(matchers, (m) => worksAt(m.org))} as bits) found
      ${ownedBy(sql`job.contact_id`)}
      where ${worksAt(matchers.flatMap((m) => m.org))}
      ${creditedBits ? sql`union all select id, closeness, 0, 0, 0, 0, 0, null, 0 from allowed` : sql``}
    ), matched as materialized (
      select id, max(closeness) as closeness, max(strength) as strength,
        bit_or(said) as said, bit_or(tagged) as tagged, bit_or(tagged_short) as tagged_short,
        bit_or(now_at) as now_at, bit_or(was_at) as was_at,
        bit_or(said | tagged | tagged_short | now_at | was_at) | ${num(creditedBits)} as hit,
        case when bit_or(now_at) = 0 then max(left_in) end as left_in
      from hits group by id
    ), combinations as materialized (
      select hit, count(*) as people from matched group by hit
    ), weights as materialized (
      select ${forEachWord(
        (i) => sql`greatest(${num(MIN_WEIGHT)}, ln(1 + (total - ${col("n", i)} + 0.5) / (${col("n", i)} + 0.5)))::float8 as ${col("w", i)}`,
        sql`, `
      )}
      from (
        select ${total}::float8 as total, ${forEachWord(
          (i) => sql`coalesce(sum(people) filter (where ${has("hit", bit(i))}), 0)::float8 as ${col("n", i)}`,
          sql`, `
        )}
        from combinations
      ) counted
    ), top as materialized (
      select matched.* from matched join (
        select hit, ${forEachWord((i) => sql`case when ${has("hit", bit(i))} then ${col("w", i)} else 0 end`, sql` + `)}
          + case when ${has("hit", extraBit)} and (hit & ${num(wordBits)}) <> ${num(wordBits)}
              then least(${forEachWord((i) => col("w", i), sql`, `)}) else 0 end as score
        from combinations, weights
      ) scored using (hit)
      order by scored.score desc, matched.strength desc, matched.closeness desc nulls last, matched.id
      limit ${num(SHORTLIST)}
    )
    -- Counting without a group gives one row even over nobody, so "weights" always has its row,
    -- with a column per request word. The left join keeps that row, with no person beside it,
    -- when there are no hits.
    select placed.*, weights.*
    from weights left join (
      select contacts.id, contacts.closeness, top.left_in,
        (top.said | top.tagged | top.tagged_short) > 0 as via_text,
        (top.now_at | top.was_at) > 0 as via_history, top.now_at > 0 as current,
        least(${placeOf(extraMatcher, words.length)}, ${num(PLACE.shortInAB)})::float8 as extra,
        ${forEachWord(
          (i) => (creditedBits & bit(i) ? sql`1::float8 as ${col("p", i)}` : sql`(${placeOf(wordMatchers[i], i)})::float8 as ${col("p", i)}`),
          sql`, `
        )}
      from top join contacts on contacts.id = top.id and contacts.user_id = ${userId}
    ) placed on true
    order by ${forEachWord((i) => sql`placed.${col("p", i)} * weights.${col("w", i)}`, sql` + `)} desc,
      placed.closeness desc nulls last, placed.left_in desc nulls first, placed.id
    limit ${num(MAX_HITS)}
  `);

  const rows = rowsOf<Record<string, unknown>>(result);
  return {
    hits: rows
      .filter((row) => row.id !== null)
      .map((row) => ({
        id: String(row.id),
        closeness: row.closeness === null ? null : Number(row.closeness),
        places: words.map((_, i) => Number(row[`p${i}`])),
        extra: Number(row.extra),
        viaText: row.via_text === true,
        viaHistory: row.via_history === true,
        current: row.current === true,
        leftIn: row.left_in === null ? null : Number(row.left_in),
      })),
    weights: words.map((_, i) => Number(rows[0][`w${i}`])),
  };
}

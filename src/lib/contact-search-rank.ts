/**
 * How well a contact's NAME answers a search, in one place for SQL (list and picker
 * ordering) and JS (hybrid search). No `@/db` import: schema and drizzle only.
 *
 * Tier 0: the query is the whole name or a whole word of it ("priya" in "Priya Raman").
 * Tier 1: the name starts with it ("priya" in "Priyanka Das").
 * Tier 2: a later word of the name starts with it ("don" in "Maya Donovan").
 * Tier 3: it matched somewhere else — company, tags, notes.
 */
import { sql, type SQL } from "drizzle-orm";
import { contacts } from "@/db/schema";
import { foldAccents, PLAIN_LETTERS } from "@/lib/names/key";
import { splitExclusions, type Exclusions } from "@/lib/search-exclusions";
import type { RequestWord } from "@/lib/search-request";

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export function normalizeSearchQuery(q: string): string {
  return q.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Has a letter outside ASCII, so that `foldedSql` may differ from plain `lower()`. */
export const hasAccentsSql = (text: SQL) => sql`octet_length(${text}) <> char_length(${text})`;

/** `foldAccents` in SQL. No index has it: a condition on it needs `hasAccentsSql` or the user's own rows beside it. */
export function foldedSql(text: SQL): SQL {
  const bare = sql`normalize(regexp_replace(normalize(${text}, NFD), '[\\u0300-\\u036f]', '', 'g'), NFC)`;
  return sql`(case when ${hasAccentsSql(text)} then lower(translate(${bare}, ${PLAIN_LETTERS.from}, ${PLAIN_LETTERS.to})) else lower(${text}) end)`;
}

type NameMatchTier = 0 | 1 | 2 | 3;
export const NO_NAME_MATCH = 3;

/**
 * What separates the words of a name: "Mary-Jane", "Briana (Simmons) Medley", "O’Malley".
 * Spelled out rather than `\W` or `\m`, whose idea of a letter follows the database's
 * locale: under a plain C locale "é" is not one, and "ez" would start a word in "Núñez".
 * The same text is a JS and a Postgres bracket expression, so the two cannot disagree.
 */
const SEP = `[ '’()"“”/.,-]`;
const SEP_RUN = new RegExp(`${SEP}+`);

/** The query's words, each escaped so every character the user typed is literal in a regex. */
function queryWords(query: string): string[] {
  return foldAccents(normalizeSearchQuery(query))
    .split(SEP_RUN)
    .filter(Boolean)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}

/**
 * One regex per tier, for a name in lower case without its accents (`foldAccents`). Used as-is
 * by JS (`RegExp`) and by Postgres (`~`). Words are joined by "any separators", so "mary j"
 * finds "Mary-Jane" and "o'mal" finds "O’Malley". Null when the query has no word in it at all
 * ("(" or "-").
 */
function namePatterns(query: string) {
  const words = queryWords(query);
  if (!words.length) return null;
  const body = words.join(`${SEP}+`);
  return {
    whole: `(^|${SEP})${body}(${SEP}|$)`,
    prefix: `^${SEP}*${body}`,
    wordStart: `${SEP}${body}`,
    /** The name or any later word of it starts with the query: what the search itself matches. */
    anyStart: `(^|${SEP})${body}`,
  };
}

export function nameMatchTier(fullName: string, preferredName: string | null | undefined, query: string): NameMatchTier {
  const p = namePatterns(query);
  if (!p) return NO_NAME_MATCH;
  const names = [fullName, preferredName ?? ""].map(foldAccents);
  const tier = [p.whole, p.prefix, p.wordStart].findIndex((re) => names.some((n) => new RegExp(re).test(n)));
  return tier < 0 ? NO_NAME_MATCH : (tier as NameMatchTier);
}

/** The same tiers as a SQL expression. Must agree with `nameMatchTier` (the smoke checks). */
export function nameMatchTierSql(query: string): SQL<number> {
  const p = namePatterns(query);
  // Not a bare `3`: this is used in ORDER BY, where an integer literal is a column position.
  if (!p) return sql<number>`(case when false then 0 else ${NO_NAME_MATCH} end)`;
  const name = foldedSql(sql`${contacts.fullName}`);
  const pref = foldedSql(sql`coalesce(${contacts.preferredName}, '')`);
  const either = (re: string) => sql`(${name} ~ ${re} or ${pref} ~ ${re})`;
  return sql<number>`(case when ${either(p.whole)} then 0 when ${either(p.prefix)} then 1 when ${either(p.wordStart)} then 2 else ${NO_NAME_MATCH} end)`;
}

/**
 * `foldedSql(full_name) ~ this` when the name, or any later word of it, starts with the query.
 * From two characters: one letter would list everyone who has a word starting with it.
 */
function wordStartPattern(query: string): string | null {
  const letters = normalizeSearchQuery(query).split(SEP_RUN).join("").length;
  return letters >= 2 ? (namePatterns(query)?.anyStart ?? null) : null;
}

/**
 * Match a query against the stored search vector, fuzzily against names, and against tags.
 * Moved unchanged from `searchCondition` in src/actions/contacts.ts (a "use server" file
 * cannot export it), so the contacts list, the picker and the smoke share one condition.
 *
 * Five branches because they answer different questions. `search_tsv` is whole-word and
 * ranked, and covers everything on the contact row. The `%` prefix match is kept for the
 * partial-word case a user typing into a filter box expects. The word-start regex is the
 * same for a surname: "don" finds every Donovan, which the prefix (it only sees the start
 * of the whole name) and `search_tsv` (whole words) both miss. Trigram similarity finds a
 * name spelled one character off; it is index-backed via `contacts_name_trgm`, so it is
 * only added for queries long enough to produce meaningful trigrams. Tags live in their
 * own table, so they are an EXISTS. `search_tsv` is a bare identifier because Drizzle has
 * no tsvector column type; the query selects `from contacts` unaliased, so it resolves.
 *
 * Names and companies are compared without accents on either side: "Jose" finds José, and
 * "José" finds a Jose. `search_tsv` keeps them, as every word of a profile is in it.
 */
export function contactSearchCondition(typed: string, userId?: string): SQL {
  const asked = splitExclusions(typed);
  const leftOut = leftOutSql(asked);
  if (!leftOut) return matches(asked.query, userId);
  return asked.everyoneElse ? sql`(not ${leftOut})` : sql`(${matches(asked.query, userId)} and not ${leftOut})`;
}

function matches(q: string, userId?: string): SQL {
  const like = `${escapeLike(q.toLowerCase())}%`;
  const wordStart = wordStartPattern(q);
  if (userId) return contactSearchIdsCondition(q, userId, like, wordStart);
  const name = foldedSql(sql`${contacts.fullName}`);
  return sql`(
    contacts.search_tsv @@ websearch_to_tsquery('simple', ${q})
    or ${namedLike(q, name, foldedSql(sql`coalesce(${contacts.company}, '')`))}
    ${wordStart ? sql`or ${name} ~ ${wordStart}` : sql``}
    or lower(coalesce(${contacts.email}, '')) like ${like}
    or exists (
      select 1 from contact_tags ct
      join tags t on t.id = ct.tag_id
      where ct.contact_id = ${contacts.id} and lower(t.name) like ${like}
    )
  )`;
}

/** What a word may stand between in a job, a company or a place: "Chef @ Google", "R&D". */
const EDGE = `[] '’()"“”/.,:;&@+|[-]`;
/** Between two words of one thing: "VP of Engineering" for "VP, Engineering". */
const GAP = `${EDGE}+(?:(?:and|for|of|the)${EDGE}+)*`;

/** Which of somebody's fields an exclusion is about: "at Stripe" an employer, "in Boston" a place, and "recruiters" anything. */
function saidOf(words: RequestWord[]): "employer" | "place" | "school" | "work" | "anything" {
  const [{ cue, unsure }] = words;
  // "In CA" is only a guess at California, but no school or name is meant by it.
  if (cue === "near" || (cue === "in" && words.some((word) => word.guessed))) return "place";
  if (cue === "in") return "work";
  if (unsure) return "anything";
  return cue === "org" ? "employer" : cue === "alum" ? "school" : "anything";
}

/** The ways to say what is left out, for a regex: as typed, and as any other form of its words. */
function formsOf(words: RequestWord[]) {
  const written = (form: string) => queryWords(form).join(GAP);
  // "NYC" is of "New York" and not of either word.
  const whole = words[0].alts.filter((alt) => words.every((word) => word.alts.includes(alt)));
  const each = (loose: boolean) => words.map((word) => {
    const forms = [word.text, ...word.alts.filter((alt) => !whole.includes(alt))].map(written);
    // ponytail: "recruit" and up to four letters more is a form of it, and "Salesforce" none of "sales".
    if (loose && word.prefix) forms.push(`${queryWords(word.stem).join("")}[a-z]{0,4}`);
    return `(?:${forms.filter(Boolean).join("|")})`;
  }).join(GAP);
  const others = whole.map(written).filter(Boolean);
  return { typed: [each(false), ...others], loose: [each(true), ...others] };
}

/**
 * The `contacts` row in scope is somebody the search was told to leave out (`splitExclusions`).
 * Null where nobody is.
 *
 * Only what they are counts, and not what is written about them: whoever turned down a job at
 * Stripe is not at Stripe. An employer or a place has to be named as typed, so "not at Meta"
 * keeps those at Metabase, while "not recruiters" also takes "recruiting" in a title. Never
 * somebody the rest of the search names: "Ana Diaz isn't at Google" is about Ana.
 *
 * Each field is read once and each kind of exclusion is one regex, however many are listed.
 */
export function leftOutSql({ query, without }: Exclusions): SQL | null {
  if (!without.length) return null;
  const kinds = new Map<ReturnType<typeof saidOf>, { typed: string[]; loose: string[] }>();
  for (const words of without) {
    const forms = formsOf(words);
    const same = kinds.get(saidOf(words));
    kinds.set(saidOf(words), { typed: [...(same?.typed ?? []), ...forms.typed], loose: [...(same?.loose ?? []), ...forms.loose] });
  }

  const listOf = (names: SQL) => sql`(select string_agg(${names}, ' / ')`;
  const history = (which: SQL) => sql`${listOf(sql`job.organization`)} from contact_experiences job where job.contact_id = contacts.id and ${which})`;
  const tagged = sql`${listOf(sql`t.name`)} from contact_tags ct join tags t on t.id = ct.tag_id where ct.contact_id = contacts.id)`;
  const fields = {
    employer: sql`contacts.company, ${history(sql`job.kind = 'role' and job.is_current`)}`,
    school: sql`contacts.school, ${history(sql`job.kind = 'education'`)}`,
    place: sql`contacts.location`,
    person: sql`contacts.full_name, contacts.preferred_name`,
    described: sql`contacts.title, contacts.industry, ${tagged}`,
  };
  const reads = { employer: ["employer"], place: ["place"], school: ["school"], work: ["employer", "place"], anything: ["employer", "school", "place", "person"] };
  const says = (field: string, forms: string[]) => sql`own.${sql.identifier(field)} ~ ${`(?:^|${EDGE})(?:${forms.join("|")})(?:${EDGE}|$)`}`;
  const each = [...kinds].flatMap(([kind, { typed, loose }]) => [
    ...reads[kind].map((field) => says(field, typed)),
    ...(kind === "work" || kind === "anything" ? [says("described", loose)] : []),
  ]);

  const named = foldAccents(query).replace(/[^\p{L}\p{N}'’.-]+/gu, " ").trim();
  return sql`exists (
    select 1 from (select ${sql.join(
      Object.keys(fields).map((field) => sql`${foldedSql(sql`said.${sql.identifier(field)}`)} as ${sql.identifier(field)}`),
      sql`, `
    )}, ${foldedSql(sql`said.name`)} as name
      from (select ${sql.join(
        Object.entries(fields).map(([field, of]) => sql`concat_ws(' / ', ${of}) as ${sql.identifier(field)}`),
        sql`, `
      )}, contacts.full_name as name offset 0) said offset 0) own
     where (${sql.join(each, sql` or `)}) and strpos(${` ${named} `}, ' ' || own.name || ' ') = 0
  )`;
}

/** A name or company that starts with the query, or is spelled about like it. Both come in lower case. */
function namedLike(q: string, name: SQL, company: SQL): SQL {
  const plain = foldAccents(q);
  const like = `${escapeLike(plain)}%`;
  const fuzzy = plain.length >= 4 ? sql` or ${name} % ${plain} or ${company} % ${plain}` : sql``;
  return sql`(${name} like ${like} or ${company} like ${like}${fuzzy})`;
}

/**
 * The same match as `contactSearchCondition`, as `id IN (one indexed arm per branch)`.
 *
 * As one OR over the row, no branch could use its index: Postgres scanned every contact
 * the user has and evaluated the tsvector, three LIKEs, two trigram comparisons and a
 * correlated tag EXISTS on each (Postgres 16, 100k contacts: 509 ms per count, run for the
 * page and again for the total on every keystroke). Split, each arm has an index —
 * `contacts_search_gin`, `contacts_name_trgm`, `contacts_user_email_prefix_idx`, and tags
 * by `user_id` — and the same count takes 41 ms. Every arm repeats `user_id` so none of
 * them can read another tenant's rows.
 *
 * `= any(array(…))`, not `in (…)`: written as a semi-join, a broad query (2,940 of 50,000
 * contacts for "engineer at acme") was hash-joined against a SEQUENTIAL scan of every contact,
 * running the non-person regex filters on all 50,000 rows — 588 ms for the page and 236 ms for
 * the count. As an array the matched ids drive an index scan on the primary key instead
 * (95 ms / 59 ms); narrow queries plan the same either way. `scripts/dev/perf/contacts-search-explain.ts`.
 *
 * The word-start regex is an arm of its own for the same reason: `contacts_name_trgm` serves
 * a regex on `lower(full_name)` from three characters, but not from inside an OR. At two
 * characters there is no trigram to look up, so that arm reads the user's own rows.
 *
 * ponytail: so does the arm for names with accents, which no index has without them (40 ms for
 * 50,000 contacts). A partial index on `hasAccentsSql` would do if that ever shows.
 */
function contactSearchIdsCondition(q: string, userId: string, like: string, wordStart: string | null) {
  const [name, company] = [sql`c.full_name`, sql`coalesce(c.company, '')`];
  return sql`${contacts.id} = any(array(
    select c.id from contacts c
     where c.user_id = ${userId} and c.search_tsv @@ websearch_to_tsquery('simple', ${q})
    union
    select c.id from contacts c
     where c.user_id = ${userId}
       and ${namedLike(q, sql`lower(${name})`, sql`lower(${company})`)}
    ${wordStart ? sql`union select c.id from contacts c where c.user_id = ${userId} and lower(c.full_name) ~ ${wordStart}` : sql``}
    union
    select c.id from contacts c
     where c.user_id = ${userId} and (${hasAccentsSql(name)} or ${hasAccentsSql(company)})
       and (${namedLike(q, foldedSql(name), foldedSql(company))}${wordStart ? sql` or ${foldedSql(name)} ~ ${wordStart}` : sql``})
    union
    select c.id from contacts c
     where c.user_id = ${userId} and lower(coalesce(c.email, '')) like ${like}
    union
    select ct.contact_id from contact_tags ct
      join tags t on t.id = ct.tag_id
     where t.user_id = ${userId} and lower(t.name) like ${like}
  ))`;
}

export type NamePolicyRow = {
  fullName: string;
  preferredName: string | null;
  company: string | null;
  title: string | null;
  school: string | null;
  email: string | null;
  location: string | null;
  industry: string | null;
  tags: string[];
  keyFacts: string[];
  matchedArms: string[];
};

function wordStarts(text: string | null, q: string): boolean {
  return Boolean(text) && text!.toLowerCase().split(/[^a-z0-9]+/).some((w) => w.startsWith(q));
}

/** Neither the query nor another form of it is anywhere on the row but the prose (notes, AI summary). */
function proseOnly(row: NamePolicyRow, q: string, otherForms: readonly string[]): boolean {
  if (row.matchedArms.includes("semantic") || row.matchedArms.includes("experience")) return false;
  const fields = [row.company, row.title, row.school, row.email, row.location, row.industry, ...row.tags, ...row.keyFacts];
  const says = (text: string | null, form: string) =>
    ` ${(text ?? "").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")} `.includes(` ${form} `);
  return !fields.some((f) => wordStarts(f, q) || otherForms.some((form) => says(f, form)));
}

/**
 * For a single-token query: name matches first (tier 0, then 1, then 2, each in fused order),
 * everything else after; and when at least one name matched, rows whose only evidence is
 * prose are dropped — a name lookup is not a notes search. With no name match nothing is
 * dropped, so "Durham" still finds whoever's notes say Durham. Multi-token queries pass
 * through unchanged.
 *
 * `otherForms` are other ways of saying the query, as plain lower-case words. A role or place
 * that has one is no more a mere mention than one with the query itself: with a Peter in the
 * network, "pe" still finds who works in private equity.
 */
export function applyNameMatchPolicy<T extends NamePolicyRow>(
  rows: T[],
  query: string,
  otherForms: readonly string[] = []
): T[] {
  const q = normalizeSearchQuery(query);
  if (!q || q.includes(" ")) return rows;
  const tiered = rows.map((row, i) => ({ row, i, tier: nameMatchTier(row.fullName, row.preferredName, q) }));
  const anyName = tiered.some((t) => t.tier < NO_NAME_MATCH);
  return tiered
    .filter((t) => !anyName || t.tier < NO_NAME_MATCH || !proseOnly(t.row, q, otherForms))
    .sort((a, b) => a.tier - b.tier || a.i - b.i)
    .map((t) => t.row);
}

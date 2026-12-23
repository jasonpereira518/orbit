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

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export function normalizeSearchQuery(q: string): string {
  return q.trim().toLowerCase().replace(/\s+/g, " ");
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
  return normalizeSearchQuery(query)
    .split(SEP_RUN)
    .filter(Boolean)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
}

/**
 * One regex per tier, for a lowercased name. Used as-is by JS (`RegExp`) and by Postgres
 * (`~`). Words are joined by "any separators", so "mary j" finds "Mary-Jane" and "o'mal"
 * finds "O’Malley". Null when the query has no word in it at all ("(" or "-").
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
  const names = [fullName, preferredName ?? ""].map((n) => n.toLowerCase());
  const tier = [p.whole, p.prefix, p.wordStart].findIndex((re) => names.some((n) => new RegExp(re).test(n)));
  return tier < 0 ? NO_NAME_MATCH : (tier as NameMatchTier);
}

/** The same tiers as a SQL expression. Must agree with `nameMatchTier` (the smoke checks). */
export function nameMatchTierSql(query: string): SQL<number> {
  const p = namePatterns(query);
  // Not a bare `3`: this is used in ORDER BY, where an integer literal is a column position.
  if (!p) return sql<number>`(case when false then 0 else ${NO_NAME_MATCH} end)`;
  const name = sql`lower(${contacts.fullName})`;
  const pref = sql`lower(coalesce(${contacts.preferredName}, ''))`;
  const either = (re: string) => sql`(${name} ~ ${re} or ${pref} ~ ${re})`;
  return sql<number>`(case when ${either(p.whole)} then 0 when ${either(p.prefix)} then 1 when ${either(p.wordStart)} then 2 else ${NO_NAME_MATCH} end)`;
}

/**
 * `lower(full_name) ~ this` when the name, or any later word of it, starts with the query.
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
 */
export function contactSearchCondition(q: string, userId?: string) {
  const like = `${escapeLike(q.toLowerCase())}%`;
  const lowered = q.toLowerCase();
  const wordStart = wordStartPattern(q);
  if (userId) return contactSearchIdsCondition(q, userId, like, lowered, wordStart);
  const fuzzy =
    lowered.length >= 4
      ? sql` or lower(${contacts.fullName}) % ${lowered} or lower(coalesce(${contacts.company}, '')) % ${lowered}`
      : sql``;
  return sql`(
    contacts.search_tsv @@ websearch_to_tsquery('simple', ${q})
    or lower(${contacts.fullName}) like ${like}
    ${wordStart ? sql`or lower(${contacts.fullName}) ~ ${wordStart}` : sql``}
    or lower(coalesce(${contacts.company}, '')) like ${like}
    or lower(coalesce(${contacts.email}, '')) like ${like}
    ${fuzzy}
    or exists (
      select 1 from contact_tags ct
      join tags t on t.id = ct.tag_id
      where ct.contact_id = ${contacts.id} and lower(t.name) like ${like}
    )
  )`;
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
 */
function contactSearchIdsCondition(q: string, userId: string, like: string, lowered: string, wordStart: string | null) {
  const fuzzy =
    lowered.length >= 4
      ? sql` or lower(c.full_name) % ${lowered} or lower(coalesce(c.company, '')) % ${lowered}`
      : sql``;
  return sql`${contacts.id} = any(array(
    select c.id from contacts c
     where c.user_id = ${userId} and c.search_tsv @@ websearch_to_tsquery('simple', ${q})
    union
    select c.id from contacts c
     where c.user_id = ${userId}
       and (lower(c.full_name) like ${like} or lower(coalesce(c.company, '')) like ${like}${fuzzy})
    ${wordStart ? sql`union select c.id from contacts c where c.user_id = ${userId} and lower(c.full_name) ~ ${wordStart}` : sql``}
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
    ` ${(text ?? "").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")} `
      .includes(form.endsWith("*") ? ` ${form.slice(0, -1)}` : ` ${form} `);
  return !fields.some((f) => wordStarts(f, q) || otherForms.some((form) => says(f, form)));
}

/**
 * For a single-token query: name matches first (tier 0, then 1, then 2, each in fused order),
 * everything else after; and when at least one name matched, rows whose only evidence is
 * prose are dropped — a name lookup is not a notes search. With no name match nothing is
 * dropped, so "Durham" still finds whoever's notes say Durham. Multi-token queries pass
 * through unchanged.
 *
 * `otherForms` are other ways of saying the query, as plain lower-case words, or as the start of
 * some and a "*". A role or place that has one is no more a mere mention than one with the query
 * itself: with a Peter in the network, "pe" still finds who works in private equity.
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

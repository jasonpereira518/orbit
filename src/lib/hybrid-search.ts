import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  getDb,
  isPgvectorAvailable,
  isTrigramAvailable,
  rowsOf,
} from "@/db";
import { contacts, contactEmbeddings, interactions } from "@/db/schema";
import { asStored, type FieldColumn } from "@/lib/contact-fields";
import { hasHappened } from "@/lib/interaction-provenance";
import { opensAhead } from "@/lib/viewer-time-zone";
import {
  applyNameMatchPolicy,
  foldedSql,
  hasAccentsSql,
  leftOutSql,
  nameMatchTier,
  nameMatchTierSql,
  NO_NAME_MATCH,
  normalizeSearchQuery,
} from "@/lib/contact-search-rank";
import { formatVectorLiteral } from "@/lib/pgvector";
import { cosineSimilarity } from "@/lib/ai";
import { foldAccents } from "@/lib/names/key";
import { reportAndContinue } from "@/lib/report-error";
import { loadSearchContext } from "@/lib/search-context";
import { splitExclusions } from "@/lib/search-exclusions";
import { contenders, fitOf, goalMatcher, MEANING_FLOOR, nameLikeness, nameRestMatcher, orderCandidates, wholeNameMatcher, type Candidate } from "@/lib/search-fit";
import { MAX_WORDS, parseSearchRequest, wordsInFull, type RequestWord, type SearchRequest } from "@/lib/search-request";
import { SAYS_NOT_WHO } from "@/lib/search-vocabulary";
import { fitsCloserLook, saidInNotes, wordsArm, type WordHit } from "@/lib/search-words-arm";
import { trigramCheck } from "@/lib/trigram-check";

export type SearchFilters = {
  companies?: string[];
  industries?: string[];
  schools?: string[];
  locations?: string[];
  tags?: string[];
  closenessTiers?: Array<"inner" | "mid" | "outer">;
};

export type HybridSearchOptions = {
  query: string;
  /**
   * The query's embedding, or a promise of it. Pending is fine: the word and name arms start
   * at once and only the semantic arm waits for it (LATENCY_PLAN DB-6). One that rejects
   * counts as none.
   */
  embedding?: number[] | null | Promise<number[] | null>;
  filters?: SearchFilters | null;
  expansionTerms?: string[];
  limit?: number;
  /**
   * `false` hydrates without `notes` and `opportunities` (returned as `null` and `[]`).
   * The order and every other field are the same without them: what ranking asks of the notes,
   * the database answers. A caller that discards them — the MCP surface, a name lookup — stops
   * paying for multi-KB of free text per candidate. Defaults to `true`.
   */
  withProse?: boolean;
  /**
   * The user's goals and projects, which decide between people who fit about equally, as
   * closeness does. `false` leaves both out, for a caller that means one particular person.
   * Late or failed counts as none. Defaults to `loadSearchContext`. A request for nobody in
   * particular ("who should I talk to this week") is answered from them alone, where they have a
   * word to look for and the caller gave no `expansionTerms`. It waits for them however late.
   */
  context?: false | (() => Promise<SearchRequest[]>);
  /**
   * Called once with the ids of a first answer, best first, as soon as the word and name arms
   * are in. The results can still differ: meaning and goals come after it, and so does leaving
   * out people whose notes merely mention a name. One that throws is ignored.
   */
  onInstant?: (ids: string[]) => void;
};

/**
 * How a contact was found. `fts` is their own text or a tag; `experience` is the history in
 * `contact_experiences`, often the only place an old employer is recorded. One query reads
 * both (`wordsArm`).
 */
export type ArmName = "fts" | "trigram" | "semantic" | "experience";

export type RankedContact = {
  id: string;
  fullName: string;
  preferredName: string | null;
  company: string | null;
  school: string | null;
  title: string | null;
  location: string | null;
  email: string | null;
  industry: string | null;
  notes: string | null;
  aiSummary: string | null;
  keyFacts: string[];
  /** The `contacts.opportunities` mirror, so "who can refer me?" is answerable by keyword. */
  opportunities: string[];
  relationshipScore: number;
  priorityLevel: number;
  closenessTier: string | null;
  /**
   * Contact details and relationship dates chat shows on a contact's row. Optional because
   * only `hydrate` (and the focused contact in `chat-context.ts`) read them; every other
   * builder of a `RankedContact` — fixtures, the recall-guard merge — can leave them out.
   */
  phone?: string | null;
  linkedinUrl?: string | null;
  howMet?: string | null;
  dateMet?: Date | null;
  nextFollowUpAt?: Date | null;
  /** 0–100, for ranking only: `closenessTier` is what callers show. */
  closeness?: number | null;
  tags: string[];
  rrfScore: number;
  /** Their score as a share of the first row's, so only comparable within one search. */
  relevance: number;
  /** How well they fit what was typed, 0–1, for ranking only. Unlike `relevance`, not rescaled. */
  fit?: number;
  matchedArms: ArmName[];
  /**
   * True for every row produced by a run whose filters this row satisfied
   * (including all rows when no filters were given at all). False only for
   * recall-guard backfill rows — hits pulled in from the unfiltered fallback
   * because the real filter was too narrow to fill a page on its own.
   */
  filterMatched: boolean;
};

/**
 * Standard RRF constant: dampens the gap between adjacent ranks.
 *
 * Reciprocal-rank fusion's damping constant, shared with `@/lib/memory-search`.
 *
 * Exported rather than copied so the two fusions cannot drift: passages and contacts are
 * ranked by the same curve, which is what lets a future caller compare them at all.
 */
export const RRF_K = 60;
/** Below this cosine similarity a semantic hit is noise (matches pgvectorSearchContacts). */
export const SEMANTIC_SIMILARITY_FLOOR = MEANING_FLOOR;
/** ANN over-fetch multiplier: several embedding rows collapse into one contact. */
const OVERSCAN_FOR_DEDUPE = 4;
/** Ceiling on the JS cosine fallback scan (1,536 floats per row). */
const IN_MEMORY_EMBEDDING_SCAN_LIMIT = 2000;
/** A filtered result set smaller than limit/4 triggers the unfiltered recall guard. */
const RECALL_GUARD_DIVISOR = 4;
/** Read besides those who can make the page, for whoever is deleted before that. */
const SPARES = 3;
/** How long a search whose arms are all in still waits for goals that would only nudge its order. */
const CONTEXT_WAIT_MS = 50;

type ArmResult = { arm: ArmName; ids: string[] };

/**
 * Escapes LIKE metacharacters (`\`, `%`, `_`) in a value that is about to be
 * embedded inside a `%...%` pattern, so a literal underscore or percent sign
 * in user input (e.g. a company name like "A_B Corp") is matched literally
 * instead of acting as a single-character or any-length wildcard. Postgres's
 * default LIKE escape character is backslash, so no explicit ESCAPE clause
 * is needed.
 */
function escapeLikeValue(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * `column` (already lower-cased) names one of `values`: "box" is not in Dropbox, "mit" not in
 * Smith College, "ny" not in Germany. A value has to START a word ("penn" finds
 * Pennsylvania); one of three letters or fewer must be the whole word. With `inside`, a longer
 * value may sit anywhere, for the loose labels where that helps ("tech" finds Fintech).
 *
 * The LIKE stays in front of the regex: it is what an index can serve, and the cheaper test.
 */
function anyNamed(column: SQL, values: string[], opts: { inside?: boolean } = {}): SQL {
  return sql`(${sql.join(
    values.map((raw) => {
      const v = raw.toLowerCase();
      const like = sql`${column} like ${`%${escapeLikeValue(v)}%`}`;
      const short = v.length <= 3;
      if (opts.inside && !short) return like;
      const word = `(^|[^[:alnum:]])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${short ? "([^[:alnum:]]|$)" : ""}`;
      return sql`(${like} and ${column} ~ ${word})`;
    }),
    sql` or `
  )})`;
}

/**
 * Match a stored LinkedIn experience. Companion to `wordsArm`, which finds these contacts:
 * this keeps a filter from throwing them away again.
 *
 * An `exists` subquery rather than a term in `search_tsv`: that column is GENERATED, and a
 * generated column may only read its own row. Mirrors the tag subquery below.
 *
 * `userId` is passed in as a BOUND LITERAL and is not decoration — it is the only thing
 * keeping this subquery tenant-scoped. Correlating on `ce.user_id = contacts.user_id`
 * alone reads as scoped but is not: once the table is ANALYZEd, Postgres rewrites the
 * correlated EXISTS into a hashed SubPlan and evaluates it ONCE with no user predicate at
 * all, seq-scanning every tenant's rows and applying the correlation afterwards against
 * the hash. Measured at 60k rows across 120 tenants: 60,000 rows scanned without the
 * literal, 500 with it (and the plan flips to a bitmap index scan on
 * `contact_experiences_org_idx`). The cost otherwise scales with total system-wide rows
 * rather than the querying user's — and because the rewrite only appears after ANALYZE, a
 * small local database never shows it and production always does.
 *
 * The correlation is kept alongside the literal: belt and braces, and it stays correct if
 * a caller ever passes a userId that disagrees with the row.
 */
/**
 * "Went to one of these schools": the contact's own `school`, or an education entry from
 * their stored LinkedIn history. Shared by chat's `schools` filter and the Contacts list's
 * School filter, so the two can't disagree about who is an alum. By word (`anyNamed`).
 * The outer query must read FROM `contacts` unaliased.
 */
export function schoolCondition(userId: string, schools: string[], shown: FieldColumn = asStored): SQL {
  return sql`(${anyNamed(sql`lower(coalesce(${shown("school", sql`contacts.school`)}, ''))`, schools)} or ${experienceExists(
    userId,
    schools,
    ["education"]
  )})`;
}

function experienceExists(userId: string, values: string[], kinds: readonly string[]): SQL {
  return sql`exists (
    select 1 from contact_experiences ce
    where ce.contact_id = contacts.id
      and ce.user_id = ${userId}
      and ce.user_id = contacts.user_id
      and ce.kind in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
      and ${anyNamed(sql`ce.organization_normalized`, values)}
  )`;
}

/**
 * WHERE fragment over the contacts table; null when no filters are set.
 *
 * Takes `userId` solely so `experienceExists` can bind it as a literal — see the note
 * there. Every arm already constrains `contacts.user_id`, so this adds no new scoping to
 * the outer query.
 */
function filterCondition(
  userId: string,
  filters: SearchFilters | null | undefined,
  /** Someone who matches only on a field the reader may not see does not match. */
  shown: FieldColumn = asStored
): SQL | null {
  if (!filters) return null;
  const parts: SQL[] = [];
  const clean = (xs?: string[], max = 4) =>
    (xs ?? []).map((x) => x.trim()).filter((x) => x.length > 0).slice(0, max);

  const companies = clean(filters.companies);
  if (companies.length) {
    parts.push(
      sql`(${anyNamed(sql`lower(coalesce(${shown("company", sql`contacts.company`)}, ''))`, companies)} or ${experienceExists(
        userId,
        companies,
        ["role"]
      )})`
    );
  }
  const industries = clean(filters.industries);
  if (industries.length) parts.push(anyNamed(sql`lower(coalesce(${shown("industry", sql`contacts.industry`)}, ''))`, industries, { inside: true }));
  const schools = clean(filters.schools);
  if (schools.length) parts.push(schoolCondition(userId, schools, shown));
  // A country arrives as itself plus its cities (chat-retrieval's understandQuery): up to 8.
  const locations = clean(filters.locations, 8);
  if (locations.length) parts.push(anyNamed(sql`lower(coalesce(${shown("location", sql`contacts.location`)}, ''))`, locations));

  const tagNames = clean(filters.tags);
  if (tagNames.length) {
    parts.push(sql`exists (
      select 1 from contact_tags ct
      join tags t on t.id = ct.tag_id
      where ct.contact_id = contacts.id
        and ${anyNamed(sql`lower(t.name)`, tagNames, { inside: true })}
    )`);
  }

  const tiers = (filters.closenessTiers ?? []).filter((t) =>
    ["inner", "mid", "outer"].includes(t)
  );
  if (tiers.length) {
    parts.push(sql`contacts.closeness_tier in (${sql.join(tiers.map((t) => sql`${t}`), sql`, `)})`);
  }

  if (!parts.length) return null;
  return sql`(${sql.join(parts, sql` and `)})`;
}

/** A day window over interaction dates; see `TimeScope` in `@/lib/chat-retrieval`. */
export type InteractionWindow = {
  mode: "interacted" | "quiet";
  /** YYYY-MM-DD, inclusive. */
  after?: string;
  /** YYYY-MM-DD, inclusive. */
  before?: string;
};

export type ContactListing = {
  /** Everyone matching, before the listing cap. Exact even when `people` is truncated. */
  total: number;
  people: Array<{
    id: string;
    name: string;
    title: string | null;
    company: string | null;
    /** ISO day of the newest logged interaction, or null when none is logged. */
    lastInteraction: string | null;
  }>;
  truncated: boolean;
};

export const CONTACT_LISTING_CAP = 200;

/** UTC day bounds as timestamptz literals: `after` from its midnight, `before` through its end. */
function dayStart(day: string): string {
  return `${day}T00:00:00Z`;
}
function dayAfter(day: string): string {
  const next = new Date(`${day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString();
}

/** `interactions` as the raw SQL below names it. */
const I = alias(interactions, "i");

/** The newest logged interaction that has happened, for the `contacts` row in scope. */
function lastTouchSql(userId: string): SQL {
  return sql`(select max(i.interaction_date) from interactions i where i.user_id = ${userId} and i.contact_id = contacts.id and ${hasHappened(I)})`;
}

async function windowCondition(userId: string, window: InteractionWindow): Promise<SQL | null> {
  const touched = (range: SQL) =>
    sql`exists (select 1 from interactions i where i.user_id = ${userId} and i.contact_id = contacts.id and ${range})`;
  if (window.mode === "quiet") {
    // In touch before the day, and not since. Read from interactions rather than
    // contacts.last_interaction_at, which holds the date added when nothing was logged.
    // A meeting booked for next week does not end the quiet.
    if (!window.after) return null;
    const from = dayStart(window.after);
    return sql`(${touched(sql`i.interaction_date < ${from}::timestamptz`)} and not ${touched(
      sql`i.interaction_date >= ${from}::timestamptz and ${hasHappened(I)}`
    )})`;
  }
  const parts: SQL[] = [];
  if (window.after) parts.push(sql`i.interaction_date >= ${dayStart(window.after)}::timestamptz`);
  if (window.before) parts.push(sql`i.interaction_date < ${dayAfter(window.before)}::timestamptz`);
  if (!parts.length) return null;
  if (!(await opensAhead(userId, window.after))) parts.push(hasHappened(I));
  return touched(sql.join(parts, sql` and `));
}

/**
 * EVERY contact matching the filters and the interaction window — the exhaustive answer a
 * relevance-ranked top 12 cannot give to "everyone I know at Duke" or "who did I meet in
 * September". Null when there is nothing to narrow by: an unfiltered list is the whole
 * network, which is not an answer to anything.
 *
 * Closest first, then most recently in touch. The total is exact past the cap.
 */
export async function listContactsMatching(
  userId: string,
  options: { filters?: SearchFilters | null; window?: InteractionWindow | null; limit?: number }
): Promise<ContactListing | null> {
  const conditions = [
    filterCondition(userId, options.filters),
    options.window ? await windowCondition(userId, options.window) : null,
  ].filter((c): c is SQL => c !== null);
  if (!conditions.length) return null;
  const limit = Math.min(Math.max(options.limit ?? CONTACT_LISTING_CAP, 1), CONTACT_LISTING_CAP);
  const db = await getDb();
  const result = await db.execute(sql`
    select contacts.id, contacts.full_name, contacts.title, contacts.company,
           count(*) over() as total,
           ${lastTouchSql(userId)} as last_at
      from contacts
     where contacts.user_id = ${userId} and ${sql.join(conditions, sql` and `)}
     order by case contacts.closeness_tier when 'inner' then 0 when 'mid' then 1 when 'outer' then 2 else 3 end,
              last_at desc nulls last, contacts.full_name
     limit ${limit}
  `);
  const rows = rowsOf<{
    id: string;
    full_name: string;
    title: string | null;
    company: string | null;
    total: number | string;
    last_at: Date | string | null;
  }>(result);
  const total = rows.length ? Number(rows[0].total) : 0;
  return {
    total,
    people: rows.map((r) => ({
      id: String(r.id),
      name: r.full_name,
      title: r.title,
      company: r.company,
      lastInteraction: r.last_at ? new Date(r.last_at).toISOString().slice(0, 10) : null,
    })),
    truncated: total > rows.length,
  };
}

/**
 * The words the filter already answers: those found, by stem, in one of its values, and those
 * for which one of its values is another way of saying them ("SF" for San Francisco).
 */
function creditedWords(words: RequestWord[], filters: SearchFilters): number[] {
  const values = Object.values(filters).flatMap((list) => list ?? []);
  const stems = new Set(values.flatMap((value) => parseSearchRequest(value).words.map((word) => word.stem)));
  const asWritten = new Set(values.map((value) => value.trim().toLowerCase()));
  return words.flatMap((word, i) => (stems.has(word.stem) || word.alts.some((form) => asWritten.has(form)) ? [i] : []));
}

/**
 * What to look for, and which of its words everyone passing the filter matches in full. A
 * country is filtered on as itself plus its cities, so "Canada" counts for the Toronto contact
 * who says it nowhere.
 *
 * A place can also be filtered on under a name nobody typed: "the valley" as "San Jose". It is
 * looked for as well then, or nothing would find the people there for the filter to keep. One
 * word is enough, since everyone there is credited with it, and it is added to what was typed
 * rather than taking a typed word's room. Each place is read on its own, because "US" within a
 * sentence may be only "us".
 *
 * When all that was typed is words of asking, the place is the whole request. Left beside it,
 * the sentence would be a word nobody has, and would make everyone there look like a poor fit.
 * A company can be named like that too ("Connect"), so what reads as a name is kept.
 */
function readRequest(
  query: string,
  filters: SearchFilters | null | undefined
): { request: SearchRequest; credited: number[] } {
  const request = parseSearchRequest(query);
  if (!filters) return { request, credited: [] };
  const credited = creditedWords(request.words, filters);
  if (credited.length) return { request, credited };
  const [place] = (filters.locations ?? []).flatMap((value) => wordsInFull(parseSearchRequest(value).words).slice(0, 1));
  if (!place) return { request, credited };
  const typed = request.onlyAsking && !request.looksLikeName ? [] : request.words;
  return { request: { ...request, words: [...typed, place] }, credited: [typed.length] };
}

/** A name typed on its own, or the start of one, which puts whoever has that name first. */
function isOneWord(query: string): boolean {
  return !normalizeSearchQuery(query).includes(" ");
}

type NameRow = {
  id: string;
  closeness: number | null;
  full_name: string;
  preferred_name: string | null;
  company: string | null;
};

/**
 * Fuzzy arm: spec mandates trigram similarity PLUS prefix LIKE. Prefix-LIKE
 * runs for any non-empty query (served by the lower() trigram GIN index, or a
 * plain seq scan bounded by user_id + armLimit when the extension is absent)
 * so the ask-bar's per-keystroke typing ("ad", "ada") gets partial-word
 * matches immediately. Trigram similarity only kicks in at 3+ chars (below
 * that, similarity scores are too noisy to be useful) and only when the
 * extension is installed; it exists to catch typos that prefix matching can't
 * ("Ada Lovelase").
 *
 * For one word, names come before companies, or forty people at "Law Group" would leave no
 * room for a Lawrence.
 */
export function namesLike(query: string, people: SQL, armLimit: number): SQL | null {
  const q = foldAccents(query.trim());
  if (!q) return null;
  const trigramActive = q.length >= 3 && isTrigramAvailable();
  const prefixPattern = `${escapeLikeValue(q)}%`;
  const check = trigramActive ? trigramCheck(q) : null;
  // The groups hold only letters, digits and spaces, so they need no escaping.
  const oneOf = check && `{${check.oneOf.map((letters) => `"%${letters}%"`).join(",")}}`;
  // Whoever starts with the text has all of its groups but the last, and so passes as well.
  const mayBeAlike = (column: SQL) =>
    check
      ? sql`octet_length(${column}) >= ${check.minBytes}
          and (lower(' ' || ${column} || ' ') like any(${oneOf}::text[]) or ${column} ~ '[^A-Za-z0-9 ]') and `
      : sql``;
  // As `contacts_name_trgm` has them, or it could not be used.
  const [name, company] = [sql`lower(contacts.full_name)`, sql`lower(coalesce(contacts.company, ''))`];
  const isAlike = (lowered: SQL) =>
    trigramActive ? sql`(${lowered} like ${prefixPattern} or ${lowered} % ${q})` : sql`${lowered} like ${prefixPattern}`;
  const predicate = sql`((${mayBeAlike(sql`contacts.full_name`)}${isAlike(name)})
        or (${mayBeAlike(sql`contacts.company`)}${isAlike(company)}))`;
  // No index has them without their accents, so whoever has any is looked at apart.
  const [fullName, employer] = [sql`contacts.full_name`, sql`coalesce(contacts.company, '')`];
  const accented = sql`((${hasAccentsSql(fullName)} and ${isAlike(foldedSql(fullName))})
        or (${hasAccentsSql(employer)} and ${isAlike(foldedSql(employer))}))`;
  const namesFirst = isOneWord(query) ? sql`${nameMatchTierSql(query)}, ` : sql``;
  const orderBy = trigramActive
    ? sql`greatest(
        similarity(${foldedSql(fullName)}, ${q}),
        similarity(${foldedSql(employer)}, ${q})
      ) desc, lower(contacts.full_name) asc`
    : sql`lower(contacts.full_name) asc`;
  const found = (matches: SQL) => sql`
      select contacts.id, contacts.closeness, contacts.full_name, contacts.preferred_name, contacts.company
      from ${people} and ${matches}`;
  return sql`
    select * from (${found(predicate)}
      union ${found(accented)}
    ) contacts
    order by ${namesFirst}${orderBy}
    limit ${armLimit}`;
}

async function trigramArm(userId: string, query: string, filter: SQL | null, armLimit: number): Promise<NameRow[]> {
  const people = sql`contacts where contacts.user_id = ${userId}${filter ? sql` and ${filter}` : sql``}`;
  const names = namesLike(query, people, armLimit);
  return names ? rowsOf<NameRow>(await (await getDb()).execute(names)) : [];
}

type MeaningHit = { id: string; similarity: number };

async function semanticArm(
  userId: string,
  embedding: number[],
  armLimit: number
): Promise<MeaningHit[]> {
  const db = await getDb();

  if (isPgvectorAvailable()) {
    const literal = formatVectorLiteral(embedding);
    const scanLimit = Math.max(armLimit * OVERSCAN_FOR_DEDUPE, 50);
    // ANN scan must be a bare ORDER BY <=> LIMIT in the innermost query or the
    // HNSW index is unusable (see pgvectorSearchContacts in src/lib/search.ts).
    // Contact-level filters are NOT applied here — an ANN scan cannot filter on
    // the contacts table; filtering happens at hydration.
    const result = await db.execute(sql`
      select contact_id as id, 1 - best as similarity
      from (
        select contact_id, min(distance) as best
        from (
          select contact_id, embedding_vector <=> ${literal}::vector as distance
          from contact_embeddings
          where user_id = ${userId}
            and embedding_vector is not null
          order by embedding_vector <=> ${literal}::vector
          limit ${scanLimit}
        ) nearest
        group by contact_id
        having 1 - min(distance) > ${SEMANTIC_SIMILARITY_FLOOR}
      ) ranked
      order by best asc
      limit ${armLimit}
    `);
    return rowsOf<MeaningHit>(result).map((r) => ({ id: r.id, similarity: Number(r.similarity) }));
  }

  // Bounded JS fallback: project only what cosine needs, hard row cap.
  const rows = await db.query.contactEmbeddings.findMany({
    where: eq(contactEmbeddings.userId, userId),
    columns: { contactId: true, embedding: true },
    limit: IN_MEMORY_EMBEDDING_SCAN_LIMIT,
  });
  if (rows.length === IN_MEMORY_EMBEDDING_SCAN_LIMIT) {
    console.warn(
      `[hybrid-search] in-memory vector fallback hit its ${IN_MEMORY_EMBEDDING_SCAN_LIMIT}-row cap; semantic results are partial.`
    );
  }
  const best = new Map<string, number>();
  for (const row of rows) {
    const sim = cosineSimilarity(embedding, row.embedding);
    if (sim > (best.get(row.contactId) ?? 0)) best.set(row.contactId, sim);
  }
  return [...best.entries()]
    .filter(([, sim]) => sim > SEMANTIC_SIMILARITY_FLOOR)
    .sort((a, b) => b[1] - a[1])
    .slice(0, armLimit)
    .map(([id, similarity]) => ({ id, similarity }));
}

/** Nobody, where the lookup fails: words and names can still answer the search. */
function meantBy(userId: string, embedding: number[], armLimit: number): Promise<MeaningHit[]> {
  return semanticArm(userId, embedding, armLimit).catch(
    reportAndContinue<MeaningHit[]>({ where: "search.meaning", userId }, [])
  );
}

type Fused = Map<string, { score: number; arms: ArmName[] }>;

/**
 * Reciprocal-rank fusion, every arm at the same weight. `orderCandidates` decides the order;
 * this gives `rrfScore`, `matchedArms`, and who comes first among people it finds equal.
 */
function fuse(results: ArmResult[]): Fused {
  const fused: Fused = new Map();
  for (const { arm, ids } of results) {
    ids.forEach((id, index) => {
      const entry = fused.get(id) ?? { score: 0, arms: [] };
      entry.score += 1 / (RRF_K + index + 1);
      entry.arms.push(arm);
      fused.set(id, entry);
    });
  }
  return fused;
}

/** Still there first, then whoever left last. Someone who left in an unknown year counts as recent. */
function byDeparture(a: WordHit, b: WordHit): number {
  const year = (hit: WordHit) => hit.leftIn ?? Number.MAX_SAFE_INTEGER;
  return Number(b.current) - Number(a.current) || year(b) - year(a);
}

/** What the arms brought back. */
type Found = { hits: WordHit[]; weights: number[]; named: NameRow[]; meant: MeaningHit[] };

type FoundPerson = Candidate & {
  fit: number;
  /** `nameMatchTier` for a one-word search. The semantic arm does not know their name. */
  nameTier: number;
  /** Only the semantic arm found them, and it does not look at the filter. */
  byMeaningOnly: boolean;
};

/**
 * Everyone any arm found, with what is known of them before their profile is read.
 * `guaranteed` is what the filter alone makes of each request word: 1 where it covers it.
 *
 * What a typed name has besides the request's words, such as an initial ("priya r"), is one more
 * word at the end of `places` and of the returned `weights`, which only a name can match. It
 * weighs `least`, the least any word that counts in full does, and is left out when it fits
 * nobody found.
 */
function gather(
  query: string,
  request: SearchRequest,
  guaranteed: number[],
  found: Found
): { people: FoundPerson[]; fused: Fused; weights: number[]; least: number } {
  const { hits, named, meant } = found;
  const idsOf = (rows: Array<{ id: string }>) => rows.map((row) => row.id);
  const fused = fuse([
    // Someone with neither was found through the filter, whose values are in their own text.
    { arm: "fts", ids: idsOf(hits.filter((hit) => hit.viaText || !hit.viaHistory)) },
    { arm: "trigram", ids: idsOf(named) },
    { arm: "semantic", ids: idsOf(meant) },
    { arm: "experience", ids: idsOf(hits.filter((hit) => hit.viaHistory).sort(byDeparture)) },
  ]);

  const hitOf = new Map(hits.map((hit) => [hit.id, hit]));
  const nameOf = new Map(named.map((row) => [row.id, row]));
  const similarityOf = new Map(meant.map((hit) => [hit.id, hit.similarity]));
  // One word is always worth trying as a name: "an" is a common word, and the start of "Ann".
  const oneWord = isOneWord(query);
  const maybeName = request.looksLikeName || oneWord;
  const likenessOf = (row: NameRow) =>
    Math.max(...[row.full_name, row.preferred_name, row.company].map((name) => nameLikeness(query, name ?? "")));

  const personOf = (id: string) => {
    const row = nameOf.get(id);
    return hitOf.get(id) ?? (row && { fullName: row.full_name, preferredName: row.preferred_name });
  };
  // "Do" is a word of asking in most requests, so "Thao Do" does not look like a name. It is one
  // all the same where it is all of somebody's, who is then the only one it is asking for.
  const rest = nameRestMatcher(query, request.words);
  const fitsRest = rest && !request.looksLikeName ? wholeNameMatcher(query) : rest;
  const fitting = new Set(
    fitsRest &&
      [...fused.keys()].filter((id) => {
        const name = personOf(id);
        return name && [name.fullName, name.preferredName ?? ""].some(fitsRest);
      })
  );
  const inFull = new Set(wordsInFull(request.words));
  const least = Math.min(...found.weights.filter((_, i) => inFull.has(request.words[i])));
  const weights = fitting.size ? [...found.weights, least] : found.weights;

  const people = [...fused]
    .sort(([, a], [, b]) => b.score - a.score)
    .map(([id], tieRank) => {
      const hit = hitOf.get(id);
      const row = nameOf.get(id);
      const name = personOf(id);
      // The word arm stops at 200 people, and those the name arm adds have passed the filter too.
      const places = hit?.places ?? (row ? guaranteed : []);
      const person: Candidate = {
        id,
        places: fitting.has(id) ? [...places, 1] : places,
        extra: hit?.extra ?? 0,
        seesTo: hit?.seesTo.some(Boolean),
        likeness: maybeName && row ? likenessOf(row) : 0,
        similarity: similarityOf.get(id) ?? null,
        closeness: hit?.closeness ?? row?.closeness ?? null,
        goalMatch: 0,
        tieRank,
      };
      const fit = fitOf(person, weights);
      // Someone whose name is only faintly like what was typed is kept, but comes last, by how
      // alike it is. Closeness and goals would put them past a nearer name, so they do not count.
      return {
        ...person,
        fit,
        closeness: fit > 0 ? person.closeness : null,
        nameTier: oneWord && name ? nameMatchTier(name.fullName, name.preferredName, query) : NO_NAME_MATCH,
        byMeaningOnly: !name,
      };
    });
  return { people, fused, weights, least };
}

type Goals = {
  /** The read itself, for a request that nothing but the goals can answer. */
  all: Promise<SearchRequest[]>;
  /**
   * For once the arms are in: none, if they are late. The wait is counted from the first time of
   * asking, and later ones get the same answer.
   */
  inTime: () => Promise<SearchRequest[]>;
};

/** Starts reading the user's goals. Neither way to ask for them ever rejects. */
function readGoals(userId: string, context: HybridSearchOptions["context"]): Goals {
  if (context === false) return { all: Promise.resolve([]), inTime: async () => [] };
  // Async, so that one that throws rather than rejects is caught too.
  const all = (async () => (context ? context() : loadSearchContext(userId)))().catch(
    reportAndContinue<SearchRequest[]>({ where: "search.goals", userId }, [])
  );
  const orNone = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<SearchRequest[]>((resolve) => {
      timer = setTimeout(() => resolve([]), CONTEXT_WAIT_MS);
    });
    try {
      return await Promise.race([all, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  let given: Promise<SearchRequest[]> | undefined;
  return { all, inTime: () => (given ??= orNone()) };
}

/**
 * Relevance by `valueOf`, as a share of the first row's and never above the row before. The
 * name rules can move someone up past a better score, so the values alone may rise.
 */
function withRelevance(rows: RankedContact[], valueOf: (row: RankedContact) => number): RankedContact[] {
  if (!rows.length) return rows;
  // With only faint name matches nobody scores, and how the arms placed them is all there is.
  const value = valueOf(rows[0]) > 0 ? valueOf : (row: RankedContact) => row.rrfScore;
  const first = value(rows[0]);
  let above = 1;
  return rows.map((row) => {
    above = Math.min(above, value(row) / first);
    return { ...row, relevance: above };
  });
}

/**
 * What to look for when nobody in particular was asked for ("who should I talk to this week"): the
 * goals' own words, those of the newest goal first, as many as a request has. Without what only
 * starts like them, so that whoever is found has a word of a goal.
 */
function requestOf(goals: SearchRequest[]): SearchRequest {
  const byStem = new Map<string, RequestWord>();
  for (const word of goalMatcher(goals, { words: [], looksLikeName: false }).words) {
    if (byStem.has(word.stem) || SAYS_NOT_WHO.has(word.text)) continue;
    byStem.set(word.stem, { ...word, alike: undefined, goal: goals.findIndex(({ words }) => words.includes(word)) });
  }
  return { words: [...byStem.values()].slice(0, MAX_WORDS), looksLikeName: false };
}

/** What the second run of an over-narrow search takes from the first. */
type Shared = { embedding: Promise<number[] | null>; goals: Goals };

/** Without the NUL byte, which Postgres refuses in any text. It can come with a paste or from a model. */
const withoutNul = (text: string) => text.replaceAll("\u0000", "");

function filtersWithoutNul(filters: SearchFilters): SearchFilters {
  return Object.fromEntries(Object.entries(filters).map(([field, values]) => [field, values?.map(withoutNul)]));
}

/**
 * The people who best fit a request typed in plain words, best first.
 *
 * The word, name and meaning arms run together, beside a read of the user's goals. Everyone
 * they find is scored on how much of the request they match (`fitOf`), the best are read in
 * full, and among those closeness and goals add a small nudge (`orderCandidates`). A one-word
 * search then puts names first (`applyNameMatchPolicy`).
 */
export async function hybridSearchContacts(
  userId: string,
  options: HybridSearchOptions
): Promise<RankedContact[]> {
  const { query, filters, expansionTerms, context, embedding } = options;
  const clean = {
    ...options,
    query: withoutNul(query),
    filters: filters && filtersWithoutNul(filters),
    expansionTerms: expansionTerms?.map(withoutNul),
  };
  return search(userId, clean, {
    goals: readGoals(userId, context),
    embedding: Promise.resolve(embedding ?? null).catch(() => null),
  });
}

/** Gives the first answer. Whoever wanted it early may be gone, which is no reason to lose the results. */
function tellFirst(onInstant: HybridSearchOptions["onInstant"], ids: string[]): void {
  try {
    onInstant?.(ids);
  } catch {}
}

/** The word and name arms: one statement where there are few people, and two side by side where there are many. */
async function wordsAndNames(
  userId: string,
  request: SearchRequest,
  { query, expansionTerms = [] }: HybridSearchOptions,
  { filter, credited, armLimit }: { filter: SQL | null; credited: number[]; armLimit: number }
): Promise<Omit<Found, "meant">> {
  const options = { filter, credited, expansionTerms };
  if (request.words.length && fitsCloserLook(userId)) {
    const names = namesLike(query, sql`everyone contacts where true`, armLimit);
    const { named, ...words } = await wordsArm(userId, request, { ...options, everyone: { names } });
    return { ...words, named: named as NameRow[] };
  }
  const [words, named] = await Promise.all([wordsArm(userId, request, options), trigramArm(userId, query, filter, armLimit)]);
  return { ...words, named };
}

/** `given` is what to look for in place of what was typed. */
async function search(
  userId: string,
  asked: HybridSearchOptions,
  shared: Shared,
  given?: SearchRequest
): Promise<RankedContact[]> {
  const exclusions = splitExclusions(asked.query);
  const { query } = exclusions;
  const options = { ...asked, query };
  const limit = Math.min(Math.max(options.limit ?? 12, 1), 80);
  /** For each arm but the words, and for how many of the people found are read in full. */
  const armLimit = Math.max(limit * 2, 40);
  const chosen = filterCondition(userId, options.filters);
  const leftOut = leftOutSql(exclusions);
  const filter = leftOut ? sql`(${chosen ?? sql`true`} and not ${leftOut})` : chosen;
  const { request, credited } = given ? { request: given, credited: [] } : readRequest(options.query, options.filters);
  const guaranteed = request.words.map((_, i) => (credited.includes(i) ? 1 : 0));
  const useContext = options.context !== false;

  // A caller with terms of its own, even none, has had the request read by more than its words.
  if (request.forAnyone && useContext && !filter && !options.expansionTerms) {
    // Everybody fits what was typed equally, so only the goals are asked, and no name or meaning.
    // They are the request, so they are waited for as the arms are.
    const byGoals = requestOf(await shared.goals.all);
    if (byGoals.words.length) {
      tellFirst(options.onInstant, []);
      const goalsAlone = { goals: { ...shared.goals, inTime: () => shared.goals.all }, embedding: Promise.resolve(null) };
      return search(userId, { ...options, query: "", onInstant: undefined }, goalsAlone, byGoals);
    }
  }

  // "People not at Google" says only who is not meant, so it is everyone else, the closest first.
  if (leftOut && exclusions.everyoneElse) {
    const db = await getDb();
    const rest = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, userId), filter!))
      .orderBy(sql`${contacts.closeness} desc nulls last`, contacts.id).limit(limit);
    const ids = rest.map(({ id }) => id);
    tellFirst(options.onInstant, ids);
    if (!ids.length) return [];
    const { profiles } = await hydrate(userId, ids, fuse([{ arm: "fts", ids }]), filter, options.withProse ?? true, []);
    return withRelevance(profiles.sort((a, b) => b.rrfScore - a.rrfScore), () => 0);
  }

  const lexical = wordsAndNames(userId, request, options, { filter, credited, armLimit }).then(({ named, ...words }) => {
    if (options.onInstant) {
      const { people, weights, least } = gather(options.query, request, guaranteed, { ...words, named, meant: [] });
      const tierOf = new Map(people.map(({ id, nameTier }) => [id, nameTier]));
      const ids = orderCandidates(people, weights, useContext, least)
        .map(({ id }) => id)
        .sort((a, b) => tierOf.get(a)! - tierOf.get(b)!)
        .slice(0, limit);
      tellFirst(options.onInstant, ids);
    }
    return { ...words, named };
  });
  const [{ named, ...words }, meant] = await Promise.all([
    lexical,
    shared.embedding.then((embedding) => (embedding?.length ? meantBy(userId, embedding, armLimit) : [])),
  ]);
  const { people, fused, weights, least } = gather(options.query, request, guaranteed, { ...words, named, meant });

  let results: RankedContact[] = [];
  if (people.length) {
    // By name first, as `applyNameMatchPolicy` will have it: it can only move up who is read.
    people.sort((a, b) => a.nameTier - b.nameTier || b.fit - a.fit || (b.closeness ?? -1) - (a.closeness ?? -1));
    // The semantic arm is unfiltered (ANN can't see contact columns), so the filter is applied
    // again here. Those it alone found are read besides the rest rather than instead of them,
    // or a crowd who do not pass the filter could push out everyone who does.
    const unchecked = (person: FoundPerson) => filter !== null && person.byMeaningOnly;
    const best = [
      ...people.filter((person) => !unchecked(person)).slice(0, armLimit),
      ...people.filter(unchecked).slice(0, armLimit),
    ];
    // Asked for before the arms began, so they are nearly always in by now.
    const goals = goalMatcher(await shared.goals.inTime(), request);
    // Who makes the page is settled for most before anything is read about them. Not so where some
    // may not pass the filter, or where one word may be a name, which decides more than the order.
    const isOpen = best.some((person) =>
      unchecked(person) || (isOneWord(options.query) && (person.byMeaningOnly || person.nameTier < NO_NAME_MATCH)));
    const atBest = (person: FoundPerson) =>
      person.fit > 0 ? { ...person, closeness: person.byMeaningOnly ? 100 : person.closeness, goalMatch: goals.most } : person;
    const toRead = isOpen ? best : contenders(best, limit + SPARES, atBest, weights, useContext, least);
    const { profiles, inNotes } = await hydrate(
      userId, toRead.map(({ id }) => id), fused, filter, options.withProse ?? true, goals.words
    );
    const profileOf = new Map(profiles.map((row) => [row.id, row]));
    const read = toRead.flatMap((person) => {
      const row = profileOf.get(person.id);
      if (!row) return []; // filtered out, or deleted between arm and hydrate
      // Being here means they pass the filter, so its words are theirs whoever found them.
      const places = person.byMeaningOnly ? guaranteed : person.places;
      return person.fit > 0
        ? { ...person, places, closeness: row.closeness ?? null, goalMatch: goals.match(row, inNotes.get(row.id)) }
        : person;
    });
    const ordered = orderCandidates(read, weights, useContext, least);
    const scoreOf = new Map(ordered.map(({ id, score }) => [id, score]));
    // Name matches first for a one-word lookup, and a note that merely mentions the name
    // does not sit beside the person it names. See `applyNameMatchPolicy`. Before the cut to a
    // page, so that a page of better matches cannot leave the name out.
    const rows = applyNameMatchPolicy(
      ordered.map(({ id, fit }) => ({ ...profileOf.get(id)!, fit })),
      options.query,
      wordsInFull(request.words).flatMap((word) => [...word.alts, ...(word.who ?? [])])
    ).slice(0, limit);
    results = withRelevance(rows, (row) => scoreOf.get(row.id)!);
  }

  // Recall guard: an over-narrow filter should widen, not starve. Filtered hits stay first
  // (spec-mandated order); backfill is appended after them on a scale of its own, strictly
  // below the lowest filtered relevance, so that the merged array never rises.
  if (chosen && results.length < Math.ceil(limit / RECALL_GUARD_DIVISOR)) {
    const unfiltered = await search(userId, { ...asked, filters: null, onInstant: undefined }, shared);
    const seen = new Set(results.map((h) => h.id));
    const backfill = unfiltered.filter((h) => !seen.has(h.id)).slice(0, limit - results.length);
    const lowest = results.at(-1)?.relevance;
    const scale = lowest === undefined ? 1 : lowest * 0.9;
    results = [
      ...results,
      ...withRelevance(backfill, (h) => h.relevance).map((h) => ({
        ...h,
        relevance: h.relevance * scale,
        filterMatched: false,
      })),
    ];
  }

  return results;
}

async function hydrate(
  userId: string,
  ids: string[],
  fused: Fused,
  filter: SQL | null,
  withProse: boolean,
  goalWords: RequestWord[]
): Promise<{ profiles: RankedContact[]; inNotes: Map<string, string> }> {
  const db = await getDb();
  // A plain select: with the tags as a relation, reading a page of people took a fifth longer.
  const rows = await db
    .select({
      id: contacts.id,
      fullName: contacts.fullName,
      preferredName: contacts.preferredName,
      company: contacts.company,
      school: contacts.school,
      title: contacts.title,
      location: contacts.location,
      email: contacts.email,
      industry: contacts.industry,
      aiSummary: contacts.aiSummary,
      keyFacts: contacts.keyFacts,
      relationshipScore: contacts.relationshipScore,
      priorityLevel: contacts.priorityLevel,
      closeness: contacts.closeness,
      closenessTier: contacts.closenessTier,
      phone: contacts.phone,
      linkedinUrl: contacts.linkedinUrl,
      howMet: contacts.howMet,
      dateMet: contacts.dateMet,
      nextFollowUpAt: contacts.nextFollowUpAt,
      ...(withProse && { notes: contacts.notes, opportunities: contacts.opportunities }),
      // Which of the goals' words the notes have. Bringing the notes back to look would cost every
      // caller their text, and the order would depend on `withProse`.
      inNotes: saidInNotes(goalWords),
      tags: sql<Array<string | null> | null>`(
        select json_agg((select tags.name from tags where tags.id = link.tag_id and tags.user_id = ${userId}))
        from contact_tags link where link.contact_id = contacts.id)`,
    })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), inArray(contacts.id, ids), filter ?? undefined));
  const inNotes = new Map(rows.map((row) => [row.id, row.inNotes]));
  const profiles = rows.map((row) => {
    const entry = fused.get(row.id)!;
    return {
      id: row.id,
      fullName: row.fullName,
      preferredName: row.preferredName,
      company: row.company,
      school: row.school,
      title: row.title,
      location: row.location,
      email: row.email,
      industry: row.industry,
      notes: row.notes ?? null,
      aiSummary: row.aiSummary,
      keyFacts: row.keyFacts ?? [],
      opportunities: row.opportunities ?? [],
      relationshipScore: row.relationshipScore ?? 0,
      priorityLevel: row.priorityLevel ?? 0,
      closeness: row.closeness,
      closenessTier: row.closenessTier,
      phone: row.phone,
      linkedinUrl: row.linkedinUrl,
      howMet: row.howMet,
      dateMet: row.dateMet,
      nextFollowUpAt: row.nextFollowUpAt,
      tags: row.tags?.filter((name) => name !== null) ?? [],
      rrfScore: entry.score,
      relevance: 0, // set by the caller, once the order is known
      matchedArms: entry.arms,
      // The WHERE clause above already enforces `filter` when one is given (and is
      // vacuously satisfied when it isn't), so every row hydrate() returns satisfied
      // whatever filter this call ran with. The caller is responsible for marking
      // recall-guard backfill rows false when it merges them in from elsewhere.
      filterMatched: true,
    };
  });
  return { profiles, inNotes };
}

/** How `queryContacts` can split its total. */
export const CONTACT_GROUPS = ["company", "industry", "tag", "tier", "school", "location"] as const;
export type ContactGroup = (typeof CONTACT_GROUPS)[number];
export const CONTACT_SORTS = ["closeness", "last_touch", "name", "added"] as const;
export type ContactMissingField = "email" | "phone" | "company" | "title" | "linkedin";

export type ContactQuery = {
  filters?: SearchFilters | null;
  window?: InteractionWindow | null;
  /** YYYY-MM-DD, inclusive: when the contact was added to Orbit. */
  addedAfter?: string;
  addedBefore?: string;
  /** No interaction logged at all. */
  neverInteracted?: boolean;
  /** Contacts with each of these fields blank. */
  missing?: ContactMissingField[];
  sort?: (typeof CONTACT_SORTS)[number];
  groupBy?: ContactGroup;
  limit?: number;
  /**
   * The fields as this reader may see them. Filters, groups and rows read them that way, so a
   * held value lists nobody and names no group. Only `total` still counts everyone.
   */
  shown?: FieldColumn;
};

export type ContactQueryResult = {
  /** Everyone matching. Exact, whatever the row limit and whatever is held from this reader. */
  total: number;
  /** Counts per group, largest first (at most 25), when `groupBy` was asked for. */
  groups?: Array<{ key: string; count: number }>;
  rows: Array<{
    id: string;
    name: string;
    title: string | null;
    company: string | null;
    closenessTier: string | null;
    /** YYYY-MM-DD the contact was added. */
    added: string | null;
    /** YYYY-MM-DD of the newest logged interaction, or null when none is logged. */
    lastInteraction: string | null;
  }>;
};

const MISSING_COLUMN: Record<ContactMissingField, SQL> = {
  email: sql`contacts.email`,
  phone: sql`contacts.phone`,
  company: sql`contacts.company`,
  title: sql`contacts.title`,
  linkedin: sql`contacts.linkedin_url`,
};

/**
 * Counting and listing the network by anything the contacts table records — the questions a
 * relevance-ranked search cannot answer: "how many people do I know in fintech", "who did I
 * add last week", "who have I never actually talked to", "which contacts have no email",
 * "break my network down by company". Unlike `listContactsMatching`, an unfiltered query is
 * allowed: "how many contacts do I have" is a question.
 */
export async function queryContacts(userId: string, q: ContactQuery): Promise<ContactQueryResult> {
  const lastAt = lastTouchSql(userId);
  const shown = q.shown ?? asStored;
  const conditions = [
    sql`contacts.user_id = ${userId}`,
    q.window ? await windowCondition(userId, q.window) : null,
    q.addedAfter ? sql`contacts.created_at >= ${dayStart(q.addedAfter)}::timestamptz` : null,
    q.addedBefore ? sql`contacts.created_at < ${dayAfter(q.addedBefore)}::timestamptz` : null,
    q.neverInteracted
      ? sql`not exists (select 1 from interactions i where i.user_id = ${userId} and i.contact_id = contacts.id and ${hasHappened(I)})`
      : null,
    ...(q.missing ?? []).map((field) => sql`nullif(trim(coalesce(${MISSING_COLUMN[field]}, '')), '') is null`),
  ].filter((c): c is SQL => c !== null);
  const whereAs = (fields: FieldColumn) => {
    const filters = filterCondition(userId, q.filters, fields);
    return sql.join(filters ? [...conditions, filters] : conditions, sql` and `);
  };
  const where = whereAs(shown);
  const limit = Math.min(Math.max(q.limit ?? 25, 0), 50);
  const order =
    q.sort === "name"
      ? sql`contacts.full_name`
      : q.sort === "added"
        ? sql`contacts.created_at desc`
        : q.sort === "last_touch"
          ? sql`last_at desc nulls last, contacts.full_name`
          : sql`case contacts.closeness_tier when 'inner' then 0 when 'mid' then 1 when 'outer' then 2 else 3 end, last_at desc nulls last, contacts.full_name`;
  const db = await getDb();
  const [rowsResult, groupsResult, everyone] = await Promise.all([
    db.execute(sql`
      select contacts.id, contacts.full_name, ${shown("title", sql`contacts.title`)} as title,
             ${shown("company", sql`contacts.company`)} as company, contacts.closeness_tier,
             contacts.created_at, count(*) over() as total, ${lastAt} as last_at
        from contacts
       where ${where}
       order by ${order}
       limit ${Math.max(limit, 1)}
    `),
    q.groupBy ? db.execute(groupQuery(q.groupBy, where, shown)) : Promise.resolve(null),
    shown === asStored ? null : db.execute(sql`select count(*) as total from contacts where ${whereAs(asStored)}`),
  ]);
  const rows = rowsOf<{
    id: string;
    full_name: string;
    title: string | null;
    company: string | null;
    closeness_tier: string | null;
    created_at: Date | string | null;
    total: number | string;
    last_at: Date | string | null;
  }>(rowsResult);
  const day = (v: Date | string | null) => (v ? new Date(v).toISOString().slice(0, 10) : null);
  // A row limit of 0 is a count: one row still runs, for the exact total, and is not returned.
  const [counted] = everyone ? rowsOf<{ total: number | string }>(everyone) : rows;
  return {
    total: Number(counted?.total ?? 0),
    ...(groupsResult
      ? {
          groups: rowsOf<{ key: string | null; count: number | string }>(groupsResult).map((g) => ({
            key: g.key ?? "(not recorded)",
            count: Number(g.count),
          })),
        }
      : {}),
    rows: (limit === 0 ? [] : rows).map((r) => ({
      id: String(r.id),
      name: r.full_name,
      title: r.title,
      company: r.company,
      closenessTier: r.closeness_tier,
      added: day(r.created_at),
      lastInteraction: day(r.last_at),
    })),
  };
}

function groupQuery(group: ContactGroup, where: SQL, shown: FieldColumn): SQL {
  if (group === "tag") {
    return sql`
      select t.name as key, count(distinct contacts.id) as count
        from contacts
        join contact_tags ct on ct.contact_id = contacts.id
        join tags t on t.id = ct.tag_id
       where ${where}
       group by t.name
       order by count desc, key
       limit 25`;
  }
  const column = {
    company: shown("company", sql`contacts.company`),
    industry: shown("industry", sql`contacts.industry`),
    school: shown("school", sql`contacts.school`),
    location: shown("location", sql`contacts.location`),
    tier: sql`contacts.closeness_tier`,
  }[group];
  return sql`
    select nullif(trim(coalesce(${column}, '')), '') as key, count(*) as count
      from contacts
     where ${where}
     group by 1
     order by count desc, key nulls last
     limit 25`;
}

/**
 * Integration test for hybridSearchContacts against local PGlite.
 * Seeds contacts + hand-written embedding vectors (no AI calls).
 *
 * pgvector is not available on local PGlite (see scripts/smoke-pgvector-local.ts), and there is
 * no `embedding_vector` column, so the semantic arm takes the bounded JS-cosine fallback here,
 * which reads the jsonb `embedding` values written by the plain inserts below. Only the last
 * check, `meaningEitherWay`, runs the SQL for pgvector, on a stand-in that it removes again.
 *
 * Which order is best is `smoke-people-search-ranking`'s question. This one pins the rules
 * every order has to keep, and what a search does when part of it is slow, missing or failing.
 *
 * Stop dev servers on .data/pglite first.
 * Run: npx tsx scripts/smoke-hybrid-search.ts
 */
import "./smoke/_env";

import { and, eq, sql, type SQL } from "drizzle-orm";
import { getDb, isPgvectorAvailable, isTrigramAvailable, rowsOf } from "../src/db";
import {
  contacts, contactEmbeddings, contactExperiences, contactTags, tags, userGoals, userProjects,
} from "../src/db/schema";
import { normalizeCompanyKey } from "../src/lib/company-name";
import { forgetContactCount } from "../src/lib/contact-count-memo";
import { foldedSql } from "../src/lib/contact-search-rank";
import { listContactsPage } from "../src/lib/contacts-page-query";
import { hybridSearchContacts, namesLike, type RankedContact } from "../src/lib/hybrid-search";
import { foldAccents } from "../src/lib/names/key";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { persistEmbeddingVectors } from "../src/lib/search";
import { loadSearchContext } from "../src/lib/search-context";
import { parseSearchRequest, type SearchRequest } from "../src/lib/search-request";
import { contentTokens } from "../src/lib/search-tokens";
import { NEEDS, PEOPLE_OF } from "../src/lib/search-vocabulary";
import { checker } from "./smoke/check";
import { seeded } from "./smoke/factories";

const U = "smoke-hybrid-user";
/** Its own account, so that the people below cannot move the older checks' results. */
const RANKED = "smoke-hybrid-ranked-user";
const NAMES_ONLY = "smoke-hybrid-names-user";
const GOALS = "smoke-hybrid-goals-user";

const { check, done } = checker();

const names = (hits: RankedContact[]) => hits.map((h) => h.fullName);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const neverRises = (hits: RankedContact[]) => hits.every((h, i) => i === 0 || h.relevance <= hits[i - 1].relevance);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Deterministic unit vector along one axis of an 8-dim space. cosineSimilarity compares
// raw arrays without padding, so an 8-dim query vector vs 8-dim stored vectors works
// directly through the JS fallback.
function axisVector(axis: number): number[] {
  const v = Array(8).fill(0);
  v[axis] = 1;
  return v;
}

/** A unit vector this similar to `axisVector(0)`. */
function near(similarity: number): number[] {
  return [similarity, Math.sqrt(1 - similarity ** 2), 0, 0, 0, 0, 0, 0];
}

type Db = Awaited<ReturnType<typeof getDb>>;
type Person = Omit<typeof contacts.$inferInsert, "userId" | "fullName"> & { fullName: string; similarity?: number };

/** Adds people to an account of their own, so that a crowd in one check is not in the next. */
async function addPeople(db: Db, account: string, people: Person[]): Promise<string[]> {
  const rows = await db.insert(contacts).values(people.map(({ similarity: _similarity, ...person }) => ({ userId: account, ...person }))).returning();
  const embedded = people.flatMap(({ similarity, fullName }, i) =>
    similarity === undefined ? [] : [{ userId: account, contactId: rows[i].id, sourceType: "profile" as const, sourceId: rows[i].id, embedding: near(similarity), content: fullName }]
  );
  if (embedded.length) await db.insert(contactEmbeddings).values(embedded);
  return rows.map((row) => row.id);
}

const crowd = (size: number, person: Omit<Person, "fullName">): Person[] =>
  Array.from({ length: size }, (_, i) => ({ fullName: `Zz${i} Quorn`, ...person }));

/** How many people the last counted search read in full. */
function profilesRead(): number[] {
  return capturedQueries().flatMap((text) => {
    const ids = /"id" in \(([^)]*)\)/.exec(text);
    return ids ? [ids[1].split(",").length] : [];
  });
}

async function cleanup(db: Db) {
  await db.delete(contactEmbeddings).where(eq(contactEmbeddings.userId, U));
  await db.delete(tags).where(eq(tags.userId, U));
  await db.delete(contacts).where(eq(contacts.userId, U));
}

async function main() {
  if (process.env.DATABASE_URL) throw new Error("Unset DATABASE_URL — local PGlite only.");
  const db = await getDb();
  // Local PGlite has no pgvector extension (Task 1 assumption was wrong; controller ruling).
  // Until `meaningEitherWay`, the semantic arm is exercised through the JS-cosine fallback.
  check("pgvector NOT available locally (semantic arm uses JS fallback)", isPgvectorAvailable() === false);
  await cleanup(db);

  const [ada] = await db.insert(contacts).values({
    userId: U, fullName: "Ada Lovelace", company: "Analytical Engines",
    title: "Engineer", school: "Somerville", industry: "fintech", location: "London",
  }).returning();
  const [grace] = await db.insert(contacts).values({
    userId: U, fullName: "Grace Hopper", company: "Navy Research",
    // "Engineer of Systems" gives Grace a lexical match on "engineer" without
    // giving her the fintech industry — she's the unfiltered-only match the
    // mixed recall-guard case (#5) needs.
    title: "Rear Admiral, Engineer of Systems", school: "Yale", industry: "defense", location: "Arlington",
  }).returning();
  const [alan] = await db.insert(contacts).values({
    userId: U, fullName: "Alan Turing", company: "Bletchley Park",
    title: "Cryptanalyst", school: "Cambridge", industry: "research", location: "London",
    notes: "Loves puzzles and long-distance running.",
    closenessTier: "inner",
  }).returning();

  const [tagRow] = await db.insert(tags).values({ userId: U, name: "mentor" }).returning();
  await db.insert(contactTags).values({ contactId: grace.id, tagId: tagRow.id });

  // Hand-written vectors: ada -> axis 0, grace -> axis 1, alan -> axis 2.
  for (const [contact, axis] of [[ada, 0], [grace, 1], [alan, 2]] as const) {
    await db.insert(contactEmbeddings).values({
      userId: U, contactId: contact.id, sourceType: "profile", sourceId: contact.id,
      embedding: axisVector(axis), content: contact.fullName,
    });
  }

  // 1. FTS arm: exact name token.
  let hits = await hybridSearchContacts(U, { query: "Hopper" });
  check("fts finds Grace", hits[0]?.id === grace.id);
  check("matchedArms includes fts", hits[0]?.matchedArms.includes("fts") === true);

  // 2. Trigram arm: typo'd name.
  hits = await hybridSearchContacts(U, { query: "Ada Lovelase" });
  check("typo finds Ada", hits.some((h) => h.id === ada.id));

  // 2a. Prefix-LIKE fuzzy arm: "ada" (3 chars) is a straight prefix of "Ada
  // Lovelace" — trigram similarity is active at this length too, but the
  // prefix-LIKE predicate alone already covers it.
  hits = await hybridSearchContacts(U, { query: "ada" });
  check("3-char prefix finds Ada", hits.some((h) => h.id === ada.id));

  // 2b. "ad" (2 chars) is below the trigram-similarity threshold (needs 3+),
  // so only the always-on prefix-LIKE predicate can surface Ada here.
  hits = await hybridSearchContacts(U, { query: "ad" });
  check("2-char prefix (below trigram threshold) still finds Ada", hits.some((h) => h.id === ada.id));

  // 3. Semantic arm: query embedding on Alan's axis, lexically unrelated text.
  hits = await hybridSearchContacts(U, {
    query: "zzqx unrelated", embedding: axisVector(2),
  });
  check("semantic finds Alan", hits.some((h) => h.id === alan.id));
  check(
    "semantic hit tagged",
    hits.find((h) => h.id === alan.id)!.matchedArms.includes("semantic")
  );

  // 4. Fusion: lexical Grace + semantic-on-Ada — both present, Grace not starved.
  hits = await hybridSearchContacts(U, { query: "Hopper", embedding: axisVector(0) });
  const ids = hits.map((h) => h.id);
  check("fusion keeps both arms' hits", ids.includes(grace.id) && ids.includes(ada.id));

  // 4b. A pending embedding (LATENCY_PLAN DB-6): the lexical arms must not wait for it, and
  // the answer must be the one a resolved embedding gives.
  {
    startQueryCount();
    let issuedBeforeEmbedding = -1;
    const pending = new Promise<number[]>((resolve) =>
      setTimeout(() => {
        issuedBeforeEmbedding = capturedQueries().length;
        resolve(axisVector(0));
      }, 80)
    );
    const viaPending = await hybridSearchContacts(U, { query: "Hopper", embedding: pending });
    stopQueryCount();
    check("lexical arms are issued before a pending embedding resolves", issuedBeforeEmbedding >= 2, String(issuedBeforeEmbedding));
    check(
      "a pending embedding gives the same ranking as a resolved one",
      JSON.stringify(viaPending.map((h) => [h.id, h.matchedArms])) === JSON.stringify(hits.map((h) => [h.id, h.matchedArms]))
    );
  }

  // 5. Mixed recall-guard case: the industry filter matches exactly Ada, while
  // the unfiltered query "engineer" also lexically matches Grace (her title).
  // Filtered hits must lead with relevance 1 and filterMatched true; backfill
  // must trail, flagged filterMatched false, at a strictly lower relevance —
  // and the whole array must stay non-increasing.
  hits = await hybridSearchContacts(U, {
    query: "engineer", filters: { industries: ["fintech"] },
  });
  check("industry filter surfaces Ada as the filtered match", hits[0]?.id === ada.id);
  check("Ada is filterMatched", hits[0]?.filterMatched === true);
  check("Ada's relevance is 1", hits[0]?.relevance === 1);
  check(
    "only Ada carries filterMatched true",
    hits.filter((h) => h.filterMatched).every((h) => h.id === ada.id)
  );
  const graceBackfilled = hits.find((h) => h.id === grace.id);
  check(
    "Grace appears only as recall-guard backfill",
    graceBackfilled !== undefined && graceBackfilled.filterMatched === false
  );
  check(
    "backfilled relevance is strictly below the filtered relevance",
    graceBackfilled !== undefined && graceBackfilled.relevance < hits[0].relevance
  );
  check(
    "relevance is non-increasing across the merged array",
    hits.every((h, i) => i === 0 || h.relevance <= hits[i - 1].relevance)
  );

  // 6. Tag filter.
  hits = await hybridSearchContacts(U, { query: "hopper", filters: { tags: ["mentor"] } });
  check("tag filter keeps Grace", hits.length === 1 && hits[0].id === grace.id);
  check("tag-filtered Grace is filterMatched", hits[0]?.filterMatched === true);

  // 6b. A country parsed into its cities: the cities are searched for, not only filtered on
  // (the question names none of them), and the fifth value still counts.
  hits = await hybridSearchContacts(U, {
    query: "Who do I know in England?",
    filters: { locations: ["England", "Manchester", "Birmingham", "Leeds", "London"] },
  });
  check(
    "country-as-cities filter finds the London contacts as filtered matches",
    [ada.id, alan.id].every((id) => hits.some((h) => h.id === id && h.filterMatched)),
    JSON.stringify(hits.map((h) => [h.fullName, h.filterMatched]))
  );

  // 7. Recall guard: absurd filter falls back to unfiltered rather than empty.
  hits = await hybridSearchContacts(U, {
    query: "Hopper", filters: { companies: ["nonexistent-corp"] },
  });
  const graceRecallGuard = hits.find((h) => h.id === grace.id);
  check("recall guard returns unfiltered results", graceRecallGuard !== undefined);
  check(
    "recall-guard hit is flagged filterMatched false",
    graceRecallGuard?.filterMatched === false
  );

  // 8. relevance normalized into (0, 1].
  check("top relevance is 1", Math.abs(hits[0].relevance - 1) < 1e-9);

  // 9. closenessTiers filter: Alan is the only "inner" contact. "London" also
  // lexically matches Ada (unfiltered) via her location, so the same mixed
  // filtered/backfill shape as #5 applies here.
  hits = await hybridSearchContacts(U, {
    query: "London", filters: { closenessTiers: ["inner"] },
  });
  check("closeness-tier filter surfaces Alan as the filtered match", hits[0]?.id === alan.id);
  check("Alan is filterMatched", hits[0]?.filterMatched === true);
  check(
    "only Alan carries filterMatched true",
    hits.filter((h) => h.filterMatched).every((h) => h.id === alan.id)
  );

  // 10. Wildcard escaping: "A_B Corp" has a literal underscore. The filter
  // value "a_b" must match it literally rather than as a single-char
  // wildcard, and an unrelated value must not match at all. The recall guard
  // can still surface Wendy as backfill on the negative case (she's the only
  // lexical match for "wildcard" either way), so the assertion is on
  // filterMatched, not on presence in the result set.
  const [wendy] = await db.insert(contacts).values({
    userId: U, fullName: "Wendy Wildcard", company: "A_B Corp",
    title: "Analyst", industry: "other", location: "Remote",
  }).returning();

  hits = await hybridSearchContacts(U, {
    query: "wildcard", filters: { companies: ["a_b"] },
  });
  check(
    "literal underscore in company filter matches literally",
    hits.some((h) => h.id === wendy.id && h.filterMatched)
  );

  hits = await hybridSearchContacts(U, {
    query: "wildcard", filters: { companies: ["axb"] },
  });
  check(
    "underscore is not treated as a SQL wildcard",
    !hits.some((h) => h.id === wendy.id && h.filterMatched)
  );

  // 11. A filter names a thing; it does not spell part of another. "Box" is not Dropbox and
  // "MIT" is not Smith College, whether that is the contact's own field or their history.
  const [boxer] = await db.insert(contacts).values({ userId: U, fullName: "Bo Real", company: "Box, Inc.", school: "MIT" }).returning();
  const [dropper] = await db.insert(contacts).values({ userId: U, fullName: "Di Lookalike", company: "Dropbox", school: "Smith College" }).returning();
  const [past] = await db.insert(contacts).values({ userId: U, fullName: "Pat Past", company: "Figma" }).returning();
  await db.insert(contactExperiences).values([
    { userId: U, contactId: past.id, kind: "role", organization: "Dropbox", organizationNormalized: "dropbox", source: "web" },
    { userId: U, contactId: dropper.id, kind: "role", organization: "Box", organizationNormalized: "box", source: "web" },
  ]);
  const matched = async (query: string, filters: NonNullable<Parameters<typeof hybridSearchContacts>[1]["filters"]>) =>
    (await hybridSearchContacts(U, { query, filters })).filter((h) => h.filterMatched).map((h) => h.fullName).sort().join();
  check("company filter: Box finds Box, then or now, and not Dropbox", (await matched("Bo Di Pat", { companies: ["Box"] })) === "Bo Real,Di Lookalike", await matched("Bo Di Pat", { companies: ["Box"] }));
  check("school filter: MIT is not Smith College", (await matched("Bo Di Pat", { schools: ["MIT"] })) === "Bo Real", await matched("Bo Di Pat", { schools: ["MIT"] }));
  check("a longer name still matches from the start of a word", (await matched("Bo Di Pat", { companies: ["Drop"] })) === "Di Lookalike,Pat Past", await matched("Bo Di Pat", { companies: ["Drop"] }));
  void boxer;

  // 12. Two letters are a subject too: AI, VC, EY. "in", "do" and "I" are not.
  check("a question about AI is about AI", contentTokens("Who do I know in AI?").join() === "ai", contentTokens("Who do I know in AI?").join());
  check("…and a sentence with nothing in it is about nothing", contentTokens("so who is up for it, if we go by 20 of us?").length === 0, contentTokens("so who is up for it, if we go by 20 of us?").join());
  const [aiPerson] = await db.insert(contacts).values({ userId: U, fullName: "Noor Haddad", company: "Initech", notes: "Works on AI safety." }).returning();
  const [airbnb] = await db.insert(contacts).values({ userId: U, fullName: "Remy Stone", company: "Figma" }).returning();
  await db.insert(contactExperiences).values({ userId: U, contactId: airbnb.id, kind: "role", organization: "Airbnb", organizationNormalized: "airbnb", source: "web" });
  hits = await hybridSearchContacts(U, { query: "Who do I know in AI?" });
  check("the search finds them", hits.some((h) => h.id === aiPerson.id), JSON.stringify(hits.map((h) => h.fullName)));
  check("…and not everyone who worked at Airbnb", !hits.some((h) => h.id === airbnb.id), JSON.stringify(hits.map((h) => h.fullName)));

  await cleanup(db);

  await ranking(db);
  await namesOnly(db);
  await namesThatLookAlike(db);
  await leavesOut(db);
  await namesInACrowd(db);
  await namesWithAnInitial(db);
  await namesBesideOtherForms(db);
  await generalWords(db);
  await namesOfOrdinaryWords(db);
  await namesWithAPlace(db);
  await statesWrittenShort(db);
  await leftOrWentTo(db);
  await alumniOfAPlace(db);
  await graduates(db);
  await everyWordFirst(db);
  await needsTakeNothing(db);
  await needsAreOneWord(db);
  await guessesOnlyAdd(db);
  await whatStartsAlike(db);
  await filterInACrowd(db);
  await placesAsTyped(db);
  await searchContext(db);
  await goalsInNotes(db);
  await goalsAlone(db);
  await needs(db);
  await seenTo(db);
  await misspelled(db);
  await nulBytes(db);
  await meaningEitherWay(db);
  done("smoke-hybrid-search");
}

/** Ends in `n`, so that which of two people comes first by id is ours to choose. */
const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** What somebody can do for a goal is often only in the notes. */
async function goalsInNotes(db: Db) {
  const account = "smoke-hybrid-goal-notes";
  await db.insert(userGoals).values([{ userId: account, text: "Start keeping bees" }, { userId: account, text: "Open an office in Lisbon" }]);
  await addPeople(db, account, [
    { fullName: "Ann Hive", title: "Plumber", location: "Leeds", closeness: 30, notes: "Has bees behind the house." },
    { fullName: "Bo Porto", title: "Plumber", location: "Leeds", closeness: 25, notes: "Grew up in Lisbon.", aiSummary: "Fits kitchens." },
    { fullName: "Cy Near", title: "Plumber", location: "Leeds", closeness: 45 },
    { fullName: "Di Bee", title: "Plumber", location: "Leeds", closeness: 10, industry: "Bees" },
    { fullName: "Ed Short", title: "Plumber", closeness: 90, notes: "Keeping bees, an office in Lisbon." },
  ]);
  const query = "plumbers in leeds";
  const inOrder = ["Di Bee", "Ann Hive", "Bo Porto", "Cy Near", "Ed Short"];
  startQueryCount();
  let found = await hybridSearchContacts(account, { query });
  stopQueryCount();
  const statements = capturedQueries().length;
  check("a goal met in the notes counts, for less than one met in a field and never past another word", same(names(found), inOrder), names(found).join(", "));
  check("without another statement", statements === 4, String(statements));
  startQueryCount();
  const again = await hybridSearchContacts(account, { query });
  const inOne = stopQueryCount();
  check("once so few people have been counted, words and names are asked in one, with the same answer", inOne === 3 && same(again, found), `${inOne} ${names(again).join(", ")}`);
  found = await hybridSearchContacts(account, { query, withProse: false });
  check("and as much when the notes are left out", same(names(found), inOrder) && found.every((h) => h.notes === null), names(found).join(", "));
  found = await hybridSearchContacts(account, { query, context: false });
  check("and not at all without context", same(names(found), ["Cy Near", "Ann Hive", "Bo Porto", "Di Bee", "Ed Short"]), names(found).join(", "));
  found = await hybridSearchContacts(account, { query, filters: { locations: ["nowhere"] } });
  check("and in the wider second search", same(names(found), inOrder), names(found).join(", "));

  const small = "smoke-hybrid-small-goal-user";
  await db.insert(userGoals).values({ userId: small, text: "Find a new job" });
  await addPeople(db, small, [
    { fullName: "Ann Close", title: "Designer", closeness: 60 },
    { fullName: "Bo Dog", title: "Designer", closeness: 45, notes: "Got a new dog. Good job on the slides." },
  ]);
  found = await hybridSearchContacts(small, { query: "designers" });
  check("a goal's small words in the notes bring nobody forward", same(names(found), ["Ann Close", "Bo Dog"]), names(found).join(", "));
}

/** "Who should I talk to this week" asks for nobody in particular, so the goals say who. */
async function goalsAlone(db: Db) {
  const account = "smoke-hybrid-goals-alone";
  await addPeople(db, account, [
    { fullName: "Ann Vine", title: "Winemaker", location: "Porto", closeness: 10, similarity: 0.3 },
    { fullName: "Bo Vine", title: "Winemaker", location: "Leeds", closeness: 20 },
    { fullName: "Cy Vine", title: "Winemaker", location: "Leeds", closeness: 80 },
    { fullName: "Di Week", title: "Clerk", closeness: 90, notes: "Coffee every week. Got a new job.", similarity: 0.95 },
    { fullName: "Ed Port", title: "Clerk", location: "Porto", closeness: 5 },
    { fullName: "Flo Direct", title: "Clerk", company: "Direct Line", closeness: 95 },
  ]);
  const asked = "who should I talk to this week";
  const find = (query: string, options: Partial<Parameters<typeof hybridSearchContacts>[1]> = {}) => hybridSearchContacts(account, { query, ...options });
  check('"who can help me with this" finds nobody without a goal, where nobody is meant by it either', (await find("who can help me with this")).length === 0);

  await db.insert(userGoals).values({ userId: account, text: "Find a new winemaker or a director in Porto" });
  // Fewer are in Porto than make wine, so that says more, as in any other search.
  const inOrder = ["Ann Vine", "Ed Port", "Cy Vine", "Bo Vine"];
  const instant: string[][] = [];
  startQueryCount();
  let found = await find(asked, { embedding: axisVector(0), onInstant: (ids) => void instant.push(ids) });
  stopQueryCount();
  const statements = capturedQueries().length;
  check("with one, whoever has most of its words, then the closer, and nobody without a word of it", same(names(found), inOrder), names(found).join(", "));
  check("with a relevance that falls", found[0]?.relevance === 1 && neverRises(found), JSON.stringify(found.map((h) => h.relevance)));
  check("in no more statements than another search takes", statements <= 4, String(statements));
  check("and a first answer of nobody, given once", same(instant, [[]]), JSON.stringify(instant));
  for (const query of ["Who can help me with this?", "any good introductions for me?", "who's worth a coffee", "Who would be good to reach out to?"]) {
    found = await find(query);
    check(`"${query}" finds the same people`, same(names(found), inOrder), names(found).join(", "));
  }
  // A company, or what somebody does, is asked for by a word that is one of asking elsewhere.
  const named = "smoke-hybrid-goals-named";
  await db.insert(userGoals).values({ userId: named, text: "Find a new winemaker" });
  await addPeople(db, named, [
    { fullName: "Vi Porto", title: "Winemaker", closeness: 95 },
    { fullName: "Ann Grab", title: "Clerk", company: "Next", closeness: 5 },
    { fullName: "Bo Talk", title: "Speaks at weddings", closeness: 5 },
  ]);
  for (const [query, person] of [["any connections to Next", "Ann Grab"], ["I need an intro to Next", "Ann Grab"], ["who could I ask to speak", "Bo Talk"]]) {
    found = await hybridSearchContacts(named, { query });
    check(`"${query}" finds ${person}, and nobody by a goal`, same(names(found), [person]), names(found).join(", "));
  }
  // One goal is one request: whoever is at the company comes before who could find somebody a job elsewhere.
  const one = "smoke-hybrid-goals-one";
  await db.insert(userGoals).values({ userId: one, text: "Get a job at Stripe" });
  const atStripe = ["Ann", "Bo", "Cy", "Di"].map((first) => `${first} Till`);
  await addPeople(db, one, [
    { fullName: "Rex Hunt", title: "Recruiter", closeness: 80 },
    ...atStripe.map((fullName) => ({ fullName, title: "Clerk", company: "Stripe", closeness: 40 })),
    ...crowd(6, { title: "Clerk", closeness: 50 }),
  ]);
  found = await hybridSearchContacts(one, { query: asked });
  check("whoever is at the company of a goal comes before whoever sees to the rest of it", same(names(found).slice(0, 4).sort(), atStripe) && names(found)[4] === "Rex Hunt", names(found).join(", "));
  // What the need is for says nothing of where they are, so whoever sees to it comes first.
  const purpose = "smoke-hybrid-goals-purpose";
  await db.insert(userGoals).values({ userId: purpose, text: "Raise money for my app that helps nurses plan their shifts" });
  await addPeople(db, purpose, [
    { fullName: "Ang Fund", title: "Investor", closeness: 40 },
    ...["Ann", "Bo", "Cy", "Di"].map((first) => ({ fullName: `${first} Ward`, title: "Nurse", closeness: 40 })),
    ...crowd(6, { title: "Clerk", closeness: 50 }),
  ]);
  found = await hybridSearchContacts(purpose, { query: asked });
  check("whoever sees to a goal comes before those it is for", names(found)[0] === "Ang Fund" && found.length === 5, names(found).join(", "));
  // Two goals are no request for both at once, so what one needs is not weighed by the other.
  const two = "smoke-hybrid-goals-two";
  await db.insert(userGoals).values(["Fix the sink", "Meet people in Porto"].map((text) => ({ userId: two, text })));
  await addPeople(db, two, [
    { fullName: "Pat Pipe", title: "Plumber", closeness: 5 },
    ...["Ann", "Bo", "Cy", "Di", "Ed", "Flo"].map((first) => ({ fullName: `${first} Port`, title: "Clerk", location: "Porto", closeness: 50 })),
    ...["Gus", "Hal", "Ida", "Jo", "Kit", "Lou"].map((first) => ({ fullName: `${first} Desk`, title: "Clerk", closeness: 50 })),
  ]);
  found = await hybridSearchContacts(two, { query: asked });
  check("whoever sees to one goal comes before the crowd that has a word of another", names(found)[0] === "Pat Pipe" && found.length === 7, names(found).join(", "));
  found = await find(asked, { context: false });
  check("a caller without context gets nobody by a goal", !names(found).some((name) => inOrder.includes(name)), names(found).join(", "));

  // Here the goals are the request, so however late they come, they are waited for. Beside words
  // of their own they only nudge, and no search waits long for that.
  const goal = parseSearchRequest("Find a new winemaker or a director in Porto");
  let bringGoals = () => {};
  const slowly = () => new Promise<SearchRequest[]>((resolve) => { bringGoals = () => resolve([goal]); });
  const asking = find(asked, { context: slowly });
  await wait(200);
  bringGoals();
  found = await asking;
  check("goals that take their time still say who", same(names(found), inOrder), names(found).join(", "));
  const muchLater = setTimeout(() => bringGoals(), 2000);
  found = await find("winemaker", { context: slowly });
  clearTimeout(muchLater);
  bringGoals();
  const nudged = names(await find("winemaker", { context: async () => [goal] }));
  const plainly = names(await find("winemaker", { context: false }));
  check("a search with words of its own does not wait for them", same(names(found), plainly) && !same(nudged, plainly), `${names(found).join(", ")}; with goals ${nudged.join(", ")}`);
  const { warn } = console;
  console.warn = () => {};
  for (const [how, context] of [
    ["fail", () => Promise.reject(new Error("no goals today"))],
    ["fail late", () => wait(200).then(() => { throw new Error("no goals today"); })],
  ] as Array<[string, () => Promise<never>]>) {
    const answered = await find(asked, { context }).catch(() => null);
    check(`goals that ${how} are no error, and name nobody`, answered !== null && !names(answered).some((name) => inOrder.includes(name)), answered ? names(answered).join(", ") : "it threw");
  }
  console.warn = warn;

  // What says more than the request has the request answered: terms from a caller who read it
  // further, or, without a word of a goal, whatever is meant by it.
  const ordinary = await find(asked, { context: false, embedding: axisVector(0), expansionTerms: ["clerk"] });
  found = await find(asked, { embedding: axisVector(0), expansionTerms: ["clerk"] });
  check("a caller's own terms are answered, and no goal instead", names(ordinary).includes("Di Week") && same(names(found).sort(), names(ordinary).sort()), names(found).join(", "));
  for (const [what, text] of [["no goal", ""], ["a goal of no words to look for", "Meet more people"]]) {
    const without = async () => (text ? [parseSearchRequest(text)] : []);
    instant.length = 0;
    startQueryCount();
    found = await find(asked, { context: without, embedding: axisVector(0), onInstant: (ids) => void instant.push(ids) });
    stopQueryCount();
    const plain = await find(asked, { context: false, embedding: axisVector(0) });
    check(`with ${what}, whoever is meant is found as before`, plain.length > 0 && same(names(found), names(plain)), names(found).join(", "));
    check(`with ${what}, there is one first answer, in no more statements`, instant.length === 1 && capturedQueries().length <= 4, `${JSON.stringify(instant)} ${capturedQueries().length}`);
  }

  // Each topic is a thing of its own: a wardrobe and a garden, not a garden of wardrobes.
  const mover = "smoke-hybrid-topics-alone";
  await db.insert(userProjects).values({ userId: mover, title: "House move", topics: ["wardrobe", "garden"], detectedFrom: "manual" });
  await addPeople(db, mover, [
    { fullName: "Gil Wood", title: "Carpenter", closeness: 5 },
    { fullName: "Hal Desk", title: "Clerk", closeness: 95 },
  ]);
  found = await hybridSearchContacts(mover, { query: asked });
  check("a project's topics are read one by one", same(names(found), ["Gil Wood"]), names(found).join(", "));
  found = await find("who did I have coffee with");
  check("a coffee that was had is looked for in the notes", names(found)[0] === "Di Week", names(found).join(", "));
}

/** A slip of the finger finds who was meant, but nobody before those who have the word as typed. */
async function misspelled(db: Db) {
  const account = "smoke-hybrid-misspelled";
  await addPeople(db, account, [
    { fullName: "Ann Count", title: "Accountant", location: "Philadelphia", closeness: 5 },
    { fullName: "Bo Count", title: "Accountant", location: "Oslo", closeness: 95 },
    { fullName: "Cy Gardner", title: "Clerk", closeness: 5 },
    { fullName: "Di Green", title: "Gardener", closeness: 95 },
    { fullName: "Ed Marle", title: "Clerk", notes: "Knows a good desinger.", closeness: 5 },
    { fullName: "Flo Reed", title: "Designer", closeness: 95 },
    { fullName: "Gus Moor", title: "Clerk", notes: "Goes hiking on Sundays.", closeness: 5 },
    { fullName: "Hal Till", title: "Manager", company: "Stripe", closeness: 95 },
    { fullName: "Ida Ring", title: "Boxing Coach", closeness: 95 },
  ]);
  const rows: [query: string, expected: string[]][] = [
    ["acountant in philidelphia", ["Ann Count", "Bo Count"]],
    ["accountant in philidelphia", ["Ann Count", "Bo Count"]],
    ["desinger", ["Ed Marle", "Flo Reed"]],
    // A surname is no slip.
    ["Gardner", ["Cy Gardner"]],
    // Nor is a word of its own.
    ["who is hiring", []],
    ["who is hiring at Stripe", ["Hal Till"]],
    ["who goes hiknig", ["Gus Moor"]],
    // Nor is the name of a company, however like a sport it looks.
    ["who works at Boeing", []],
    ["boxing", ["Ida Ring"]],
    ["boxnig", ["Ida Ring"]],
  ];
  for (const [query, expected] of rows) {
    const people = names(await hybridSearchContacts(account, { query, context: false }));
    check(`"${query}" finds ${expected.join(", ")}`, same(people, expected), people.join(", "));
  }
}

/** Whoever sees to something is found by what they do, and never before somebody who has the word. */
async function seenTo(db: Db) {
  const clerk = (fullName: string, rest: object) => ({ fullName, title: "Clerk", closeness: 95, ...rest });
  const trades = "smoke-hybrid-seen-to";
  await addPeople(db, trades, [
    { fullName: "Flo Rist", title: "Florist", closeness: 95 },
    { fullName: "Mick Tyre", title: "Mechanic", closeness: 95 },
    { fullName: "Ivy Lane", title: "Immigration lawyer", closeness: 95 },
    clerk("Al Desk", { notes: "His father is a plumber." }),
    clerk("Bea Desk", { howMet: "Through our dentist" }),
    clerk("Cy Desk", { company: "Singer" }),
    clerk("Di Desk", { industry: "Veterinary" }),
    clerk("Eve Desk", { company: "Netherlands Dairy" }),
    clerk("Fay Desk", { notes: "On a trip to the Netherlands." }),
    clerk("Gus Desk", { location: "Utrecht, Netherlands" }),
  ]);
  const [tag] = await db.insert(tags).values({ userId: trades, name: "winemaker" }).returning();
  const [tagged] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, trades), eq(contacts.fullName, "Al Desk")));
  await db.insert(contactTags).values({ contactId: tagged.id, tagId: tag.id });
  const rows: [query: string, expected: string[]][] = [
    // Nobody works there, and what else the name may mean was not asked for.
    ["who works at Flower", []],
    ["ex-Tire", []],
    ["who used to work at Visa", []],
    // A relative's work, how they met and an employer's name say nothing of what somebody does.
    ["my sink is leaking", []],
    ["who can help with a toothache", []],
    ["who loves music", []],
    // Their field and tags do.
    ["my dog is ill", ["Di Desk"]],
    ["who likes wine", ["Al Desk"]],
    // The people of a place are those who live there.
    ["anyone Dutch", ["Gus Desk"]],
  ];
  for (const [query, expected] of rows) {
    const people = names(await hybridSearchContacts(trades, { query, context: false }));
    check(`"${query}" finds ${expected.join(", ") || "nobody"}`, same(people, expected), people.join(", "));
  }

  // However many see to what somebody sells, what is sold says more than that they sell.
  const sold = "smoke-hybrid-seen-to-sold";
  await addPeople(db, sold, [
    { fullName: "Ann Sure", title: "Insurance Agent", closeness: 5 },
    { fullName: "Bo Quill", title: "Sales Manager", closeness: 95 },
    ...["Cy", "Di", "Ed"].map((first) => ({ fullName: `${first} Risk`, title: "Actuary", closeness: 50 })),
    ...Array.from({ length: 20 }, (_, i) => clerk(`Ida ${i}`, {})),
  ]);
  const sellers = names(await hybridSearchContacts(sold, { query: "who sells insurance" }));
  check("the insurance agent comes before the sales manager, whoever else sees to insurance", sellers[0] === "Ann Sure", sellers.join(", "));

  // Neither closeness nor a goal carries them past somebody with more of the words themselves.
  const several = "smoke-hybrid-seen-to-several";
  await addPeople(db, several, [
    { fullName: "Ann Rex", title: "Clerk", location: "Boston", notes: "Has a dog. Plays tennis and chess.", closeness: 5 },
    { fullName: "Vic Pet", title: "Veterinarian", location: "Boston", notes: "Plays tennis and chess.", closeness: 95 },
    { fullName: "Pia Pet", title: "Veterinarian", location: "Boston", notes: "Plays tennis and chess.", closeness: 40 },
  ]);
  await db.insert(userGoals).values({ userId: several, text: "Find a veterinarian" });
  for (const query of ["who in Boston plays tennis and knows dogs", "chess and tennis players in Boston with a dog", "someone with a dog"]) {
    const people = names(await hybridSearchContacts(several, { query }));
    check(`"${query}" finds the one with a dog, then the closer vet`, same(people, ["Ann Rex", "Vic Pet", "Pia Pet"]), people.join(", "));
  }
}

/** Whoever has a dog comes before the vet, and "who has a dog" asks for no vet at all, but "who has dog experience" does. */
async function needs(db: Db) {
  const account = "smoke-hybrid-needs";
  await addPeople(db, account, [
    { fullName: "Vic Vet", title: "Veterinarian", closeness: 90 },
    { fullName: "Ann Rex", title: "Clerk", notes: "Has a dog named Rex.", closeness: 5 },
    { fullName: "Bo Walk", title: "Dog walker", closeness: 5 },
    { fullName: "Cy Fund", title: "Angel investor", closeness: 5 },
    { fullName: "Di Money", title: "Clerk", notes: "Raised her voice about money.", closeness: 95 },
    { fullName: "Sam Baker", title: "Clerk", closeness: 95 },
    { fullName: "Ed Roll", title: "Pastry chef", closeness: 5 },
    { fullName: "Flo Robe", title: "Clerk", notes: "Built a wardrobe.", closeness: 5 },
    { fullName: "Gil Wood", title: "Carpenter", closeness: 95 },
    { fullName: "Hans Rhein", title: "Clerk", location: "Berlin", closeness: 95 },
    { fullName: "Ida Weiss", title: "Clerk", notes: "German, and lives in Leeds.", closeness: 5 },
    { fullName: "Kit Pay", title: "Raising money for a cafe", closeness: 5 },
    { fullName: "Pam Desk", title: "Clerk", notes: "Counts the money.", closeness: 95 },
  ]);
  const found = async (query: string) => names(await hybridSearchContacts(account, { query, context: false }));
  const rows: [query: string, expected: string[]][] = [
    ["someone for a dog", ["Bo Walk", "Ann Rex", "Vic Vet"]],
    ["who has a dog", ["Bo Walk", "Ann Rex"]],
    ["who's got two dogs", ["Bo Walk", "Ann Rex"]],
    ["who has dog experience", ["Bo Walk", "Ann Rex", "Vic Vet"]],
    ["dog walkers", ["Bo Walk", "Ann Rex"]],
    // In any form, like "a wardrobe" for wardrobes.
    ["wardrobes", ["Flo Robe", "Gil Wood"]],
    ["any Germans", ["Ida Weiss", "Hans Rhein"]],
    // Whoever has every word comes first, and whoever has one of them last.
    ["someone to help me raise money", ["Kit Pay", "Di Money", "Cy Fund", "Pam Desk"]],
    // And a name says nothing of what somebody sees to.
    ["a cake", ["Ed Roll"]],
  ];
  for (const [query, expected] of rows) {
    const people = await found(query);
    check(`"${query}" finds ${expected.join(", ")}`, same(people, expected), people.join(", "));
  }
}

async function ranking(db: Db) {
  let unhandled = 0;
  process.on("unhandledRejection", () => (unhandled += 1));

  await db.insert(contacts).values(
    [
      { fullName: "Lena Frost", industry: "Fintech", location: "Toronto" },
      { fullName: "Max Field", industry: "Fintech" },
      { fullName: "Tara Quill", location: "Toronto" },
      { fullName: "Wes Albright" },
      // Equal for "designer". Only the notes tie the first to the goal, which counts for less.
      { fullName: "Iris Vance", title: "Designer", notes: "Talked about climate over coffee." },
      { fullName: "Owen Marsh", title: "Designer", aiSummary: "Volunteers on climate policy." },
      { fullName: "Adam Stone" },
      { fullName: "Bea Lund", company: "Ada" },
      { fullName: "Sol Reyes", location: "Brooklyn" },
      { fullName: "Uma Price", location: "San Francisco" },
      { fullName: "Theo Banks" },
      { fullName: "Kathryn", closeness: 5 },
      { fullName: "Kathryne", closeness: 95 },
      { fullName: "Nils Berg", company: "Zq" },
      { fullName: "Vera Holm", title: "Welder", closeness: 10 },
      { fullName: "Carl Dunn", title: "Welder", closeness: 90 },
    ].map((person, i) => ({ id: idOf(i + 1), userId: RANKED, ...person }))
  );
  const [tag] = await db.insert(tags).values({ userId: RANKED, name: "beekeeping" }).returning();
  await db.insert(contactTags).values({ contactId: idOf(4), tagId: tag.id });
  await db.insert(contactExperiences).values({
    userId: RANKED, contactId: idOf(11), kind: "role", organization: "Quasar Labs",
    organizationNormalized: "quasar labs", endYear: 2019, source: "web",
  });
  await db.insert(userGoals).values({ userId: RANKED, text: "Break into climate tech" });
  type Options = Parameters<typeof hybridSearchContacts>[1];
  const search = (query: string, options: Omit<Options, "query"> = {}) => hybridSearchContacts(RANKED, { query, ...options });

  // Whoever matches more of the request comes first.
  let hits = await search("fintech toronto");
  check("someone matching both words is above two matching one each", hits.length === 3 && hits[0].fullName === "Lena Frost", names(hits).join(", "));
  check("fit is set, and falls with what is missing", hits[0].fit! <= 1 && hits.slice(1).every((h) => h.fit! > 0 && h.fit! < hits[0].fit!), JSON.stringify(hits.map((h) => h.fit)));

  // Labels.
  hits = await search("beekeeping");
  check("a match on a tag alone is found, as text", same(hits.map((h) => [h.fullName, h.matchedArms]), [["Wes Albright", ["fts"]]]), JSON.stringify(hits.map((h) => [h.fullName, h.matchedArms])));
  hits = await search("quasar");
  check("a match on a past employer alone is labelled as history", same(hits.map((h) => [h.fullName, h.matchedArms]), [["Theo Banks", ["experience"]]]), JSON.stringify(hits.map((h) => [h.fullName, h.matchedArms])));

  // Goals.
  const byGoal = ["Owen Marsh", "Iris Vance"];
  hits = await search("designer");
  check("of two equal designers, the one a goal is about is first", same(names(hits), byGoal), names(hits).join(", "));
  hits = await search("designer", { withProse: false });
  check("leaving out the notes does not change the order", same(names(hits), byGoal), names(hits).join(", "));
  hits = await search("designer", { context: false });
  check("without context, equals are in order of id", same(names(hits), [...byGoal].reverse()), names(hits).join(", "));

  // Goals that fail or never come cost the search nothing but themselves.
  const timers = () => process.getActiveResourcesInfo().filter((resource) => resource === "Timeout").length;
  const timersBefore = timers();
  let failLater = (_error: Error) => {};
  const broken: Array<[string, () => Promise<never>]> = [
    ["fails", () => Promise.reject(new Error("no goals today"))],
    ["throws at once", () => { throw new Error("no goals today"); }],
    ["never settles", () => new Promise(() => {})],
    ["fails after the search is done", () => new Promise((_, reject) => { failLater = reject; })],
  ];
  const logged: string[] = [];
  const { warn } = console;
  console.warn = (...parts: unknown[]) => void logged.push(parts.map(String).join(" "));
  for (const [how, context] of broken) {
    hits = await search("designer", { context });
    check(`a goals read that ${how} still gives results`, hits.length === 2, names(hits).join(", "));
  }
  console.warn = warn;
  check("one that fails is logged, without what was typed", logged.length === 1 && logged[0].includes("no goals today") && !logged[0].includes("designer"), JSON.stringify(logged));
  failLater(new Error("too late to matter"));
  check("no timer is left running", timers() === timersBefore, `${timersBefore} before, ${timers()} after`);
  hits = await search("designer", { embedding: Promise.reject(new Error("no key")) }).catch(() => []);
  check("an embedding that fails counts as none", hits.length === 2, names(hits).join(", "));

  // Relevance.
  hits = await search("ada");
  check("the one-word search finds the name and the company", same(names(hits), ["Adam Stone", "Bea Lund"]), names(hits).join(", "));
  check("relevance starts at 1 and never rises, though the name was moved up", hits[0]?.relevance === 1 && neverRises(hits), JSON.stringify(hits.map((h) => h.relevance)));
  hits = await search("Kathrin Zx");
  check("near names alone are ordered by how near, not by closeness", same(names(hits), ["Kathryn", "Kathryne"]), names(hits).join(", "));
  check("and still have a falling relevance", hits[0]?.relevance === 1 && hits[1]?.relevance > 0 && hits[1].relevance < 1, JSON.stringify(hits.map((h) => h.relevance)));
  hits = await search("Kathrin Zq");
  check("they come after anyone who really matches", same(names(hits), ["Nils Berg", "Kathryn", "Kathryne"]), names(hits).join(", "));

  // Nothing worth matching was typed, so nobody is made up.
  hits = await search("who can help me?", { context: async () => [] });
  check("a request with nothing to look for finds nobody", hits.length === 0, names(hits).join(", "));
  hits = await search("who can help me?");
  check("unless there are goals, which then say who", same(names(hits).sort(), [...byGoal].sort()), names(hits).join(", "));

  // What the filter guarantees counts as matched, for everyone who passes it.
  const canada = ["Canada", "Toronto", "Vancouver"];
  hits = await search("Who do I know in Canada?", { filters: { locations: canada } });
  const tara = hits.find((h) => h.fullName === "Tara Quill");
  check("someone in Toronto is found for Canada, as text", tara?.filterMatched === true && tara.fit === 1 && same(tara.matchedArms, ["fts"]), JSON.stringify(tara && [tara.filterMatched, tara.fit, tara.matchedArms]));
  hits = await search("Who do I know in Canada?");
  check("and without the filter too, after whoever says Canada", same(names(hits), ["Lena Frost", "Tara Quill"]) && hits[1].fit! < 1, JSON.stringify(hits.map((h) => [h.fullName, h.fit])));
  hits = await search("Who do I know in New York?", { filters: { locations: ["New York", "Brooklyn"] } });
  check("each word of a two-word place counts", hits[0]?.fullName === "Sol Reyes" && hits[0].fit === 1, JSON.stringify(hits.map((h) => [h.fullName, h.fit])));
  hits = await search("Who do I know in SF?", { filters: { locations: ["San Francisco"] } });
  check("a place typed another way still finds who lives there", hits.some((h) => h.fullName === "Uma Price" && h.filterMatched && same(h.matchedArms, ["fts"])), JSON.stringify(hits.map((h) => [h.fullName, h.filterMatched, h.matchedArms])));
  check("and in full, though the filter has it under its other name", hits[0]?.fit === 1, String(hits[0]?.fit));
  hits = await search("Who do I know in the Pampas?", { filters: { locations: ["San Francisco"] } });
  check("a place with no other name we know is looked for beside it", hits.some((h) => h.fullName === "Uma Price" && h.fit! < 1), JSON.stringify(hits.map((h) => [h.fullName, h.fit])));
  hits = await search("quasar", { filters: { companies: ["Quasar"] } });
  check("a past employer that is also the filter is still history", same(hits.map((h) => [h.fullName, h.filterMatched, h.matchedArms]), [["Theo Banks", true, ["experience"]]]), JSON.stringify(hits.map((h) => [h.fullName, h.filterMatched, h.matchedArms])));

  // The first answer, from words and names alone.
  const instant: string[][] = [];
  const onInstant = (ids: string[]) => void instant.push(ids);
  let atEmbedding = { calls: -1, statements: -1 };
  forgetContactCount();
  startQueryCount();
  hits = await search("welder", {
    onInstant,
    context: () => new Promise(() => {}),
    embedding: wait(300).then(() => {
      atEmbedding = { calls: instant.length, statements: capturedQueries().length };
      return axisVector(0);
    }),
  });
  stopQueryCount();
  check("the first answer comes before a pending embedding", atEmbedding.calls === 1, String(atEmbedding.calls));
  check("only the word and name queries ran before it", atEmbedding.statements === 2, String(atEmbedding.statements));
  check("it is given once, the closer of two equals first", same(instant, [[idOf(16), idOf(15)]]), JSON.stringify(instant));
  instant.length = 0;
  await search("zzzznobody", { onInstant });
  check("it is given once when nobody is found", same(instant, [[]]), JSON.stringify(instant));

  hits = await search("welder", { onInstant: () => { throw new Error("stream closed"); } }).catch(() => []);
  check("a callback that throws does not cost the results", hits.length === 2, names(hits).join(", "));

  // Deleted after the arms have found them, and before anything is read about them.
  const leaving = "smoke-hybrid-leaving-user";
  await addPeople(db, leaving, crowd(30, { title: "Welder" }));
  let deleted: Promise<unknown> = Promise.resolve();
  let gone = "";
  hits = await hybridSearchContacts(leaving, { query: "senior welder", limit: 5, onInstant: ([first]) => {
    gone = first;
    deleted = db.delete(contacts).where(and(eq(contacts.userId, leaving), eq(contacts.id, first))).then(() => {});
  } });
  await deleted;
  check("somebody deleted during a search leaves no gap on the page", hits.length === 5 && hits.every(({ id }) => id !== gone), names(hits).join(", "));

  // An over-narrow filter searches twice, and asks for everything else once.
  instant.length = 0;
  startQueryCount();
  hits = await search("designer", { filters: { companies: ["nonexistent-corp"] }, onInstant });
  stopQueryCount();
  const goalReads = capturedQueries().filter((text) => text.includes("user_goals")).length;
  check("the wider second search ranks by the same goals", same(names(hits), byGoal) && hits.every((h) => !h.filterMatched), names(hits).join(", "));
  check("reading them once", goalReads === 1, String(goalReads));
  check("and does not give a second first answer", same(instant, [[]]), JSON.stringify(instant));

  await wait(20);
  check("no rejection went unhandled", unhandled === 0, String(unhandled));
}

/** A new account: no goals, no tags, and people with nothing but a name. */
async function namesOnly(db: Db) {
  await db.insert(contacts).values(
    ["Zoran Petrov", "Zoë Ångström", "李娜", "李伟", "Ann Lee", "Andrea Cole", "Bo Chen"].map((fullName) => ({ userId: NAMES_ONLY, fullName }))
  );
  for (const typed of ["Zoë Ångström", "李伟"]) {
    const hits = await hybridSearchContacts(NAMES_ONLY, { query: typed });
    check(`"${typed}" is first when typed as stored`, hits[0]?.fullName === typed && hits[0].relevance === 1, names(hits).join(", "));
  }
  check("an account with no contacts yet finds nobody", (await hybridSearchContacts("smoke-hybrid-new-user", { query: "designer" })).length === 0);
  const hits = await hybridSearchContacts(NAMES_ONLY, { query: "an" });
  check('"an" finds the names it starts, common word or not', same(names(hits).sort(), ["Andrea Cole", "Ann Lee"]) && hits.every((h) => h.fit! > 0.9), JSON.stringify(hits.map((h) => [h.fullName, h.fit])));
}

/** "Engineers not at Stripe": whoever it says to leave out is not found, by a word or by what it means. */
async function leavesOut(db: Db) {
  const account = "smoke-hybrid-leaves-out-user";
  await addPeople(db, account, [
    { fullName: "Owen Blake", title: "Software Engineer", company: "Stripe", location: "San Francisco, CA" },
    { fullName: "Leo Fischer", title: "iOS Engineer", company: "Apple", location: "Cupertino, CA", notes: "Turned down a job at Stripe." },
    { fullName: "Kofi Mensah", title: "Data Engineer", company: "Google", location: "New York, NY" },
    { fullName: "Daniel Ortiz", title: "Angel Investor", location: "Miami, FL" },
    { fullName: "Rachel Green", title: "Recruiter", company: "Google", location: "Austin, TX" },
    { fullName: "Tom Hughes", title: "Recruiter", company: "Robert Half", location: "Chicago, IL", notes: "Introduced me to two investors." },
    { fullName: "Jules Laurent", title: "Data Engineer", company: "The New York Times", location: "London, UK" },
  ]);
  for (const [query, ...expected] of [
    ["engineers not at Stripe", "Jules Laurent", "Kofi Mensah", "Leo Fischer"],
    ["engineers not at Stripe or Google", "Jules Laurent", "Leo Fischer"],
    ["recruiters except Google", "Tom Hughes"],
    ["investors, not recruiters", "Daniel Ortiz"],
    ["data engineers outside New York", "Jules Laurent", "Leo Fischer", "Owen Blake"],
    ["people not at Google", "Daniel Ortiz", "Jules Laurent", "Leo Fischer", "Owen Blake", "Tom Hughes"],
  ]) {
    const hits = await hybridSearchContacts(account, { query });
    check(`"${query}"`, same(names(hits).sort(), expected), names(hits).join(", "));
    const page = await listContactsPage(account, { q: query });
    check("  and the list of contacts agrees", same(page.items.map((row) => row.fullName).sort(), expected), page.items.map((row) => row.fullName).join(", "));
  }

  // A state or a field is where somebody is or works, and not their school or their name.
  const states = "smoke-hybrid-leaves-out-states";
  const all = ["Ana Diaz", "Cal Reyes", "Gail Reed", "Georgia Banks", "Gwen Park", "Jack Ma", "Sue Wong"];
  await addPeople(db, states, [
    { fullName: "Ana Diaz", title: "Engineer", company: "Google", location: "Boston, MA" },
    { fullName: "Cal Reyes", title: "Engineer", company: "Etsy", location: "New York, NY", school: "University of California, Berkeley" },
    { fullName: "Gail Reed", title: "Nurse", company: "Mercy Hospital", location: "Atlanta, GA", school: "Georgia Tech" },
    { fullName: "Georgia Banks", title: "Chef", location: "Denver, CO" },
    { fullName: "Gwen Park", title: "Engineer", company: "Google", location: "Boston, MA" },
    { fullName: "Jack Ma", title: "Founder", company: "Alibaba", location: "Hangzhou, China" },
    { fullName: "Sue Wong", title: "Engineer", company: "Etsy", location: "Oakland, CA" },
  ]);
  for (const [query, ...leftOut] of [
    ["people not in CA", "Sue Wong"],
    ["people not in MA", "Ana Diaz", "Gwen Park"],
    ["people not in Boston, MA", "Ana Diaz", "Gwen Park"],
    ["people not in GA", "Gail Reed"],
    ["people not in tech"],
    ["everyone except Google", "Ana Diaz", "Gwen Park"],
    ["friends not at Google", "Ana Diaz", "Gwen Park"],
    ["all my contacts except Ana Diaz", "Ana Diaz"],
    // Whoever is asked about by name is not left out of the answer.
    ["Ana Diaz isn't at Google", ...all.filter((name) => name !== "Ana Diaz")],
  ]) {
    const expected = all.filter((name) => !leftOut.includes(name));
    const found = names(await hybridSearchContacts(states, { query, limit: 30, context: false }));
    check(`"${query}"`, same([...found].sort(), expected), found.join(", "));
    const page = await listContactsPage(states, { q: query });
    check("  and the list of contacts agrees", same(page.items.map((row) => row.fullName).sort(), expected), page.items.map((row) => row.fullName).join(", "));
  }

  // The ranked people are at most 80, and everyone else may be many more.
  const many = "smoke-hybrid-leaves-out-many";
  await addPeople(db, many, Array.from({ length: 100 }, (_, i) => ({ fullName: `Quorn${i} Vale`, company: i < 10 ? "Google" : "Acme" })));
  const { total } = await listContactsPage(many, { q: "everyone except Google" });
  check("everyone else is counted in full", total === 90, String(total));
  const listed = Array.from({ length: 60 }, (_, i) => `Quorn${i} Vale`).join(", ");
  const others = await listContactsPage(many, { q: `everyone except ${listed}` });
  check("  however many are left out", others.total === 40, String(others.total));
}

/**
 * Before the name statement compares a name with the typed text it looks whether they can be
 * alike at all. It has to find whoever `%` alone does, in any spelling and script, with the
 * accents left out on both sides.
 */
async function namesThatLookAlike(db: Db) {
  const account = "smoke-hybrid-alike-user";
  const random = seeded(11);
  const one = <T,>(of: readonly T[]) => of[Math.floor(random() * of.length)];
  const syllables = [
    "an", "be", "ca", "do", "el", "fi", "ma", "ri", "so", "tu", "ann", "lee", "mar", "son", "x", "O", "JR", "3", "24", "é", "ñu", "ß", "øl", "ça", "İ", "ş",
    "Анна", "Νίκ", "李", "محمد", "さくら",
  ];
  const between = [" ", " ", " ", " ", "-", "'", ".", " & ", "/", "_", "  ", ", "];
  const several = (most: number, part: () => string) => Array.from({ length: 1 + Math.floor(random() * most) }, part);
  // Mostly plain letters, or hardly any name would have the check made at all.
  const word = () => several(3, () => syllables[Math.floor(random() ** 2 * syllables.length)]).join("");
  const name = () => several(4, word).reduce((all, next) => all + one(between) + next);
  const people = Array.from({ length: 1500 }, () => ({ fullName: random() < 0.3 ? name().toUpperCase() : name(), company: random() < 0.5 ? name() : null }));
  for (let i = 0; i < people.length; i += 500) await addPeople(db, account, people.slice(i, i + 500));

  const misspelled = (text: string) => {
    const at = Math.floor(random() * text.length);
    return text.slice(0, at) + one(["", "a", "e", text[at] + text[at]]) + text.slice(at + 1);
  };
  const typed = people.slice(0, 60).flatMap(({ fullName }) => [fullName, misspelled(fullName), fullName.slice(0, 5), `do you know ${fullName} by any chance`]);
  const found = async (query: SQL) => rowsOf<{ id: string }>(await db.execute(query)).map(({ id }) => id).sort();
  const [mine, wrong] = [sql`contacts where contacts.user_id = ${account}`, [] as string[]];
  let alike = 0;
  for (const text of typed.map((one) => one.trim().toLowerCase()).filter((one) => one.length >= 3)) {
    const plain = foldAccents(text);
    const like = (column: SQL) => sql`(starts_with(${foldedSql(column)}, ${plain}) or ${foldedSql(column)} % ${plain})`;
    const all = await found(sql`select contacts.id from ${mine} and (${like(sql`contacts.full_name`)} or ${like(sql`coalesce(contacts.company, '')`)})`);
    alike += all.length;
    if (!same(await found(namesLike(text, mine, people.length)!), all)) wrong.push(text);
  }
  check(`the name statement finds all ${alike} that are alike, among 1,500 made-up names`, isTrigramAvailable() && alike > 2000 && !wrong.length, `${wrong.length} texts differ: ${wrong.slice(0, 5).join(" | ")}`);
}

/** One word is a name first, however many people match it better somewhere else. */
async function namesInACrowd(db: Db) {
  const legal = { industry: "Legal" };
  const crowds: Array<[string, string, string, Omit<Person, "fullName">]> = [
    ["law", "Lawrence Pike", "at a school", { school: "Harvard Law School" }],
    // These fill the name query too, which looks at companies as well.
    ["law", "Lawrence Pike", "at a company", { company: "Law Group" }],
    ["san", "Sandra Pike", "in a place, and closer", { location: "San Francisco", closeness: 90 }],
    // Surnames the name query does not find: one too short, one too unlike.
    ["li", "Wei Li", "at a company, and closer", { company: "Li Fung", closeness: 90 }],
    ["dean", "Ann Deanfield", "as a title", { title: "Dean" }],
  ];
  for (const [i, [query, person, where, others]] of crowds.entries()) {
    const account = `smoke-hybrid-crowd-user-${i}`;
    const ids = await addPeople(db, account, [...crowd(45, { ...others, ...legal }), { fullName: person, ...legal }]);
    for (const filters of [null, { industries: ["legal"] }]) {
      for (const limit of [12, 25]) {
        const label = `"${query}" finds ${person} before 45 people who have it ${where}, ${limit} a page${filters ? ", filtered" : ""}`;
        let instant: string[] = [];
        startQueryCount();
        const hits = await hybridSearchContacts(account, { query, limit, filters, onInstant: (found) => { instant = found; } });
        stopQueryCount();
        check(label, hits[0]?.fullName === person && hits.length === limit && neverRises(hits), names(hits).slice(0, 3).join(", "));
        check("  in the first answer too", instant[0] === ids[45] && instant.length === limit, String(instant.indexOf(ids[45])));
        check("  reading no more people than without a name", same(profilesRead(), [Math.min(46, Math.max(limit * 2, 40))]), JSON.stringify(profilesRead()));
      }
    }
  }
}

/** A lone letter is the start of another part of the name, not a letter to ignore. */
async function namesWithAnInitial(db: Db) {
  const account = "smoke-hybrid-initial-user";
  const ids = await addPeople(db, account, [
    ...["Abbott", "Carver", "Lowry", "Marsh"].map((last) => ({ fullName: `Priya ${last}`, closeness: 90 })),
    { fullName: "Priya Raman", closeness: 5 },
    { fullName: "Bob Marsh", notes: "Series lead." },
    { fullName: "Cy Dahl", title: "Series investor" },
  ]);
  const search = (query: string) => hybridSearchContacts(account, { query });
  for (const query of ["priya r", "R. Priya", "Priya R"]) {
    const hits = await search(query);
    check(`"${query}" puts Priya Raman before four closer Priyas, and keeps them`, hits[0]?.fullName === "Priya Raman" && hits.length >= 5 && neverRises(hits), names(hits).join(", "));
  }
  let hits = await search("priya z");
  check("a letter that fits nobody changes nothing", hits.length >= 5 && hits.slice(0, 4).every((h) => h.fit === 1 && h.closeness === 90), JSON.stringify(hits.map((h) => [h.fullName, h.fit])));
  await addPeople(db, account, [
    { fullName: "Mark Best", closeness: 5 },
    { fullName: "Mark Smith", closeness: 90 },
  ]);
  hits = await search("Mark Best");
  check("a surname that is also a word of asking still counts", hits[0]?.fullName === "Mark Best", names(hits).join(", "));
  hits = await search("best Mark to ask");
  check("but not in a question", hits[0]?.fullName === "Mark Smith", names(hits).join(", "));
  hits = await search("series b");
  check("\"series b\" is not a request for a Bob", hits[0]?.fullName === "Cy Dahl", names(hits).join(", "));
  const instant: string[][] = [];
  await hybridSearchContacts(account, { query: "priya r", onInstant: (found) => void instant.push(found) });
  check("the first answer reads the letter too", instant[0]?.[0] === ids[4], String(instant[0]?.indexOf(ids[4])));
}

type Meant = [query: string, first: string, filters?: { companies?: string[]; locations?: string[] }];

/** Checks who comes first, among people who all have part of what is asked for and are closer. */
async function comesFirst(db: Db, account: string, people: Person[], rows: Meant[]) {
  await addPeople(db, account, people.map((person) => ({ closeness: 90, ...person })));
  for (const [query, first, filters] of rows) {
    const hits = await hybridSearchContacts(account, { query, filters });
    check(`"${query}"${filters ? ` within ${JSON.stringify(filters)}` : ""} finds ${first} first`,
      hits[0]?.fullName === first && hits[0].fit! > 0.5, hits.slice(0, 4).map((h) => `${h.fullName} ${h.fit?.toFixed(2)}`).join(", "));
  }
}

/** Words said of any job or company are also some of their names, and sometimes all that was asked. */
async function generalWords(db: Db) {
  await comesFirst(db, "smoke-hybrid-general-user", [
    { fullName: "Dana Wu", company: "Via", location: "Queens, New York", closeness: 5 },
    { fullName: "Omar Bell", title: "Clerk", location: "New York" },
    { fullName: "Eli Ito", company: "Even", closeness: 5 },
    { fullName: "Gia Tan", notes: "Looking for a new job since May.", closeness: 5 },
    { fullName: "Hal Orr", notes: "Between jobs right now.", closeness: 5 },
    { fullName: "Ivy Roe", company: "Associated Bank", closeness: 5 },
    { fullName: "Jon Poe", company: "Harbor Bank" },
    { fullName: "Kit Rae", title: "Experience Designer", closeness: 5 },
    { fullName: "Lou Sax", title: "Graphic Designer" },
    { fullName: "Yan Fry", title: "Experience Designer", company: "Quill", closeness: 0 },
    { fullName: "Zoe Gil", title: "Graphic Designer", company: "Quill", closeness: 100 },
    { fullName: "Mia Tay", title: "Employee Relations", closeness: 5 },
    { fullName: "Ned Urb", title: "Investor Relations" },
    { fullName: "Oda Vos", title: "Team Lead", company: "Quill", closeness: 5 },
    { fullName: "Pat Wex", title: "Lead Generation", company: "Quill" },
    { fullName: "Quy Xan", title: "Expert Witness", closeness: 5 },
    { fullName: "Ray Yu", title: "Witness Services" },
    { fullName: "Sol Zed", company: "Thing Testing", closeness: 5 },
    { fullName: "Tia Abt", title: "Testing Manager" },
    { fullName: "Una Bly", company: "Many Pets", closeness: 5 },
    { fullName: "Vic Cho", company: "Royal Pets" },
    { fullName: "Wyn Dow", company: "Reach Capital", closeness: 5 },
    { fullName: "Xia Eck", company: "Harbor Capital" },
  ], [
    ["who works at Via", "Dana Wu"],
    ["who works at Via", "Dana Wu", { companies: ["Via"] }],
    ["who works at Via in New York", "Dana Wu"],
    ["people from Via in New York", "Dana Wu"],
    ["anyone at Even?", "Eli Ito"],
    ["Even", "Eli Ito"],
    ["who's looking for a job", "Gia Tan"],
    ["who is between jobs?", "Hal Orr"],
    ["Associated Bank", "Ivy Roe"],
    ["who works at Associated Bank", "Ivy Roe"],
    ["experience designer", "Kit Rae"],
    ["an experience designer at Quill", "Yan Fry"],
    ["I'm looking for an experience designer", "Kit Rae"],
    ["employee relations", "Mia Tay"],
    ["who works in employee relations?", "Mia Tay"],
    ["team lead", "Oda Vos"],
    ["do you know a team lead at Quill?", "Oda Vos"],
    ["expert witness", "Quy Xan"],
    ["can someone recommend an expert witness", "Quy Xan"],
    ["people at Thing Testing", "Sol Zed"],
    ["who works at Many Pets", "Una Bly"],
    ["Reach Capital", "Wyn Dow"],
  ]);
}

/** Surnames and first names that are words of asking, or say nothing, anywhere else. */
async function namesOfOrdinaryWords(db: Db) {
  const account = "smoke-hybrid-ordinary-names-user";
  const owners = [
    "Pooja More", "Thomas More", "Even Hansen", "Dan Speaks", "Great Okafor", "Job Tate", "Joan Grad", "Mark Best",
    "Courtney Love", "Steve Jobs", "Jason Good", "Ann Need", "Meet Patel", "Rosa People", "Lee Wanted", "Ada Still More",
    "Cruz Nearby", "Ivo Former", "Nia Company", "Said Between", "Rex Before", "Olu Currently",
    // No request has these as a name, but all of somebody's name typed out is one.
    "Thao Do", "Kim An", "Jack So", "Hoa My",
  ];
  const others = ["Abbott", "Baird", "Castle", "Doyle", "Easton", "Fulton", "Garner", "Hobart", "Ingram"];
  await addPeople(db, account, owners.flatMap((owner) => [
    ...others.map((surname) => ({ fullName: `${owner.split(" ")[0]} ${surname}`, closeness: 90 })),
    { fullName: owner, closeness: 1 },
  ]));
  for (const owner of owners) {
    for (const query of [owner, owner.toLowerCase()]) {
      const hits = await hybridSearchContacts(account, { query, limit: 5 });
      check(`"${query}" finds that person first, before nine closer of that first name`,
        hits[0]?.fullName === owner && (hits.length < 2 || hits[1].relevance < 1), hits.map((h) => `${h.fullName} ${h.fit?.toFixed(2)}`).join(", "));
    }
  }
}

/** A school, a bank or an airline named after a place is not whoever lives there. */
async function namesWithAPlace(db: Db) {
  const towns = "smoke-hybrid-towns-user";
  await comesFirst(db, "smoke-hybrid-place-names-user", [
    { fullName: "Ann Chi", school: "University of Chicago", location: "Boston", closeness: 5 },
    { fullName: "Bo Stan", school: "Stanford University", location: "Chicago" },
    { fullName: "Cam Nor", school: "Northwestern University", location: "Chicago" },
    { fullName: "Di Tex", school: "University of Texas", location: "Oslo", closeness: 5 },
    { fullName: "Ed Rice", school: "Rice University", location: "Houston, Texas" },
    { fullName: "Flo Mich", school: "University of Michigan", location: "Oslo", closeness: 5 },
    { fullName: "Gus Det", title: "Clerk", location: "Detroit, Michigan" },
    { fullName: "Hana Wash", school: "Washington State University", location: "Oslo", closeness: 5 },
    { fullName: "Ira Sea", title: "Clerk", location: "Seattle, Washington State" },
    { fullName: "Jo Boa", company: "Bank of America", location: "Oslo", closeness: 5 },
    { fullName: "Kai Riv", company: "River Bank", location: "Houston, United States of America" },
    { fullName: "Lea Air", company: "Air France", location: "Oslo", closeness: 5 },
    { fullName: "Max Liq", company: "Air Liquide", location: "Paris, France" },
  ], [
    ["who went to the University of Chicago?", "Ann Chi"],
    ["University of Chicago alumni", "Ann Chi"],
    ["people from the University of Texas", "Di Tex"],
    ["who went to Michigan?", "Flo Mich"],
    ["who graduated from Michigan", "Flo Mich"],
    ["Michigan grads", "Flo Mich"],
    ["who went to Washington State", "Hana Wash"],
    ["people from Bank of America", "Jo Boa"],
    ["Bank of America alumni", "Jo Boa"],
    ["someone from Air France", "Lea Air"],
    // And from a bare place is whoever is there.
    ["people from Michigan", "Gus Det"],
  ]);
  await comesFirst(db, towns, [
    { fullName: "Ann Aus", title: "Clerk", location: "Austin, Texas", closeness: 5 },
    { fullName: "Bo Ute", school: "University of Texas at Austin", location: "Oslo" },
    { fullName: "Cy Ask", title: "Clerk", location: "Oslo", notes: "Asked me about Austin, Texas." },
    { fullName: "Di San", title: "Clerk", location: "San Diego, California", closeness: 5 },
    { fullName: "Ed Ucs", school: "University of California, San Diego", location: "Oslo" },
    { fullName: "Flo Ore", title: "Clerk", location: "Portland, Oregon", closeness: 5 },
    { fullName: "Gus Lov", title: "Clerk", location: "Oslo", notes: "Loves Portland, Oregon." },
    { fullName: "Hal Lon", title: "Clerk", location: "London, England", closeness: 5 },
    { fullName: "Ira Fly", title: "Clerk", location: "Oslo", notes: "Flies to London often, England for short." },
    { fullName: "Jo Buf", title: "Clerk", location: "Buffalo, New York", closeness: 5 },
    { fullName: "Kai Off", title: "Clerk", location: "Oslo", notes: "Opened a New York office." },
    { fullName: "Lea Mil", title: "Clerk", location: "Milan, Italy", closeness: 5 },
    { fullName: "Max Jus", title: "Clerk", location: "Oslo", notes: "Just back from Italy." },
    { fullName: "Ned Ban", company: "Bank of New York", location: "Oslo", closeness: 5 },
    { fullName: "Oda Nor", company: "Northern Trust", location: "Oslo", closeness: 5 },
  ], [
    ["people from Austin, Texas", "Ann Aus"], ["people from San Diego, California", "Di San"],
    ["people from Portland, Oregon", "Flo Ore"], ["someone from London, England", "Hal Lon"],
    ["people from the University of Texas at Austin", "Bo Ute"],
    ["people from the University of California, San Diego", "Ed Ucs"],
    ["people from Bank of New York", "Ned Ban"], ["someone from Northern Trust", "Oda Nor"],
  ]);
  // What else is said of a place may make a name of it, and may not.
  for (const [query, lives, mentions] of [
    ["people from Austin, Texas originally", "Ann Aus", "Cy Ask"], ["people from the Portland, Oregon suburbs", "Flo Ore", "Gus Lov"],
    ["someone from the north of Italy", "Lea Mil", "Max Jus"],
  ]) {
    const hits = names(await hybridSearchContacts(towns, { query }));
    check(`"${query}" finds ${lives} before a closer mention`, hits.includes(lives) && hits.indexOf(lives) < hits.indexOf(mentions), hits.slice(0, 5).join(", "));
  }
  // Few who live in part of a place say so. Whoever is anywhere in it still comes first.
  for (const [query, first] of [
    ["people from upstate New York", "Jo Buf"], ["someone from northern Italy", "Lea Mil"], ["people from central London", "Hal Lon"],
  ]) {
    const hits = names(await hybridSearchContacts(towns, { query }));
    check(`"${query}" finds ${first} first`, hits[0] === first, hits.slice(0, 4).join(", "));
  }
  const account = "smoke-hybrid-place-teams-user";
  await comesFirst(db, account, [
    { fullName: "Bea Lin", title: "Engineer, Berlin team", location: "Leeds", closeness: 5 },
    { fullName: "Cy Ber", title: "Clerk", location: "Berlin" },
    { fullName: "Mia Met", company: "The Met", location: "Boston", closeness: 5 },
    { fullName: "Nye Ork", company: "Quill", location: "New York" },
  ], [["people from the Berlin team", "Bea Lin"], ["people from Berlin", "Cy Ber"], ["who works at the Met", "Mia Met"]]);
  const found = names(await hybridSearchContacts(account, { query: "anyone at the Met in New York" }));
  check("someone at the Met is found wherever they live", found.includes("Mia Met"), found.join(", "));
  // Both are places to live in, and neither is part of a firm's name.
  const two = "smoke-hybrid-two-towns-user";
  await addPeople(db, two, [
    { fullName: "Ann Chi", title: "Clerk", location: "Chicago", closeness: 5 },
    { fullName: "Bo Tri", title: "Clerk", company: "Chicago Tribune", location: "Oslo", closeness: 90 },
  ]);
  for (const query of ["people from Boston and Chicago", "someone near Boston and Chicago"]) {
    const hits = names(await hybridSearchContacts(two, { query }));
    check(`"${query}" finds who lives there first`, hits[0] === "Ann Chi", hits.join(", "));
  }
}

/** "VA" is Virginia and the veterans', so its people are found for either, and nobody comes later for it. */
async function statesWrittenShort(db: Db) {
  const account = "smoke-hybrid-states-user";
  await comesFirst(db, account, [
    { fullName: "Ann Rich", title: "Clerk", location: "Richmond, Virginia", closeness: 5 },
    { fullName: "Bo Vet", title: "Clerk", company: "VA", location: "Oslo", closeness: 5 },
    { fullName: "Cy Note", title: "Clerk", location: "Oslo", notes: "Father was in the VA hospital." },
    { fullName: "Di Aud", title: "IA Lead", location: "Leeds", closeness: 5 },
    { fullName: "Ed Iow", title: "Clerk", location: "Des Moines, Iowa" },
    { fullName: "Flo Buf", title: "Clerk", location: "Buffalo, New York", closeness: 5 },
    { fullName: "Gus Spo", title: "Clerk", company: "NY Sports Clubs", location: "Oslo" },
    { fullName: "Hal Mass", title: "Clerk", location: "Cambridge, Massachusetts", closeness: 5 },
    { fullName: "Ida Eng", title: "Clerk", location: "Cambridge, England" },
    { fullName: "Jo Stu", title: "Student", notes: "In PA school.", closeness: 5 },
    { fullName: "Kai Pit", title: "School principal", location: "Pittsburgh, Pennsylvania" },
  ], [
    ["who lives in VA", "Ann Rich"], ["anyone in NY?", "Flo Buf"], ["Cambridge, MA", "Hal Mass"],
    // What the letters say as they stand is still worth the most.
    ["people from VA", "Bo Vet"], ["who works in IA", "Di Aud"], ["who is in PA school", "Jo Stu"],
  ]);
  for (const [query, also] of [["people from VA", "Ann Rich"], ["who works in IA", "Ed Iow"]]) {
    const hits = names(await hybridSearchContacts(account, { query }));
    check(`"${query}" finds ${also} too`, hits.includes(also), hits.join(", "));
  }
  // The town, the name or the job says more than the state, whoever is closer.
  const towns = "smoke-hybrid-town-and-state-user";
  await addPeople(db, towns, [
    { fullName: "Ann Bos", location: "Boston", closeness: 5 },
    { fullName: "Bo Mar", location: "Baltimore, Maryland", closeness: 90 },
    { fullName: "Cy Buf", location: "Buffalo", closeness: 5 },
    { fullName: "Di Yor", location: "New York City", closeness: 90 },
    { fullName: "Sarah Chen", location: "Leeds", closeness: 5 },
    { fullName: "Sarah Lee", location: "Pittsburgh, Pennsylvania", closeness: 90 },
    { fullName: "Wei Chen", location: "Oslo", closeness: 90 },
    { fullName: "Ed Des", title: "Designer", location: "Oslo", closeness: 5 },
    { fullName: "Flo Kan", title: "Clerk", location: "Kansas City, Missouri", closeness: 90 },
    { fullName: "Gus Ric", title: "Welder", location: "Richmond, Virginia", closeness: 5 },
    { fullName: "Hal Osl", title: "Welder", location: "Oslo", closeness: 90 },
  ]);
  for (const [query, first] of [
    ["Boston MD", "Ann Bos"], ["Buffalo, NY", "Cy Buf"], ["Sarah Chen, PA", "Sarah Chen"],
    // And more than two states, but whoever has the job and lives in one of them is still the one.
    ["designers in KS or MO", "Ed Des"], ["welders in VA or WV", "Gus Ric"],
  ]) {
    const hits = names(await hybridSearchContacts(towns, { query }));
    check(`"${query}" finds ${first} first`, hits[0] === first, hits.join(", "));
  }
}

/** Where people are now is neither what they left nor where they went. */
async function leftOrWentTo(db: Db) {
  await comesFirst(db, "smoke-hybrid-left-user", [
    { fullName: "Ann Left", title: "Clerk", location: "Oslo", notes: "Left Texas in 2019.", closeness: 5 },
    { fullName: "Bo Tex", title: "Clerk", location: "Dallas, Texas" },
    { fullName: "Cy Went", title: "Clerk", location: "Leeds", notes: "Went to Lisbon in May.", closeness: 5 },
    { fullName: "Di Lis", title: "Clerk", location: "Lisbon" },
    { fullName: "Ed Site", title: "Name.com reseller", closeness: 5 },
  ], [
    ["who left Texas", "Ann Left"], ["who went to Lisbon", "Cy Went"],
    ["people in Texas", "Bo Tex"], ["people from Lisbon", "Di Lis"],
  ]);
  const exes = "smoke-hybrid-ex-user";
  const past = await addPeople(db, exes, [
    { fullName: "Ann Via", title: "Designer" },
    { fullName: "Bo Reed", title: "Clerk" },
    { fullName: "Cy Gold", title: "Banker", closeness: 5 },
    { fullName: "Di Sax", title: "Banker", company: "Sachs Bakery", closeness: 90 },
    { fullName: "Ed Com", title: "Writer", closeness: 5 },
    { fullName: "Flo Cen", title: "Writer", company: "Comedy Central", closeness: 90 },
    { fullName: "Gus Law", title: "Clerk", notes: "Former law professor.", closeness: 5 },
    { fullName: "Hal Pro", title: "Law Professor", closeness: 90 },
  ]);
  const jobs: [person: number, organization: string][] = [
    [0, "Via"], [1, "Via"], [1, "Reed Design"], [2, "Goldman Sachs"], [3, "Goldman Farms"], [4, "Comedy Central"],
  ];
  await db.insert(contactExperiences).values(jobs.map(([person, organization]): typeof contactExperiences.$inferInsert => ({
    userId: exes, contactId: past[person], kind: "role", organization,
    organizationNormalized: normalizeCompanyKey(organization), isCurrent: false, endYear: 2019, source: "extension",
  })));
  for (const [query, first] of [
    ["ex-Via designers", "Ann Via"], ["former Via designers", "Ann Via"], ["ex-Goldman Sachs bankers", "Cy Gold"],
    // The name of a craft is part of a firm's here, and then of a job.
    ["ex-Comedy Central", "Ed Com"], ["former Comedy Central writers", "Ed Com"], ["former law professor", "Gus Law"],
  ]) {
    const hits = await hybridSearchContacts(exes, { query });
    check(`"${query}" finds ${first} first`, hits[0]?.fullName === first, hits.map((h) => `${h.fullName} ${h.fit?.toFixed(2)}`).join(", "));
  }
  // And here it says of what kind the students are. An attorney is none.
  await addPeople(db, "smoke-hybrid-craft-user", [
    { fullName: "Ann Cand", title: "JD Candidate", school: "Harvard Law School", closeness: 50 },
    { fullName: "Bo Att", title: "Attorney", notes: "Mentors students.", closeness: 50 },
  ]);
  for (const query of ["law students", "law and medical students"]) {
    const students = names(await hybridSearchContacts("smoke-hybrid-craft-user", { query }));
    check(`"${query}" finds who studies law first`, students[0] === "Ann Cand", students.join(", "));
  }
  const found = names(await hybridSearchContacts("smoke-hybrid-left-user", { query: "Name.com" }));
  check("the name of a site is found in a job title", same(found, ["Ed Site"]), found.join(", "));
}

/** "New grads" are graduates, and nobody in New York. */
async function graduates(db: Db) {
  const account = "smoke-hybrid-grads-user";
  await comesFirst(db, account, [
    { fullName: "Ann Grad", title: "New grad software engineer", closeness: 5 },
    { fullName: "Bo Class", notes: "CS grad, class of 2026.", closeness: 5 },
    { fullName: "Cam York", location: "New York" },
    { fullName: "Di Jersey", location: "Newark, New Jersey" },
  ], [["any new grads?", "Ann Grad"], ["recent grads", "Ann Grad"], ["new graduates looking for jobs", "Ann Grad"]]);
  for (const query of ["any new grads?", "recent grads", "new graduates", "any new graduates?", "new college graduates"]) {
    const found = names(await hybridSearchContacts(account, { query })).sort();
    check(`"${query}" finds both graduates and nobody else`, same(found, ["Ann Grad", "Bo Class"]), found.join(", "));
  }
  const from = names(await hybridSearchContacts(account, { query: "who graduated from Tufts" }));
  check("\"graduated from\" one school finds nobody from another", !from.length, from.join(", "));
  // Whoever looks after a school's alumni is no graduate, nor is every alum a new one.
  await comesFirst(db, "smoke-hybrid-noted-user", [
    { fullName: "Eve Fin", title: "Clerk", notes: "New grad, starts in the fall.", closeness: 5 },
    { fullName: "Flo Cof", title: "Clerk", notes: "Cofounded a bakery.", closeness: 5 },
    { fullName: "Gus Phy", title: "Clerk", notes: "Grad student in physics.", closeness: 5 },
    { fullName: "Hal Rel", title: "Alumni and Student Affairs Manager" },
    { fullName: "Ida Old", title: "Clerk", notes: "Proud Tufts alum." },
  ], [["any new grads?", "Eve Fin"], ["grad students", "Gus Phy"], ["founders", "Flo Cof"]]);
}

/** Requests, with what someone's profile says for each word that matters. Many of the words are general ones. */
const SPREAD: [query: string, ...words: string[]][] = [
  ["recommended plumbers", "Recommended", "Plumber"],
  ["expert accountants", "Expert", "Accountant"],
  ["fintech experts", "Fintech", "Expert"],
  ["skilled carpenters", "Skilled", "Carpenter"],
  ["helpful recruiters", "Helpful", "Recruiter"],
  ["designers looking for a job", "Designer", "Job"],
  ["who used to work at Quill and is looking for a job", "Quill", "Job"],
  ["former Via designers", "Via", "Designer"],
  ["designers with Via experience", "Designer", "Via", "Experience"],
  ["anyone interested in robotics", "Interested", "Robotics"],
  ["people who love sailing", "Love", "Sailing"],
  ["the team lead at Quill", "Team", "Lead", "Quill"],
  ["good tax lawyers", "Good", "Tax", "Lawyer"],
  ["experienced welders in Keswick", "Experienced", "Welder", "Keswick"],
  ["sailing people based in Keswick", "Sailing", "Based", "Keswick"],
  ["still life painters", "Still", "Life", "Painter"],
  ["fellow Tufts grads", "Fellow", "Tufts", "Grad"],
  ["Goes Funeral Care", "Goes", "Funeral", "Care"],
  ["marine biologists", "Marine", "Biologist"],
  ["pottery teachers", "Pottery", "Teacher"],
  ["who is at Harper in sales", "Harper", "Sales"],
  ["wine importers", "Wine", "Importer"],
  ["ex-Quill bakers", "Quill", "Baker"],
  ["violin makers in Keswick", "Violin", "Maker", "Keswick"],
  ["hospital board members", "Hospital", "Board", "Member"],
];

/**
 * Whoever has every word comes before whoever has all but one of them in the same places, however
 * close, wherever the words stand. One account per request holds the ways of spreading its words
 * over a text, a tag and a past job, so that each request is searched for once. Of three words
 * every two stand in every pair of places, since a search returns no more than 80 people.
 */
async function everyWordFirst(db: Db) {
  const spreadsOf = (count: number) =>
    [..."xtj"].flatMap((a, i) => [..."xtj"].map((b, j) => a + b + (count > 2 ? "xtj"[(i + j) % 3] : "")));
  type Spread = { fullName: string; closeness: number; text: string[]; tagged: string[]; left: string[] };
  const accounts = SPREAD.map(([query, ...words], n) => ({
    query,
    words,
    userId: `smoke-hybrid-spread-${n}`,
    people: spreadsOf(words.length).flatMap((spread) =>
      [-1, ...words.keys()].map((missing): Spread => {
        const at = (place: string) => words.filter((_, i) => i !== missing && spread[i] === place);
        return { fullName: `${spread} ${missing}`, closeness: missing < 0 ? 5 : 90, text: at("x"), tagged: at("t"), left: at("j") };
      })
    ),
  }));
  const people = accounts.flatMap(({ userId, people }) => people.map((person) => ({ userId, ...person })));
  const added = await db.insert(contacts).values(people.map(({ userId, fullName, closeness, text }) => (
    { userId, fullName, closeness, title: text.join(" ") || "Clerk" }))).returning();
  const named = await db.insert(tags).values(accounts.flatMap(({ userId, words }) =>
    words.map((word) => ({ userId, name: word.toLowerCase() })))).returning();
  const tagOf = new Map(named.map(({ userId, name, id }) => [`${userId} ${name}`, id]));
  await db.insert(contactTags).values(people.flatMap(({ userId, tagged }, i) =>
    tagged.map((word) => ({ contactId: added[i].id, tagId: tagOf.get(`${userId} ${word.toLowerCase()}`)! }))));
  type Past = typeof contactExperiences.$inferInsert;
  await db.insert(contactExperiences).values(people.flatMap(({ userId, left }, i) =>
    left.map((word): Past => ({
      userId, contactId: added[i].id, organization: `${word} Works`, organizationNormalized: normalizeCompanyKey(`${word} Works`),
      kind: "role", isCurrent: false, endYear: 2019, source: "extension",
    }))));

  for (const { query, words, userId, people } of accounts) {
    const place = new Map((await hybridSearchContacts(userId, { query, limit: 80 })).map((hit, i) => [hit.fullName, i]));
    const wrong = people.flatMap(({ fullName }) => {
      const [spread, missing] = fullName.split(" ");
      const [all, one] = [place.get(`${spread} -1`), place.get(fullName)];
      if (missing === "-1") return all === undefined ? [`${spread} is not found`] : [];
      return one !== undefined && all !== undefined && one < all ? [`${spread} without ${words[Number(missing)]} is ahead`] : [];
    });
    check(`"${query}": every word comes before all but one, wherever they stand`, !wrong.length, `${wrong.length}: ${wrong.slice(0, 4).join("; ")}`);
    // A general word finds nobody by itself, and every other one does.
    const inFull = parseSearchRequest(query).words.filter((word) => !word.light);
    const lost = people.filter(({ fullName, text, tagged, left }) =>
      !place.has(fullName) && [...text, ...tagged, ...left].some((said) => inFull.some(({ stem }) => said.toLowerCase().startsWith(stem))));
    check(`"${query}": whoever has a word that finds people is found`, !lost.length, lost.slice(0, 4).map(({ fullName }) => fullName).join("; "));
  }
}

/**
 * A need of several words is one more way to be found, and takes nothing from the words. Whoever has
 * them all, in any order and place, comes first, then whoever sees to it, however close and whatever
 * else they have of it, and then whoever has only one of the words, who is still found for that.
 */
async function needsTakeNothing(db: Db) {
  const telling = (query: string) => parseSearchRequest(query).words.filter((word) => !word.light).flatMap(({ text }) => text.split(" "));
  const needs = NEEDS.flatMap(([asked, who]) => asked.map((query) => ({ query, words: telling(query), who: onlySees(query, who) }))).filter(({ words, who }) => words.length > 1 && who);
  type Person = { fullName: string; tier: number; closeness: number; title: string; notes?: string; industry?: string; howMet?: string };
  const accounts = needs.map(({ query, who, words: [one, ...others] }, n) => {
    const rest = others.join(" and ");
    const people: Person[] = [
      { fullName: "Ann Quill", tier: 0, closeness: 5, title: `${rest}, ${one}` },
      { fullName: "Bea Quill", tier: 0, closeness: 5, title: "Clerk", notes: `Something of ${rest}. Then of ${one}.` },
      { fullName: "Cat Quill", tier: 0, closeness: 5, title: one, notes: `Knows ${rest}.` },
      { fullName: "Dot Quill", tier: 0, closeness: 5, title: "Clerk", industry: rest, howMet: `Through ${one}` },
      { fullName: "Ed Orr", tier: 1, closeness: 95, title: who },
      { fullName: "Flo Orr", tier: 1, closeness: 95, title: `${who}, ${one}` },
      { fullName: "Gus Eck", tier: 2, closeness: 95, title: one },
      ...others.map((word, i) => ({ fullName: `Hal Eck${"abcd"[i]}`, tier: 2, closeness: 95, title: "Clerk", notes: `Mentions ${word}.` })),
    ];
    // So that one of the words is much rarer than the other.
    const crowd = Array.from({ length: 12 }, (_, i): Person => ({ fullName: `Ida ${i}`, tier: 3, closeness: 50, title: "Clerk", notes: others[0] }));
    return { query, userId: `smoke-hybrid-need-${n}`, people: [...people, ...crowd] };
  });
  await db.insert(contacts).values(accounts.flatMap(({ userId, people }) => people.map(({ tier: _, ...person }) => ({ userId, ...person }))));
  const wrong: string[] = [];
  for (const { query, userId, people } of accounts) {
    const hits = await hybridSearchContacts(userId, { query, limit: 80 });
    const at = new Map(hits.map((hit, i) => [hit.fullName, i]));
    const lost = people.filter(({ fullName }) => !at.has(fullName));
    const faint = hits.filter(({ fit }) => fit! < 0.1);
    if (lost.length) wrong.push(`"${query}" does not find ${lost[0].fullName}`);
    else if (faint.length) wrong.push(`"${query}" finds ${faint[0].fullName} for next to nothing`);
    const tiers = hits.map((hit) => Math.min(2, people.find(({ fullName }) => fullName === hit.fullName)!.tier));
    const early = tiers.findIndex((tier, i) => i > 0 && tier < tiers[i - 1]);
    if (early > 0) wrong.push(`"${query}" has ${hits[early - 1].fullName} before ${hits[early].fullName}`);
  }
  check(`of ${needs.length} needs of several words, none takes the words away`, needs.length > 40 && !wrong.length, `${needs.length}, ${wrong.length} wrong: ${wrong.slice(0, 6).join("; ")}`);
}

/** Whoever is called by one of the words has more than the need: a "web developer" for "web design", and "Germany" for "Germans". */
function onlySees(query: string, who: readonly string[]): string {
  const words = parseSearchRequest(query).words.filter((word) => !word.light).flatMap(({ text }) => text.split(" "));
  return who.find((one) => !words.some((word) => one.includes(word.slice(0, 4)))) ?? "";
}

/** What may be asked for beside a need, and whoever has it. */
const BESIDE: [asked: string, has: { company?: string; location?: string; industry?: string }][] = [
  ["at Stripe", { company: "Stripe" }], ["in Oslo", { location: "Oslo, Norway" }], ["for a museum", { industry: "Museums" }],
];

/**
 * A need is one word of a request, and never the one that says most: whoever has the company, the
 * place or the field beside it comes before whoever only sees to the need, however many have it and
 * however close the other is. Whoever has both comes first. Every need is asked for with one of the
 * three and one size of crowd in turn, or with all of them.
 */
async function needsAreOneWord(db: Db, everyWay = process.env.EVERY_WAY === "1") {
  const needs = [
    ...NEEDS.flatMap(([asked, who]) => asked.map((query) => ({ query, sees: { title: onlySees(query, who) } as { title: string; location?: string } }))),
    ...PEOPLE_OF.flatMap(([asked, place]) => asked.map((query) => ({ query, sees: { title: "Clerk", location: onlySees(query, [place]) } }))),
  ].filter(({ sees }) => sees.title && sees.location !== "");
  const ways = BESIDE.flatMap(([asked, has]) => [1, 4, 12].map((size) => ({ asked, has, size })));
  const accounts = needs.flatMap(({ query, sees }, n) =>
    ways.filter((_, i) => everyWay || i === n % ways.length).filter(({ has }) => !(has.location && sees.location)).map(({ asked, has, size }, i) => ({
      query: `${query} ${asked}`, userId: `smoke-hybrid-one-${n}-${i}`, size,
      people: [
        { fullName: "Ann Both", closeness: 5, ...sees, ...has },
        ...Array.from({ length: size }, (_, at) => ({ fullName: `Bea Beside${at}`, closeness: 50, title: "Clerk", ...has })),
        { fullName: "Cy Need", closeness: 95, ...sees },
        ...Array.from({ length: 10 }, (_, at) => ({ fullName: `Ida ${at}`, closeness: 60, title: "Clerk", notes: "Get her the photos." })),
      ],
    })));
  for (let at = 0; at < accounts.length; at += 200) {
    await db.insert(contacts).values(accounts.slice(at, at + 200).flatMap(({ userId, people }) => people.map((person) => ({ userId, ...person }))));
  }
  const wrong: string[] = [];
  for (const { query, userId, size } of accounts) {
    const found = names(await hybridSearchContacts(userId, { query, limit: 40 })).filter((name) => !name.startsWith("Ida"));
    const isRight = found[0] === "Ann Both" && found.length === size + 2 && found[size + 1] === "Cy Need";
    if (!isRight) wrong.push(`"${query}" of ${size}: ${found.slice(0, 3).join(", ")}${found.includes("Cy Need") ? "" : " (Cy is not found)"}`);
  }
  check(`of ${accounts.length} needs beside a company, a place or a field, none outweighs it`, !wrong.length, `${wrong.length} wrong: ${wrong.slice(0, everyWay ? 400 : 6).join("; ")}`);
}

/**
 * "Michigan alumni" went to Michigan. First whoever has it as a school or a past job, then whoever's
 * notes say so, and only then those who live there, however close. Living in Detroit says nothing.
 */
async function alumniOfAPlace(db: Db) {
  const userId = "smoke-hybrid-alumni-user";
  const [, left] = await addPeople(db, userId, [
    { fullName: "Ann School", title: "Clerk", school: "University of Michigan", closeness: 5 },
    { fullName: "Bo Left", title: "Clerk", closeness: 5 },
    { fullName: "Cy Notes", title: "Clerk", notes: "Michigan alum.", closeness: 5 },
    { fullName: "Di Lives", title: "Clerk", location: "Troy, Michigan", closeness: 90 },
    { fullName: "Ed Detroit", title: "Clerk", location: "Detroit", closeness: 90 },
  ]);
  await db.insert(contactExperiences).values({
    userId, contactId: left, kind: "education", organization: "University of Michigan",
    organizationNormalized: normalizeCompanyKey("University of Michigan"), isCurrent: false, endYear: 2012, source: "extension",
  });
  for (const query of ["Michigan alumni", "any Michigan alums?"]) {
    const found = names(await hybridSearchContacts(userId, { query }));
    check(`"${query}": school or past job, then the notes, then who lives there, and nobody for living in Detroit`,
      same([found.slice(0, 2).sort(), found.slice(2)], [["Ann School", "Bo Left"], ["Cy Notes", "Di Lives"]]), found.join(", "));
  }
}

/**
 * Requests where nothing says whether the last word is part of the name before it: a field, a job,
 * a town or a first name, some of them in no list. And where the name itself is in a profile.
 */
const GUESSED: [query: string, place: "left" | "company" | "location", name: string, word: string][] = [
  ["ex-Quill security people", "left", "Quill", "Security"],
  ["ex-Quill Sarah", "left", "Quill", "Sarah"],
  ["ex-Quill, Keswick", "left", "Quill", "Keswick"],
  ["ex-Via Boston", "left", "Via", "Boston"],
  ["former Quill glaziers", "left", "Quill", "Glazier"],
  ["former Quill quantum folks", "left", "Quill", "Quantum"],
  ["former Quill coaches in Leeds", "left", "Quill", "Coach"],
  ["people from Quill security", "company", "Quill", "Security"],
  ["someone from Quill, Boston", "company", "Quill", "Boston"],
  ["people from Austin, Tarrytown", "location", "Austin", "Tarrytown"],
  ["people from Boston retail", "location", "Boston", "Retail"],
  ["someone from Keswick, Sarah", "location", "Keswick", "Sarah"],
];

/**
 * After "and", what somebody does today: nothing that "left" or "used to" was said of. Whoever has
 * it as a title comes before a closer mention.
 */
const AFTER_AND: [query: string, left: string, asked: Omit<Person, "fullName">, mention: string][] = [
  ["who left Google and teaches yoga", "Google", { title: "Yoga Teacher" }, "His wife teaches yoga."],
  ["who used to work at Google and invests", "Google", { title: "Angel Investor" }, "His uncle invests."],
  ["who left Google and coaches", "Google", { title: "Executive Coach" }, "Coaches his kid's team."],
  ["who left McKinsey and consults", "McKinsey", { title: "Consultant" }, "Asked who consults."],
  ["who left Google and paints", "Google", { title: "Portrait Painter" }, "Paints at weekends."],
  ["ex-Google and security", "Google", { title: "Security Lead" }, "Asked about home security."],
];

type Placed = Person & { job?: [organization: string, isCurrent: boolean] };

/**
 * A name after "or", and one typed again after "and" or "&", is another of what the small word
 * was said of. The first person of each row is the one asked for; the others are closer, and have
 * only the name, the place in it, or the wrong side of "left".
 */
const ANOTHER_OF_THE_SAME: [queries: string[], people: Placed[]][] = [
  [["who works at Johnson and Johnson", "anyone at Johnson and Johnson", "who works at Johnson & Johnson"], [
    { fullName: "Ada Asked", title: "Chemist", company: "Johnson and Johnson", job: ["Johnson and Johnson", true], closeness: 5 },
    { fullName: "Boris Johnson", title: "Teacher", closeness: 90 },
  ]],
  [["who used to work at Johnson and Johnson", "ex-Johnson and Johnson", "former Johnson and Johnson employees"], [
    { fullName: "Ada Asked", title: "Chemist", job: ["Johnson and Johnson", false], closeness: 5 },
    { fullName: "Dee There", title: "Clerk", company: "Johnson and Johnson", job: ["Johnson and Johnson", true], closeness: 90 },
    { fullName: "Boris Johnson", title: "Teacher", closeness: 90 },
  ]],
  [["who left Google or Google Ventures", "who used to work at Google or Google Ventures", "who left Google and Google Ventures"], [
    { fullName: "Ada Asked", title: "Clerk", job: ["Google", false], closeness: 5 },
    { fullName: "Dee There", title: "Clerk", company: "Google", job: ["Google", true], closeness: 90 },
  ]],
  [["who works at Google or Boston Scientific", "people at Google and Boston Scientific"], [
    { fullName: "Ada Asked", title: "Clerk", company: "Google", closeness: 5 },
    { fullName: "Bo Boston", title: "Clerk", location: "Boston", closeness: 90 },
  ]],
  [["who went to Harvard or Michigan State", "who studied at Harvard or Michigan State"], [
    { fullName: "Ada Asked", title: "Clerk", school: "Harvard", closeness: 5 },
    { fullName: "Bo Detroit", title: "Clerk", location: "Detroit, Michigan", closeness: 90 },
  ]],
  [["who went to Michigan or Michigan State"], [
    { fullName: "Ada Asked", title: "Clerk", school: "University of Michigan", closeness: 5 },
    { fullName: "Bo Troy", title: "Clerk", location: "Troy, Michigan", closeness: 90 },
  ]],
  [["people near Keswick or Harper"], [
    { fullName: "Ada Asked", title: "Clerk", location: "Harper", closeness: 5 },
    { fullName: "Bo Works", title: "Clerk", company: "Harper", closeness: 90 },
  ]],
];

/** A guess at what a word is said of may add to what a match is worth, and takes nothing away. */
async function guessesOnlyAdd(db: Db) {
  type Past = typeof contactExperiences.$inferInsert;
  const leftJob = (userId: string, contactId: string, organization: string): Past => ({
    userId, contactId, organization, organizationNormalized: normalizeCompanyKey(organization), kind: "role", isCurrent: false, endYear: 2019, source: "extension",
  });
  for (const [n, [query, left, asked, mention]] of AFTER_AND.entries()) {
    const userId = `smoke-hybrid-and-${n}`;
    const people = await addPeople(db, userId, [
      { fullName: "Ada Does", closeness: 5, ...asked }, { fullName: "Cy Mention", title: "Clerk", notes: mention, closeness: 90 },
    ]);
    await db.insert(contactExperiences).values(people.map((id) => leftJob(userId, id, left)));
    const hits = await hybridSearchContacts(userId, { query });
    check(`"${query}": whoever does it comes before a closer mention`,
      same(names(hits), ["Ada Does", "Cy Mention"]), hits.map((h) => `${h.fullName} ${h.fit?.toFixed(2)}`).join(", "));
  }
  // And a company after "or" is still one they have left.
  const either = "smoke-hybrid-or-user";
  const [leftIt, there] = await addPeople(db, either, [
    { fullName: "Ada Left", title: "Clerk", closeness: 5 }, { fullName: "Bo There", title: "Clerk", company: "Harper", closeness: 90 },
    { fullName: "Harper Lee", title: "Clerk", closeness: 90 },
  ]);
  await db.insert(contactExperiences).values([leftJob(either, leftIt, "Harper"), { ...leftJob(either, there, "Harper"), isCurrent: true, endYear: null }]);
  for (const query of ["who left Quill or Harper", "who used to work at Quill or Harper"]) {
    const hits = await hybridSearchContacts(either, { query });
    check(`"${query}": whoever left Harper comes before somebody closer who is there, or has the name`,
      hits[0]?.fullName === "Ada Left" && hits.length === 3, hits.map((h) => `${h.fullName} ${h.fit?.toFixed(2)}`).join(", "));
  }

  for (const [n, [queries, people]] of ANOTHER_OF_THE_SAME.entries()) {
    const userId = `smoke-hybrid-another-${n}`;
    const ids = await addPeople(db, userId, people.map(({ job: _job, ...person }) => person));
    const jobs = people.flatMap(({ job }, i): Past[] => (job ? [{ ...leftJob(userId, ids[i], job[0]), ...(job[1] && { isCurrent: true, endYear: null }) }] : []));
    if (jobs.length) await db.insert(contactExperiences).values(jobs);
    for (const query of queries) {
      const hits = await hybridSearchContacts(userId, { query });
      check(`"${query}": whoever was asked for comes before somebody closer with less of it`,
        hits[0]?.fullName === "Ada Asked", hits.map((h) => `${h.fullName} ${h.fit?.toFixed(2)}`).join(", "));
    }
  }
  // A school named after a state is asked for by its name, and nobody for living in the state.
  const school = "smoke-hybrid-or-school-user";
  await addPeople(db, school, [
    { fullName: "Ada Notes", title: "Clerk", notes: "Studied at Texas.", closeness: 50 },
    { fullName: "Bo Marfa", title: "Clerk", location: "Marfa, Texas", closeness: 50 },
    { fullName: "Cy Houston", title: "Clerk", location: "Houston", closeness: 50 },
  ]);
  const studied = names(await hybridSearchContacts(school, { query: "who studied at Quill or Texas" }));
  check("\"who studied at Quill or Texas\": the notes that say so, then who lives there, and nobody for living in Houston",
    same(studied, ["Ada Notes", "Bo Marfa"]), studied.join(", "));

  // A first name inside the name of a town or a company is a guess too, and worth less than the
  // town or the company that was asked for.
  const inside: [queries: string[], asked: Omit<Person, "fullName">, named: Person][] = [
    [["people in Santa Barbara", "people from Santa Barbara", "who lives in Santa Barbara"],
      { location: "Santa Barbara, California" }, { fullName: "Barbara Diaz", location: "Santa Cruz, California" }],
    [["who works at Morgan Stanley", "people from Morgan Stanley"], { company: "Morgan Stanley" }, { fullName: "Stanley Kim", company: "JP Morgan" }],
    // Nor is the town it may be worth as much as the company: whoever lives in France is not at Air France.
    [["someone from Air France"], { company: "Air France" }, { fullName: "Max Liq", company: "Air Liquide", location: "Paris, France" }],
    [["people from Bank of America"], { company: "Bank of America" }, { fullName: "Kai Riv", company: "River Bank", location: "Houston, United States of America" }],
  ];
  for (const [n, [queries, asked, named]] of inside.entries()) {
    const userId = `smoke-hybrid-inside-${n}`;
    await addPeople(db, userId, [{ fullName: "Ada There", title: "Clerk", closeness: 5, ...asked }, { title: "Clerk", closeness: 90, ...named }]);
    for (const query of queries) {
      const hits = await hybridSearchContacts(userId, { query });
      check(`"${query}": whoever is there comes before somebody closer with part of it as a first name, or as where they live`,
        same(names(hits), ["Ada There", named.fullName]), hits.map((h) => `${h.fullName} ${h.fit?.toFixed(2)}`).join(", "));
    }
  }

  // And a name after a longer name is worth more than a mention of it, with three words to count.
  const named: [queries: string[], organization: string, isThere: boolean][] = [
    [["ex-Goldman Sachs Sarah", "former Goldman Sachs Sarah", "who left Goldman Sachs, Sarah"], "Goldman Sachs", false],
    [["who works at Morgan Stanley, Sarah", "from Morgan Stanley, Sarah"], "Morgan Stanley", true],
  ];
  for (const [n, [queries, organization, isThere]] of named.entries()) {
    const userId = `smoke-hybrid-named-${n}`;
    const company = isThere ? organization : null;
    const people = await addPeople(db, userId, [
      { fullName: "Sarah Lee", title: "Clerk", company, closeness: 5 },
      { fullName: "Cy Mention", title: "Clerk", company, notes: "Married to Sarah.", closeness: 90 },
    ]);
    if (!isThere) await db.insert(contactExperiences).values(people.map((id) => leftJob(userId, id, organization)));
    for (const query of queries) {
      const hits = await hybridSearchContacts(userId, { query });
      check(`"${query}": whoever has the name comes before a closer mention of it`,
        same(names(hits), ["Sarah Lee", "Cy Mention"]), hits.map((h) => `${h.fullName} ${h.fit?.toFixed(2)}`).join(", "));
    }
  }

  const accounts = GUESSED.map(([query, place, name, word], n) => {
    const asAsked = { title: "Clerk", company: place === "company" ? name : null, location: place === "location" ? name : null };
    const people: Person[] = [
      { ...asAsked, fullName: "Ada Title", title: word, closeness: 5 },
      { ...asAsked, fullName: "Bo Place", location: [asAsked.location, word].filter(Boolean).join(", "), closeness: 5 },
      { ...asAsked, fullName: `${word} Name`, closeness: 5 },
      { ...asAsked, fullName: "Cy Mention", notes: `Asked about ${word.toLowerCase()}.`, closeness: 90 },
    ];
    return { query, userId: `smoke-hybrid-guess-${n}`, people, left: place === "left" ? name : null };
  });
  const added = await db.insert(contacts).values(
    accounts.flatMap(({ userId, people }) => people.map(({ similarity: _similarity, ...person }) => ({ userId, ...person })))).returning();
  const leftAt = new Map(accounts.map(({ userId, left }) => [userId, left]));
  await db.insert(contactExperiences).values(added.flatMap(({ id, userId }): Past[] => {
    const organization = leftAt.get(userId);
    return organization ? [leftJob(userId, id, organization)] : [];
  }));
  for (const { query, userId } of accounts) {
    const hits = await hybridSearchContacts(userId, { query });
    check(`"${query}": a title, a location and a name come before a closer mention`,
      hits.length === 4 && hits[3].fullName === "Cy Mention", hits.map((h) => `${h.fullName} ${h.fit?.toFixed(2)}`).join(", "));
  }
}

/**
 * A few words are also looked for by how they start. What a person has: the word in a title, the
 * word or a form of it in the notes, a form of it in the name of a firm they were at, and then a
 * title, an employer and a town that only start alike.
 * The employer is in their work history alone: a company typed by the start of its name is a name.
 */
const STARTS_ALIKE: [query: string, title: string, notes: string, firm: string, alikeTitle: string, employer: string, town: string][] = [
  ["authors", "Author", "Authored two novels.", "Coauthor Press", "Authentication Engineer", "Port Authority", "Authon, France"],
  ["contractors", "Roofing Contractor", "Is a contractor.", "Apex Contracting", "Contract Manager", "Contract Interiors", "Contra Costa, Contractville"],
  ["directors", "Film Director", "Directed two films.", "Directing Dreams", "Direct Marketing Manager", "DirecTV", "Direction Island"],
  ["housing", "Housing Adviser", "Works on affordable housing.", "Houses for All", "In-house Counsel", "Random House", "Houston, Texas"],
  ["physics", "Physics Teacher", "A physicist by training.", "The Physicist Fund", "Family Physician", "Physical Therapy Partners", "Physick Estate"],
  ["reporters", "Crime Reporter", "Reported from Kyiv for years.", "Reported Media", "Financial Reporting Analyst", "Report for America", "Reportville"],
  ["sales", "Head of Sales", "Does sales for a brewery.", "Salesmen United", "Salesforce Administrator", "Salesforce", "Salem, Oregon"],
  ["traders", "Bond Trader", "Traded bonds for ten years.", "Apex Trading", "Traditional Dancer", "The Trade Desk", "Tradate, Italy"],
];

/**
 * Whoever has the word, or a form of it, comes before somebody closer who has only a word that
 * starts like it, whatever is said of the word. Those are found all the same, and after "former"
 * an employer of that kind is no job they left. A firm named with a form of the word is a mention
 * of it: whoever is there comes after the title, however close, and before what starts alike.
 */
async function whatStartsAlike(db: Db) {
  for (const [n, [word, title, notes, firm, alikeTitle, employer, town]] of STARTS_ALIKE.entries()) {
    const userId = `smoke-hybrid-alike-${n}`;
    const people = await addPeople(db, userId, [
      { fullName: "Ann Title", title, closeness: 5 },
      { fullName: "Bo Notes", title: "Clerk", notes, closeness: 5 },
      { fullName: "Cy Alike", title: alikeTitle, closeness: 90 },
      { fullName: "Di Town", title: "Clerk", location: town, closeness: 90 },
      { fullName: "Ed Now", title: "Clerk", closeness: 90 },
      { fullName: "Fay Left", title: "Clerk", closeness: 90 },
      { fullName: "Gus Firm", title: "Clerk", closeness: 5 },
      { fullName: "Hal There", title: "Clerk", closeness: 90 },
    ]);
    type Past = typeof contactExperiences.$inferInsert;
    const job = (contactId: string, organization: string, isCurrent: boolean): Past => ({
      userId, contactId, kind: "role", organization, organizationNormalized: normalizeCompanyKey(organization),
      isCurrent, endYear: isCurrent ? null : 2019, source: "extension",
    });
    await db.insert(contactExperiences).values([
      ...people.map((id) => job(id, "Quill", false)), job(people[4], employer, true), job(people[5], employer, false),
      job(people[6], firm, false), job(people[7], firm, true),
    ]);
    for (const query of [word, `former ${word}`, `who left ${word}`, `ex-Quill ${word}`]) {
      const found = names(await hybridSearchContacts(userId, { query }));
      check(`"${query}": the word or a form of it, wherever it is, comes before what only starts like it, which is found too`,
        same(found.slice(0, 4).sort(), ["Ann Title", "Bo Notes", "Gus Firm", "Hal There"]) && found.length === people.length, found.join(", "));
      check(`"${query}": the title comes before somebody closer at a firm named with a form of the word`,
        found.indexOf("Ann Title") < found.indexOf("Hal There"), found.join(", "));
    }
  }

  // With other words beside it too: whoever has every word, one of them by a look-alike, comes
  // before somebody closer who has nothing for that one.
  const beside: [query: string, alike: string, without: string][] = [
    ["any art directors?", "VP, Art Direction", "Art Teacher"],
    ["art directors in Boston", "VP, Art Direction", "Art Teacher"],
    ["creative directors", "Head of Creative Direction", "Creative Writer"],
  ];
  for (const [n, [query, alike, without]] of beside.entries()) {
    const userId = `smoke-hybrid-alike-beside-${n}`;
    await addPeople(db, userId, [
      { fullName: "Ann Alike", title: alike, location: "Boston", closeness: 5 }, { fullName: "Bo Without", title: without, location: "Boston", closeness: 90 },
    ]);
    const found = names(await hybridSearchContacts(userId, { query }));
    check(`"${query}": a look-alike for a word is more than nothing for it`, same(found, ["Ann Alike", "Bo Without"]), found.join(", "));
  }

  // And without another word it is hardly anything: whoever is found by meaning comes first.
  const meant: [query: string, title: string, alikeTitle: string, town: string][] = [
    ["anyone in sales?", "Account Executive", "Salesforce Administrator", "Salem, Oregon"],
    ["who works in sales", "Account Executive", "Salesforce Administrator", "Salem, Oregon"],
    ["anyone working in housing?", "Tenant Rights Organizer", "In-house Counsel", "Houston, Texas"],
  ];
  for (const [n, [query, title, alikeTitle, town]] of meant.entries()) {
    const userId = `smoke-hybrid-alike-meant-${n}`;
    await addPeople(db, userId, [
      { fullName: "Ann Meant", title, closeness: 5, similarity: 0.45 },
      { fullName: "Bo Alike", title: alikeTitle, closeness: 90 }, { fullName: "Cy Town", title: "Clerk", location: town, closeness: 80 },
    ]);
    const found = names(await hybridSearchContacts(userId, { query, embedding: axisVector(0) }));
    check(`"${query}": whoever is found by meaning comes before what only starts alike`, same(found, ["Ann Meant", "Bo Alike", "Cy Town"]), found.join(", "));
  }
}

/** "PE" is Peter and private equity, and a one-word lookup keeps both. */
async function namesBesideOtherForms(db: Db) {
  const account = "smoke-hybrid-forms-user";
  const added = await addPeople(db, account, [
    { fullName: "Peter Hall" },
    { fullName: "Ada Moss", title: "Private Equity Associate" },
    { fullName: "Bo Quick", notes: "Asked about private equity." },
    { fullName: "Sam Baker" },
    { fullName: "Cleo Dunn", title: "Pastry Chef" },
    { fullName: "Dev Nash", notes: "His sister is a baker." },
    { fullName: "Austin Webb" },
    { fullName: "Eli Frost", location: "Georgetown", school: "Austin College" },
    { fullName: "Cologne Vale" },
    { fullName: "Finn Marsh", location: "Köln, Germany" },
    { fullName: "Gus Lane", notes: "Flies through Köln." },
    { fullName: "Trader Vic" },
    { fullName: "Hal Orr", title: "Head of Trading" },
    { fullName: "Jo Lund", title: "Head of Trade Finance" },
    { fullName: "Ivy Pell", notes: "Traded bonds." },
    { fullName: "Kit Voss" },
  ]);
  // An employer that only starts like the word is still where they worked, and no mere mention.
  await db.insert(contactExperiences).values({
    userId: account, contactId: added.at(-1)!, kind: "role", organization: "The Trade Desk",
    organizationNormalized: normalizeCompanyKey("The Trade Desk"), isCurrent: false, endYear: 2019, source: "extension",
  });
  const rows: [query: string, expected: string[]][] = [
    ["pe", ["Peter Hall", "Ada Moss"]],
    ["baker", ["Sam Baker", "Cleo Dunn"]],
    ["austin", ["Austin Webb", "Eli Frost"]],
    ["cologne", ["Cologne Vale", "Finn Marsh"]],
    ["trader", ["Trader Vic", "Hal Orr", "Kit Voss"]],
  ];
  for (const [query, expected] of rows) {
    const found = names(await hybridSearchContacts(account, { query }));
    check(`"${query}" puts the name first and keeps who else it can mean, without the notes`, same(found, expected), found.join(", "));
  }
}

/** Meaning is looked up before the filter, so it can bring back a crowd who do not pass it. */
async function filterInACrowd(db: Db) {
  const query = "Which founders do I know in Canada?";
  const filters = { locations: ["Canada", "Toronto"] };
  const embedding = axisVector(0);
  const inside = (hits: RankedContact[]) => hits.filter((h) => h.filterMatched && h.location === "Toronto").length;

  for (const [limit, others] of [[12, 60], [60, 150]]) {
    const account = `smoke-hybrid-filter-user-${limit}`;
    await addPeople(db, account, [
      ...crowd(others, { title: "Baker", location: "Lisbon", similarity: 0.45 }),
      ...crowd(10, { title: "Accountant", location: "Toronto", similarity: 0.2 }),
    ]);
    startQueryCount();
    const hits = await hybridSearchContacts(account, { query, filters, embedding, limit, context: false });
    stopQueryCount();
    check(`all 10 who pass the filter are found beside ${others} closer in meaning, ${limit} a page`, inside(hits.slice(0, 10)) === 10, `${inside(hits)} of 10`);
    check("  reading at most a full meaning query more", profilesRead()[0] <= 2 * Math.max(limit * 2, 40), JSON.stringify(profilesRead()));
  }

  // More people pass the filter than the word query returns, and the furthest from the user of
  // them is the best answer. The filter vouches for their "Canada" as it does for everyone's.
  const account = "smoke-hybrid-filter-user-full";
  await addPeople(db, account, [
    ...crowd(249, { title: "Accountant", location: "Toronto", closeness: 50, similarity: 0.1 }),
    { fullName: "Near Vale", title: "Accountant", location: "Toronto", closeness: 60, similarity: 0.5 },
    { fullName: "Far Vale", title: "Accountant", location: "Toronto", closeness: 40, similarity: 0.52 },
  ]);
  const hits = await hybridSearchContacts(account, { query, filters, embedding, context: false });
  check("someone the word query had no room for is credited with the filter as well", same(names(hits).slice(0, 2), ["Far Vale", "Near Vale"]), JSON.stringify(hits.slice(0, 3).map((h) => [h.fullName, h.fit])));
}

/** A place nobody typed is looked for as well, and costs nothing that was typed. */
async function placesAsTyped(db: Db) {
  const account = "smoke-hybrid-places-user";
  await addPeople(db, account, [
    { fullName: "Ada Birch", location: "US" },
    { fullName: "Ben Cole", location: "Austin, US" },
    { fullName: "Cy Dahl", location: "Austin 🇺🇸", title: "Welder" },
    { fullName: "Di Eng", location: "Lisbon", title: "Welder" },
  ]);
  const found = async (query: string, locations: string[]) =>
    (await hybridSearchContacts(account, { query, filters: { locations } })).filter((h) => h.filterMatched).map((h) => h.fullName).sort();
  const everyone = ["Ada Birch", "Ben Cole", "Cy Dahl"];
  for (const query of ["Who do I know in America?", "Who do I know in the US?", ""]) {
    for (const locations of [["US", "Austin"], ["United States", "US", "Austin"], ["🇺🇸", "Austin", "US"]]) {
      const people = await found(query, locations);
      check(`"${query}" with ${locations.join(", ")} finds everyone there`, same(people, everyone), people.join(", "));
    }
  }
  // Asking for nobody in particular must not leave the sentence itself as a word nobody has.
  for (const [query, locations] of [["Who do I know in the US?", ["US", "Austin"]], ["Who can help us?", ["US", "Austin"]], ["who should I meet in the US", ["United States", "US", "Austin"]]] as const) {
    const [first] = await hybridSearchContacts(account, { query, filters: { locations: [...locations] } });
    check(`"${query}" fits whoever is there in full`, first?.fit === 1, String(first?.fit));
  }
  const welders = await found("Which welders do I know there?", ["🇺🇸"]);
  check("a place without a word in it still filters what was typed", same(welders, ["Cy Dahl"]), welders.join(", "));

  // A name made only of words of asking, or of single letters, is still what was asked for.
  const firms = "smoke-hybrid-firms-user";
  await addPeople(db, firms, [
    { fullName: "Gil Hart", location: "San Francisco", closeness: 90 },
    { fullName: "Hal Ives", location: "San Francisco", company: "AT&T" },
    { fullName: "Ida Jett", location: "San Francisco", company: "Connect" },
  ]);
  for (const [query, person] of [["AT&T", "Hal Ives"], ["who works at AT&T?", "Hal Ives"], ["Connect", "Ida Jett"]]) {
    const [first] = await hybridSearchContacts(firms, { query, filters: { locations: ["San Francisco"] } });
    check(`"${query}" with a place still finds who works there`, first?.fullName === person, `${first?.fullName} ${first?.fit}`);
  }

  const long = "senior backend payments engineer fintech startup founder Bayside";
  const filters = { locations: ["San Francisco"] };
  const typed = "smoke-hybrid-long-user";
  await addPeople(db, typed, [
    { fullName: "Ed Falk", location: "San Francisco", closeness: 90 },
    { fullName: "Flo Gray", location: "San Francisco", title: "Founder" },
  ]);
  const hits = await hybridSearchContacts(typed, { query: long, filters });
  check("the eighth word typed still counts beside the place", hits[0]?.fullName === "Flo Gray" && hits[0].fit! > 2 * hits[1].fit!, JSON.stringify(hits.map((h) => [h.fullName, h.fit])));

  // Eight words, a place and extra terms at once, with more people than get a closer look.
  const full = "smoke-hybrid-long-user-full";
  await addPeople(db, full, [
    ...crowd(450, { location: "San Francisco", title: "Zymurgy", closeness: 90 }),
    { fullName: "Gus Hale", location: "San Francisco", aiSummary: "Senior backend person." },
  ]);
  const first = (await hybridSearchContacts(full, { query: long, filters, expansionTerms: ["zymurgy"] }))[0];
  check("an extra term is not taken for a typed word when a place is added to eight", first?.fullName === "Gus Hale", first?.fullName);
}

/** Postgres refuses a text with a NUL byte in it, which can come with a paste or from a model. */
async function nulBytes(db: Db) {
  const account = "smoke-hybrid-nul";
  await addPeople(db, account, [{ fullName: "Ann Till", title: "Welder", location: "Porto" }, { fullName: "Bo Till", title: "Baker", location: "Oslo" }]);
  const rows: [where: string, options: Parameters<typeof hybridSearchContacts>[1]][] = [
    ["what was typed", { query: "wel\u0000der" }],
    ["a filter", { query: "till", filters: { locations: ["Por\u0000to"] } }],
    ["a caller's own terms", { query: "zzqx", expansionTerms: ["wel\u0000der"] }],
  ];
  for (const [where, options] of rows) {
    const found = await hybridSearchContacts(account, options).then((hits) => names(hits.filter((h) => h.filterMatched)).join(", "), String);
    check(`a NUL byte in ${where} is left out`, found === "Ann Till", found.slice(0, 80));
  }
}

/** What pgvector brings, in plain SQL, for the Postgres in PGlite, which has none. */
const VECTOR_STAND_IN = [
  sql`create domain vector as text`,
  sql`create function vector_distance(a vector, b vector) returns float8 language sql immutable as $$
    select 1 - sum(x * y) / sqrt(sum(x * x) * sum(y * y))
    from unnest(string_to_array(btrim(a, '[]'), ',')::float8[], string_to_array(btrim(b, '[]'), ',')::float8[]) as pair(x, y) $$`,
  sql`create operator <=> (leftarg = vector, rightarg = vector, function = vector_distance)`,
  sql`alter table contact_embeddings add column embedding_vector vector`,
];

/**
 * Where meaning cannot be looked up, the search goes on by words and names. And the statement for
 * pgvector, run as it stands in the code, brings whom the JS branch does. That tries all of the
 * statement, but nothing of pgvector itself: its type, its arithmetic and its index.
 */
async function meaningEitherWay(db: Db) {
  const account = "smoke-hybrid-pgvector";
  const random = seeded(23);
  // The ninth number keeps everyone below the similarity from which meaning counts in full, so that
  // the `fit` of whoever is found by meaning alone tells any two similarities apart.
  const vector = () => {
    const v = Array.from({ length: 8 }, () => random() - 0.5);
    return [...v, 1.1 * Math.hypot(...v)];
  };
  const ids = await addPeople(db, account, crowd(150, {}).map((person, i) => (i % 10 ? person : { ...person, title: "Welder", closeness: i / 2 })));
  // Every other person has two, of which the nearer counts.
  const rows = await db.insert(contactEmbeddings).values([...ids, ...ids.filter((_, i) => i % 2)].map((contactId, i) => (
    { userId: account, contactId, sourceType: "note", sourceId: idOf(i), embedding: vector(), content: "" }))).returning();

  type Send = (text: string, ...rest: unknown[]) => Promise<unknown>;
  const server = globalThis as unknown as { orbitPgvector: boolean; orbitPglite: { query: Send } };
  const search = async (pgvector: boolean, options: Partial<Parameters<typeof hybridSearchContacts>[1]>) => {
    server.orbitPgvector = pgvector;
    startQueryCount();
    const hits = await hybridSearchContacts(account, { query: "welder", context: false, ...options }).catch(() => []);
    stopQueryCount();
    server.orbitPgvector = false;
    const lookups = capturedQueries().filter((text) => text.includes("contact_embeddings"));
    return { hits, by: lookups.map((text) => (text.includes("<=>") ? "pgvector" : "JS")).join() };
  };

  const embedding = [...axisVector(0), 0];
  const byWords = names((await search(false, {})).hits);
  const { warn } = console;
  const logged: string[] = [];
  console.warn = (...parts: unknown[]) => void logged.push(parts.map(String).join(" "));
  const { query } = server.orbitPglite;
  for (const pgvector of [true, false]) {
    // Without pgvector the statement fails of itself.
    if (!pgvector) server.orbitPglite.query = async (text, ...rest) => {
      if (text.includes("contact_embeddings")) throw new Error("no embeddings today");
      return query.call(server.orbitPglite, text, ...rest);
    };
    const { hits, by } = await search(pgvector, { embedding });
    check(`a lookup by meaning that fails (${by}) costs the search nothing else`, byWords.length === 12 && same(names(hits), byWords) && by === (pgvector ? "pgvector" : "JS"), names(hits).join(", "));
  }
  server.orbitPglite.query = query;
  console.warn = warn;
  check("and is reported, once a minute", logged.length === 1 && logged[0].startsWith("[orbit:search.meaning]"), logged.map((line) => line.slice(0, 80)).join(" | "));

  for (const statement of VECTOR_STAND_IN) await db.execute(statement);
  server.orbitPgvector = true;
  await persistEmbeddingVectors(rows);
  for (const [typed, meant, limit] of [["zzqx", axisVector(0), 12], ["zzqx", axisVector(5), 80], ["zzqx", near(0.4), 40], ["welder", near(-0.7), 12]] as const) {
    const options = { query: typed, embedding: [...meant, 0], limit };
    const [js, pg] = [await search(false, options), await search(true, options)];
    const told = (hits: RankedContact[]) => hits.map(({ id, rrfScore, matchedArms }) => [id, rrfScore, matchedArms]);
    const apart = Math.max(...js.hits.map(({ fit }, i) => Math.abs(fit! - (pg.hits[i]?.fit ?? 9))));
    const meaning = js.hits.filter(({ matchedArms }) => matchedArms.includes("semantic")).length;
    check(`"${typed}", ${limit} a page: with pgvector's statement the same ${js.hits.length} people, ${meaning} by meaning, in the same order and as alike`,
      meaning > 0 && js.by === "JS" && pg.by === "pgvector" && same(told(pg.hits), told(js.hits)) && apart < 1e-6, `${apart} apart at most`);
  }
  await db.execute(sql`drop domain vector cascade`);
}

async function searchContext(db: Db) {
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
  const words = ["alpine", "bronze", "copper", "delta", "ember", "falcon", "garnet", "harbor", "indigo", "jasper", "kelp"];
  await db.insert(userGoals).values([
    ...words.slice(0, 6).map((text, i) => ({ userId: GOALS, text, createdAt: minutesAgo(i) })),
    { userId: GOALS, text: "retired", active: 0 },
    { userId: `${GOALS}-other`, text: "stranger" },
  ]);
  await db.insert(userProjects).values([
    ...words.map((title, i) => ({ userId: GOALS, title, topics: ["sailing"], detectedFrom: "manual" as const, lastActivityAt: minutesAgo(i) })),
    { userId: GOALS, title: "finished", status: "completed" as const, detectedFrom: "manual" as const },
    { userId: `${GOALS}-other`, title: "stranger", detectedFrom: "manual" as const },
  ]);
  startQueryCount();
  const context = await loadSearchContext(GOALS);
  const statements = stopQueryCount();
  const expected = [...words.slice(0, 5), ...words.slice(0, 10).map((title) => `${title} sailing`)];
  check("context is the 5 newest active goals and 10 latest active projects with their topics", same(context, expected.map(parseSearchRequest)), JSON.stringify(context.map((goal) => goal.words.map((word) => word.text))));
  check("read in one statement", statements === 1, String(statements));
}

main().catch((err) => { console.error(err); process.exit(1); });

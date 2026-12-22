# People Search Ranking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the person who best fits a search first, as fast as today or faster, and prove it with a benchmark that runs in CI.

**Architecture:** A benchmark ships first and scores today's ranking beside the new one. The new ranking replaces position-only merging in `hybridSearchContacts` with a fit score: one SQL statement finds and weighs matches in text, tags and work history, and pure TypeScript turns them into an order. Chat then skips its AI ranking step when that order is already clear.

**Tech Stack:** TypeScript, Next.js (this repo's fork), Drizzle, Neon Postgres in production, PGlite in tests, `node:test`, tsx smoke scripts.

**Spec:** `docs/superpowers/specs/2026-12-22-people-search-ranking-design.md`. Read it first.

## Global Constraints

Product rules, from the spec:

- `hybridSearchContacts` keeps its existing options and `RankedContact` its existing fields; both may only gain optional ones. `relevance` stays 0–1, the top row is 1, never rising down the list.
- One-word lookups keep `applyNameMatchPolicy`: name matches first.
- `contactsOrderBy` and `contactSearchCondition` do not change. `contentTokens` and `FTS_STOPWORDS` do not change (four other modules use them).
- Explicit filters stay hard: filtered matches come before backfill.
- Every SQL statement binds `user_id` as a literal, including inside subqueries and joins.
- A search issues at most one more SQL statement than today.
- The ranking never throws on a missing key, a slow embedding, a failed goals read or an AI failure. It falls back.
- Context (goals, projects, closeness) is always worth less than matching one more word, and never more than 0.12: two thirds goals and projects, one third closeness.
- No real contact data in fixtures. Everyone is made up.
- Tasks 1–10 do not touch `src/lib/chat-context.ts` or `src/lib/chat-retrieval.ts`.
- Held-back questions: print totals and per-kind totals only, never a question, an id or a person. If one is looked at to change the ranking, move it to the tuning file and write a replacement.
- Do not loosen a target. If one is missed after the steps a task gives, stop and bring Jason the numbers.

Working rules:

- Read the relevant guide in `node_modules/next/dist/docs/` before writing Next.js code. Use Graphify before grep for code structure.
- Set up once: `npm ci --engine-strict=false` inside the worktree. Never link another checkout's `node_modules`.
- PGlite allows one process at a time per data folder. Every script here uses its own temporary folder.
- `run-smoke.ts --only` needs the full `smoke-…` name. A short one selects nothing and still exits 0. Smokes named below without the prefix are `smoke-<name>`.
- A new `scripts/smoke-*.ts` must be added to `MANIFEST` in `scripts/run-smoke.ts` in the same commit, or the whole suite refuses to run. It imports `./smoke/_env` first.
- After changing which files a smoke reads by path: `node scripts/list-source-readers.mjs --update`.
- Before each commit: `npm run typecheck && npm run lint`. End commit messages with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- Some smokes fail on Windows on an unchanged `main`. Compare against `origin/main` before calling a failure yours. `npm run check:cycles` cannot run on Windows; CI covers it.
- Push, open pull requests and merge only when Jason says so.

## Review Focus

Inputs the spec implies but does not spell out. Each has a test in the task named.

1. **Quotes, operators and wildcards in the box** (`C++ | 'x' & !y`, `50%`, `a_b`): results or none, never a database error. (Task 7)
2. **More than 400 people match the same words:** someone who works at Stripe must not lose their place to someone whose notes mention it. (Task 7)
3. **Nothing but filler** ("who can help me?"): no crash and no random people. (Tasks 6 and 9)
4. **A brand-new account:** no goals, no closeness, contacts with only a name. Search still orders sensibly. (Task 9)
5. **Names outside plain English letters** ("Zoë", "李伟"): typed as stored, that person is first. (Task 9)

## Files

| File | Responsibility | Task |
|---|---|---|
| `scripts/lib/search-eval/metrics.ts` | Order and speed maths. Pure | 1 |
| `scripts/lib/search-eval/questions.ts` | Question format, loading, validation. Pure | 1 |
| `scripts/lib/search-eval/network.ts` | Builds and seeds the made-up networks | 2 |
| `scripts/eval-fixtures/people-search-{network,tuning,heldback,baseline}.json` | Look-alike people, 80 questions, 40 questions, recorded scores | 2, 3, 4 |
| `scripts/lib/legacy-hybrid-search.ts` | Frozen copy of today's ranking | 4 |
| `scripts/lib/search-eval/run.ts`, `scripts/eval-search.ts` | Runs both rankings; the command | 4, 15 |
| `scripts/smoke-people-search-ranking.ts` | The CI gate | 5 |
| `src/lib/search-request.ts` | Splits a request into meaningful words. Pure, no `@/db` | 6 |
| `src/lib/search-words-arm.ts` | The one scoring SQL statement | 7 |
| `src/lib/search-fit.ts` | Fit, context nudge, final order. Pure | 8 |
| `src/lib/search-context.ts` | Reads goals and projects | 9 |
| `src/lib/hybrid-search.ts` | Uses the four above; loses `ftsArm` and `experienceArm` | 9 |
| `src/lib/contact-ranking.ts`, `src/lib/contacts-page-query.ts`, Contacts `page.tsx` | Ranked first list | 11 |
| `src/lib/chat-order-clear.ts` | Decides whether AI ranking is needed. Pure | 12 |
| `src/lib/chat-retrieval.ts`, `src/lib/chat-context.ts` | Compact AI step, skip, head start | 13, 14 |
| `scripts/eval-fixtures/people-search-embeddings.json` | Saved meaning vectors, so CI needs no key | 15 |

---

# Pull request 1: the benchmark

No product change. Branch: `claude/people-search-ranking` (this one).

### Task 1: Score maths and question format

**Files:**
- Create: `scripts/lib/search-eval/metrics.ts`, `scripts/lib/search-eval/questions.ts`
- Test: `scripts/lib/search-eval/metrics.test.ts`, `scripts/lib/search-eval/questions.test.ts`

**Interfaces:**
- Produces:

```ts
// questions.ts
export const KINDS = ["name", "org", "conditions", "topic", "synonym", "notes", "context", "tie"] as const;
export type Kind = (typeof KINDS)[number];
export type Grades = Record<string /* email */, 1 | 2 | 3>;
export type SearchQuestion = {
  id: string; kind: Kind; question: string; grades: Grades;
  goals?: string[]; projects?: Array<{ title: string; topics: string[] }>;
};
export function loadQuestions(set: "tuning" | "heldback"): SearchQuestion[];
/** One line per problem; empty when valid. */
export function questionProblems(questions: SearchQuestion[], emails: ReadonlySet<string>, perKind: number): string[];

// metrics.ts — `ranked` is a list of emails, best first
export function bestFirst(ranked: string[], grades: Grades): 0 | 1;
export function ndcg(ranked: string[], grades: Grades, k?: number): number;      // k = 10
export function foundIn(ranked: string[], grades: Grades, k?: number): number;   // k = 12
export function percentile(values: number[], p: number): number;                 // nearest rank
export type Scores = { bestFirst: number; ndcg10: number; found12: number; questions: number };
export function summarise(rows: Array<{ kind: Kind } & Omit<Scores, "questions">>): { overall: Scores; kinds: Record<Kind, Scores> };
```

- [ ] **Step 1: Write the failing tests**

`metrics.test.ts`:

```ts
test("best first means any person with the highest grade", () => {
  assert.equal(bestFirst(["b", "a"], { a: 3, b: 3, c: 2 }), 1);
  assert.equal(bestFirst(["c", "a"], { a: 3, c: 2 }), 0);
  assert.equal(bestFirst([], { a: 3 }), 0);
});
test("nDCG uses gain 2^grade - 1 and discount log2(rank + 1)", () => {
  assert.equal(ndcg(["a", "b"], { a: 3, b: 2 }), 1);
  assert.ok(Math.abs(ndcg(["b", "a"], { a: 3, b: 2 }) - 0.834) < 0.001);
});
test("found in 12 divides by what could fit", () => {
  const grades = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`p${i}`, 2])) as Grades;
  assert.equal(foundIn(Object.keys(grades).slice(0, 12), grades), 1);
  assert.equal(foundIn(["p0", "x"], { p0: 3, p1: 3 }), 0.5);
});
test("percentile takes the nearest rank", () => assert.equal(percentile([5, 1, 4, 2, 3], 95), 5));
```

`questions.test.ts` gives `questionProblems` one broken question each and expects one problem naming the question id for: a repeated id, an unknown email, no grade of 2 or 3, a `context` question with neither goals nor projects, and a `tie` question with fewer than two graded people. A kind with the wrong count is a problem naming the kind.

- [ ] **Step 2: Run them.** `node --import tsx --test scripts/lib/search-eval/*.test.ts`. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement both files** to the signatures above. `loadQuestions` reads `scripts/eval-fixtures/people-search-<set>.json`, a bare array.
- [ ] **Step 4: Run them again.** Expected: all pass.
- [ ] **Step 5: Commit.** `test(search): scoring maths and question format for the people search benchmark`

### Task 2: The network and the 80 tuning questions

**Files:**
- Create: `scripts/eval-fixtures/people-search-network.json`, `scripts/eval-fixtures/people-search-tuning.json`, `scripts/lib/search-eval/network.ts`
- Test: `scripts/lib/search-eval/network.test.ts`

**Interfaces:**
- Consumes: `generateDistractors(large, base)` from `scripts/lib/eval-ai-tasks.ts`, `scaleContactRows(userId, count)` from `scripts/lib/scale-fixture.ts`, `SearchFixtureContact` from `scripts/lib/eval-ai-fixtures.ts`.
- Produces:

```ts
export type EvalPerson = SearchFixtureContact & {
  closeness?: number;   // 0–100
  jobs?: Array<{ organization: string; title: string; isCurrent: boolean; endYear: number | null }>;
};
export function namedPeople(): EvalPerson[];   // the 340, same order every time
/** Seeds 340 named people, plus filler up to `size`. Returns contact id by email for the 340. */
export async function seedSearchNetwork(userId: string, size: 340 | 5000 | 50000): Promise<Map<string, string>>;
/** Replaces the account's goals and projects with this question's. */
export async function setQuestionContext(userId: string, q: Pick<SearchQuestion, "goals" | "projects">): Promise<void>;
```

- [ ] **Step 1: Write the failing test.** `namedPeople()` has 340 entries with 340 different emails; calling it twice gives deep-equal results; `questionProblems(loadQuestions("tuning"), emails, 10)` is `[]`.
- [ ] **Step 2: Run it.** `node --import tsx --test scripts/lib/search-eval/network.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write `people-search-network.json`:** 21 people, made up, all emails ending `.example`. The 340 are the 16 in `contact-search-eval.json`, the 3 in `chat-large-network-eval.json`, 300 from `generateDistractors`, and these 21:
  - 5 who match one word of a likely request and nothing else;
  - 4 with the right role in the wrong city;
  - 4 with a past job at a company others work at now (`jobs`, `isCurrent: false`);
  - 4 where a company and a person share a name (two of each side);
  - 4 forming two pairs that differ only in name, email and `closeness` (80 against 20).
- [ ] **Step 4: Write `people-search-tuning.json`:** 80 questions, 10 per kind. Start with the 17 cases in `contact-search-eval.json` and these 16, then write the rest. In the list, `!` is grade 3 and `?` is grade 2. Grade everyone in the 340 who fits, not only the people listed.

  angel or venture investors in health tech (claire@nea!, james@sequoia?) · product managers in New York (dev@plaid!) · who can mentor me in design (lena@figma!) · engineers at AI companies (sofia@openai!, sam@anthropic!, erik@spotify?) · someone in Toronto (omar@stripe!) · partnerships in Africa (kofi@flutterwave!) · reporters who write about tech policy (amelia@nyt!) · crypto security expert (raj@coinbase!) · who manages a checkout team (ines@shopify!) · marketers who launched a card product (prisha@ramp!) · ML engineer (erik@spotify!, sofia@openai?, sam@anthropic?) · who's hiring SREs (tom@datadog!) · recruiters (hana@notion!) · Stanford alumni in San Francisco (maya@stripe!, ines@shopify?) · who works on RAG (sofia@openai!) · rock climbing (maya@stripe!)

  `context` questions come in pairs: the same text with different goals or projects and a different person first. `tie` questions use the matched pairs, closer person 3 and the other 2.
- [ ] **Step 5: Implement `network.ts`.** Insert rows directly, tags and jobs included, `organization_normalized` through `normalizeCompanyKey`, in batches of 1,000. Pass only the 16 base people to `generateDistractors` as `base`. Filler above 340 comes from `scaleContactRows`; every third filler person gets two past jobs.
- [ ] **Step 6: Run the test.** Expected: PASS.
- [ ] **Step 7: Commit.** `test(search): 340-person benchmark network and 80 tuning questions`

### Task 3: The 40 held-back questions

**Files:**
- Create: `scripts/eval-fixtures/people-search-heldback.json`
- Test: extend `scripts/lib/search-eval/network.test.ts`

**Interfaces:**
- Consumes: `namedPeople()`, `questionProblems`.

The author must not have seen the ranking. Dispatch a fresh agent with only the brief below, the output of `namedPeople()`, and the tuning questions' text (to avoid repeats). Do not give it this plan, the spec or any file under `src/`.

> Write 40 search questions someone might type to find people in this network, five of each kind: a name (some misspelled or partial); a company, school or place; several conditions at once; a topic or expertise; everyday words that differ from the ones on the profile; something only the notes mention; the same question asked under different goals or projects; two people who fit equally, one closer to the user. Use wording a real person would use. For each question grade everyone who fits: 3 exactly right, 2 a good answer, 1 partly fits. Do not repeat a question from the list. Return JSON in this shape: (`SearchQuestion`, with field meanings)

- [ ] **Step 1: Extend the test first.** `questionProblems(loadQuestions("heldback"), emails, 5)` is `[]`, and no question text appears in both files, except `context` pairs inside one file. Run it; expected FAIL, file missing.
- [ ] **Step 2: Dispatch the author** and save what it returns. If the test reports problems, send back only the problem lines.
- [ ] **Step 3: Run the test.** Expected: PASS. Do not read the questions to judge the ranking.
- [ ] **Step 4: Commit.** `test(search): 40 held-back benchmark questions, written without sight of the ranking`

### Task 4: The frozen copy, the command and the baseline

**Files:**
- Create: `scripts/lib/legacy-hybrid-search.ts`, `scripts/lib/search-eval/run.ts`, `scripts/eval-search.ts`, `scripts/eval-fixtures/people-search-baseline.json`, `docs/audits/2026-12-22-people-search-baseline.md`
- Modify: `package.json` (`"eval:search": "tsx scripts/eval-search.ts"`), `scripts/eval-retrieval.ts`, `docs/ARCHITECTURE.md:240`

**Interfaces:**
- Consumes: Tasks 1–3; `startQueryCount()` and `stopQueryCount()` from `src/lib/query-counter.ts`.
- Produces:

```ts
// legacy-hybrid-search.ts: src/lib/hybrid-search.ts as of e7648549e, listing functions removed
export function legacyHybridSearchContacts(userId: string, options: HybridSearchOptions): Promise<RankedContact[]>;

// run.ts
export type Side = "today" | "new";
export type SideReport = { overall: Scores; kinds: Record<Kind, Scores>; medianMs: number; p95Ms: number; maxStatements: number };
export type EvalRow = { side: Side; id: string; kind: Kind; question: string; first: string | null } & Omit<Scores, "questions">;
export type EvalReport = Record<Side, SideReport> & { rows: EvalRow[] };   // rows let a caller score a subset with `summarise`
export async function runSearchEval(input: {
  userId: string; idByEmail: Map<string, string>; questions: SearchQuestion[];
  rankers: Record<Side, typeof hybridSearchContacts>;
  rounds?: number;                                              // default 1; timing uses 5
  embed?: (question: string) => Promise<number[] | null>;       // absent = no meaning matches
}): Promise<EvalReport>;
/** The printed report. Questions whose id is in `hide` count in every total and are never named. */
export function formatReport(report: EvalReport, hide: ReadonlySet<string>): string;
```

- [ ] **Step 1: Write the failing test** in `scripts/lib/search-eval/run.test.ts`, with stub rankers so it needs no database rows: a ranker returning the graded person first scores `bestFirst` 1 and one returning nobody scores 0; over 4 questions × 2 rounds the call order alternates (`today,new,new,today,…`); `formatReport` with every id hidden contains no question text, id or email, and the same totals as with none hidden.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Copy the ranking.** Header comment: the commit it came from, that it must stay independent of `src/lib/hybrid-search.ts`, and that it is deleted when the comparison is no longer wanted. Types may be imported from `src`; the arms, `fuse`, `hydrate` and the recall guard may not.
- [ ] **Step 4: Implement `run.ts` and `eval-search.ts`.** The command refuses to start when `DATABASE_URL` is set, uses a fresh temporary `ORBIT_PGLITE_DIR`, and takes `--size 340|5000|50000` (default 340), `--set tuning|heldback|all` (default all), `--rounds N` (default 1; 5 above 340), `--json <path>`. It prints one table overall and one per kind, today beside new, then the tuning questions either side missed. It always passes the held-back ids as `hide`, and `--json` writes totals and per-kind scores only, never `rows`. `runSearchEval` calls `setQuestionContext` only when the goals or projects differ from the previous question's. `new` is `hybridSearchContacts`, which equals today's until Task 9.
- [ ] **Step 5: Move the contact half out of `eval-retrieval.ts`.** Remove the recall@12/@60 scoring, `LEXICAL_FLOOR` and the `--min-recall12`/`--min-recall60` flags. Keep seeding the contacts, because the passage notes hang off them. Update `docs/ARCHITECTURE.md:240` to name both commands.
- [ ] **Step 6: Run everything.**
  - `node --import tsx --test scripts/lib/search-eval/*.test.ts`: PASS.
  - `npm run eval:retrieval`: still passes its passage gate (10/10 found, MRR at least 0.9).
  - `npm run eval:search -- --json scripts/eval-fixtures/people-search-baseline.json`: both columns identical in order scores.
  - `npm run eval:search -- --size 5000`, then `--size 50000` in the background.
- [ ] **Step 7: Write the baseline note:** three tables (tuning and held-back totals; per kind over all 15; time at the three sizes), the machine, and that Neon and real embeddings were not measured.
- [ ] **Step 8: Commit.** `feat(search): npm run eval:search, with today's ranking as the baseline`

### Task 5: The CI gate

**Files:**
- Create: `scripts/smoke-people-search-ranking.ts`
- Modify: `scripts/run-smoke.ts` (`"smoke-people-search-ranking": "pglite"`)

**Interfaces:**
- Consumes: `runSearchEval`, `people-search-baseline.json`.

- [ ] **Step 1: Write the smoke.** 340 people, all 120 questions, one round, no key. One run; score each set by passing its rows to `summarise`. A failure on held-back questions names the set and the number only. Checks, for the tuning set and the held-back set separately:

```ts
t.check(`${set}: best person first is not below today's`, now.overall.bestFirst >= today.overall.bestFirst);
t.check(`${set}: nDCG@10 is not below today's`, now.overall.ndcg10 >= today.overall.ndcg10 - 1e-9);
t.check(`${set}: people found in 12 is not below today's`, now.overall.found12 >= today.overall.found12 - 1e-9);
```

  Then over all 120: each kind's `bestFirst` is not below today's; the new side is not below the recorded floors in `people-search-baseline.json` (Task 10 raises them); and `report.new.maxStatements <= report.today.maxStatements + 1`. No check reads a clock.
- [ ] **Step 2: Prove it can fail.** Temporarily reverse the new side's results and run `npx tsx scripts/run-smoke.ts --only smoke-people-search-ranking`. Expected: FAIL, naming the numbers. Undo it.
- [ ] **Step 3: Run it.** Expected: PASS, in under 60 seconds.
- [ ] **Step 4: Run the suite.** `npm run test:check`, `npm run check:sources`, `npm run test:unit`, `npm test`. Expected: only failures that `origin/main` also has.
- [ ] **Step 5: Commit.** `test(search): gate people search order in CI`
- [ ] **Step 6: Check the targets against the baseline.** If today's ranking already meets a target in the spec's "Done means", or one cannot be reached, stop and reset it with Jason before Task 6.

---

# Pull request 2: the instant ranking

Branch: `claude/people-search-instant`, cut from pull request 1.

### Task 6: Read the request

**Files:**
- Create: `src/lib/search-request.ts`
- Modify: `src/lib/company-name.ts` (gains `LEGAL_SUFFIXES`, moved from `hybrid-search.ts`)
- Test: `src/lib/search-request.test.ts`

**Interfaces:**
- Consumes: `FTS_STOPWORDS` from `search-tokens.ts`, `normalizeCompanyKey` from `company-name.ts`.
- Produces:

```ts
export type RequestWord = {
  text: string;            // as typed, lower case
  stem: string;
  prefix: boolean;         // true when the stem has 4+ letters: match it as a prefix
  alts: string[];          // short forms, e.g. "venture capital"
  orgStem: string | null;  // the stem as company names are stored; null for "inc", "llc"…
};
export type SearchRequest = { words: RequestWord[]; looksLikeName: boolean };
export function parseSearchRequest(query: string): SearchRequest;
export const SHORT_FORMS: Readonly<Record<string, readonly string[]>>;
export const REQUEST_FILLER: ReadonlySet<string>;
```

Rules:
- Lower-case, split on anything that is not a letter or digit in any script, keep accents, drop single letters except in scripts without spaces, drop `FTS_STOPWORDS`, `REQUEST_FILLER` and the two-letter filler `or if so us no up as by`. Keep the first 8 words, one per stem.
- `REQUEST_FILLER` starts as: advice, anyone, anybody, best, connect, contact, contacts, find, help, intro, introduce, introduction, know, looking, meet, need, network, people, person, please, recommend, show, someone, somebody, suggest, talk, want, work, works.
- Stem: strip `ings?|ers?|ors?|ies|es|ed|s` from the end when at least 4 letters remain, otherwise strip a trailing `s`.
- `SHORT_FORMS`, looked up by the word and by its stem: vc, sre, ml, ai, pm, swe, ux, hr, pr, cto, ceo, cfo, coo, vp, phd, rag, plus the everyday pairs reporter and journalist, investor and venture capital, alumni and alum, technology and tech. Add an entry only when it is general English or general work vocabulary, never because one benchmark question needs it.
- If nothing is left, the request is one word: the whole query through `normalizeCompanyKey` (so "AT&T" becomes `at t`), or no words if that is empty.
- `looksLikeName`: 1 to 4 words were typed and none was dropped.

- [ ] **Step 1: Write the failing tests**

| Input | Expected |
|---|---|
| `VCs investing in healthcare AI` | texts `vcs investing healthcare ai`; stems `vc invest healthcare ai`; prefix `false true true false`; `alts` of the first `["venture capital"]` |
| `can you recommend someone for advice on crypto security?` | texts `crypto security` |
| `AT&T` | one word, `text` and `orgStem` both `at t` |
| `Widgets Inc` | `orgStem` of the second is `null` |
| `L'Oréal` | one word `oréal`, `orgStem` `or al` |
| `Tomas Riviera` | `looksLikeName` true |
| `who do I know at Stripe?` | one word `stripe`, `looksLikeName` false |
| `李伟` | one word `李伟` |
| `who can help me?` | one word, the whole phrase (nobody will match it) |
| empty, `???`, spaces | no words |
| a 40-word paste | 8 words |
| `C++ \| 'x' & !y`, `50%`, `a_b` | no `text`, `stem` or `alts` contains `' " \ & \| ! ( ) : * % _ <` or `>` |

- [ ] **Step 2: Run them.** `node --import tsx --test src/lib/search-request.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The file must not import `@/db`.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat(search): read a people search into weighted words`

### Task 7: The scoring statement

**Files:**
- Create: `src/lib/search-words-arm.ts`, `scripts/smoke-search-words-arm.ts` (register as `pglite`)

**Interfaces:**
- Consumes: `SearchRequest`.
- Produces:

```ts
export type WordHit = {
  id: string; closeness: number | null;
  places: number[];      // per request word, 0–1: how well and where it matched
  extra: number;         // best match among chat's extra terms, 0–0.85
  viaText: boolean;      // text or tag
  viaHistory: boolean; current: boolean; leftIn: number | null;
};
export async function wordsArm(userId: string, request: SearchRequest, options: {
  filter: SQL | null;
  credited: number[];           // indexes of words a filter already guarantees
  expansionTerms: string[];     // first 4 are used
}): Promise<{ hits: WordHit[]; weights: number[] }>;   // up to 200 hits, best first; no statement when there are no words
```

This shape was timed on 2026-12-22 (without the filter, credited and extra branches). `any(i)` is the word, its stem and its short forms; `:AB` limits to those labels; `bit(i)` is `1 << i`.

```sql
with hits as (
  select contacts.id, <or of bit(i) where search_tsv @@ any(i)> as said, 0 as tagged, 0 as now_at, 0 as was_at,
         null::int as left_in, contacts.search_tsv @@ <any word>:AB as strong
  from contacts where contacts.user_id = $user and contacts.search_tsv @@ <any word>
  union all
  select ct.contact_id, 0, <bits: lower(t.name) starts with the stem>, 0, 0, null, true
  from tags t join contact_tags ct on ct.tag_id = t.id where t.user_id = $user and <any tag match>
  union all
  select ce.contact_id, 0, 0, case when ce.is_current then h.b else 0 end, case when ce.is_current then 0 else h.b end,
         ce.end_year, ce.is_current
  from contact_experiences ce cross join lateral (select <bits: organisation matches orgStem> as b) h
  where ce.user_id = $user and <any organisation match>
), m as materialized (
  select id, bit_or(said) said, bit_or(tagged) tagged, bit_or(now_at) now_at, bit_or(was_at) was_at,
         bit_or(said | tagged | now_at | was_at) as hit, max(left_in) left_in, bool_or(strong) strong
  from hits group by id
), combos as materialized (select hit, count(*) as people from m group by hit),
w as materialized (             -- d(i) = people matching word i, from combos; total = 0 for a one-word request
  select greatest(0.5, ln(1 + (total - d(i) + 0.5) / (d(i) + 0.5)))::float8 as w(i), …
), top as materialized (        -- stage one: one cheap score per combination of words
  select m.* from m join (select hit, <sum of w(i) where hit has bit(i)> as cheap from combos, w) s using (hit)
  order by cheap desc, m.strong desc, m.id limit 400
)
select …, <place(i)> as f(i), w.*                       -- stage two: where each word matched
from top join contacts c on c.id = top.id and c.user_id = $user, w
order by <sum of f(i) * w(i)> desc, c.closeness desc nulls last, top.left_in desc nulls first, c.id limit 200
```

`place(i)` is the first that applies: exact in A 1.0; exact in B, a tag, or a current job 0.97; exact in C 0.9; stem in A or B 0.9; short form in A or B 0.85; past job 0.85; stem in C 0.81; exact in D 0.7; anything else 0.6; no match 0. Take the highest when several apply.

Notes for the builder:
- Write every tsquery term as a quoted phrase bound as one parameter: `'venture capital':AB` parses to `'venture':AB <-> 'capital':AB`. A stem without `prefix` is matched as itself and itself plus `s`.
- Organisation match is anchored to a word's start: equal, `stem%`, or `% stem%`; without `prefix`, whole words only.
- With a filter: add `allowed as materialized (select contacts.id from contacts where user_id = $user and <filter>)`, join all three branches to it, count `total` from it, and add a branch giving everyone in `allowed` the credited bits. A credited word's place is 1.0.
- The extra terms share one more bit. It never enters `w` or the ordering in stage two. In stage one it adds the smallest `w(i)` for a person missing at least one word.

- [ ] **Step 1: Write the failing smoke.** Seed two accounts, then check:
  - a tag-only and a history-only match each come back with the right place (0.97, 0.97 current, 0.85 past);
  - exact name above exact company, above exact location, above exact notes;
  - "investors" finds "Investor"; "VCs" finds "Venture Capital Partner" at 0.85; "art" does not find "Startup Ventures" or "Artisan Labs";
  - a rarer word gets a larger weight, and a word nobody matches still has a weight;
  - **450 people whose notes say "stripe" and 5 who work there, the 5 inserted last: all 5 are in the first 5** (Review Focus 2);
  - with filter "Toronto" and word 1 credited, a Toronto contact with nothing else is returned with `places[1] === 1`, and nobody outside Toronto is;
  - an extra term sets `extra` and leaves `places` and `weights` unchanged;
  - every input in the last row of Task 6's table resolves without an error (Review Focus 1);
  - the second account's contacts, tags and jobs change neither hits nor weights.
- [ ] **Step 2: Run it.** `npx tsx scripts/run-smoke.ts --only smoke-search-words-arm`. Expected: FAIL.
- [ ] **Step 3: Implement `wordsArm`.** Read rows with `rowsOf`, never `result.rows`.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat(search): weigh text, tag and work-history matches in one statement`

### Task 8: Fit and order

**Files:**
- Create: `src/lib/search-fit.ts`
- Test: `src/lib/search-fit.test.ts`

**Interfaces:**
- Consumes: `SearchRequest`.
- Produces:

```ts
export type Candidate = {
  id: string; places: number[]; extra: number;
  likeness: number;             // nameLikeness, 0 when the request does not look like a name
  similarity: number | null;    // meaning match
  closeness: number | null; goalMatch: number;
  tieRank: number;              // position in today's merged order
};
export function fitOf(c: Candidate, weights: number[]): number;
export function contextCap(weights: number[]): number;
export function orderCandidates(cs: Candidate[], weights: number[], useContext: boolean): Array<{ id: string; fit: number; score: number }>;
export function nameLikeness(query: string, name: string): number;
export type PersonText = { title?: string | null; company?: string | null; school?: string | null; industry?: string | null;
  location?: string | null; howMet?: string | null; aiSummary?: string | null; notes?: string | null; tags?: string[] };
export function goalMatch(person: PersonText, goals: SearchRequest[], request: SearchRequest): number;
```

The algorithm (starting constants; Task 10 may tune them within the rules):

```
words   = Σ places[i]·w[i] / Σ w            0 when there are no words
          + extra·w[j] / Σ w                j = the heaviest word with places[j] = 0, if any
named   = 0.98 × likeness if likeness ≥ 0.6, else 0
base    = max(words, named)
meaning = clamp((similarity − 0.25) / 0.45, 0, 1)
fit     = base + (1 − base) × 0.5 × meaning
cap     = min(0.12, 0.99 × 0.6 × min(w) / Σ w)     0.6 is the weakest possible match; 0.12 when there are no words
score   = fit + cap × (⅔ × goalMatch + ⅓ × closeness / 100)
order   = score desc, tieRank asc, id asc
```

`nameLikeness`: strip accents, lower-case. 1 when equal; 0.95 when the name, or any word in it, starts with the whole query (2+ characters); otherwise each query word takes its best letter-pair (Dice) match among the name's words, averaged. `goalMatch`: for each goal or project, drop words whose stem is in the request, then matched ÷ min(3, words left); the best one counts.

- [ ] **Step 1: Write the failing tests**

```ts
const w = [4, 2, 1];
const person = (over: Partial<Candidate>): Candidate =>
  ({ id: "x", places: [0, 0, 0], extra: 0, likeness: 0, similarity: null, closeness: null, goalMatch: 0, tieRank: 0, ...over });

test("a rarer word counts for more", () =>
  assert.ok(fitOf(person({ places: [1, 0, 0] }), w) > fitOf(person({ places: [0, 1, 1] }), w)));
test("full context never beats one more matched word", () => {
  const close = person({ id: "close", places: [1, 1, 0], closeness: 100, goalMatch: 1 });
  const better = person({ id: "better", places: [1, 1, 0.6] });
  assert.equal(orderCandidates([close, better], w, true)[0].id, "better");
});
test("context never exceeds 0.12", () => assert.equal(contextCap([1]), 0.12));
test("meaning only raises fit, and alone stays below a full match", () => {
  const full = person({ places: [0.6, 0.6, 0.6] });
  assert.ok(fitOf({ ...full, similarity: 0.1 }, w) === fitOf(full, w));
  assert.ok(fitOf(person({ similarity: 1 }), w) < fitOf(full, w));
});
test("an extra term stands in for one word and adds nothing to a full match", () => {
  assert.ok(Math.abs(fitOf(person({ places: [0, 1, 1], extra: 0.85 }), w) - (0.85 * 4 + 3) / 7) < 1e-9);
  assert.equal(fitOf(person({ places: [1, 1, 1], extra: 0.85 }), w), 1);
});
test("a name with a typo in every word still finds its person", () => {
  assert.ok(nameLikeness("Tomaz Riviera", "Tomás Rivera") >= 0.6);
  assert.ok(nameLikeness("Ada Lovelase", "Ada Smith") < 0.6);
  assert.equal(nameLikeness("ad", "Ada Lovelace"), 0.95);
});
```

  Also: equal scores fall back to `tieRank`, then id; with `useContext` false, closeness and goals change nothing; no words and no meaning gives fit 0 without NaN; `goalMatch` ignores a word the request already has.
- [ ] **Step 2: Run them.** `node --import tsx --test src/lib/search-fit.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The file must not import `@/db`.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat(search): fit score and capped context nudge`

### Task 9: Use it in `hybridSearchContacts`

**Files:**
- Create: `src/lib/search-context.ts`
- Modify: `src/lib/hybrid-search.ts`, `src/lib/chat-lanes.ts:127`, `src/lib/email-intel/rank.ts:141`, `scripts/smoke-hybrid-search.ts`

**Interfaces:**
- Consumes: Tasks 6–8.
- Produces:

```ts
// search-context.ts: one statement; the 5 newest active goals and the 10 most recently active projects (title + topics)
export async function loadSearchContext(userId: string): Promise<SearchRequest[]>;

// hybrid-search.ts
HybridSearchOptions.context?: false | (() => Promise<SearchRequest[]>);   // default: loadSearchContext
HybridSearchOptions.onInstant?: (ids: string[]) => void;                  // used by Task 11
RankedContact.fit?: number;                                               // 0–1, not rescaled
```

How it fits together:
- Start the context read first, then `wordsArm`, the name arm and the meaning arm together. `ftsArm` and `experienceArm` go; `trigramArm` also returns `full_name`, `preferred_name` and `company` (likeness is the best of the three); `semanticArm` also returns the similarity.
- `credited`: a request word that appears, by stem, in any filter value the caller passed.
- `fuse` stays, for `rrfScore`, `matchedArms` and `tieRank`. `viaText` is `fts`; `viaHistory` is `experience`, ordered current first, then latest departure, as today.
- Take the best `max(limit * 2, 40)` by fit, then closeness. Hydrate them (adding `closeness`, with the filter applied again as today), compute `goalMatch`, order, cut to `limit`.
- After the arms finish, wait at most `CONTEXT_WAIT_MS = 50` for the context read. Late or failed means no goals.
- `relevance` is worked out after `applyNameMatchPolicy`, because that moves name matches up: the first row is 1, and each row below is its score ÷ the first row's score, capped at the row above it. The recall guard scales its backfill as it does now, and its second run reuses the first run's context read.
- Call `onInstant` once, when the words and name arms are in and before the meaning arm and context: ids by fit, then the closeness part of the nudge.
- `chat-lanes.ts` and `email-intel/rank.ts` pass `context: false`.

- [ ] **Step 1: Add failing checks to `smoke-hybrid-search.ts`:**
  - someone matching both words of "fintech toronto" ranks above two people matching one each;
  - a tag-only match is found, and its `matchedArms` is `["fts"]`;
  - of two equal designers, the one matching an active goal is first; with `context: false` the order is by id;
  - a rejected context read, and one that never settles, both return results;
  - `fit` is set, the top `relevance` is 1 and it never rises, including for the one-word search "ada" where "Adam Stone" and the company "Ada" both match;
  - `who can help me?` returns `[]` without an embedding (Review Focus 3);
  - an account with no goals and contacts holding only a name finds "Zoë Ångström" and "李伟" first when typed as stored (Review Focus 4 and 5);
  - `onInstant` fires exactly once, before a pending embedding resolves;
  - a filtered search that triggers the recall guard reads goals once.
- [ ] **Step 2: Run it.** `npx tsx scripts/run-smoke.ts --only smoke-hybrid-search`. Expected: the new checks FAIL.
- [ ] **Step 3: Implement,** then run it again. Expected: PASS, old checks included.
- [ ] **Step 4: Run every smoke that pins search,** splitting them across parallel shells: `contact-search-rank`, `contact-profile`, `contacts-search-enrichment`, `contacts-search-paging`, `latency-depth`, `page-budgets`, `email-intel-search-chat` and the other `email-intel-*`, `chat-lanes`, `chat-retrieval`, `chat-pipeline`, `people-search-ranking`. An expected order may change only with a one-line reason in the smoke and in the pull request. Filters, tenant scoping, name-first and statement ceilings may not change.
- [ ] **Step 5: Commit.** `feat(search): rank people by how much of the request they match`

### Task 10: Tune, time and lock the result in

**Files:**
- Modify: constants in `search-fit.ts`, `search-words-arm.ts` and `search-request.ts`; `scripts/eval-fixtures/people-search-baseline.json`; `docs/ARCHITECTURE.md` (the search section)
- Create: `docs/audits/2026-12-22-people-search-ranking.md`

- [ ] **Step 1: Tune on the tuning set only.** `npm run eval:search -- --set tuning`. Change constants, filler or short forms, one at a time, keeping a change only if no kind falls.
- [ ] **Step 2: Run the held-back set once.** `npm run eval:search -- --set heldback`. Targets: best person first at least 80% and at least 20 points above today's; nDCG@10 at least 0.85. Over all 15 per kind (`--set all`): no kind worse than today. If one is missed, one more round of step 1 is allowed, on tuning questions only. Then stop and bring Jason the numbers.
- [ ] **Step 3: Time it** at 340, 5,000 and 50,000 with `--rounds 5`, one size at a time. Target: median and p95 no higher than today's in the same run, at every size. If missed, remember the account's contact count in memory for 60 seconds, which removes one count per search. If still missed, stop and bring Jason the numbers.
- [ ] **Step 4: Record how production differs.** Local PGlite runs one statement at a time; Neon runs today's word and history statements side by side. In a timing probe of five searches, against today's two added together, the new statement was between 17 ms faster and 6 ms slower at 5,000 people, and at 50,000 it was faster on three, level on one and 23 ms slower on one. Against the slower of the two alone, which is closer to Neon, it was 7–25 ms slower at 5,000, and between 137 ms faster and 116 ms slower at 50,000. The note must say this has not been measured on Neon. Measuring it needs a throwaway Neon branch with made-up people, and Jason's yes first.
- [ ] **Step 5: Raise the floors** in `people-search-baseline.json` to the new scores. Run `npx tsx scripts/run-smoke.ts --only smoke-people-search-ranking`. Expected: PASS.
- [ ] **Step 6: Write the note:** order and speed tables, every constant changed and why, every smoke expectation changed and why, what was not measured.
- [ ] **Step 7: Commit.** `perf(search): tune the people ranking and raise its CI floor`

### Task 11: The ranked first list on Contacts

**Files:**
- Modify: `src/lib/contact-ranking.ts`, `src/lib/contacts-page-query.ts`, `src/lib/contacts-page.ts`, `src/app/(clerk)/(app)/(main)/contacts/page.tsx`
- Test: `scripts/smoke-contacts-search-enrichment.ts`, `scripts/smoke-latency-depth.ts`

**Interfaces:**
- Consumes: `onInstant`.
- Produces:

```ts
// contact-ranking.ts: shared while in flight, exactly as rankContactsShared is today
export type RankRun = { instant: Promise<string[]>; final: Promise<RankedContact[]> };
export function startContactRanking(userId: string, query: string, limit: number, options?: { embedTimeoutMs?: number }): RankRun;
// rankContactsShared(...) becomes startContactRanking(...).final

// contacts-page-query.ts
ListContactsPageOptions.instant?: () => Promise<string[]>;
LexicalPageRef.shown?: readonly string[];   // rows on screen that are NOT literal matches
// contacts-page.ts
ContactsPage.rankedFirst?: boolean;
```

Rules:
- `instant` never rejects. It resolves to `[]` if the run fails or ends without calling `onInstant`.
- In lexical mode, when the literal page has no rows and `instant` is given: await it, then run `selectPage` once with `inArray(contacts.id, ids)`. The account's other filters still apply. Set `rankedFirst: true`, `searchPending: true`, `lexicalOverflow: false`, no labels. If nobody comes back, return the empty page as today.
- `shown` only decides which rows the enrichment sends. The final page is still built from literal ids plus ranked ids, so `ids` stays empty here.
- `page.tsx` starts one run and gives it to both calls, so ranking never runs twice: `instant: () => run.then((r) => r.instant)` for the page, `rank: () => run.then((r) => r.final)` for the enrichment. Same trimmed query, limit 80, `ENRICHMENT_EMBED_TIMEOUT_MS`.

- [ ] **Step 1: Write the failing checks.** In `smoke-contacts-search-enrichment.ts`:
  - "fintech new york" where nobody matches both words literally: the first page is not empty, `rankedFirst` is true, no row has a `matchReason`;
  - after `mergeSearchEnrichment` the list equals the one-shot page exactly;
  - `enrichment.rows` holds no row in `shown`;
  - an early row missing from the final order is gone after the merge;
  - a search with literal matches returns the same first page as without `instant`, and never calls it;
  - a filter that excludes every ranked person still gives an empty first page;
  - a ranking that rejects gives an empty first page, not an error;
  - page and enrichment together run the ranking once.

  In `smoke-latency-depth.ts`: a new path, first page with an empty literal list, the ranking run started first as `page.tsx` does, ceiling 2. The existing three ceilings (1, 4, 3) stay.
- [ ] **Step 2: Run both.** Expected: the new checks FAIL.
- [ ] **Step 3: Implement,** then run both again plus `contacts-search-paging` and `action-user-scope`. Expected: PASS.
- [ ] **Step 4: Look at it.** Start this worktree's own dev server on an unused port with `DATABASE_URL`, Clerk, Stripe and AI keys blank and a temporary `ORBIT_PGLITE_DIR`, and confirm from the process path that it is this worktree. On `/contacts`, search several words that no one person matches literally: people appear before the count does, nothing flashes empty, and a row under the pointer stays put. Take a screenshot.
- [ ] **Step 5: Run the full suite** as in Task 5, step 4, and `npm run build`.
- [ ] **Step 6: Commit.** `feat(contacts): show ranked people first when nobody matches every word`

---

# Pull request 3: chat

**Do not start until PR 889 (`codex/orbit-network-strategy`) is merged or closed, and Jason has supplied a funded AI key.** Branch: `claude/people-search-chat`, cut from `main` after pull request 2 is merged. If PR 889 merged, build on its compact ranking (`shortlist`) and keep its strategy lanes working. If it closed, bring over that piece, `scripts/judge-strategy-blind.ts` and `strategy-coverage-eval.json`. Re-read both chat files first: the line numbers here are from `e7648549e`.

### Task 12: Is the order already clear?

**Files:**
- Create: `src/lib/chat-order-clear.ts`
- Test: `src/lib/chat-order-clear.test.ts`

**Interfaces:**
- Produces: `CLEAR_FIT = 0.6`, `CLEAR_BAND = 0.15`, `export function isOrderClear(candidates: ReadonlyArray<{ fit?: number }>): boolean`

- [ ] **Step 1: Write the failing tests.** Clear: top 0.6 with 12 people at 0.45 or above, the top one included. Not clear: top 0.59; 13 people at 0.45 or above; an empty list; a missing `fit` on the first person.
- [ ] **Step 2: Run, implement, run.** `node --import tsx --test src/lib/chat-order-clear.test.ts`. Expected: FAIL, then PASS. Compare with a small tolerance (1e-9) so 0.6 − 0.15 counts as inside.
- [ ] **Step 3: Commit.** `feat(chat): decide when search order is already clear`

### Task 13: A smaller, faster AI step

**Files:**
- Modify: `src/lib/chat-retrieval.ts` (`rerankCandidatesWithEngine`, constants)
- Test: `scripts/smoke-chat-retrieval.ts`, `scripts/smoke-ai-guardrails.ts`, `scripts/smoke-jev-client.ts`

**Interfaces:**
- Produces: `RANK_BUDGET_MS = 1000`, `AI_RANK_POOL = 24`, and a new last parameter `goals: string[] = []` on `rerankCandidatesWithEngine`. Its return type does not change.

- [ ] **Step 1: Write the failing checks** with stub engines:
  - given 60 candidates, either engine sees the first 24;
  - a flash reply `{"ids":["c03","c01"]}` gives c03, c01, then search order up to 12, with no repeats, engine `llm`;
  - more than six ids, an unknown id only, an empty list, or broken JSON gives search order, engine `search`;
  - a Jev account never calls the flash model, even when Jev fails or is late;
  - an engine that never answers returns search order within 1,100 ms, and its signal is aborted;
  - the caller's own abort also cancels it;
  - the request contains the goals, as data, through the same sanitising as contact text;
  - 12 or fewer candidates call nothing.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Prompt and limits from PR 889: `maxOutputTokens: 96`, "up to six exact candidate IDs in best-first order, no scores or explanations". Remove the score-parsing path, `MIN_LLM_RERANK_MS` and the second-engine fallback once nothing uses them. Radar and other callers of the decision catalogue keep their own limits.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `perf(chat): rank 24 people in one second or keep search order`

### Task 14: Skip the step, and start searching early

**Files:**
- Modify: `src/lib/chat-context.ts` (`retrieveRankedContacts`)
- Test: `scripts/smoke-chat-context.ts`, `scripts/smoke-chat-pipeline.ts`

**Interfaces:**
- Consumes: `isOrderClear`, `rerankCandidatesWithEngine(…, goals)`.
- Produces: `ranking: { outcome: "clear" | "jev" | "llm" | "search" | "none"; ms: number }` on what `retrieveRankedContacts` returns and on the prepared context. `none` means the question did not need ranking.

How the head start works:
- As soon as the question arrives, start `hybridSearchContacts({ query: q, embedding, limit: CANDIDATE_POOL })`, sharing one embedding promise with the existing step. `getQueryEmbedding` does not merge calls in flight, so calling it twice would pay twice.
- Use the result when the search text equals `q`, no filter list has a value, and the question is not `open` or `isOrderClear` is true. Otherwise search again exactly as today.
- A failed head start is ignored. When the caller leaves, nothing new starts.

- [ ] **Step 1: Write the failing checks:**
  - a clear open question runs one search, calls no ranking model, and has no "rank" step in its trail; `outcome` is `clear`;
  - an unclear open question runs the second search and ranks;
  - a rewritten follow-up, and a question with a filter, each use the second search's people;
  - a failed head start gives the same answer as no head start;
  - the question's embedding is requested once;
  - a prep question never uses a rewrite, as today.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `smoke-chat-pipeline.ts` asserts the source text of the first `Promise.all`; keep that shape, or change the assertion and give the reason in the smoke.
- [ ] **Step 4: Run** both smokes, `chat-lanes`, `chat-persist`, `chat-evidence`, and the full suite. Expected: PASS.
- [ ] **Step 5: Commit.** `perf(chat): start searching at once and skip ranking when the order is clear`

### Task 15: Prove it with a key

**Files:**
- Modify: `scripts/eval-search.ts` (`--keys`, `--save-embeddings`), `scripts/eval-ai.ts`, `scripts/lib/eval-ai-tasks.ts`, `scripts/smoke-people-search-ranking.ts`
- Create: `scripts/eval-fixtures/people-search-embeddings.json`, `docs/audits/<date>-people-search-chat.md`

Keys are read the way `eval-ai.ts --keys-from` reads them. Never print, log or commit one. Before the first run, tell Jason the expected cost and wait for a yes.

- [ ] **Step 1: Score meaning matches.** `npm run eval:search -- --keys --save-embeddings`. It embeds the 340 people and 120 questions, scores both rankings with meaning on, reports cost, and saves each vector as its first 256 numbers, re-scaled to length 1, one byte each, base64. Tune `0.45` and `0.5` in the meaning lines of Task 8 on the tuning set only.
- [ ] **Step 2: Add the saved vectors to the CI smoke** as a second pass with the same checks as Task 5. Expected: PASS without a key.
- [ ] **Step 3: Report the ranking step from `eval-ai.ts --task chat`:** `rankP50Ms`, `rankMaxMs`, and the share of unclear questions where AI answered in time, over every `open` question with more than 12 candidates, a skip counted as its real time, Jev and flash accounts separately. Targets: median under 300 ms, never over 1 s.
- [ ] **Step 4: If AI answers in time on fewer than 80% of unclear questions,** lower `AI_RANK_POOL` to 16, then 12, and measure again. If it still misses, stop and bring Jason the numbers. Do not raise the 1 s cap.
- [ ] **Step 5: Time the first word** on clear questions: this branch and `main`, `--task chat --network large --runs 3`, alternated. Target: `firstTokenP50Ms` lower than `main`'s.
- [ ] **Step 6: Run the blind comparison** on the 40 questions in `strategy-coverage-eval.json`: `main` against this branch, each pair judged twice in opposite orders by one model, named in the report. Target: at least as many wins as losses.
- [ ] **Step 7: Write the note** with every number above, the cost, and what was not measured.
- [ ] **Step 8: Commit.** `test(search): with-key results, saved meaning vectors and the blind chat comparison`

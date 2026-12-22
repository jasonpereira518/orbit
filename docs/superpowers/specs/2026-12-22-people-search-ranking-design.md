# People search: best person first, fast

Date: 2026-12-22. Status: approved by Jason on 2026-12-22, with two additions he asked for: a ranked
first list on Contacts, and a head start for chat's search. Written against main at `e7648549e`.

Items marked **(call)** were decided by the author, not by Jason. They are open to correction.

## Intent

Jason asked for the people-search benchmarks to be revised so search is "more powerful and
faster" and can "suggest the best people ranked". Asked what best means, he said: "the most
contextually relevant at the top and as fast as possible."

So this is two things that ship in order: a benchmark that measures order and speed, and a
new ranking that has to beat today's on it.

Scope is people already in the user's network: Contacts search, the ask bar, chat, the v1 API
and the MCP `search_contacts` tool. **(call)**

## What exists today (verified in code, and measured)

- `hybridSearchContacts` (`src/lib/hybrid-search.ts`) runs four arms (words, name similarity,
  meaning, work history) and merges them by position only (`fuse`, unweighted RRF). How *much*
  of the request someone matched is lost in the merge.
- The word arm orders by `ts_rank_cd`, which ignores how rare a word is. Matching only
  "healthcare" counts about as much as matching the whole of "VCs investing in healthcare AI".
- `search_tsv` uses the `simple` config: exact word forms only. "investors" does not match
  "investor". `contentTokens` also drops words under 3 letters, so "AI" and "ML" vanish.
- `search_tsv` has four weight labels: A name; B company, school, title; C email, location, how
  met, industry, opportunities; D summary and notes.
- No ranking arm reads tags. They work as a filter, and Contacts' literal search matches them by
  prefix, but a tag never affects order.
- Closeness only breaks ties in the word arm. Goals and projects are not used.
- Chat (`retrieveRankedContacts` in `src/lib/chat-context.ts`) sends up to 60 candidates to an
  AI ranking step (`rerankCandidatesWithEngine`) on every `open` question with more than 12
  candidates, with a 4 s budget.
- `scripts/eval-retrieval.ts` tests 17 questions over 16 people and checks only whether the
  right people appear in the top 12. Taking 12 of 16 at random would score about 75%; its pass
  mark is 79.2%. It is not run in CI and does not measure order or speed.

Measured on 2026-12-22, local PGlite, made-up people, no AI keys (so no meaning arm):

| About 320 people | Today | Coverage score | + word forms, tags, 2-letter words | + short forms (VC, ML, SRE) |
|---|---|---|---|---|
| Best person first, the 17 existing questions | 11 | 13 | 15 | 15 |
| Best person first, 16 new questions | 8 | 10 | 14 | 16 |
| nDCG@10, the 16 new questions | 0.602 | 0.740 | 0.906 | 0.989 |

The 16 questions were written before any scorer ran, but by the same author as the scorer and
the short-forms list, so the last column flatters. The held-back questions below exist to fix
that.

| Word arm alone, median ms, 3 queries | Today | New score, one pass | New score, two stages |
|---|---|---|---|
| 5,000 people | 53–124 | 71–87 | 57–61 |
| 20,000 people | 177–463 | 166–343 | 102–182 |

Both new versions include field weights and tags. "Two stages" scores everyone cheaply, then
applies field weights to the best 400. An earlier version without weights or tags was faster
still, but is not what will ship.

Not measured: anything on Neon, with real embeddings, or with a live AI ranking step.

## Goals

1. The person who best fits the request is first, with or without an AI key.
2. The user's active goals and projects decide between people who fit about equally well. In
   chat, a follow-up is understood from the earlier turns.
3. Search is no slower than today at any network size, and chat stops waiting on AI ranking
   when the order is already clear.
4. One command reports order and speed together, and CI fails when order gets worse.

## Non-goals

- Find people (people outside the network, via web research).
- New screens, or changing how results look. Existing "Matched via…" labels stay.
- Learning from clicks. Orbit records no result clicks today, and collecting them is a privacy
  decision of its own.
- A new search engine or service, or a change to the `search_tsv` column.
- Meaning matches in the v1 API and MCP tool, which use none today. They get the new order.
- One- and two-letter searches on the Contacts page. They stay literal lookups, so "VC" typed
  there is unchanged; it works in the ask bar and chat.

## Anti-goals (would make this a failure even if it works)

- A close friend outranking a better fit. Closeness settles near-ties and nothing else.
- A higher benchmark score from tuning to the questions.
- Typing in search feeling slower, or results jumping around more than today.
- Accounts without an AI key getting a worse search than they have now.

## Constraints

- `hybridSearchContacts` keeps its existing options and `RankedContact` its existing fields. Both
  may gain optional ones. `relevance` keeps its meaning (0–1, the top row is 1, never rising down
  the list), because email ranking turns it into points and the API returns it.
- One-word lookups keep `applyNameMatchPolicy`: name matches first.
- The Contacts page loads in two steps and is exact only because every sort leads with the name
  tier (`contactsOrderBy`). That stays.
- Contacts' literal search (`contactSearchCondition`) does not change. When it finds anyone, the
  first list is the same as today and just as fast; "First list on Contacts" below covers when it
  finds nobody. The ranked list holds at most 80, so when more than 80 people match only by word form
  the total undercounts. **(call)**
- Explicit filters stay hard: filtered matches come before backfill, as today.
- Every statement binds `user_id` as a literal (see the note on `experienceExists`).
- PGlite has one connection and no pgvector; the meaning arm uses the in-memory fallback there.
- The ranking never throws on a missing key, a slow embedding or an AI failure. It falls back.
- No real contact data in fixtures. Everyone is made up.
- Draft PR 889 (`codex/orbit-network-strategy`) edits `chat-context.ts` and
  `chat-retrieval.ts`. Steps 1 and 2 below stay out of both files.

## Approaches

| | Speed | Order | Trade-off |
|---|---|---|---|
| Instant only | A few ms | Good on clear requests | Weaker on subtle questions |
| AI on everything | 1–4 s per search | Best judgement | Costs money each time, needs a key, cannot keep up with typing |
| **Instant plus AI (Jason's pick)** | Instant everywhere, up to 1 s more in chat when it is close | Near the best | Two ranking steps to maintain |

Why this one: speed almost everywhere, and PR 889's trials support a *light* AI step. Dropping AI
ranking from chat lost 4 to 11 against full ranking. A compact version (the model names up to six
people, search order fills the rest) then beat full ranking 8 to 2, with 8 ties and 22 split
verdicts, and answers finished 23% sooner.

## The design

### 1. The benchmark (ships first, changes nothing in the product)

`npm run eval:search`, a new script. The contact half of `eval-retrieval.ts` moves into it; the
note-passage half stays where it is, with its own gate.

**Networks.** Generated deterministically from the existing fixture people plus look-alikes:

- 340 people for order. This is what CI runs.
- 5,000 and 50,000 people for speed, run by hand.

The look-alikes are deliberately hard: people who match one word of a request, the right role in
the wrong city, a past job at the right company, a company and a person who share a name.

**Questions: 120, in eight kinds of 15.** **(call)**

| Kind | Example |
|---|---|
| Name, including typos and partial | "Tomas Riviera" (stored as "Tomás Rivera") |
| Company, school or place | "who do I know at Stripe?" |
| Several conditions at once | "product managers in New York" |
| Topic or expertise | "crypto security expert" |
| Different words for the same thing | "VCs", "SREs", "reporters" |
| Only in the notes | "who keeps bees?" |
| Same question, different goal or project | "who should I talk to about design?" |
| Equal fits, one closer | "data analyst in Austin" |

Each right answer is graded: 3 exactly right, 2 a good answer, 1 partly fits; anyone unlisted
is 0. "Best person first" means a person with the question's highest grade is first.

**Held-back questions.** 80 are for tuning and 40 (five per kind) are held back in a separate
file, written by someone or something that has not seen the scorer. For those the script prints
totals and per-kind totals, never individual questions. If a held-back question is ever looked at
to change the ranking, it moves to the tuning set and is replaced.

**What it reports**, for today's ranking and the new one side by side, overall and per kind:

- best person first (share of questions)
- nDCG@10: how good the whole top ten is, weighted towards the top
- right people found in the top 12
- time: median and p95, old and new alternated in the same run

**Today's ranking is kept as a frozen copy** under `scripts/lib/`, the way
`legacy-contacts-page.ts` is, so the comparison always runs against the same thing.

**Two ways to run it:**

- *Without keys*, in CI, as a smoke script at 340 people. It gates on the three order numbers,
  on no kind falling, and on the number of SQL statements per search. It does not gate on
  milliseconds: timings on shared machines are too noisy.
- *With a key*, by hand. It also covers the meaning arm and the AI step, and reports cost.
  One such run saves the embeddings of the made-up people and questions as a compact fixture, so
  CI can test meaning matches afterwards without a key.

### 2. Instant ranking (every surface)

The arms still find candidates. What changes is how they are scored.

**Fit (0–1): how much of the request this person accounts for.**

- *The request* is the search text: in chat, the follow-up as rewritten to stand on its own.
  Split it into its meaningful words, keeping two-letter words that are not filler. Request
  phrasing ("advice", "recommend", "help me") counts as filler. Any one word is enough to be a
  candidate, for one- and two-word searches too.
- *Rarity.* Each word is weighted by how few people in this network match it. A word found only in
  tags or work history counts there, never as missing. Every word keeps a minimum weight, so none is
  worthless.
- *Form.* Exact beats a shared word stem (query-side prefix match, so no column change), which beats
  a known short form (a small fixed list: VC, SRE, ML, PM and similar). Accents still have to be
  typed, except in names, where the name rule below covers them.
- *Place matched.* The four `search_tsv` labels, in order A, B, C, D. Tags count like B. Work
  history counts like B for a current job, less for a past one.
- *Words fit* = matched weight ÷ total weight. Words that match nobody stay in the total. That
  cannot change the order, and it stops a half-understood request from looking certain.
- *Names.* When the request looks like a person's name or a company, the name-similarity arm
  sets a floor under fit, so a typo in every word still finds the right person first.
- *Chat's extra search terms.* A synonym chat supplies can stand in for one unmatched word, at
  short-form strength. It never enlarges the total. A place or company word that chat turned into
  a filter counts as matched for everyone who passed the filter, so a Toronto contact gets credit
  for "Canada".
- *Meaning* similarity, when an embedding is available, can only raise fit, never lower it, and
  cannot alone reach the fit of someone who matches the whole request.

**Context: a small nudge on top of fit.**

- Goals and projects: how well the person matches the words of the user's five newest active
  goals and active projects.
- Closeness, using the existing materialized score. It already counts how recently and how often
  you spoke, when that was logged. `last_interaction_at` is not used directly: it is filled in with
  today's date when a contact is created, so fresh imports would look recent.
- **The rule:** all context together is always worth less than matching one more word of the
  request. So the cap is worked out per request from its lightest word, and is never above 0.12:
  up to two thirds for goals and projects, one third for closeness. **(call)**
- Goals and projects are read in one extra statement beside the arms. If it fails or is late, the
  search returns without it.
- Email ranking and chat's lookup of one named person turn context off.

Equal totals fall back to today's merged order, then id, so results are stable.

**Speed.** Score in two stages: count and weigh words for everyone who matched, then apply field
weights to the best few hundred. That is the version measured above. A search may issue at most
one more SQL statement than today.

`RankedContact` gains an optional `fit`, the absolute number, because `relevance` is rescaled so
the top row is always 1 and step 3 needs to know how good the best match really is.

**First list on Contacts (added by Jason).** The literal search needs every word to match, so
"fintech people in New York" usually paints an empty list and fills in later. When the literal
search finds nobody, the first list is now the instant ranking, without waiting for the meaning
match. That ranking already runs beside the page, so it costs one short read. It uses fit and
closeness; goals, projects, meaning matches and the exact total arrive with the enrichment, as
today. The final list is the same either way. **(call: only when the literal list is empty)**

### 3. AI only when it is close (chat)

AI ranking still runs only for `open` questions with more than 12 candidates. It is now skipped
when the instant order is already clear.

- **Clear** means the top person's fit is at least 0.6 and no more than 12 people are within 0.15
  of it. In plain words: someone fits well, and everyone nearly as good already makes the 12 that
  the answer reads. Starting values, tuned on the tuning questions. **(call)**
- When it is not clear, AI sees the top 24 rather than 60. **(call)**
- *Accounts with Jev* use Jev alone. It scores each of the 24, as it does now.
- *Everyone else* uses the flash model in PR 889's compact shape: it names up to six ids in order,
  and the instant order fills the rest of the 12.
- The user's active goals go into the AI ranking request, which does not see them today. **(call)**
- The whole step has 1 s. Past that, the call is cancelled and the instant order is used. There is
  no second engine to fall back to inside that second.
- The step trail stays honest: it says when AI ranked, and claims no ranking when it was skipped.

**Head start (added by Jason).** Chat searches on the question as typed while the AI is still reading
it, using the question's own embedding. That result is used when all of these hold:

- the reading did not rewrite the question,
- it found no filters, and
- for an `open` question, the order is clear.

Otherwise the search runs again as it does today, and the head start is thrown away. So a clear
question skips the second search, the wait for a second embedding, and the AI ranking. **(call: the
three conditions)**

**Main risk.** 1 s may be too short for the flash model. PR 889 gives its compact step 2.1 s, with
60 candidates; 24 candidates in 1 s has not been measured. The benchmark reports how often AI
answers in time. If that is under 80%, first shrink the candidate list. If it still misses, stop
and bring Jason the numbers; do not raise the cap quietly.

## Done means

Measured on the held-back 40 questions unless stated.

| | Target |
|---|---|
| Best person first, no key | at least 80%, and at least 20 points above today's |
| nDCG@10, no key | at least 0.85 |
| Any single kind of question, over all 15 | not worse than today |
| Search time at 340, 5,000 and 50,000 people | median and p95 no higher than today's in the same run |
| Contacts, first list when someone matches every word | same people, no slower |
| Contacts, first list when nobody does | ranked people instead of an empty list, before the final list |
| Chat ranking step | median under 300 ms, never over 1 s |
| Chat, time to the first word on clear questions | lower than today's in the same run |
| Chat answers, blind comparison with today's | at least as many wins as losses |

The chat ranking step is timed over every `open` question with more than 12 candidates in the
blind set, Jev and flash accounts reported separately. A skip counts as the time it took, close to
0. So on flash accounts, more than half of those questions must be clear enough to skip.

If the first baseline shows a target is already met by today's ranking, or cannot be reached,
say so and reset it with Jason before building step 2. **(call)**

## Order of work

Three pull requests, each useful and reversible alone. **(call)**

1. **Benchmark**, with today's scores recorded as the baseline.
2. **Instant ranking**, replacing the merge inside `hybridSearchContacts`, and the ranked first list
   on Contacts.
3. **Chat's AI step and head start.** Starts only once PR 889 is merged or closed, because both
   change the same functions. If it merged, build on its compact ranking. If it closed, bring over
   that piece.

The blind chat comparison in step 3 reuses PR 889's judge script and its newest set,
`strategy-coverage-eval.json`. Neither side of this comparison will have been tuned on it. The
judge is fixed to an OpenAI model today; it may be switched to whichever provider has credit, as
long as one model judges everything and the report names it.

## Needed from Jason

A funded AI key for the with-key runs (meaning matches, AI ranking and the blind comparison).
Steps 1 and 2 can be built and shipped without it, with meaning matches reported as untested.
Step 3 cannot be finished without it.

## Left to the builder

- Exact SQL, and whether scoring is finished in SQL or in TypeScript, as long as the best
  candidates survive the arm's limit.
- The exact fit formula, field weights, minimum word weight and stemming rules within the rules
  above.
- The contents of the short-forms list, as long as entries are general and not lifted from the
  benchmark questions.
- File layout, names, fixture format, and which existing smoke tests need their expected order
  updated. Each such change needs a reason in the PR.

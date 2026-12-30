# Contacts search: first results fast, complete results unchanged in content — 2026-12-14

Replaces the closed #747 (which made `/contacts?q=` lexical-only and dropped the count).
Nothing is removed: hybrid ranking, meaning and work-history matches, "Matched via…" labels,
relevance order, the exact count and the analytics result count all stay.

## How it works

1. **First results** — `listContactsPage(…, { search: "lexical" })`: the literal matches in the
   order the full search uses, in ONE statement (tags ride in the page query; no ranking or count
   in front of it). Queries under 3 characters were never ranked and are final here.
2. **Complete results** — `enrichContactsSearch`, started beside the page query and streamed in the
   same response as a promise prop. It builds the final page from the lexical page's ids plus the
   ranked ids (~130 primary-key lookups; exact because every sort leads with the name tier — see
   the function's doc comment) instead of re-running the literal search, and the exact total from
   the literal count (run beside the ranking) plus the ranked-only contacts. Records the one
   analytics event with that total.
3. **Client** (`ContactsList`): folds the result in without moving the rows under the pointer or
   focus (or, once scrolled, those in view); "Load more" queues until it lands; a refresh of the
   same search keeps the final list up until the new one arrives; Back paints the final page at once;
   if the enrichment fails it asks the one-shot `listContactsPage` action once.

Rankings are shared between concurrent identical asks but never kept after they settle — no
staleness after an edit, import or work-history update.

## Plan fix

`contactSearchIdsCondition` now reads `id = any(array(…))`. As a semi-join, a broad query at 50k
contacts ("engineer at acme", 2,940 hits) hash-joined the matched ids against a sequential scan of
every contact (page 588 → 95 ms, count 236 → 59 ms, EXPLAIN ANALYZE). Narrow queries unchanged.

## Benchmarks (`scripts/dev/perf/contacts-search-bench.ts`, PGlite, median of 5, ms)

`main` = the one-shot search on origin/main d789cfaf9 (no plan fix). Every round asserts the new
path's final order and total equal the one-shot's. 20 ms = simulated production round trip.

| contacts | query | matches | main | first | complete |
|---|---|---:|---:|---:|---:|
| 1k | sarah | 4 | 105 | 31 (−70%) | 84 (−20%) |
| 1k | engineer at acme | 83 | 124 | 34 (−73%) | 99 (−20%) |
| 10k | sarah | 4 | 234 | 65 (−72%) | 175 (−25%) |
| 10k | engineer at acme | 587 | 314 | 88 (−72%) | 250 (−20%) |
| 10k | zzzz-no-match | 0 | 208 | 79 (−62%) | 186 (−11%) |
| 50k | sarah | 4 | 321 | 37 (−88%) | 94 (−71%) |
| 50k | engineer at acme | 2,940 | 513 | 94 (−82%) | 304 (−41%) |
| 50k | marcus | 3 | 365 | 52 (−86%) | 131 (−64%) |
| 50k | ai (2 chars) | 6 | 102 | 106 (+4%) | 106 (+4%) |

Raw database time (0 ms latency, one connection — the statements run one after another), complete
vs main: 1k −12…+4% (±2 ms), 10k −20…+6% (zzzz-no-match 158 → 167), 50k −82…+4%.

**Slower anywhere:** 2-character queries at 50k (+4%, ~3 ms, same statements — noise level); on the
raw single-connection database, complete results for a few small or empty searches (+1 to +9 ms),
because the lexical page is an extra statement there. Not measured: Neon (statements run
concurrently there, so complete should track the 20 ms column), real embeddings (the semantic arm
needs pgvector, absent locally — the ranking cost here is a lower bound, so real gains are larger).

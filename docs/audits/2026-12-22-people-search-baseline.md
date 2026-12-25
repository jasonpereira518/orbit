# People search: baseline, 22 December 2026

How people search ranks before any change to it, measured with `npm run eval:search` on a made-up
network of 340 people. `scripts/eval-fixtures/people-search-baseline.json` holds the same scores.
The live search and the frozen copy in `scripts/lib/legacy-hybrid-search.ts` (commit `e7648549e`)
scored the same on every line, so each table shows the numbers once.

## What the scores mean

- **Best person first:** the share of questions whose first result has the highest grade anyone got.
- **nDCG@10:** how close the first 10 are to the best possible order, from 0 to 1.
- **Found in 12:** the share of the right people (graded 2 or 3) in the first 12, out of as many as could fit there.

## Tuning and held-back questions

| Set | Questions | Best person first | nDCG@10 | Found in 12 |
| --- | ---: | ---: | ---: | ---: |
| Tuning | 80 | 0.588 | 0.663 | 0.709 |
| Held-back | 40 | 0.525 | 0.570 | 0.613 |

Do not compare the two sets' totals with each other: held-back questions more often have many right
answers. Held-back `tie` questions also reuse the same two pairs of people as the tuning ones, so on
that kind they are not an independent check.

## Per kind, both sets together (15 questions each)

| Kind | Best person first | nDCG@10 | Found in 12 |
| --- | ---: | ---: | ---: |
| name | 1.000 | 1.000 | 1.000 |
| org | 0.733 | 0.855 | 0.917 |
| conditions | 0.600 | 0.683 | 0.790 |
| topic | 0.533 | 0.624 | 0.683 |
| synonym | 0.067 | 0.162 | 0.233 |
| notes | 0.733 | 0.760 | 0.783 |
| context | 0.200 | 0.309 | 0.344 |
| tie | 0.667 | 0.663 | 0.667 |

People who rank equally are ordered by contact id. The benchmark gives the 340 fixed ids made from
their emails, so a run can be repeated, but which of two tied people comes first is still arbitrary.
With random ids, two runs of the same search gave 0.267 and 0.133 for best person first on
`context`. Read a small move on one kind with that in mind.

## Time and database work

Not measured yet: the computer was overloaded by other work, so any time recorded then would have
been wrong. Each search issued at most 4 SQL statements at 340 and at 5,000 people.
It has been measured since, beside the new search: [the new ranking](2026-12-22-people-search-ranking.md#speed).

| People | Median ms | p95 ms | Statements (most) |
| ---: | --- | --- | ---: |
| 340 | not measured | not measured | 4 |
| 5,000 | not measured | not measured | 4 |
| 50,000 | not measured | not measured | not measured |

To fill it in, on an otherwise idle computer, one command at a time:

```bash
npm run eval:search -- --rounds 6
npm run eval:search -- --size 5000
npm run eval:search -- --size 50000
```

At 340 every question is timed. Above that, the first five tuning questions of each kind (40) are,
for 4 rounds, and no scores are printed: an added person can match a question by accident.

## Where this was run

13th Gen Intel Core i7-13700HX, 32 GB, Windows 11 Home, Node 24.22.1, PGlite in a temporary folder.
**Not measured:** Neon, and real embeddings. No AI key was used, so no meaning matches: the scores
are for word, spelling and work-history matching alone.

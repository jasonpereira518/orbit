## Fresh blind comparison and response time

See the [80-question evaluation and repeat on these questions](extended-review.md) for subsequent results.

**32/40 consistent wins (80%) against strategy-off** on 40 new synthetic questions. The threshold was 26/40 (65%). Median completion was **22.7% faster** and p95 **23.0% faster** than full ranking on this workload.

| Control | Compact wins | Control wins | Ties | Split verdicts |
| --- | ---: | ---: | ---: | ---: |
| Strategy off | 32 | 0 | 2 | 6 |
| Full ranking with the same retrieval changes | 8 | 2 | 8 | 22 |

| Measure | Strategy off | Full ranking | Compact ranking |
| --- | ---: | ---: | ---: |
| Median full answer | 11.860 s | 12.837 s | 9.924 s |
| p95 full answer | 19.407 s | 21.379 s | 16.464 s |
| Expected contacts named or carded | 41/55 | 52/55 | 54/55 |
| Answers with recognized citations | 18/40 | 36/40 | 36/40 |
| Unknown citations / invalid card IDs | 0 / 1 | 0 / 0 | 0 / 0 |

The relative speedup held against full ranking. Absolute median and p95 were slower than the previous suite's 8.234 s and 15.091 s. The questions and local load differed. In the uninterrupted second batch alone, compact ranking took 8.082 s at the median versus 11.381 s for full ranking.

### Changes

- Search for later terms in parallel with the main search. Reserve room for complementary contacts by weighting uncommon terms in titles, notes and key facts, then discounting specialties already covered.
- Route requests for people to critique a draft through strategy. Keep writing requests separate. Expand place-related search hints while requiring geographic evidence.
- Ask for concise, cited recommendations with unsupported roles left open. Keep the compact ranker's 2.1-second deadline, contact budget and opt-in setting.

### Interpretation

The engine was frozen at `c229e3a99` before authoring the questions. All six batches report `5cae7fa36`, which adds only the new fixture. No exact question duplicates were found across the three earlier sets. The synthetic network, themes and category mix are familiar. GPT-4.1 mini generated the answers with web disabled. GPT-4.1 judged each unlabeled pair twice in opposite orders. Split decisions counted as non-wins. The 22 splits against full ranking limit confidence in a general quality comparison.

The first compact batch hit a Clerk authentication error on case 16. The retry failed on case 3. The scored set uses the first completed answer per question, retaining the original 19 and only case 16 from the retry. Case 7 missed the person who offered an introduction even though the judge preferred it to the baseline. Counting both cases 7 and 16 as non-wins would still yield 30/40 (75%).

### Audit trail

[Questions](../../scripts/eval-fixtures/strategy-coverage-eval.json) · [Strategy-off results](coverage/blind-results.json) · [Votes](coverage/blind-votes.json) · [Full-ranking results](coverage/blind-prior-results.json) · [Votes](coverage/blind-prior-votes.json) · [Previous trials](speed-review.md)

[Original incomplete batch](coverage/incomplete-candidate-1.json) · [Retry](coverage/incomplete-retry-1.json) · [Scored batch](coverage/blind-candidate-1.json) · [Extra diagnostic run](coverage/retry16-blind-candidate-1.json)

An additional retry intended for case 16 ran the entire first batch and was excluded from scoring. The scored candidate cost includes both source batches, including repeated calls, so it cannot estimate normal per-answer cost. Unrecoverable aggregate fields are null. Per-answer elapsed times and texts were preserved. These runs used concurrent local PGlite sessions. No human preference or production latency study was performed.

Replay both comparisons offline from the repository root.

```powershell
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --coverage
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --coverage --vs-prior
```

For live testing use the generation procedure in [the earlier report](speed-review.md) with `--coverage` and a clean `docs/ai-evals/coverage/` directory. Set `ORBIT_STRATEGY_FAST_RANK=on` for candidate and off for prior. Leave the switch unset outside the pilot.

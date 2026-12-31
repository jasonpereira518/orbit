## Full evidence and synthesis trials

**Release decision: keep the previous configuration.** The 64/80 gate remains unmet. All three experiments are opt-in. Atlas, the name-free discovery test, won 29/80 against strategy-off. The previous engine won 31/80 on those questions and was faster. No deployment.

| New prompts vs strategy-off | Prior wins | Candidate wins | Losses | Ties | Split | Unavailable | Strict rate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Compass | 15 | 14 | 14 | 25 | 26 | 1 | 17.50% |
| Harbor | 14 | 14 | 8 | 29 | 27 | 2 | 17.50% |
| Atlas | 31 | 29 | 7 | 23 | 18 | 3 | 36.25% |

| Direct comparison, all 80 | Median prior / new | p95 prior / new | Expected contacts named prior / new | Candidate W / L / tie / split |
| --- | ---: | ---: | ---: | ---: |
| Compass | 4.007 / 4.180 s | 6.486 / 6.808 s | 89 / 92 of 101 | 11 / 19 / 24 / 26 |
| Harbor | 4.931 / 5.122 s | 6.482 / 6.490 s | 139 / 143 of 147 | 4 / 6 / 39 / 31 |
| Atlas | 4.545 / 4.829 s | 6.968 / 9.009 s | 141 / 139 of 150 | 13 / 12 / 35 / 20 |

### What changed

- The isolated judge now gets seed profiles including email, tags, industry and location, dated notes linked to their owners, prior turns, bulk record definitions and matched synthetic distractors. It independently grades each answer twice. Eight factual contrasts passed, including the correct email versus one belonging to another person. This validates those controls only. Human preference agreement remains unknown.
- Compass asks the model to finish necessary lookups before answering, cite each role and preserve conditions. A stream guard drops an exact whole-answer replay on a subsequent unsteered advice round. It preserves differing text, including corrections. Paraphrased repetition remains possible.
- Harbor distinguishes prerequisites from preferences, keeps unrelated follow-ups out of advice and adds supporting evidence for complementary roles outside an employer-specific introduction path. Atlas also balances search terms across long requests.
- Four of the five slowest Atlas answers used extra read tools. The fifth invoked a draft tool without a request (case 70). On Atlas the candidate was 6.3% slower at median and 29.3% slower at p95 than the prior engine. Compared with strategy-off on 77 available pairs it was 49.3% faster at median and 40.8% faster at p95. The faster reference point for release is the prior engine.

### What the comparisons establish

GPT-4.1 authored Compass and Harbor after the corresponding engine freeze. They name all expected people in 48 and 74 questions respectively. The implementing assistant authored Atlas after freezing the third revision. Its 80 distinct expected contact combinations have no contact first names in the questions. All prompts passed exact-text deduplication against earlier suites. Scenarios and the synthetic network recur. These results cannot establish a trend across suites.

The full evidence judge retained the previous 2:1:1 grounding, coverage and utility weights and the two-win rule. No split, tie or missing response received win credit. The two passes differed by at most one point out of 40 between answers on 49/79 Compass, 50/78 Harbor and 41/77 Atlas pairs. The judge sees one response per request. Offline verification checks swapped comparisons and identity ties from the same cached scores. It cannot establish independent human agreement. Synthetic reference people can be wrong, e.g. a Portuguese translation contact was listed for Spanish in Compass. Name matching can also miss first-name mentions.

### Reproduction and artifacts

All three trials used local PGlite, the same expanded synthetic network, GPT-4.1 mini for generation and GPT-4.1 for grading, with public research disabled. Batches ran concurrently, so latency includes local contention. Timings above pair the previous strategic engine and candidate on all 80. Against strategy-off only matched answers contribute to timings. Missing answers after retry stay in the win-rate denominator.

| Suite | Engine freeze | Fixture commit | Reports |
| --- | --- | --- | --- |
| [Compass](../../scripts/eval-fixtures/strategy-compass-eval.json) | 59ff54dcd | 810cbcf6b | [vs off](compass/full-pointwise-blind-results.json) · [vs prior](compass/full-pointwise-blind-prior-results.json) · [prior vs off](compass/full-pointwise-blind-control-results.json) |
| [Harbor](../../scripts/eval-fixtures/strategy-harbor-eval.json) | 4396b7e7e | 50b5943d3 | [vs off](harbor/full-pointwise-blind-results.json) · [vs prior](harbor/full-pointwise-blind-prior-results.json) · [prior vs off](harbor/full-pointwise-blind-control-results.json) |
| [Atlas](../../scripts/eval-fixtures/strategy-atlas-eval.json) | e20bda54e | b05f493e8 | [vs off](atlas/full-pointwise-blind-results.json) · [vs prior](atlas/full-pointwise-blind-prior-results.json) · [prior vs off](atlas/full-pointwise-blind-control-results.json) |

The control enabled fast ranking, quick planning, decisions, evidence, focus, routing and direct answers. All candidates add synthesis. Harbor and Atlas add scope. Only Atlas adds balanced search. The default remains unchanged. Candidate invalid card IDs and unknown citations were zero on all three suites. Citation presence alone does not establish accuracy.

Replay offline with the following commands. Full evidence caches are separated from the [earlier judge](isolated-review.md).

~~~powershell
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --horizon --isolated --full-evidence --check-evidence
foreach ($suite in '--compass','--harbor','--atlas') {
  node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts $suite --isolated --full-evidence
  node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts $suite --isolated --full-evidence --vs-prior
  node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts $suite --isolated --full-evidence --prior-vs-baseline
}
~~~

For paid generation use a separate checkout at the fixture commit with an empty suite output directory. Run scripts/run-outlook.ts through tsx with baseline, prior and candidate in turn, followed by --live, a local key file path and the suite flag. Optional --part accepts 1 through 4. Use --live and --keys-from with the judge for paid grading. Preserve these frozen outputs.

Review case pairs independently before tuning further. In particular check whether unsupported language expertise, implied consent, unnecessary lookups, conditional introductions and the relevance of a proposed next step are consistently judged.

## Isolated judging and response time

**The 64/80 quality gate remains unmet.** Keep focus, routing and direct-answer modes off. Neither fresh trial established quality parity with the previous engine. The fastest revision was a recheck of known questions.

| Trial vs strategy off | Previous wins | Wins | Losses | Ties | Split | Unavailable | Rate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Outlook, fresh | 23 | 27 | 11 | 13 | 28 | 1 | 33.75% |
| Horizon, fresh | 26 | 26 | 10 | 13 | 26 | 5 | 32.50% |
| Horizon direct-answer recheck | 26 | 25 | 12 | 19 | 19 | 5 | 31.25% |

| Direct comparison with previous engine on all 80 | Median before / after | p95 before / after | Expected people named before / after | Wins / losses / ties / split |
| --- | ---: | ---: | ---: | ---: |
| Outlook, complementary evidence | 5.971 / 6.204 s | 9.395 / 9.596 s | 103 / 104 of 141 | 9 / 12 / 19 / 40 |
| Horizon, broader routing and local ranking | 5.853 / 5.073 s | 7.366 / 10.194 s | 106 / 106 of 107 | 6 / 13 / 28 / 33 |
| Horizon, direct-answer recheck | 5.853 / 4.648 s | 7.366 / 6.277 s | 106 / 107 of 107 | 5 / 20 / 28 / 27 |

### Calibration and findings

- GPT-4.1 now sees one anonymous answer per request with the question, reference people and synthetic evidence. Two passes emphasize evidence and intent in turn. Each scores grounding, coverage and utility out of ten. Grounding counts twice. The higher total must win both passes. Ties, disagreements and unavailable cases earn no wins. GPT-4.1 mini generated answers without web access.
- On the archived Decisions set, the first isolated rubric gave 216/308 perfect scores. Anchoring the scale and including reference people reduced this to 2/308. All 154 graded pairs of scores passed reversal and identity checks. The original pairwise judge gave 38 wins. Isolated judging gave 26 wins, 7 losses, 19 ties, 25 splits and 3 unavailable. The scales are different. Neither was calibrated against human preferences.
- The model never sees an A/B position. Offline replay checks both directions from cached grades and identical-answer ties. This eliminates pair position as an input. The two passes still disagree and can share mistakes. On Horizon, 33/75 available baseline answers received at least 38/40 on one or both passes, leaving little room to win twice.
- Only 31/80 Outlook prompts triggered strategy planning. Recognizing implicit assignments and prerequisites increased routing to 74/80 in an offline replay. Horizon added this routing and skipped model reranking for eligible queries with complementary local selection. Extra lookups hurt tail latency. The direct-answer instruction reduced answers with tool calls from 12 to 5. The recheck was 20.6% faster at median and 14.8% at p95 than the previous engine, but lost more often than it won.
- Limitations include similar scenarios across suites, synthetic contact expectations, concurrent local workloads and missing baseline answers after retries. The judge lacks contact emails and can penalize correct addresses. Some multi-round answers repeat themselves (Horizon direct case 15). Review disagreements and grounded examples with independent human raters before treating the score as a release signal. No production deployment.

### Audit and replay

The frozen [Outlook questions](../../scripts/eval-fixtures/strategy-outlook-eval.json) followed engine 87dddbc6d at 844fba866. The [Horizon questions](../../scripts/eval-fixtures/strategy-horizon-eval.json) followed routing 55d6a6051 at 8ded1219a. Both contain 80 exact-text-new prompts on the expanded network. GPT-4.1 also authored Horizon from synthetic records without engine outputs. Its reference people can be imperfect and several prompts are near paraphrases. A duplicate-containing draft was discarded before generation of answers.

[Decisions calibration](decisions/pointwise-blind-results.json) · [Initial scoring experiment](decisions/isolated-blind-results.json) · [Outlook](outlook/pointwise-blind-results.json) · [Horizon](horizon/pointwise-blind-results.json) · [Recheck](horizon/recheck-pointwise-blind-results.json) · [Direct recheck vs previous](horizon/recheck-pointwise-blind-prior-results.json)

Each results directory includes raw votes, grade caches and answer batches. [Recheck inputs](direct/) at ed82c9207 used the same Horizon questions in four concurrent batches with ORBIT_STRATEGY_DIRECT enabled. The four fixture files ai-chat, chat-large-network, strategy-horizon and network2-records differed solely in Windows line endings between worktrees. Recheck replay pins both original byte hashes and commits. Timings above use all 80 matched previous/candidate rows. Against strategy-off only 75 Horizon pairs had both answers, giving a recheck median of 4.649 s and p95 of 8.181 s.

Run offline from the repo root. Add --vs-prior for direct comparisons or --prior-vs-baseline for controls on the fresh trials. The earlier experimental isolated-* files are archived only. The final isolated judge uses pointwise-*.

~~~powershell
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --isolated --decision-suite
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --isolated --outlook
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --isolated --horizon
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --isolated --horizon --direct-recheck
~~~

For a paid fresh generation in an isolated checkout with an empty output directory run scripts/run-outlook.ts through tsx with baseline, prior or candidate followed by --live and the key file path. Append --horizon for the second trial. Leave ORBIT_STRATEGY_DIRECT unset. The runner resumes existing files. Live judging also requires --live. Never overwrite the frozen reports.

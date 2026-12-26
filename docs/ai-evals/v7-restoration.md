## V7 restoration and fresh 80-question comparison

**V7 did not reproduce the historical 80% strict win rate.** The original judge gave it 38/80 wins (47.5%) against strategy-off. The saved latest engine won 40/80 (50%). The entire restored src tree matches V7. No optimization, deployment or live configuration change was made.

The [V7 source](https://github.com/jasonpereira518/orbit/commit/c229e3a99863b9b35ce69af6fa5741d684fa0b45) was frozen before [the measured revision](https://github.com/jasonpereira518/orbit/commit/5cae7fa36e64bab39f546a980a41452889186bbd), which only added the coverage fixture. The [preserved branch](https://github.com/jasonpereira518/orbit/tree/codex/orbit-pre-v7-7cf0a9bc3) points to 7cf0a9bc355312f28291af03c660580715fe380c. The restoration commit is 6b95371aa.

V7 used ORBIT_STRATEGY=on, ORBIT_STRATEGY_USERS=eval-ai-user and ORBIT_STRATEGY_FAST_RANK=on, with no dedicated ranker. Compact ranking remains opt-in. The original replay returned 32 wins, zero losses, two ties and six splits on 40 questions, 54/55 contacts, 9.924 s median and 16.464 s p95.

| Engine | Contact recall | Median | p95 | Estimated generation cost |
| --- | ---: | ---: | ---: | ---: |
| Original strategy-off | 89/122 (73.0%) | 9.824 s | 11.730 s | $0.271684 |
| V7 compact ranking | 116/122 (95.1%) | 7.555 s | 11.624 s | $0.288660 |
| Saved latest, all experiments enabled | 118/122 (96.7%) | 4.864 s | 7.848 s | $0.247412 |

### Original V7 blind judge

| First engine vs second | Wins | Losses | Ties | Split | Strict | Decisive |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| V7 vs off | 38 | 4 | 9 | 29 | 47.50% | 90.48% |
| Latest vs off | 40 | 6 | 7 | 27 | 50.00% | 86.96% |
| V7 vs latest | 14 | 13 | 10 | 43 | 17.50% | 51.85% |

GPT-4.1 rated unlabeled pairs in random and reversed order. Strict wins require agreement twice and use all 80 questions. Decisive wins divide by wins plus losses. The original judge chose the first position twice in 17 V7 vs off cases and the second twice in two. The 43 direct splits make a one-win advantage weak evidence.

### Independent evidence-aware cross-check

| First engine vs second | Wins | Losses | Ties | Split | Strict | Decisive |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| V7 vs off | 26 | 7 | 23 | 24 | 32.50% | 78.79% |
| Latest vs off | 29 | 8 | 19 | 24 | 36.25% | 78.38% |
| V7 vs latest | 6 | 15 | 42 | 17 | 7.50% | 28.57% |

This second judge sees one response at a time with fuller records and uses two scoring passes. Its results are separate from the historical rubric. Neither judge was validated against human preferences.

### Regressions and validation

- Against the saved latest engine, V7 took 55.3% longer at median and 48.1% longer at p95, cost 16.7% more to generate, named two fewer expected contacts and included citations in 66/80 answers versus 72/80. Cases 39, 75 and 76 missed contacts named by the latest engine. All three engines recorded zero invalid cards and unknown citations.
- V7 was 23.1% faster at median than strategy-off. Its p95 was only 0.9% faster. These are concurrent local measurements.
- Full TypeScript checking passed (tsc --noEmit --incremental false). All 63 [V7 checks](restore/v7-checks.json) passed with compact ranking enabled. The [initial run](restore/checks.json) had two failures shared with the saved engine. Only test expectations changed. The modes test follows the web-disabled filter through to the model tool list. The citation test now checks both exact persisted usage spans alongside the original sources.
- Offline retrieval passed 10/10 gated passage cases with zero forbidden hits. The three additional paraphrase probes missed without embeddings. Strategy retrieval found all three expected contacts across the two local scenarios. All eight archived comparisons replayed without live calls. The synthetic profile enabled compact ranking for eval-ai-user, excluded an outside account and respected a dedicated ranker.
- Approximate total $4.961148, including $0.807756 generation, $1.651984 original judging and $2.501408 independent judging. Judge estimates use saved token counts and repository GPT-4.1 rates of $2/$8 per million input/output tokens before cache discounts. Unrecorded failed requests and provider billing adjustments are excluded.

### Reproduction

The [new questions](../../scripts/eval-fixtures/strategy-restore-eval.json) were authored by the implementing assistant, checked for exact duplicates against previous suites and frozen in fc0eb0f4e before generation. Familiar synthetic scenarios recur. The category counts double the original 40-case distribution. There are 14 career, 16 growth, 8 funding, 20 bridge, 8 history, 8 factual, 4 limitations and 2 withdrawn-offer cases.

Both worktrees used identical harness code, the original large synthetic network, GPT-4.1 mini, PGlite, web off and four sequential parts of 20 per variant. The three variants ran concurrently. The control used the preserved src tree at fc0eb0f4e with fast rank, quick plan, decisions, evidence, focus, direct, routing, synthesis, scope and balanced enabled. The baseline and candidate used 6b95371aa with strategy disabled and V7 compact respectively. The judge checks source tree identities and the shared fixture digest 1382906ce51a. A local authentication failure on case 3 needed separate recovery in both V7 and off. Generation costs include the recovery batches. Latency uses completed requests including in-request retries and excludes the earlier failed batch attempt. Recall counts expected contacts named or carded.

[Original V7 report](coverage-review.md) · [Raw answers and votes](restore/) · [V7 vs off](restore/blind-results.json) · [Latest vs off](restore/blind-control-results.json) · [Head to head](restore/blind-prior-results.json) · [Independent grades](restore/full-pointwise-grades.json) · [Check exit codes](restore/checks.json)

Replay from repository root without API calls.

~~~powershell
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --coverage
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --coverage --vs-prior
foreach ($mode in 'original','independent') {
  $flags = @('--restore')
  if ($mode -eq 'independent') { $flags += @('--isolated','--full-evidence') }
  node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts @flags
  node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts @flags --vs-prior
  node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts @flags --prior-vs-baseline
}
~~~

For paid reproduction use separate clean worktrees at the two evaluation commits. Run scripts/run-outlook.ts via tsx with baseline or candidate on the restored tree and prior on the control tree, followed by --live, a key file path and --restore. Collect all three variants in the restored worktree's docs/ai-evals/restore directory. Add --live and --keys-from with a local key file to the judge commands. Do not overwrite archived outputs.

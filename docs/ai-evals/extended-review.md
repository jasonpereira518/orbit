## Extended blind comparison and latency

**The 80% quality target was not reproduced.** The optimized engine won 51/80 (63.75%) against strategy-off. The previous compact engine won 47/80 (58.75%) against that same baseline. The optimized engine also scored 28/40 (70%) when rerun against the original frozen baseline, down from the earlier 32/40. Leave `ORBIT_STRATEGY_QUICK_PLAN` unset outside a pilot.

### What changed

The compact planner requests fewer fields, reuses the question embedding for standalone requests and embeds the resolved question for follow-ups. It preserves explicit filters, time windows and routing. The answer instructions favor direct responses when evidence is sufficient. Both compact modes use the same ranking budget.

| New 80-question test | Strategy off | Previous compact | Optimized |
| --- | ---: | ---: | ---: |
| Median full answer | 11.007 s | 8.276 s | 8.164 s |
| p95 full answer | 17.465 s | 16.879 s | 13.677 s |
| Median first token without tool calls | 8.092 s | 5.380 s | 5.170 s |
| Expected people named or carded | 72/113 | 102/113 | 105/113 |
| Answers with citation markers | 47/79 | 75/79 | 77/79 |
| Estimated generation cost for main batches | $0.3241 | $0.2785 | $0.3000 |

Compared with the previous compact engine on the same workload, the median improved by 112 ms (1.4%) and p95 by 3.202 s (19.0%). The optimized engine finished sooner on 50 of 79 paired answers. Median first-token time improved by 210 ms on the no-tool subsets (53, 66 and 66 answers respectively). Generation cost rose 7.7%. Costs exclude judging and separate recovery runs. Concurrent local execution and model variability limit precision.

| Blind comparison | Left wins | Right wins | Ties | Split | Unavailable |
| --- | ---: | ---: | ---: | ---: | ---: |
| Optimized vs strategy off | 51 | 6 | 2 | 20 | 1 |
| Previous compact vs strategy off | 47 | 8 | 2 | 22 | 1 |
| Optimized vs previous compact | 12 | 12 | 8 | 47 | 1 |
| Optimized vs original frozen baseline, 40-question repeat | 28 | 2 | 1 | 9 | 0 |

**Interpretation.** The 80 new prompts have no exact matches in the previous suites. They reuse the same synthetic network, topics and some similar scenarios. GPT-4.1 mini generated answers with web off. GPT-4.1 judged unlabeled pairs in both orders. Only consistent wins counted. Question 38 failed Clerk authentication in all modes, including isolated retries. It counted as a non-win in all three comparisons and is absent from latency metrics. Direct judgments split on 47 cases, so the data cannot establish quality parity.

On the original 40 questions the new median was 8.100 s and p95 was 15.258 s, versus 9.924 s and 16.464 s in the earlier run. Those runs occurred under different conditions. The repeat still named 54/55 expected contacts but generated two invalid card IDs before filtering. Case 16 used a successful isolated retry. The repeat is separate from the unseen evaluation.

### Audit and reproduction

Engine commit `31709b2e0` preceded the [80 questions](../../scripts/eval-fixtures/strategy-extended-eval.json) at `3911a68f3`. The judge's reporting changes support unavailable cases and additional comparisons. The rubric stayed fixed.

- [Optimized vs off](extended/blind-results.json) and [votes](extended/blind-votes.json)
- [Previous compact vs off](extended/blind-control-results.json) and [votes](extended/blind-control-votes.json)
- [Optimized vs previous compact](extended/blind-prior-results.json) and [votes](extended/blind-prior-votes.json)
- [Repeat on original questions](coverage-regression/blind-results.json), [votes](coverage-regression/blind-votes.json) and [original benchmark](coverage-review.md)

Replay saved votes offline.

```powershell
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --extended
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --extended --prior-vs-baseline
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --extended --vs-prior
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --coverage --coverage-regression
```

For live generation follow [the earlier procedure](blind-review.md) in an isolated copy with an empty output folder. Use `--blind-suite --extended` with parts 1 through 4. Output to `docs/ai-evals/extended/blind-<variant>-<part>.json` with the filename stem as label. Set `ORBIT_STRATEGY_FAST_RANK=on` for all three, strategy off for baseline only, and `ORBIT_STRATEGY_QUICK_PLAN=on` only for candidate. Each 20-question batch starts from the same synthetic network. Cases 40 and 80 inject a withdrawal last in their respective batches. Live judging requires `--live` and incurs charges.

The synthetic runner retries a Clerk failure once within the timed request. When that fails, a separate run with `--blind-cases` targeting the missing ID records a recovery file prefixed with `recovery-`. The judge accepts a matching single-case recovery only for the missing question. If both sides still fail, the shared case stays in the denominator without judge votes.

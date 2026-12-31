## Decision evidence and blind comparison

**The 80% target remains unmet.** The latest revision won 38/80 against strategy-off, two wins above the previous engine on the same questions. It reduced median completion from 6.424 to 5.955 seconds and p95 from 10.130 to 8.994 seconds in the direct comparison. Keep the new behavior opt-in.

| Trial | Control engine vs off | Revision vs off | Losses | Ties | Split | Unavailable |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Transfer | 47 | 48 | 6 | 4 | 21 | 1 |
| Field | 44 | 47 | 4 | 1 | 24 | 4 |
| Expanded network | 43 | 42 | 5 | 2 | 28 | 3 |
| New decisions | 36 | 38 | 8 | 6 | 25 | 3 |

Each row uses different questions. The last two share a network expanded by 24 contacts and dated notes. The latest control was the previous revision on that expanded network. The new questions often require several contacts and checking prerequisites. All 80 prompts differ by exact text from previous suites, but they reuse familiar people and scenarios.

### Why the score dropped

- **Order sensitivity.** On the original 40 questions the judge selected the first position twice in 5 cases. On the latest 80 it did so in 18 cases, versus 1 for the second position. These 19 reversals count as split decisions. Even winning every other case would yield only 61/80. The scoring rule was retained.
- **Changing comparison difficulty.** The control's score also fell when the workload changed. The earlier 32/40 result did not repeat even on those same 40 questions (28/40). These runs cannot isolate a trend in engine quality.
- **Real answer errors.** Earlier answers missed domain experts, treated a profile edit as an employment date, or added unnecessary requirements to an offer. The latest revision still missed expected contacts in 9 questions. Check multi-person cases 10, 18 and 23. Contact recall alone cannot establish correct advice.
- **Unavailable controls.** Clerk authentication failed for three strategy-off answers even after retries. All three counted as non-wins. Recovering them could not close the gap.

### Results on the latest 80

Direct comparison with the preceding revision yielded 15 wins, 12 losses, 12 ties and 41 split judgments. Both engines named 117/126 expected contacts and returned recognized citations on 77/80 answers. Neither produced invalid contact IDs. Estimated generation cost fell from $0.2785 to $0.2621 excluding judging. Same-workload median and p95 improved by 7.3% and 11.2% respectively. Concurrent local measurements are sensitive to system load.

The new selector reserves up to three existing evidence slots for notes matching multiple terms, including separate records from one contact. It preserves relevant user-requested evidence during audience filtering. Advice distinguishes recorded conditions from proposed actions. Enable `ORBIT_STRATEGY_EVIDENCE=on` only with the decision, quick-plan and compact-ranking pilot settings.

**Recommendation.** Keep the strict results. Before spending more on repeated trials, collect independent human ratings and calibrate the judge against them. Separately measure factual support, conditions, order and actionability. Use externally supplied questions from unfamiliar networks for release validation.

### Reproduction

The engine was frozen at `eecf48e44` before [the questions](../../scripts/eval-fixtures/strategy-decisions-eval.json) at `cb3a0f1fa`. A CLI flag collision was fixed at `b12926789` before generation. The original flag already selected a decision provider. The new suite uses `--decision-suite`.

[Against strategy-off](decisions/blind-results.json) · [Direct comparison](decisions/blind-prior-results.json) · [Previous vs off](decisions/blind-control-results.json) · [Raw votes and answers](decisions/) · [Earlier trials](decision-review.md)

GPT-4.1 mini generated the answers, GPT-4.1 rated the unlabeled pairs twice in reversed order. Each pair must win twice. No tie or split was credited. Replay offline with:

```powershell
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --decision-suite
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --decision-suite --vs-prior
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --decision-suite --prior-vs-baseline
```

Use the [earlier procedure](decision-review.md) with the decisions directory, the new flag, decision mode on for both strategic engines and evidence mode on only for candidate. Recovery labels include the case number.

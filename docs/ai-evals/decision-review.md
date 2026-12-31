## Decision quality and latency

**The 80% gate remains unmet.** Each trial required 64 consistent wins out of 80 against strategy-off. The three revisions won 48, 47 and 42 cases. Keep the new mode off by default.

| Fresh suite | Previous engine vs off | Revision vs off | Revision losses | Ties | Split | Unavailable |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Transfer | 47/80 | 48/80 (60%) | 6 | 4 | 21 | 1 |
| Field | 44/80 | 47/80 (58.75%) | 4 | 1 | 24 | 4 |
| Expanded network | 43/80 | 42/80 (52.5%) | 5 | 2 | 28 | 3 |

Each revision was frozen before writing the next questions. The first two suites use familiar subjects and synthetic records with new wording and scenarios. The third adds 24 new contacts and 24 interaction notes. Compare engines within each suite. Results across suites reflect different questions, records and local load.

### Response time against the previous quick planner

| Direct paired comparison | Median before → after | p95 before → after | Wins / losses / ties / split / unavailable |
| --- | ---: | ---: | ---: |
| Transfer | 8.754 → 7.640 s | 16.804 → 13.983 s | 13 / 10 / 16 / 40 / 1 |
| Field | 8.563 → 7.575 s | 16.220 → 13.427 s | 18 / 14 / 7 / 39 / 2 |
| Expanded network | 8.240 → 7.185 s | 15.736 → 9.117 s | 5 / 6 / 7 / 60 / 2 |

On the expanded network median completion fell 12.8% and p95 fell 42.1%. The revision named 105/111 expected contacts versus 104/111 previously. The high number of split judgments makes quality parity uncertain. These are concurrent local measurements.

### Implementation and scoring

- Compact intent flags retain explicit filters and follow-up resolution. Advice now asks for a decision grounded in individual sources, including prerequisites and limits.
- Related terms help locate complementary expertise. The evidence selector gives more weight to distinctive terms across a user's notes. Search hints alone cannot establish a promised introduction.
- All modes used GPT-4.1 mini, local PGlite and disabled web research. GPT-4.1 judged unlabeled answers in randomized and reversed order. Both orders had to agree. Unavailable pairs received no win credit and stayed in the denominator. Only matched answers contributed to timings. Local Clerk failures persisted for some controls after retries. The same model family generated and judged answers.
- Before expanding rollout, review the split decisions with independent human raters and fix the local authentication failures. No production validation or deployment occurred.

### Audit and replay

- [transfer questions](../../scripts/eval-fixtures/strategy-transfer-eval.json) at `2d9b366f2` · [vs off](transfer/blind-results.json) · [vs previous](transfer/blind-prior-results.json) · [previous vs off](transfer/blind-control-results.json) · [votes and outputs](transfer/)
- [field questions](../../scripts/eval-fixtures/strategy-field-eval.json) at `3bc1b6fa0` · [vs off](field/blind-results.json) · [vs previous](field/blind-prior-results.json) · [previous vs off](field/blind-control-results.json) · [votes and outputs](field/)
- [network2 questions](../../scripts/eval-fixtures/strategy-network2-eval.json) at `849e339a9` · [vs off](network2/blind-results.json) · [vs previous](network2/blind-prior-results.json) · [previous vs off](network2/blind-control-results.json) · [votes and outputs](network2/)

The [additional records](../../scripts/eval-fixtures/network2-records-eval.json) are shared by all three modes in the expanded trial. Replay saved votes offline.

```powershell
foreach ($suite in @('--transfer','--field','--network2')) {
  node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts $suite
  node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts $suite --vs-prior
  node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts $suite --prior-vs-baseline
}
```

For live runs follow [the 80-case procedure](extended-review.md) at each suite's revision using its corresponding flag and output directory. Enable fast ranking and quick planning. Set strategy off only for baseline. Set ORBIT_STRATEGY_DECISIONS=on only for candidate. Recovery labels in field and network2 include the case number immediately after recovery-.

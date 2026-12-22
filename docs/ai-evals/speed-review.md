## Speed and unseen-question validation

For the subsequent 40-question evaluation, see [specialist retrieval and latency](coverage-review.md).

**The revised engine won 23/40 (57.5%) against strategy-off.** That falls three wins short of the 65% threshold. The previous 26/40 came from a suite used during development. Keep compact ranking opt-in and hold broad rollout.

For eligible strategy accounts, `ORBIT_STRATEGY_FAST_RANK=on` asks the model for up to six contact IDs within 2.1 seconds. Orbit validates and deduplicates the IDs, then fills remaining slots in hybrid search order. Invalid responses and timeouts fall back to search order. Dedicated rankers remain unchanged. The earlier attempt to skip model ranking entirely was dropped.

| Second unseen set, 40 questions | Strategy off | Full ranking | Compact ranking |
| --- | ---: | ---: | ---: |
| Median full response | 9.675 s | 10.185 s | **8.234 s** |
| p95 full response | 14.191 s | 18.830 s | **15.091 s** |
| First token median, batch 1 / 2, no tool calls | 7.63 / 7.20 s | 7.45 / 7.32 s | **4.92 / 4.18 s** |
| Expected contacts retrieved | 35/53 | 48/53 | 48/53 |
| Expected contacts named or carded | 36/53 | 47/53 | 46/53 |
| Answers with recognized citations | 20/40 | 38/40 | 38/40 |
| Estimated generation cost | $0.1540 | $0.1248 | $0.1354 |

Against full ranking, median completion fell **19.2%** and p95 fell **19.9%**. Generation cost rose **8.5%**. Against strategy-off, median fell 14.9% while p95 rose 6.3%. Local concurrent batches include contention. Estimates exclude judging and retries.

| Blind comparison | Optimized wins | Control wins | Ties | Split |
| --- | ---: | ---: | ---: | ---: |
| Compact vs strategy-off | 23 | 4 | 1 | 12 |
| Compact vs full ranking | 7 | 7 | 4 | 22 |
| Earlier search-only vs strategy-off | 20 | 9 | 0 | 11 |
| Earlier search-only vs full ranking | 4 | 11 | 4 | 21 |

**Quality parity is unresolved.** Equal direct wins with 22 split judgments give limited evidence. Compact ranking missed one extra expected mention. The new evidence checks correctly handled the withdrawn introduction in the final case. Remaining failures include an unrelated campaign contact for a regional launch and incomplete coverage of distinct experts. Citation counts measure presence, not factual accuracy.

The engine was frozen before writing each 40-question set. Both use the existing large synthetic network and familiar topics with new questions. Each set was committed before live generation. GPT-4.1 mini answered with web disabled. GPT-4.1 judged unlabeled pairs twice with reversed order and the original rubric. Only agreement in both orders earned a win. These are model judgments, not human ratings.

### Audit and replay

- First set at `8b9477eb7` — [questions](../../scripts/eval-fixtures/strategy-holdout-eval.json), [strategy-off comparison](holdout/blind-results.json), [full ranking comparison](holdout/blind-prior-results.json).
- Second set at `f711f34be` — [questions](../../scripts/eval-fixtures/strategy-validation-eval.json), [strategy-off comparison](validation/blind-results.json), [full ranking comparison](validation/blind-prior-results.json). One [incomplete control batch](validation/incomplete-prior-1.json) hit a Clerk authentication error. Its full 20-question replacement was used. The final change makes the tested on-mode opt-in. The comparisons explicitly set on or off.
- Both ranking modes on the second set shared revised evidence handling for employer mentions, withdrawals, historical dates and audience constraints. The two sets differ in difficulty and are not interchangeable.

Replay saved decisions offline with the following commands. Each directory includes the answers, votes and decision reasons.

```powershell
foreach ($suite in @('--holdout','--validation')) {
  node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts $suite
  node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts $suite --vs-prior
}
```

For a live rerun use a disposable copy at the corresponding revision. Follow the [generation steps](blind-review.md) with the suite flag above in addition to `--blind-suite`. Use labels `blind-<variant>-<part>` and matching filenames in the suite directory. Set `ORBIT_STRATEGY=off` for baseline. For prior and candidate set strategy on and `ORBIT_STRATEGY_FAST_RANK` to off and on respectively. For fresh votes start in an empty output directory and add `--live` to both judge commands.

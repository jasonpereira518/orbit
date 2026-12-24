## Repeated development comparison

See the [unseen-question evaluations](speed-review.md) for the subsequent response-time and quality checks.

**26 of 40 consistent wins (65%) on the same-commit rerun**, up 20 percentage points from 18/40 in the prior revised comparison. The development comparison reached 29/40 before the requested rerun. Both new runs are preserved.

| Comparison | Strategy wins | Baseline wins | Ties | Split verdicts |
| --- | ---: | ---: | ---: | ---: |
| Prior revision | 18 | 5 | 5 | 12 |
| Development | 29 | 0 | 3 | 8 |
| Fresh rerun | 26 | 4 | 1 | 9 |

The engine now maps distinct roles to the strongest supported experts, asks for specific evidence and decision criteria, and describes what to test or bring from one conversation to the next. It distinguishes a growth marketer from a request to grow a product and separates investor focus from current activity or commitment.

| Fresh rerun on `f1bfe9682` | Strategy off | Strategy on | Change |
| --- | ---: | ---: | ---: |
| Expected contacts named or carded | 38/51 | 49/51 | +21.6 percentage points |
| Answers with recognized citations | 24/40 | 37/40 | +32.5 points |
| Unknown citations / invalid card IDs | 0 / 0 | 0 / 0 | unchanged |
| Median full answer | 9.420 s | 10.487 s | 11.3% slower |
| p95 full answer | 12.954 s | 16.009 s | 23.6% slower |
| Estimated answer generation cost | $0.140199 | $0.138288 | 1.4% lower |

The rerun met the target exactly. Both missed contacts were the podcast specialist in cases 7 and 23. The baseline also won the recruiter question and the fintech seed follow-up. Prioritize specialist retrieval, precise follow-up ownership and tail latency before broad rollout.

Both comparisons used the same 40 synthetic questions, large PGlite network, disabled web research and GPT-4.1 mini. GPT-4.1 judged unlabeled answers in randomized and reversed order. Only two matching wins counted. The scoring rule and fixtures stayed fixed. Development used the previous PR baseline and the new candidate. The rerun regenerated both sides and all 80 votes on the new code. Batches ran concurrently, so timing includes local contention. Cost excludes judging. Citation counts measure marker presence only.

These questions informed development. Repeat results measure regression performance on a familiar suite. A fresh holdout and human review remain necessary to assess generalization.

[Development verdicts](development/blind-results.json) · [Fresh verdicts](latest/blind-results.json) · [Fresh votes](latest/blind-votes.json)

Replay the latest votes offline with `node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --latest`. To regenerate, follow [the comparison instructions](blind-review.md) in a clean copy using the baseline and candidate labels, setting output paths under `docs/ai-evals/latest/`. Start with an empty output directory for fresh votes. Pass `--latest --live --keys-from .env.local` to the judge.

# Orbit blind answer comparison

This report covers earlier iterations. See the [latest comparison and same-commit rerun](latest-review.md) for current results.

**Decision** · Keep the broad rollout on hold. The revised engine retrieved 50 of 51 expected contact appearances, but only 18 of 40 answers won in both presentation orders. The proposed release threshold requires at least 26 wins. The test surfaced a serious withdrawal error that the original seven questions did not expose.

## What was measured

I wrote [40 synthetic cases](../../scripts/eval-fixtures/strategy-blind-eval.json) spanning eight categories. Both sides used the same large synthetic network, local PGlite database, production answer loop, GPT-4.1 mini, and disabled web research. The comparison toggled the strategy switch. It does not represent a checkout of an older release. Each variant ran in two isolated 20-question batches. The last case adds a withdrawal after the original offer.

The judge was GPT-4.1. Each call saw the question, prior user context, reference records and two unlabeled answers with their citation labels. It did not see the expected contacts, variant names, costs, timings, or call logs. The initial order was randomized. A separate call reversed the answers. A win or a tie requires both judgments to agree. Any other result is a disagreement. The judge saw the core fixture, without the generated distractor records. This can affect judgments about secondary suggestions.

| Consistent verdict | First comparison | Repeat after fixes |
| --- | ---: | ---: |
| Strategy wins | 16 | 18 |
| Baseline wins | 6 | 5 |
| Ties | 5 | 5 |
| Disagreements | 13 | 12 |

The original comparison was made before tuning on these 40 cases. The repeat reuses the original baseline and the same questions. This isolates changes in the candidate outputs, including ordinary generation variance. The repeat is a regression check. No human preference study was conducted. The same model family generated and judged the answers. The high disagreement rate limits confidence in a simple win rate.

| Automated measure | Baseline | First strategy | Revised strategy |
| --- | ---: | ---: | ---: |
| Expected contacts retrieved | 36/51 | 44/51 | 50/51 |
| Expected contacts named or carded | 36/51 | 44/51 | 49/51 |
| Answers with a recognized source marker | 18/40 | 27/40 | 32/40 |
| Invalid contact card IDs before filtering | 1 | 1 | 0 |
| Median full answer time | 9.14 s | 9.34 s | 8.79 s |
| 95th percentile full answer time | 11.77 s | 11.23 s | 11.94 s |
| Estimated answer-generation cost for 40 cases | $0.1303 | $0.1071 | $0.1090 |

Counts include repeated people across cases. Retrieval counts any expected profile or passage in context. This is different from measuring the top ten routes. The latency figures measure end-to-end completion in concurrent local runs. They do not establish production first-useful-answer latency. Costs exclude judge calls and additional debugging runs. The source counts describe recorded evidence labels. They do not verify entailment or measure coverage of every assertion.

## What the answers exposed

| Category | Revised wins | Baseline wins | Ties | Disagreements |
| --- | ---: | ---: | ---: | ---: |
| Career | 2 | 0 | 2 | 4 |
| Growth | 7 | 0 | 0 | 1 |
| Funding | 0 | 3 | 0 | 1 |
| Complementary expertise | 3 | 2 | 1 | 4 |
| History | 2 | 0 | 0 | 2 |
| Personal notes | 3 | 0 | 0 | 0 |
| Unsupported guarantees | 0 | 0 | 2 | 0 |
| Withdrawn introduction | 1 | 0 | 0 | 0 |

- **Withdrawn route**. In case 40 the first candidate invented an available introduction to Maya. The revised answer cited Marcus's October 5 withdrawal, excluded the route and proposed direct alternatives. Both orders preferred the revised answer.
- **Personal facts**. The initial answers missed honey sales and marathon training and misidentified the Portuguese speaker. The revised answers connected all three details to dated notes.
- **History**. The old profile was missing from current search. The revised answers recovered Cedarworks and Riverglass and distinguished the observed profile update from a verified start date. No evidence was available for 2019.
- **Weak recommendations**. The repeat missed Elena as an early adopter in case 10, and in case 18 suggested a growth marketer for fundraising instead of James, who leads fintech investments. Three of four funding comparisons favored the baseline. Additional investment-sector retrieval and complementary-role guidance were added after scoring. Their [two-case check](strategy-funding-growth-check.json) is excluded from the table.
- **Evidence limits**. A real source can still be used to justify an unsupported conclusion. In case 21 the judge penalized speculative extra people. Source version checks cannot substitute for verifying the reasoning.

## Inspect the artifacts

After the repeat, the [first focused check](strategy-funding-growth-check.json) recovered James but omitted Elena. I changed the instructions to ask for a sequence when different people can help at different stages. The [last two-case check](strategy-sequence-check.json) named all three expected people and cited Elena's pilot interest and Nadia's community separately. The growth projection still assumed Elena would activate with certainty. The funding answer still listed weak alternatives and called an undated commitment due. These checks are diagnostic and do not change either comparison score.

- [Original decisions](blind-results.json) and [raw votes with randomized order](blind-votes.json)
- [Repeat decisions](blind-revised-results.json) and [repeat votes](blind-revised-votes.json)
- Baseline [cases 1–20](blind-baseline-1.json) and [21–40](blind-baseline-2.json)
- First candidate [cases 1–20](blind-candidate-1.json) and [21–40](blind-candidate-2.json)
- Revised candidate [cases 1–20](blind-revised-1.json) and [21–40](blind-revised-2.json)

The reports record the base commit. Changes were in the working tree. The preserved outputs are the record of these runs.

## Reproduce the comparison

Run from the repository root. With no live flag, the scripts validate and aggregate the saved judgments offline. The second command uses the revised outputs. A live run uses the configured OpenAI key and incurs charges. Use a separate working copy to preserve these recorded reports.

```powershell
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --revised
```

To produce a fresh comparison, set `ORBIT_STRATEGY_USERS=eval-ai-user`, `SMOKE_ALLOW_REMOTE=0` and set `ORBIT_STRATEGY` to `off` for baseline or `on` for candidate. Run both parts for each variant. Replace the part number and label consistently.

```powershell
node node_modules/tsx/dist/cli.mjs scripts/eval-ai.ts --task chat --strategy-only --network large --runs 1 --provider openai --keys-from .env.local --with-history --with-withdrawal --blind-suite --blind-part 1 --label blind-baseline-1 --out docs/ai-evals/blind-baseline-1.json
node node_modules/tsx/dist/cli.mjs scripts/judge-strategy-blind.ts --live
```

The judge resumes matching votes by input digest. A fresh holdout with human review, especially for funding and conflicting evidence, remains necessary before a broad release.

For a repeat, use `--label blind-revised-1` and `--label blind-revised-2` with matching output names and part numbers. Run the judge with `--live --revised`. For a small diagnostic run, replace `--blind-part 1` with `--blind-cases 10,18` and use a distinct output path. The judge rejects an incomplete comparison.

# Orbit strategy answer review

I ran the production chat context builder and answer loop against a synthetic large network using GPT-4.1 mini. The [baseline](strategy-baseline-v5.json) disables strategy and the [candidate](strategy-candidate-v6.json) enables it. Both ran once on fixture fingerprint `453f40bd8e49`, with web research disabled and local PGlite storage. No personal network records were used. The files contain the actual answers, citations, tool names, and durations.

| Measure | Baseline | Candidate |
| --- | ---: | ---: |
| Required contact mentions or cards | 2/6 | 6/6 |
| Required contacts retrieved | 2/6 | 6/6 |
| Required historical company names | 1/3 | 3/3 |
| Answers with an unsolicited draft tool call | 2 | 0 |
| Invalid contact card IDs | 0 | 0 |
| Median complete answer time | 12.68 s | 9.27 s |
| Estimated model cost for seven cases | $0.02786 | $0.02888 |

These are seven checks on five distinct situations. Two checks ask the same Stripe question with different expected contacts. One repeats it after a withdrawal. Retrieval includes notes alongside profiles. It does not measure the top ten routes separately. I tuned against these examples, so results on fresh questions may differ. An earlier [candidate](strategy-candidate-v5.json) retrieved every required person but missed the alumni organizer in prose and used two evidence IDs in place of contact IDs.

## What changed in the actual answers

- **Stripe**. The baseline suggested employees. The candidate found Marcus Webb's February 11 note and kept the condition that the user apply. It also named Maya Chen and Omar Haddad. One answer incorrectly implied that Marcus was outside the contact list. He was outside the visible shortlist. Neither answer established a guaranteed referral.
- **Withdrawal**. A later note on October 5 revoked the offer. The candidate cited that note and switched to Omar and Maya. Its statement about the absence of other contacts should be limited to the records checked.
- **Mentoring**. The baseline wandered into fundraising. The candidate identified Inés García and proposed 50 invitations with ten completed first sessions in seven days. The 5,000-invitation estimate assumes the same 20% conversion at scale. The fallback should investigate where participants dropped out before increasing outreach.
- **Founder introductions**. Orbit named Nadia Brennan for distribution and Elena Sato for a pilot. It proposed 100 invitations and 20 distinct founders tracking a real introduction within a week. It could use Elena to test onboarding before asking Nadia for distribution. Audience capacity and willingness remain unconfirmed.
- **History**. The candidate recovered Cedarworks for April 2022 and described the transition to Riverglass. The baseline had only Riverglass. Profile dates establish what was recorded, not an exact hiring date. Historical answers use dated text without clickable source chips.

## Reproduce

Run from the repository root. Live evaluation uses the configured provider and incurs model charges. Use separate output files for fresh runs.

```powershell
$env:ORBIT_STRATEGY_USERS='eval-ai-user'
$env:SMOKE_ALLOW_REMOTE='0'
foreach ($variant in @('off','on')) {
  $env:ORBIT_STRATEGY=$variant
  node node_modules/tsx/dist/cli.mjs scripts/eval-ai.ts --task chat --strategy-only --network large --with-history --with-withdrawal --runs 1 --provider openai --keys-from .env.local --label "strategy-$variant" --out "docs/ai-evals/strategy-$variant.json"
}
node node_modules/tsx/dist/cli.mjs scripts/review-strategy-answers.ts docs/ai-evals/strategy-off.json docs/ai-evals/strategy-on.json
```

For a separate reviewer, set a private `REVIEW_SEED` and append `--blind` to the comparison command. Keep the `--key` output separate. Review factual support, choice of people, feasibility, action order, and respect for corrections. The script flags obvious issues and cannot judge support by itself.

This was an unblinded engineering review. The 40-pair preference study, production latency percentiles, refresh coverage, and broad release checks remain open. The two runs were made on different days. The synthetic record's observation date reflects the run time. Later local changes added former-employer lookup and Radar correction handling, covered by local tests.

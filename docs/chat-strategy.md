# Orbit chat strategy

## Rollout

Use the existing build migration through schema 264. Set the pilot list **before deploying** to restrict chat and background discovery. Leaving it unset enables these features for all otherwise eligible accounts. No provider key is needed for the role index or relationship matching.

Database history triggers apply to all accounts once migrated, including accounts outside the pilot. The switches control backfill and consumption. Review retention before deploying. Stopping the switches alone will continue to record changes.

| Server setting | Behavior |
| --- | --- |
| `ORBIT_STRATEGY_EVIDENCE=on` | Pilot multiple supporting records and condition-aware advice with decision mode enabled. Off by default. See [evaluation](ai-evals/evidence-review.md). |
| `ORBIT_STRATEGY_FOCUS=on` | Requires evidence mode. Pilot complementary note selection and concise role-specific instructions. Off by default. |
| `ORBIT_STRATEGY_ROUTING=on` | Requires focus mode. Detect indirect advice requests. With quick planning and at least two expertise terms, rely on hybrid retrieval and local role selection for open questions without a dedicated ranker. Off by default. See [isolated judge trials](ai-evals/isolated-review.md). |
| `ORBIT_STRATEGY_DIRECT=on` | Requires focus mode. Prefer an immediate answer when the supplied records suffice. Off by default. Used by the controls on Compass and Harbor. |
| `ORBIT_STRATEGY_SYNTHESIS=on` | Requires focus mode. Use concise role-specific guidance and suppress exact whole-answer replays across unsteered advice rounds. Off by default. |
| `ORBIT_STRATEGY_SCOPE=on` | Requires synthesis. Check prerequisites separately, suppress unrelated attention reminders and allow complementary evidence alongside an employer-specific route. Off by default. See [full evidence trials](ai-evals/full-evidence-review.md). |
| `ORBIT_STRATEGY_BALANCED=on` | Requires scope mode. Distribute the expertise search budget across the start and end of a request. Off by default. |
| `ORBIT_STRATEGY_DECISIONS=on` | Pilot the revised role matching and evidence selection. Enable fast ranking and quick planning too for the tested planner and guidance. Leave unset outside trials. See [results](ai-evals/decision-review.md). |
| `ORBIT_STRATEGY_QUICK_PLAN=on` | Opt into shorter query planning and answer guidance when strategy and compact ranking are both enabled. Off by default. See [the 80-question comparison](ai-evals/extended-review.md). |
| `ORBIT_STRATEGY_FAST_RANK=on` | Opt into compact model ranking for strategy accounts without a dedicated ranker. Unset or off retains full ranking. See [speed and quality validation](ai-evals/coverage-review.md). |
| `ORBIT_STRATEGY_USERS` | Comma-separated account IDs for the pilot. Applies to both switches. |
| `ORBIT_DISCOVERY=off` | Pause new indexing, discovery and historical backfill. Existing rows remain available. |
| `ORBIT_STRATEGY=off` | Disable strategy retrieval, strategy instructions and project review controls. The original search and explicit memories remain available. |

Begin with both switches off. Enable discovery for pilot accounts and check coverage, then enable strategic answers. To roll back, turn both switches off. Keep the tables and correction history. The changes to Radar evidence selection and mixed web intent classification are independent of these switches.

## Evidence lifecycle

- New interaction chunks and their role index are written together. The index stores keywords and possible roles, with a reference to the source chunk. Replacing a chunk removes its index entry.
- A null related list marks pending work. Each discovery batch compares up to 32 chunks and keeps up to four potential matches per chunk. A shared term is a search hint, never proof that two people know each other.
- Chat and embedding completion trigger discovery. The scheduled operations sweep drains pending matches every ten minutes when the scheduler runs. The hourly import backstop covers missing index revisions in batches of 100 per account. These are scheduling intervals, not guaranteed processing times.
- An explicit introduction path requires an active offer with a matching excerpt, a resolved mention, and independent evidence of the recipient's employer. The two notes receive separate citations. Recheck direction, expiration, source revisions, and ownership at read time.
- Chat Context supports review of active projects and recurring interests in career, growth and fundraising. Interests require two distinct chats within the last 60 active user messages and 90 days. The local decision holds when later activity arrives. Hiding a priority leaves its source records intact.

## How to interpret history

The source tables still own current facts. PostgreSQL records selected fields from profiles, experiences, career moves, opportunities, relationship digests, goals, projects and review decisions in the same transaction. Each revision retains the source key and origin. Linked interaction revisions use the passage index's hash convention. Editing that interaction hides stale versions and deleting it erases the linked versions. No raw message body is copied.

`historyFor` uses half-open intervals. Filter observations by `knownAt` before deriving the next effective date, then select the state at `asOf` or changes overlapping `since`. A year without a month uses January for sorting a job start and December for its end. Original precision stays in the facts. A profile change records when Orbit learned the new value. It cannot establish the exact date of a job change.

The hourly sweep locks at most 100 missing rows per source per batch. An edit racing initial coverage preserves the old value first. A snapshot represents the best surviving state and cannot reconstruct overwritten values. A deleted source removes its history. A hidden priority stays out of chat while the underlying project is retained. The historical prompt is bounded to 2,000 characters, with exact name resolution and a check for duplicate names. A missing answer can reflect incomplete coverage.

## Citation lifecycle

For new answers the saved message holds the cited source IDs and their revision metadata. No additional copy of note text is needed. After list expansion, `evidenceForAnswer` records every citation's UTF-16 position and the approximate beginning of the statement it follows. A grouped marker becomes one chip per known source. Unknown IDs are stripped before saving. The offsets describe attribution and do not prove that a sentence follows from its citation.

| Source | What the citation checks when reopened |
| --- | --- |
| Profile | Contact ownership and a fingerprint of the profile fields used for matching |
| Timeline | Owner, contact, interaction time, type, and revision of the cited summary or notes |
| Indexed note | Original interaction revision, matching chunk content and excerpt offsets. An unchanged chunk may move within the source |
| Introduction | Opportunity status, direction, resolved mention, recipient, employer, and dated supporting interaction for a two-link path |
| History | Source version ID and, for a comparison, the earlier version and changed attribute. Edited or forgotten underlying claims are checked again |
| Meeting | Transcript offsets or summary and the revision of each segment behind the meeting chip |
| Email | Account opt-in, event eligibility, dismissal state, and indexed event version |

An unavailable revision must never silently substitute a different passage. Existing pre-migration chips without revision metadata continue to use their original live-read behavior. Source availability is checked at read time. Chat text previously generated is not retroactively rewritten. A later withdrawal in a separate note can change a new answer while leaving the original historical note readable.

The controls do not automatically verify model inferences, guarantee citation coverage, or turn web links and tool output into first-party evidence. A single ledger ID can represent multiple passages from the same interaction. The chip selects one passage and the message retains each marker location.

## Reproduce locally

Run these from the repository root. The smoke environment uses throwaway PGlite and strips remote credentials by default. Leave remote and provider overrides unset.

```powershell
node node_modules/tsx/dist/cli.mjs scripts/smoke-chat-strategy.ts
node node_modules/tsx/dist/cli.mjs scripts/smoke-knowledge-history.ts
node node_modules/tsx/dist/cli.mjs scripts/eval-strategy-local.ts
node node_modules/tsx/dist/cli.mjs scripts/smoke-schema-ddl.ts
node --import tsx --test src/db/schema-ddl.golden.test.ts
```

The offline comparison runs the lexical profile search and strategic evidence search together. Five timed iterations follow a warm-up. On one local run with 319 synthetic contacts and 106 interactions, the Stripe case recovered one expected connector and the growth case recovered both expected contacts. The profile-only top 12 contained none of those three. Median combined retrieval times were 140 ms and 181 ms respectively. This is a regression fixture with two cases. It does not measure end-to-end latency or compare complete model answers.

## Before broad release

See the [40-pair evaluation](ai-evals/blind-review.md) and the [initial seven-case review](ai-evals/strategy-review.md). Radar reads corrected project titles without superseded topics or excerpts. Rejected, hidden and ended projects are excluded from future slates. A decision marks Radar for refresh. Previously rendered recommendations may remain until the next refresh.

Run the chat task in `scripts/eval-ai.ts` with and without the strategy switch, using the same provider, model, fixtures and large-network option. Use the synthetic account `eval-ai-user` if the pilot list is set. Compare recommendations and citations manually and blind the order of at least 40 answer pairs. Check first useful answer latency, cost and queue age in a permitted pilot. Test the Context controls on mobile and desktop.

Target 90% recall of useful routes in the top ten, 65% preference for the new answers, and no privacy or correction failures. Track 95th percentile time to the first useful answer against baseline, allowing 10% overhead on factual questions and 25% on strategic questions. Keep average strategic answer cost within 25% of baseline. Target 95% of eligible changes processed within 15 minutes.

The history covers structured source versions. Free-text statements remain in the searchable original passages. A digest watermark identifies one interaction and cannot substantiate every inferred need independently. The match index is a bounded heuristic. The model still decides which actions to recommend and how to interpret conflicting text. Review unsupported claims and stale recommendations before expanding access.

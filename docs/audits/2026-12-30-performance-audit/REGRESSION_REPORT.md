# Regression report

Did the changes break or weaken anything? Checked on the finished code against the untouched commit
`6485f8390`, on the same Windows 11 machine, on December 30 and 31, 2026.

**Result: no regression left.** The checks found four problems in the work itself. All four were fixed or
undone before the final benchmark.

## What the checks caught

| Problem | Found by | What happened to it |
|---|---|---|
| Opening Chat on a phone blocked the page for longer (repeat visit 193 to 351 ms, first visit 899 to 1,064 ms) | Second look at a flagged result, 20 runs | Fixed: the panel's drawing can be interrupted. Now 193 and 922 ms, and the faster opening stays |
| Loading the constellation's code earlier made the page usable no sooner | 20 to 24 runs at three account sizes and on a phone | Undone |
| A failed edit could answer while its other write was half done | Independent code review | Fixed: both writes finish before a failure is reported |
| `smoke-event-star-map` drew an event card without a router, which the card's link now needs | Full smoke suite | Test setup fixed, no check changed |

## Test results

| Check | Finished code | Untouched code | Verdict |
|---|---|---|---|
| TypeScript | 0 errors | – | pass |
| Lint | 0 errors, 247 warnings, under the recorded limit | – | pass |
| Unit tests | 1,199 of 1,210 pass | 1,130 of 1,141 pass | the same 11 fail; see below |
| Those 11 with Unix line endings | all pass | – | pass |
| Smoke scripts | 820 of 831 pass | the same 11 fail with the same messages | pass |
| Browser tests (Playwright) | 195 pass, 3 fail, 2 skipped | the same 3 fail, 9 times out of 9 | pass |
| Import cycles | 10 | the same 10 | pass |
| Production build | builds | builds | pass |
| Merge with `main` at `8fc056b36` | 10 conflicts with the error redesign, resolved and tested | – | pass |

**The 11 unit tests** compare behaviour snapshots (dashboard data, chat context, note saving, imports,
reminders, alerts, schema). They fail on Windows only because Git writes the snapshot files with Windows
line endings. With the endings changed back, every snapshot matches.

**The 11 smoke scripts** fail on any Windows checkout, because of path separators, line endings or the
time zone: `cron-gates`, `demo-workspace`, `dictation-deepgram`, `export-facts`, `onboarding-finish`,
`origin-checks`, `page-shell`, `render-stamp-pages`, `security-lint`, `site-css-sources`,
`surface-visibility`. The list of stylesheet sources was compared by hand, with slashes turned round, and is
complete.

**The 3 browser tests** are one star animation on the landing page, which this work does not touch.

Linux CI runs on the pull request, not here.

## Against the brief's rules

| Area | Evidence |
|---|---|
| Sign-in, permissions, isolation | `smoke-tenant-isolation`, `smoke-data-export-isolation`, `smoke-contact-tags-ownership` and the plan checks pass. A new test runs the plan guards after a plan, a suspension or a page rule changes between two calls. A row in hand can only say yes; every refusal still reads the account again |
| Data integrity | `smoke-write-path`, `smoke-contact-fields-db`, the duplicate and identity smokes pass. In every benchmark session the new contact was reloaded and found |
| Freshness | A page is still re-read after a failed or offline action. `smoke-no-double-render` checks both halves: no second render in the browser, and a revalidation on the server for each action |
| Offline | `smoke-offline-queue` passes; the queue was not changed |
| Synchronization | `smoke-sync-concurrency`, `smoke-sync-scheduler`, `smoke-sync-columns` pass |
| Search quality | Identical scores: 80 tuning questions (best person first 0.950, nDCG@10 0.965, found in 12 0.956) and 40 held-back ones (0.825, 0.901, 0.960) |
| Passage retrieval | Identical: recall@8 100% (10 of 10), MRR 0.944, no forbidden hits |
| AI answers | No model, prompt, retrieval, ranking or context code changed. `chat-context` snapshots match |
| Accessibility | `e2e/07-a11y` passes |
| Failed downloads | A unit test covers a chunk that fails and then loads; `smoke-constellation-modules` passes |
| Large accounts | Full journeys at 2,000 and 10,000 contacts, page loads at 5,000: no errors |
| Tests | None removed, no check loosened |

## Speed

No workflow is confirmed more than 5% slower, at P50 or P95. The final run flagged two steps over 5% and 10 ms
(Reminders on an instant press, "skip people" in onboarding), and four pages looked slower on few runs. All were looked
into or measured again: see "The one flagged step" in [FINAL_BENCHMARKS.md](FINAL_BENCHMARKS.md).

## Two timing differences to know about

- **A new contact's photo** can appear a moment after the profile opens. Before, the save waited for it.
- **The bell and the menu counts** update about half a second after the last of several quick reminder
  actions, and never later than 3 seconds after the first.

## Not checked

- Clerk's own sign-in, Neon and pgvector, real AI answers, a real Vercel deployment. This machine has no keys for them.
- Two real devices side by side. Nothing about how changes reach another device was edited.
- Safari and Firefox.

# Implementation log

What was changed, in order, with the evidence for keeping it. Plan: [OPTIMIZATION_PLAN.md](OPTIMIZATION_PLAN.md).
Times are P50 in the final interleaved run at 500 contacts unless marked otherwise
([FINAL_BENCHMARKS.md](FINAL_BENCHMARKS.md)). Nothing was pushed, merged or deployed.

Commits marked † are Jason's own, written on December 22 on `claude/opt-*` branches that had not been
merged. They were brought over unchanged in purpose, then timed here for the first time.

## Kept

| ID | Commits | Change | Evidence |
|---|---|---|---|
| O1 | `d8c3193bf` | A new contact is saved without waiting for the photo or the work-history request | Create contact 1,854 → 848 ms. New user's first contact 2,111 → 1,080 ms |
| O2 | `9b480f72b`†, `345e24724`†, `3a3864430`†, `ca3652458` | No second page render after an action that already returned one | Three reminders ticked off: 16 → 4 server requests, 140 → 40 KB. Edit and note saves 2 → 1, and the page is quiet about 500 ms sooner |
| O3 | `6ee4b932c` | One counts refresh after a run of quick saves | Actions for three "done"s 9 → 4 |
| O4 | `0046cdfec`, `2f9dcd5e4`, `2bb77b70b` | Chat and Capture open without a held placeholder | First click on Capture 323 → 32 ms. Chat opened directly 1,008 → 775 ms (first visit), 811 → 534 ms (repeat) |
| O6 | `b3db24597`†, `b60e56c32`†, `d9949c634`† | A hovered link is prefetched once, straight from the router | A press 80 ms after pointing at Reminders: 328 → 41 ms, n = 14. Three quick reminder saves: 43 → 28 prefetches |
| O7 | `a74c09959`†, `01a7fa8ed`†, `1a651940a` | The account row the gate read also answers the plan check | Fewer repeat reads per action, pinned by tests. Too small to see alone in the journeys |
| O8 | `d8c3193bf`, `29fc5fbbc` | Independent reads and writes overlap when saving | Edit 706 → 586 ms. Logged note 621 → 557 ms |
| O9 | `db3d762ad` | Events page reads its lists once | One read fewer per view. Events, first visit: 510 → 311 ms |
| O10 | `65ddc7da1`† | A saved capture's notes are formatted on the server | That page's JavaScript 502 → 459 KB gzipped |
| O11 | `df0c98649`† | The sync scheduler, `undici` and `jszip` no longer load with every page | Pinned by an import test. Its effect on Vercel cold starts was not measured |

`d8c3193bf` holds both O1 and O8.

## Tried and undone

| ID | Commits | Why |
|---|---|---|
| O5 | `5e84578fe`, undone by `8984d6d94` | Starting the constellation's code earlier did move the download, but the page was usable no sooner: 870 → 858 ms on desktop, 6,440 → 6,400 ms on a phone, nothing at 2,000 or 10,000 contacts. Not worth the extra code |

## Problems found on the way

1. **Chat blocked a phone for longer** after O4 (repeat visit 193 → 351 ms). A store update renders in one
   go. `2f9dcd5e4` defers the value, so React can stop for a tap. Re-measured at 193 ms.
2. **A failed edit could answer too early** after O8, while its other write was still running. Found by an
   independent code review. `29fc5fbbc` waits for both, then reports the first failure.
3. **An event smoke test** needed a router once event cards used the prefetching link. `341394b73` wraps the
   test; none of its checks changed.
4. **The prefetch on hover** looked 29 ms slower in one benchmark step. See "The one flagged step" in
   [FINAL_BENCHMARKS.md](FINAL_BENCHMARKS.md).

## Tools added

`162d905f3`, `ec1f6bc96`, `29f9dc257` and `a45800040`: the journey benchmark in
[`scripts/dev/perf/journeys`](../../../scripts/dev/perf/journeys/README.md), its report with a 5% gate, a
chat timing script, and two npm commands. They run on made-up accounts only.

## Not touched

AI models, prompts, context, retrieval, ranking, the database schema, plan rules, the offline queue and
the sync logic.

## Undoing one change

Each item can be reverted on its own with `git revert <commit>`. There is no schema or data change to undo.
For O8 without O1, revert `29fc5fbbc` and restore the serial order by hand, because they share a commit.

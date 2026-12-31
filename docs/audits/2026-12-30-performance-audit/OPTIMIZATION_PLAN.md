# Optimization plan

Written before any production code was changed (baseline commit `6485f8390`). Finding numbers refer to
[BOTTLENECK_ANALYSIS.md](BOTTLENECK_ANALYSIS.md). "Expected" is an estimate; results are in
[IMPLEMENTATION_LOG.md](IMPLEMENTATION_LOG.md).

Rules: one commit per item, each revertible alone; keep an item only if the benchmark or a request or
statement count shows the gain; no change to AI, prompts, retrieval, ranking, the schema, plan rules
or anything a user can do.

| ID | Pri | Fixes | Change | Measured now | Expected | Effort | Risk |
|---|---|---|---|--:|--:|---|---|
| O1 | P0 | B1 | Look the photo up after the response; queue the work-history search from the same request | 1,936 ms | under 900 ms | S | Low |
| O2 | P0 | B2 | Stop refreshing the page after an action that already returned it | 1,060 ms, 16 requests | about 8 requests | M | Medium |
| O3 | P0 | B2 | Group forced counts refreshes, so they do not sit between two saves | 6 counts requests per 3 clicks | 1 | S | Low |
| O4 | P0 | B3, B5 | Start the chat panel's code with the page; show it, and Capture, without a suspended placeholder | 1,403 / 374 ms | 1,000 / 200 ms | S | Low |
| O5 | P1 | B4 | Start the chart's code as soon as `/graph` is known | 1,333 ms | about 1,000 ms | S | Low |
| O6 | P1 | B6 | Prefetch a hovered link once | up to 50 prefetches | about 25 | S | Low |
| O7 | P1 | B8 | Pass the account row the gate read to the page and plan checks | 2 to 4 reads | 1 | M | Medium (gates) |
| O8 | P1 | B7 | Overlap independent reads and writes when editing a contact or logging a note | 809 / 812 ms | 50 to 100 ms less | S | Medium (write path) |
| O9 | P2 | B9 | Read the event lists once | 2 reads | 1 | S | Low |
| O10 | P2 | B10 | Render a capture's notes on the server | 405 KB | about 364 KB | S | Low |
| O11 | P2 | cold start | Do not load the sync scheduler, `undici` and `jszip` with every page | up to 18,000 lines more per page | fewer | S | Low |

O2 (in part), O6, O7 (plan checks), O10 and O11 reuse Jason's own unmerged branches from December 22:
`claude/opt-no-double-render`, `-intent-prefetch`, `-account-row-reuse`, `-frontend-weight` and
`-cold-start-graph`. They were reviewed then but never timed on a production build.

## Details

**O1. Photo lookup after the save.** Files: `src/actions/contacts.ts`, `src/lib/contact-writes.ts`,
`src/components/contacts/contact-form.tsx`. Use the existing `deferAvatarResolution`, which edits already
use. Visible difference: the face can appear a moment after the profile opens instead of before it.
Check: a new contact with an email still gets its photo; `smoke-avatar-inline`, contact smokes.

**O2. One render per click.** Files: `reminders-stage.tsx`, `reminder-form-dialog.tsx`, the contact
sections and suggestion rows listed in the log. A refresh goes only where the action revalidates on every
path that reaches it; where an action can fail or is queued offline, the page is still re-read. Check:
`smoke-no-double-render` pins both halves (no refresh in the client, a revalidate on the server).

**O3. Counts refresh.** File: `src/lib/app-pulse-store.ts`. Several forced refreshes within a short
window become one, sent after the last. The bell is right a fraction of a second later, and a read that
started before a save can never overwrite one that started after it. Check: unit test.

**O4, O5. Code with the page.** Files: `chat-panel-lazy.tsx`, `capture-flow-lazy.tsx`,
`constellation-modules.ts` / `network-graph-lazy.tsx`. Same pattern the constellation already uses for
rendering without a Suspense boundary. The data-saver and 2G rule stays. Nothing extra is downloaded on
other pages. Check: bundle budget, `smoke-constellation-modules`, offline and failed-chunk behaviour.

**O6. Hover once.** File: `intent-link.tsx`. `router.prefetch(href, full)` on hover instead of raising the
link's own prefetch for good.

**O7. One account read.** Files: `plan-guards.ts`, `surface-visibility.ts`, `credits.ts`. A row in hand
may only ever let a request through; every refusal still goes through the full check with a fresh read.
Check: plan, surface, demo and paywall smokes.

**O8. Overlap.** File: `src/lib/contact-writes.ts`. Only statements that touch different tables or do not
read each other's result. Validation, ownership checks and the order "write, then revalidate" stay.
Check: contact smokes, behaviour golden, tag ownership.

**O9 to O11.** Files as in the branches; `events/page.tsx` for O9.

## Dependencies and order

O2 → O3 (same clicks). O7 before O8 (same traces). The rest are independent.

## Rollback

Each item is its own commit without schema or data changes: `git revert <commit>`.

## Not planned, and why

| Idea | Why not |
|---|---|
| Local-first copy of contacts in the browser | Architectural decision, and it changes privacy and sync guarantees |
| Faster or smaller models, less context | Quality cannot be checked here without a provider key |
| Cache page data between requests | Would need freshness rules for every write path; the waits are not in the reads |
| Bigger database or function plan | Costs money; needs approval |
| `opt-outreach-queue`, `-idle-gates`, `-contact-photos` branches | They save database wake-ups and function calls rather than waiting time. Left for their own review; see REMAINING_OPPORTUNITIES |

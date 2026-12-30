# Executive summary

Orbit's performance audit, December 30 and 31, 2026. The original version (`6485f8390`) and the improved one
(`341394b73`) were used side by side in real Chrome, as a new and as a returning person, on made-up accounts of 0 to
10,000 contacts.

**Orbit was already quick to browse. It was slow to save, and slow to open Chat and Capture. Those are now faster,
and nothing measured got reliably slower.** The work is on the branch `claude/perf-audit-2026-12`. It has not been
pushed, merged or deployed.

These are lab numbers from one laptop with production builds. The database wait is assumed (20 ms per statement), and
sign-in, Neon, real AI answers and Vercel were not part of it. Compare before with after; do not read them as what
users see.

## Biggest changes

| What a person does | Before | After | Change |
|---|--:|--:|--:|
| First click on Capture | 323 ms | 32 ms | −90% |
| Add a contact | 1,854 ms | 848 ms | −54% |
| Add the very first contact, new user | 2,111 ms | 1,080 ms | −49% |
| Open Chat directly, repeat visit | 811 ms | 534 ms | −34% |
| Open Chat directly, first visit | 1,008 ms | 775 ms | −23% |
| Open Chat on a phone, first visit | 8,300 ms | 6,528 ms | −21% |
| Save an edit | 706 ms | 586 ms | −17% |
| Log a note | 621 ms | 557 ms | −10% |
| Server requests in one session | 65 | 44 | −32% |

Typical (P50) times at 500 contacts, 30 runs; 10 for the new user and the phone. Every row is outside noise except the
request count, which is a plain count.

## The ten questions

1. **How fast was Orbit before?** Pages opened in 0.25 to 1 second on desktop, and moving between visited pages took
   about 50 ms. Saving took 0.6 to 1.9 seconds.
2. **How fast is it now?** Saves take 0.6 to 0.85 seconds and Chat opens in 0.5 to 0.8. Pages that were already quick
   are the same.
3. **What were the biggest bottlenecks?** Saves waited for a photo lookup nobody had asked to wait for. One click
   rendered the same page two or three times. Loading placeholders appeared when the page was already there, and React
   keeps them up for 300 ms.
4. **What helped most?** Saving a contact without waiting for its photo, and opening Chat and Capture without the
   placeholder.
5. **Which journeys gained most?** Adding contacts, for new and returning people, at every account size (−46 to
   −54%). Then the first visit to Capture, and Chat.
6. **Any regressions?** None confirmed. The checks caught four problems in the work itself, all fixed or undone. One
   benchmark step flagged as 29 ms slower turned out to be a script's instant press; at a more human speed the same
   step went from 328 to 41 ms.
7. **Are AI quality and retrieval kept?** Search and retrieval scores are identical. No AI model, prompt or context code
   changed. Real answers were not scored, because this computer has no provider key.
8. **What does it cost?** Nothing new. Fewer server requests should lower usage slightly (estimate).
9. **What still limits it?** First visits on a phone (largest content after 3.8 to 4.9 s, target 2.5), because of the
   500 to 900 KB of JavaScript. Contact search (296 ms), filter (146) and sort (189) miss 100 ms, because each asks
   the server.
10. **What next?** Below.

## Targets

Met in the lab: response to taps, layout shift, desktop loading, dialogs, feedback, revisited pages, and the returning
dashboard (429 ms). Missed: phone loading, contact search, filter and sort, and the first visit to Chat and Settings.
Details: [FINAL_BENCHMARKS.md](FINAL_BENCHMARKS.md#against-the-targets).

## What to do next

1. **Review and merge the branch**, after CI has run on Linux. Five open pull requests touch some of the same files:
   #898, #902, #909, #928 and #947.
2. **Compare `/admin/analytics`** for the week before and after. That is the real-world proof this lab cannot give.
3. **Trim the JavaScript every page loads**, for phones.
4. **Decide whether contacts may be kept in the browser.** It is the only way to search in under 100 ms, and it changes
   privacy and freshness rules.

More: [REMAINING_OPPORTUNITIES.md](REMAINING_OPPORTUNITIES.md).

## Two small differences to know about

- A new contact's photo can appear a moment after the profile opens.
- The bell and menu counts update about half a second after the last of several quick reminder actions.

## Keeping it fast

- `npm run perf:journeys` compares two builds; `npm run perf:journeys:report -- <file> --compare=a,b --gate=5` fails on a
  repeatable slowdown over 5%. It needs a quiet computer and about three hours, so it is not in CI.
- In CI: a test against double page renders, page budgets, an import check for heavy server code, and the bundle budget.
- Raw data is kept per audit in [`raw/`](raw), so the next audit has something to compare with.

How to run it: [`scripts/dev/perf/journeys/README.md`](../../../scripts/dev/perf/journeys/README.md).

## The other documents

| Document | Holds |
|---|---|
| [APPLICATION_ARCHITECTURE.md](APPLICATION_ARCHITECTURE.md) | How Orbit is built |
| [USER_JOURNEYS.md](USER_JOURNEYS.md) | What was simulated |
| [BASELINE_BENCHMARKS.md](BASELINE_BENCHMARKS.md) | First measurements, and the limits of the method |
| [BOTTLENECK_ANALYSIS.md](BOTTLENECK_ANALYSIS.md) | What was slow and why |
| [OPTIMIZATION_PLAN.md](OPTIMIZATION_PLAN.md) | The plan, written before any change |
| [IMPLEMENTATION_LOG.md](IMPLEMENTATION_LOG.md) | What was kept and what was undone |
| [FINAL_BENCHMARKS.md](FINAL_BENCHMARKS.md) | Every before and after number |
| [REGRESSION_REPORT.md](REGRESSION_REPORT.md) | Tests and checks |
| [REMAINING_OPPORTUNITIES.md](REMAINING_OPPORTUNITIES.md) | What is left |

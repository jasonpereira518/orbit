# Final benchmarks

The original version (`6485f8390`) against the finished one (`341394b73`), run side by side on December 30
and 31, 2026: every stage of the benchmark, same machine and settings, the two versions taking turns and
swapping servers halfway. **6,184 samples, no errors.** Raw data: [`raw/final/`](raw/final).
Environment and caveats: [BASELINE_BENCHMARKS.md](BASELINE_BENCHMARKS.md).

**These are lab numbers, not what a user sees in production.** Every database statement waits a set 20 ms, every
photo lookup a set 400 ms, and sign-in, Neon, real AI answers and Vercel are not included. Compare "before"
with "after"; do not quote either alone.

"Before" here is lower than in the baseline report because the computer was quieter. That is why both
versions were measured again together, and why only this run is used for the comparison.

## Summary

P50 at 500 contacts on desktop, P95 in brackets. All measured unless marked.

| Metric | Before | After | Change |
|---|--:|--:|--:|
| Initial dashboard load | 608 ms (P95 707) | 604 ms (P95 838) | −4 ms, −1% (noise) |
| Returning dashboard load | 434 ms (P95 543) | 429 ms (P95 504) | −5 ms, −1% (noise) |
| Contacts page, first visit | 328 ms (P95 595) | 307 ms (P95 446) | −21 ms, −6% (noise) |
| Contact profile, opened directly | 412 ms (P95 568) | 407 ms (P95 524) | −5 ms, −1% (noise) |
| Client navigation: back to Contacts | 53 ms (P95 70) | 53 ms (P95 70) | 0 ms, −1% (noise) |
| Client navigation: first click on Capture | 323 ms (P95 338) | 32 ms (P95 39) | −292 ms, −90% |
| Chat, opened directly, first visit | 1,008 ms (P95 1,101) | 775 ms (P95 1,002) | −234 ms, −23% |
| Chat, opened directly, repeat visit | 811 ms (P95 868) | 534 ms (P95 612) | −277 ms, −34% |
| Contact search | 301 ms (P95 330) | 296 ms (P95 341) | −5 ms, −2% (noise) |
| Contact filtering | 140 ms (P95 152) | 146 ms (P95 255) | +6 ms, +4% (noise) |
| Contact creation | 1,854 ms (P95 1,877) | 848 ms (P95 1,016) | −1,006 ms, −54% |
| Contact editing | 706 ms (P95 776) | 586 ms (P95 652) | −119 ms, −17% |
| Logging a note | 621 ms (P95 812) | 557 ms (P95 782) | −64 ms, −10% |
| Synchronization | – | – | Not timed: needs Google. Sync logic unchanged, its tests pass |
| AI: time to first word | 3,142 ms (P95 3,174) | 3,140 ms (P95 3,189) | −2 ms, −0% (noise; stand-in provider) |
| AI: whole answer | 6,017 ms (P95 6,050) | 6,027 ms (P95 6,065) | +11 ms, +0% (noise; stand-in provider) |
| AI accuracy | – | – | Not measured: no provider key. No AI code changed |
| Contact retrieval (best person first / nDCG@10 / found in 12) | 0.950 / 0.965 / 0.956 | 0.950 / 0.965 / 0.956 | identical |
| The same on held-back questions | 0.825 / 0.901 / 0.960 | 0.825 / 0.901 / 0.960 | identical |
| Passage recall@8 | 100% | 100% | identical |
| JavaScript, a saved capture's page (gzipped) | 502 KB | 459 KB | −43 KB, −9% |
| JavaScript, other pages (gzipped) | 193 to 529 KB | 193 to 528 KB | 0 to −2 KB |
| Server requests in one 32-step session | 65 | 44 | −21, −32% |
| Data for those requests | 513 KB | 375 KB | −138 KB, −27% |
| Background prefetches in that session | 211 | 189 | −22, −10% |
| Requests, dashboard first visit | 130 | 127 | −3, −2% |
| Database statements, dashboard | 17 | 17 | 0 |
| Database statements, counts refresh | 20 | 20 | 0, but asked for less often |
| Browser memory, dashboard | 11.5 MB (P95 15.1) | 11.9 MB (P95 15.7) | +0.4 MB, +3% (noise) |
| Infrastructure cost | – | – | No new service or plan. Expected slightly lower: fewer requests (estimate) |

## Against the targets

| Target | Result | Met |
|---|---|---|
| LCP under 2.5 s | Desktop first visits 0.3 to 0.8 s. **Phone first visits 3.8 to 4.9 s** | Desktop yes, phone no |
| INP under 200 ms | Slowest interaction in a session: 24 ms before, 32 after (P95 40 and 40, highest 40 and 72). The browser counts in 8 ms steps, and the difference is within noise | Yes, in the lab |
| CLS under 0.1 | Highest page 0.069 (dashboard). Meetings 0.030 to 0.007 | Yes |
| Warm navigation under 200 ms | Repeat visits about 50 ms; most first visits 20 to 100 ms. First Chat 328 ms, first Settings 370 ms | Mostly |
| Cached data under 100 ms | Dashboard and Contacts revisited: 52 and 53 ms | Yes |
| Local contact search under 100 ms | 296 ms | No |
| Local filter and sort under 100 ms | 146 and 189 ms | No |
| Dialog under 100 ms | 12 to 23 ms | Yes |
| Feedback under 100 ms | Navigation 39 ms (P95 96) | Yes |
| Returning dashboard usable under 1 s | 429 ms (P95 504); 863 ms at 10,000 contacts | Yes |

What limits the missed ones:

- **Phone first visit.** 500 to 900 KB of JavaScript over a 1.6 Mbit/s line, then run on a processor slowed four times.
- **Search, filter and sort.** Orbit keeps no copy of contacts in the browser, so each asks the server. The
  typing pause, the network and the database statements already add up to more than 100 ms.
- **First Chat and Settings.** Both still show a placeholder, and React keeps one up for about 300 ms.

## The one flagged step

The 5% gate flagged one step in the main run: **Reminders, pressed at the same instant the pointer arrives**, 320 to
348 ms. It was looked into, not waved through. Both versions show the placeholder there and
wait out React's 300 ms. 14 more runs at each of three speeds
([`quick-press.json`](raw/confirm/quick-press.json)) gave:

| Time between pointing and pressing | Before | After |
|---|--:|--:|
| 0 ms (a script) | 350 ms | 347 ms |
| 40 ms | 332 ms | 329 ms |
| 80 ms (closer to a person) | 328 ms | **41 ms** |

So the script's instant press can land one or two frames later, and a normal press is much faster, because the
page's data starts loading sooner. The change stays.

Onboarding's "skip people" was also flagged, +11 ms over 10 runs. In the earlier full run the same step was
8 ms faster, and nothing in this work edits onboarding, so it is treated as noise.

**Checked again because the sample was small.** Four pages looked slower without being certain. With more runs all
were level: a profile at 10,000 contacts (651 and 653 ms, n = 24), Contacts at 5,000 (462 and 433, n = 24), Knowledge
(787 and 788, n = 40) and the dashboard (605 and 611 first visit, 436 and 444 repeat, n = 40).
Data: [`raw/confirm/final/`](raw/confirm/final).

**Slow outliers.** A few P95 values are higher after the change (search clear, filter). In the main run nine of the
finished version's 18 outlier steps fell in one session of 30, and at 2,000 contacts nine of ten in one session of 6: a
short stall of the computer, not one slow step. The original version had 25 outliers in the main run.

## Reading the tables

"Faster" or "SLOWER" means the 95% interval of the paired differences leaves out zero, whatever the size of the
difference. With about 200 comparisons, a few will be flagged by chance.

## Returning user, desktop, 500 contacts (30 runs, ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| nav first /contacts | 102 | 99 | 127 | 130 | −3% (-3) | within noise |
| nav first /reminders | 46 | 45 | 59 | 60 | −3% (-2) | faster |
| nav first /capture | 323 | 32 | 338 | 39 | −90% (-292) | faster |
| nav first /chat | 331 | 328 | 340 | 336 | −1% (-2) | within noise |
| nav first /settings | 369 | 370 | 392 | 398 | +0% (2) | within noise |
| nav first /graph | 38 | 44 | 357 | 48 | +14% (5) | SLOWER |
| nav first /radar | 19 | 19 | 25 | 21 | −4% (-1) | within noise |
| nav first /events | 23 | 24 | 31 | 28 | +3% (1) | within noise |
| nav revisit /dashboard | 53 | 52 | 64 | 63 | −2% (-1) | within noise |
| nav revisit /contacts | 53 | 53 | 70 | 70 | −1% (-0) | within noise |
| nav quick /reminders | 320 | 348 | 354 | 355 | +9% (29) | SLOWER |
| nav revisit /contacts 2 | 43 | 42 | 56 | 61 | −1% (-0) | within noise |
| search contacts | 301 | 296 | 330 | 341 | −2% (-5) | within noise |
| search clear | 42 | 44 | 52 | 73 | +6% (2) | SLOWER |
| sort menu open | 22 | 23 | 31 | 29 | +3% (1) | within noise |
| sort by closeness | 184 | 189 | 206 | 195 | +3% (5) | within noise |
| filter gone quiet | 140 | 146 | 152 | 255 | +4% (6) | within noise |
| filters cleared by nav | 47 | 47 | 67 | 58 | −0% (-0) | within noise |
| open profile | 240 | 241 | 800 | 346 | +0% (0) | within noise |
| back to list | 38 | 36 | 45 | 42 | −4% (-2) | within noise |
| open second profile | 201 | 197 | 790 | 779 | −2% (-3) | within noise |
| edit sheet open | 16 | 17 | 21 | 22 | +9% (1) | within noise |
| edit save | 706 | 586 | 776 | 652 | −17% (-119) | faster |
| log sheet open | 12 | 12 | 15 | 17 | −6% (-1) | within noise |
| log note save | 621 | 557 | 812 | 782 | −10% (-64) | faster |
| palette open | 8 | 8 | 10 | 10 | −0% (0) | within noise |
| palette search | 235 | 233 | 242 | 240 | −1% (-2) | faster |
| nav to reminders | 29 | 28 | 325 | 44 | −6% (-2) | faster |
| reminder dialog open | 19 | 20 | 24 | 31 | +4% (1) | within noise |
| reminder add | 345 | 313 | 379 | 346 | −9% (-32) | faster |
| reminders done x3 | 824 | 812 | 1059 | 1118 | −1% (-12) | faster |
| create contact | 1854 | 848 | 1877 | 1016 | −54% (-1006) | faster |

### Until the page is quiet after each step (ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| nav first /contacts | 169 | 155 | 194 | 175 | −8% (-14) | faster |
| nav first /reminders | 149 | 136 | 168 | 167 | −9% (-13) | faster |
| nav first /capture | 144 | 131 | 147 | 146 | −9% (-13) | within noise |
| nav first /chat | 1191 | 1239 | 1276 | 1309 | +4% (48) | SLOWER |
| nav first /settings | 944 | 890 | 985 | 935 | −6% (-54) | faster |
| nav first /graph | 207 | 186 | 233 | 233 | −10% (-21) | faster |
| nav first /radar | 143 | 130 | 147 | 146 | −9% (-13) | faster |
| nav first /events | 175 | 160 | 190 | 178 | −9% (-15) | faster |
| nav revisit /dashboard | 609 | 557 | 728 | 652 | −9% (-52) | faster |
| nav revisit /contacts | 128 | 113 | 132 | 133 | −12% (-15) | faster |
| nav quick /reminders | 148 | 136 | 163 | 165 | −8% (-12) | faster |
| search contacts | 605 | 600 | 681 | 688 | −1% (-5) | within noise |
| search clear | 465 | 356 | 573 | 500 | −23% (-109) | faster |
| sort by closeness | 802 | 814 | 859 | 872 | +1% (12) | within noise |
| filter gone quiet | 875 | 884 | 1023 | 1033 | +1% (9) | within noise |
| filters cleared by nav | 631 | 496 | 759 | 550 | −21% (-135) | faster |
| open profile | 369 | 372 | 411 | 424 | +1% (3) | within noise |
| back to list | 504 | 471 | 678 | 571 | −7% (-33) | within noise |
| open second profile | 378 | 390 | 426 | 416 | +3% (12) | within noise |
| edit save | 1311 | 775 | 1395 | 856 | −41% (-536) | faster |
| log note save | 1218 | 737 | 1406 | 1007 | −39% (-481) | faster |
| palette search | 829 | 814 | 889 | 840 | −2% (-15) | faster |
| nav to reminders | 156 | 136 | 201 | 183 | −13% (-20) | faster |
| reminder add | 1003 | 451 | 1037 | 492 | −55% (-552) | faster |
| reminders done x3 | 1789 | 1636 | 2077 | 1960 | −9% (-153) | faster |
| create contact | 1724 | 711 | 1771 | 907 | −59% (-1013) | faster |

### Server requests per step

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| nav first /contacts | 1 | 1 | 1 | 1 | −0% (0) | within noise |
| nav first /reminders | 1 | 1 | 1 | 1 | −0% (0) | within noise |
| nav first /capture | 1 | 1 | 1 | 1 | −0% (0) | within noise |
| nav first /chat | 5 | 5 | 5 | 5 | −0% (0) | within noise |
| nav first /settings | 5 | 4 | 5 | 4 | −20% (-1) | faster |
| nav first /graph | 1 | 1 | 1 | 1 | −0% (0) | within noise |
| nav first /radar | 1 | 1 | 1 | 1 | −0% (0) | within noise |
| nav first /events | 1 | 1 | 1 | 1 | −0% (0) | within noise |
| nav revisit /dashboard | 3 | 2 | 3 | 2 | −33% (-1) | faster |
| nav revisit /contacts | 1 | 1 | 1 | 1 | −0% (0) | within noise |
| nav quick /reminders | 1 | 1 | 1 | 1 | −0% (0) | within noise |
| nav revisit /contacts 2 | 0 | 0 | 0 | 0 | −0% (0) | within noise |
| search contacts | 1 | 1 | 1 | 1 | −0% (0) | within noise |
| search clear | 2 | 1 | 2 | 1 | −50% (-1) | faster |
| sort menu open | 0 | 0 | 0 | 0 | −0% (0) | within noise |
| sort by closeness | 2 | 2 | 2 | 2 | −0% (0) | within noise |
| filter gone quiet | 2 | 2 | 2 | 2 | −0% (0) | within noise |
| filters cleared by nav | 2 | 1 | 2 | 1 | −50% (-1) | faster |
| open profile | 2 | 2 | 2 | 2 | −0% (0) | within noise |
| back to list | 1 | 1 | 3 | 1 | −0% (0) | within noise |
| open second profile | 2 | 2 | 2 | 2 | −0% (0) | within noise |
| edit sheet open | 0 | 0 | 0 | 0 | −0% (0) | within noise |
| edit save | 2 | 1 | 2 | 1 | −50% (-1) | faster |
| log sheet open | 0 | 0 | 0 | 0 | −0% (0) | within noise |
| log note save | 2 | 1 | 2 | 1 | −50% (-1) | faster |
| palette open | 0 | 0 | 0 | 0 | −0% (0) | within noise |
| palette search | 2 | 2 | 3 | 3 | −0% (0) | within noise |
| nav to reminders | 1 | 1 | 1 | 1 | −0% (0) | within noise |
| reminder dialog open | 0 | 0 | 0 | 0 | −0% (0) | within noise |
| reminder add | 3 | 1 | 3 | 1 | −67% (-2) | faster |
| reminders done x3 | 16 | 4 | 17 | 4 | −75% (-12) | faster |
| create contact | 3 | 3 | 3 | 4 | −0% (0) | within noise |

## Pages opened directly, desktop, 500 contacts (30 runs, time to usable, ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| / · cold | 254 | 254 | 312 | 324 | +0% (0) | within noise |
| / · warm | 117 | 114 | 144 | 132 | −2% (-3) | within noise |
| /dashboard · cold | 608 | 604 | 707 | 838 | −1% (-4) | within noise |
| /dashboard · warm | 434 | 429 | 543 | 504 | −1% (-5) | within noise |
| /contacts · cold | 328 | 307 | 595 | 446 | −6% (-21) | within noise |
| /contacts · warm | 427 | 422 | 648 | 647 | −1% (-5) | within noise |
| /contacts/[id] · cold | 412 | 407 | 568 | 524 | −1% (-5) | within noise |
| /contacts/[id] · warm | 441 | 439 | 471 | 466 | −0% (-1) | within noise |
| /reminders · cold | 279 | 281 | 333 | 355 | +1% (2) | within noise |
| /reminders · warm | 414 | 412 | 437 | 425 | −0% (-2) | within noise |
| /chat · cold | 1008 | 775 | 1101 | 1002 | −23% (-234) | faster |
| /chat · warm | 811 | 534 | 868 | 612 | −34% (-277) | faster |
| /capture · cold | 298 | 308 | 380 | 377 | +3% (10) | within noise |
| /capture · warm | 413 | 413 | 445 | 460 | +0% (1) | within noise |
| /graph · cold | 849 | 849 | 1044 | 986 | −0% (-0) | within noise |
| /graph · warm | 584 | 569 | 663 | 650 | −3% (-15) | within noise |
| /radar · cold | 282 | 270 | 399 | 340 | −4% (-12) | within noise |
| /radar · warm | 406 | 406 | 478 | 497 | −0% (0) | within noise |
| /meetings · cold | 270 | 272 | 333 | 329 | +1% (3) | within noise |
| /meetings · warm | 406 | 408 | 432 | 429 | +0% (2) | within noise |
| /events · cold | 510 | 311 | 612 | 515 | −39% (-199) | faster |
| /events · warm | 413 | 409 | 424 | 427 | −1% (-4) | within noise |
| /knowledge · cold | 339 | 343 | 632 | 661 | +1% (4) | within noise |
| /knowledge · warm | 680 | 791 | 954 | 985 | +16% (111) | within noise |
| /settings · cold | 296 | 307 | 433 | 481 | +3% (10) | within noise |
| /settings · warm | 423 | 423 | 443 | 457 | +0% (0) | within noise |

### Largest Contentful Paint (ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| / · cold | 300 | 320 | 480 | 436 | +7% (20) | within noise |
| / · warm | 120 | 124 | 152 | 140 | +3% (4) | within noise |
| /dashboard · cold | 808 | 812 | 996 | 1024 | +0% (4) | within noise |
| /dashboard · warm | 532 | 524 | 588 | 572 | −2% (-8) | within noise |
| /contacts · cold | 284 | 272 | 628 | 412 | −4% (-12) | within noise |
| /contacts · warm | 752 | 800 | 952 | 980 | +6% (48) | within noise |
| /contacts/[id] · cold | 468 | 464 | 860 | 776 | −1% (-4) | within noise |
| /contacts/[id] · warm | 544 | 544 | 584 | 584 | −0% (0) | within noise |
| /reminders · cold | 244 | 252 | 284 | 308 | +3% (8) | within noise |
| /reminders · warm | 136 | 132 | 160 | 156 | −3% (-4) | within noise |
| /chat · cold | 1020 | 784 | 1112 | 1016 | −23% (-236) | faster |
| /chat · warm | 828 | 552 | 884 | 628 | −33% (-276) | faster |
| /capture · cold | 264 | 268 | 316 | 328 | +2% (4) | within noise |
| /capture · warm | 428 | 428 | 460 | 464 | −0% (0) | within noise |
| /graph · cold | 268 | 272 | 336 | 320 | +1% (4) | within noise |
| /graph · warm | 96 | 96 | 144 | 144 | −0% (0) | within noise |
| /radar · cold | 236 | 232 | 340 | 284 | −2% (-4) | within noise |
| /radar · warm | 420 | 420 | 488 | 508 | −0% (0) | within noise |
| /meetings · cold | 228 | 240 | 280 | 280 | +5% (12) | within noise |
| /meetings · warm | 424 | 420 | 448 | 444 | −1% (-4) | within noise |
| /events · cold | 256 | 264 | 548 | 528 | +3% (8) | within noise |
| /events · warm | 428 | 424 | 440 | 440 | −1% (-4) | within noise |
| /knowledge · cold | 296 | 296 | 656 | 692 | −0% (0) | within noise |
| /knowledge · warm | 708 | 812 | 984 | 1020 | +15% (104) | within noise |
| /settings · cold | 264 | 268 | 376 | 432 | +2% (4) | within noise |
| /settings · warm | 440 | 440 | 464 | 480 | −0% (0) | within noise |

### Layout shift

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| / · cold | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| / · warm | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /dashboard · cold | 0.069 | 0.069 | 0.069 | 0.069 | −0% (0.000) | within noise |
| /dashboard · warm | 0.069 | 0.069 | 0.069 | 0.069 | −0% (0.000) | within noise |
| /contacts · cold | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /contacts · warm | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /contacts/[id] · cold | 0.003 | 0.003 | 0.003 | 0.003 | −0% (0.000) | within noise |
| /contacts/[id] · warm | 0.003 | 0.003 | 0.003 | 0.003 | −0% (0.000) | within noise |
| /reminders · cold | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /reminders · warm | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /chat · cold | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /chat · warm | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /capture · cold | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /capture · warm | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /graph · cold | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /graph · warm | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /radar · cold | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /radar · warm | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /meetings · cold | 0.030 | 0.007 | 0.030 | 0.007 | −77% (-0.023) | within noise |
| /meetings · warm | 0.030 | 0.007 | 0.030 | 0.007 | −77% (-0.023) | faster |
| /events · cold | 0.015 | 0.000 | 0.015 | 0.000 | −100% (-0.015) | within noise |
| /events · warm | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /knowledge · cold | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /knowledge · warm | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /settings · cold | 0.000 | 0.000 | 0.000 | 0.000 | −0% (0.000) | within noise |
| /settings · warm | 0.004 | 0.004 | 0.004 | 0.004 | −0% (0.000) | within noise |

## Phone, 500 contacts (10 runs, time to usable, ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| / · cold | 3185 | 3140 | 4159 | 3577 | −1% (-45) | within noise |
| / · warm | 590 | 601 | 902 | 639 | +2% (10) | within noise |
| /dashboard · cold | 5102 | 5157 | 6696 | 8064 | +1% (55) | within noise |
| /dashboard · warm | 1053 | 1047 | 2419 | 3622 | −1% (-6) | within noise |
| /contacts · cold | 4319 | 4550 | 5194 | 4975 | +5% (231) | within noise |
| /contacts · warm | 982 | 954 | 1244 | 1216 | −3% (-29) | within noise |
| /contacts/[id] · cold | 4622 | 4460 | 5493 | 4954 | −3% (-161) | within noise |
| /contacts/[id] · warm | 995 | 974 | 1212 | 1196 | −2% (-21) | within noise |
| /reminders · cold | 4156 | 4216 | 4611 | 4771 | +1% (60) | within noise |
| /reminders · warm | 857 | 849 | 913 | 1273 | −1% (-8) | within noise |
| /chat · cold | 8300 | 6528 | 10097 | 8769 | −21% (-1772) | faster |
| /chat · warm | 2034 | 1986 | 2898 | 2841 | −2% (-48) | within noise |
| /graph · cold | 6554 | 6434 | 7830 | 6797 | −2% (-120) | within noise |
| /graph · warm | 1984 | 1986 | 2509 | 2445 | +0% (3) | within noise |

### Phone, Largest Contentful Paint (ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| / · cold | 3276 | 3252 | 4028 | 3428 | −1% (-24) | within noise |
| / · warm | 484 | 484 | 788 | 556 | −0% (0) | within noise |
| /dashboard · cold | 3988 | 3976 | 4256 | 4392 | −0% (-12) | within noise |
| /dashboard · warm | 580 | 440 | 1140 | 1668 | −24% (-140) | within noise |
| /contacts · cold | 4408 | 4652 | 5184 | 5128 | +6% (244) | within noise |
| /contacts · warm | 1080 | 1032 | 1368 | 1348 | −4% (-48) | within noise |
| /contacts/[id] · cold | 4860 | 4912 | 5816 | 5280 | +1% (52) | within noise |
| /contacts/[id] · warm | 580 | 596 | 788 | 768 | +3% (16) | faster |
| /reminders · cold | 4132 | 4100 | 4208 | 4380 | −1% (-32) | within noise |
| /reminders · warm | 592 | 628 | 648 | 956 | +6% (36) | within noise |
| /chat · cold | 3812 | 3816 | 4028 | 4248 | +0% (4) | within noise |
| /chat · warm | 520 | 528 | 1040 | 1136 | +2% (8) | within noise |
| /graph · cold | 3876 | 3832 | 7476 | 3976 | −1% (-44) | within noise |
| /graph · warm | 2036 | 2040 | 2564 | 2500 | +0% (4) | within noise |

### Phone, blocking time (ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| / · cold | 403 | 396 | 1113 | 601 | −2% (-7) | within noise |
| / · warm | 113 | 113 | 259 | 145 | −0% (0) | within noise |
| /dashboard · cold | 716 | 704 | 1873 | 3092 | −2% (-12) | within noise |
| /dashboard · warm | 323 | 302 | 620 | 1402 | −7% (-21) | within noise |
| /contacts · cold | 568 | 540 | 1308 | 1186 | −5% (-28) | within noise |
| /contacts · warm | 170 | 164 | 330 | 385 | −4% (-6) | within noise |
| /contacts/[id] · cold | 591 | 595 | 1086 | 680 | +1% (4) | within noise |
| /contacts/[id] · warm | 225 | 209 | 320 | 366 | −7% (-16) | within noise |
| /reminders · cold | 435 | 418 | 562 | 725 | −4% (-17) | within noise |
| /reminders · warm | 56 | 53 | 101 | 109 | −5% (-3) | within noise |
| /chat · cold | 975 | 1012 | 2054 | 2178 | +4% (37) | within noise |
| /chat · warm | 230 | 215 | 412 | 410 | −7% (-15) | within noise |
| /graph · cold | 777 | 810 | 1488 | 932 | +4% (33) | within noise |
| /graph · warm | 248 | 239 | 512 | 782 | −4% (-9) | within noise |

## New user (10 runs, ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| server boot (copy + start) | 4071 | 3881 | 4279 | 4216 | −5% (-190) | faster |
| first page (cold server) | 390 | 392 | 516 | 417 | +0% (2) | within noise |
| open app -> welcome | 1610 | 1589 | 1725 | 1719 | −1% (-21) | within noise |
| start quick setup | 243 | 257 | 251 | 274 | +6% (14) | within noise |
| no LinkedIn | 199 | 198 | 218 | 223 | −0% (-0) | within noise |
| skip About you | 317 | 331 | 350 | 346 | +4% (14) | within noise |
| skip people | 115 | 126 | 126 | 226 | +9% (11) | SLOWER |
| finish -> empty dashboard | 3054 | 3061 | 3346 | 3347 | +0% (7) | within noise |
| first visit /contacts | 63 | 61 | 70 | 66 | −3% (-2) | within noise |
| first visit /reminders | 49 | 50 | 334 | 338 | +2% (1) | within noise |
| first visit /capture | 349 | 52 | 354 | 59 | −85% (-297) | faster |
| first visit /chat | 345 | 346 | 351 | 632 | +0% (1) | within noise |
| first visit /graph | 37 | 36 | 41 | 43 | −3% (-1) | within noise |
| first visit /radar | 39 | 39 | 143 | 41 | +0% (0) | within noise |
| first visit /meetings | 335 | 51 | 343 | 338 | −85% (-284) | within noise |
| first visit /knowledge | 33 | 34 | 40 | 35 | +4% (1) | within noise |
| first visit /events | 38 | 38 | 45 | 1954 | −1% (-1) | within noise |
| first visit /settings | 396 | 395 | 480 | 491 | −0% (-2) | within noise |
| add first contact | 2111 | 1080 | 2143 | 1115 | −49% (-1031) | faster |
| contact is on the list | 389 | 399 | 422 | 418 | +2% (10) | within noise |

## Slow network, 500 contacts (6 runs, ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| nav first /contacts | 495 | 501 | 514 | 528 | +1% (5) | within noise |
| nav first /reminders | 316 | 313 | 341 | 324 | −1% (-2) | within noise |
| nav first /capture | 627 | 320 | 633 | 326 | −49% (-307) | faster |
| nav first /chat | 313 | 324 | 339 | 338 | +4% (11) | within noise |
| nav first /settings | 614 | 616 | 640 | 624 | +0% (2) | within noise |
| nav first /graph | 359 | 353 | 367 | 359 | −2% (-6) | faster |
| nav first /radar | 311 | 319 | 323 | 322 | +3% (8) | within noise |
| nav first /events | 315 | 317 | 320 | 321 | +1% (2) | within noise |
| nav revisit /dashboard | 50 | 51 | 60 | 56 | +2% (1) | within noise |
| nav revisit /contacts | 324 | 328 | 332 | 335 | +1% (4) | within noise |
| nav quick /reminders | 319 | 319 | 326 | 325 | +0% (0) | within noise |
| nav revisit /contacts 2 | 43 | 44 | 45 | 52 | +2% (1) | within noise |
| search contacts | 411 | 400 | 416 | 419 | −3% (-11) | within noise |
| search clear | 39 | 40 | 46 | 45 | +1% (1) | within noise |
| sort menu open | 21 | 21 | 25 | 25 | +0% (0) | within noise |
| sort by closeness | 270 | 272 | 276 | 287 | +1% (2) | within noise |
| filter gone quiet | 270 | 270 | 272 | 274 | +0% (0) | within noise |
| filters cleared by nav | 45 | 47 | 49 | 64 | +5% (2) | within noise |
| open profile | 205 | 212 | 224 | 378 | +3% (7) | within noise |
| back to list | 39 | 38 | 42 | 43 | −3% (-1) | within noise |
| open second profile | 176 | 181 | 190 | 389 | +3% (5) | within noise |
| edit sheet open | 15 | 16 | 18 | 19 | +7% (1) | within noise |
| edit save | 713 | 569 | 750 | 620 | −20% (-143) | faster |
| log sheet open | 11 | 11 | 13 | 12 | −0% (-0) | within noise |
| log note save | 619 | 564 | 844 | 729 | −9% (-55) | faster |
| palette open | 8 | 8 | 9 | 9 | −11% (-1) | within noise |
| palette search | 382 | 388 | 397 | 393 | +2% (6) | within noise |
| nav to reminders | 323 | 321 | 330 | 324 | −1% (-2) | faster |
| reminder dialog open | 19 | 18 | 22 | 22 | −5% (-1) | within noise |
| reminder add | 465 | 365 | 470 | 371 | −22% (-100) | faster |
| reminders done x3 | 818 | 808 | 1106 | 985 | −1% (-10) | within noise |
| create contact | 1693 | 921 | 1757 | 957 | −46% (-772) | faster |

## Returning user, 2,000 contacts (6 runs, ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| nav first /contacts | 108 | 91 | 338 | 115 | −16% (-18) | faster |
| nav first /reminders | 46 | 44 | 67 | 53 | −4% (-2) | within noise |
| nav first /capture | 321 | 30 | 326 | 34 | −91% (-291) | faster |
| nav first /chat | 325 | 326 | 350 | 340 | +0% (1) | within noise |
| nav first /settings | 363 | 366 | 389 | 371 | +1% (2) | within noise |
| nav first /graph | 41 | 35 | 344 | 39 | −14% (-6) | faster |
| nav first /radar | 18 | 19 | 40 | 20 | +1% (0) | within noise |
| nav first /events | 23 | 22 | 30 | 25 | −2% (-1) | faster |
| nav revisit /dashboard | 54 | 47 | 67 | 61 | −13% (-7) | within noise |
| nav revisit /contacts | 48 | 49 | 73 | 62 | +3% (1) | within noise |
| nav quick /reminders | 319 | 347 | 350 | 353 | +9% (27) | within noise |
| nav revisit /contacts 2 | 41 | 44 | 60 | 46 | +7% (3) | within noise |
| search contacts | 349 | 346 | 387 | 466 | −1% (-3) | within noise |
| search clear | 42 | 46 | 49 | 115 | +9% (4) | within noise |
| sort menu open | 20 | 22 | 25 | 53 | +7% (2) | within noise |
| sort by closeness | 182 | 184 | 193 | 280 | +1% (1) | within noise |
| filter gone quiet | 148 | 143 | 207 | 275 | −3% (-5) | within noise |
| filters cleared by nav | 46 | 48 | 64 | 116 | +4% (2) | within noise |
| open profile | 150 | 164 | 346 | 379 | +9% (14) | within noise |
| back to list | 34 | 33 | 47 | 83 | −2% (-1) | within noise |
| open second profile | 128 | 137 | 705 | 972 | +8% (10) | within noise |
| edit sheet open | 14 | 15 | 26 | 44 | +9% (1) | within noise |
| edit save | 650 | 527 | 666 | 894 | −19% (-123) | faster |
| log sheet open | 10 | 10 | 16 | 26 | +7% (1) | within noise |
| log note save | 556 | 497 | 904 | 783 | −11% (-60) | faster |
| palette open | 7 | 7 | 10 | 18 | −3% (-0) | within noise |
| palette search | 240 | 242 | 254 | 292 | +1% (1) | within noise |
| nav to reminders | 28 | 27 | 33 | 68 | −1% (-0) | faster |
| reminder dialog open | 18 | 17 | 23 | 45 | −8% (-1) | within noise |
| reminder add | 341 | 338 | 373 | 359 | −1% (-3) | faster |
| reminders done x3 | 796 | 965 | 984 | 1059 | +21% (169) | within noise |
| create contact | 1843 | 874 | 1867 | 909 | −53% (-969) | faster |

## Returning user, 10,000 contacts (6 runs, ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| nav first /contacts | 346 | 346 | 351 | 357 | +0% (0) | within noise |
| nav first /reminders | 50 | 51 | 51 | 60 | +2% (1) | within noise |
| nav first /capture | 321 | 33 | 333 | 38 | −90% (-289) | faster |
| nav first /chat | 330 | 328 | 337 | 332 | −1% (-3) | within noise |
| nav first /settings | 366 | 372 | 367 | 373 | +1% (5) | within noise |
| nav first /graph | 36 | 37 | 38 | 43 | +2% (1) | within noise |
| nav first /radar | 19 | 21 | 27 | 23 | +6% (1) | within noise |
| nav first /events | 24 | 23 | 28 | 27 | −3% (-1) | within noise |
| nav revisit /dashboard | 49 | 50 | 55 | 57 | +2% (1) | within noise |
| nav revisit /contacts | 323 | 53 | 330 | 331 | −84% (-269) | within noise |
| nav quick /reminders | 344 | 347 | 351 | 351 | +1% (2) | within noise |
| nav revisit /contacts 2 | 45 | 41 | 52 | 57 | −9% (-4) | within noise |
| search contacts | 459 | 457 | 494 | 553 | −0% (-2) | within noise |
| search clear | 43 | 45 | 48 | 63 | +3% (1) | within noise |
| sort menu open | 22 | 21 | 23 | 34 | −1% (-0) | within noise |
| sort by closeness | 205 | 204 | 215 | 238 | −0% (-1) | within noise |
| filter gone quiet | 205 | 220 | 212 | 239 | +7% (14) | within noise |
| filters cleared by nav | 45 | 51 | 47 | 106 | +15% (7) | within noise |
| open profile | 202 | 231 | 269 | 381 | +15% (30) | within noise |
| back to list | 35 | 38 | 39 | 56 | +9% (3) | within noise |
| open second profile | 251 | 245 | 358 | 807 | −2% (-6) | within noise |
| edit sheet open | 17 | 20 | 22 | 22 | +17% (3) | within noise |
| edit save | 734 | 606 | 781 | 671 | −17% (-128) | faster |
| log sheet open | 11 | 11 | 15 | 12 | −0% (0) | within noise |
| log note save | 718 | 625 | 872 | 780 | −13% (-93) | faster |
| palette open | 8 | 8 | 10 | 10 | −4% (-0) | within noise |
| palette search | 277 | 277 | 303 | 298 | +0% (0) | within noise |
| nav to reminders | 32 | 29 | 59 | 34 | −11% (-4) | faster |
| reminder dialog open | 21 | 19 | 27 | 28 | −8% (-2) | within noise |
| reminder add | 348 | 311 | 378 | 316 | −11% (-37) | faster |
| reminders done x3 | 814 | 642 | 988 | 818 | −21% (-172) | faster |
| create contact | 1847 | 842 | 1860 | 930 | −54% (-1005) | faster |

## Pages, 100 contacts (6 runs, time to usable, ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| /dashboard · cold | 492 | 551 | 617 | 628 | +12% (59) | within noise |
| /dashboard · warm | 431 | 452 | 489 | 462 | +5% (21) | within noise |
| /contacts · cold | 328 | 318 | 337 | 444 | −3% (-9) | within noise |
| /contacts · warm | 418 | 428 | 651 | 497 | +2% (10) | within noise |
| /contacts/[id] · cold | 340 | 320 | 399 | 357 | −6% (-21) | faster |
| /contacts/[id] · warm | 423 | 461 | 559 | 481 | +9% (38) | within noise |
| /reminders · cold | 283 | 283 | 288 | 304 | +0% (0) | within noise |
| /reminders · warm | 418 | 409 | 431 | 432 | −2% (-9) | within noise |
| /chat · cold | 1051 | 793 | 1100 | 834 | −25% (-259) | faster |
| /chat · warm | 819 | 547 | 823 | 566 | −33% (-272) | faster |
| /graph · cold | 848 | 858 | 871 | 874 | +1% (10) | within noise |
| /graph · warm | 612 | 604 | 617 | 618 | −1% (-8) | within noise |

## Pages, 2,000 contacts (6 runs, time to usable, ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| /dashboard · cold | 650 | 578 | 864 | 706 | −11% (-72) | within noise |
| /dashboard · warm | 726 | 731 | 751 | 737 | +1% (5) | within noise |
| /contacts · cold | 353 | 383 | 403 | 640 | +8% (30) | within noise |
| /contacts · warm | 413 | 447 | 606 | 696 | +8% (35) | within noise |
| /contacts/[id] · cold | 426 | 385 | 440 | 458 | −10% (-41) | within noise |
| /contacts/[id] · warm | 514 | 477 | 607 | 649 | −7% (-37) | within noise |
| /reminders · cold | 294 | 327 | 458 | 368 | +11% (33) | within noise |
| /reminders · warm | 415 | 420 | 502 | 448 | +1% (4) | within noise |
| /chat · cold | 1101 | 860 | 1196 | 976 | −22% (-241) | faster |
| /chat · warm | 844 | 554 | 875 | 604 | −34% (-290) | faster |
| /graph · cold | 1078 | 1105 | 1252 | 1302 | +3% (27) | within noise |
| /graph · warm | 650 | 646 | 738 | 697 | −1% (-4) | within noise |

## Pages, 5,000 contacts (6 runs, time to usable, ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| /dashboard · cold | 720 | 721 | 748 | 747 | +0% (1) | within noise |
| /dashboard · warm | 731 | 717 | 755 | 750 | −2% (-14) | within noise |
| /contacts · cold | 334 | 320 | 418 | 345 | −4% (-14) | faster |
| /contacts · warm | 423 | 514 | 662 | 685 | +21% (90) | within noise |
| /contacts/[id] · cold | 357 | 355 | 391 | 455 | −1% (-3) | within noise |
| /contacts/[id] · warm | 481 | 448 | 576 | 645 | −7% (-33) | within noise |
| /reminders · cold | 266 | 275 | 294 | 282 | +3% (9) | within noise |
| /reminders · warm | 408 | 406 | 419 | 423 | −1% (-2) | within noise |
| /chat · cold | 986 | 756 | 1030 | 820 | −23% (-230) | faster |
| /chat · warm | 804 | 518 | 818 | 539 | −36% (-287) | faster |
| /graph · cold | 1222 | 1238 | 1280 | 1283 | +1% (16) | within noise |
| /graph · warm | 782 | 777 | 907 | 806 | −1% (-5) | within noise |

## Pages, 10,000 contacts (6 runs, time to usable, ms)

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| /dashboard · cold | 887 | 888 | 956 | 927 | +0% (1) | within noise |
| /dashboard · warm | 860 | 863 | 984 | 983 | +0% (3) | within noise |
| /contacts · cold | 383 | 381 | 492 | 437 | −1% (-2) | faster |
| /contacts · warm | 648 | 677 | 800 | 809 | +4% (29) | within noise |
| /contacts/[id] · cold | 427 | 438 | 489 | 474 | +2% (11) | within noise |
| /contacts/[id] · warm | 478 | 608 | 646 | 655 | +27% (130) | within noise |
| /reminders · cold | 288 | 278 | 339 | 309 | −3% (-10) | faster |
| /reminders · warm | 410 | 413 | 443 | 417 | +1% (3) | within noise |
| /chat · cold | 1027 | 773 | 1063 | 848 | −25% (-254) | faster |
| /chat · warm | 811 | 527 | 844 | 549 | −35% (-285) | faster |
| /graph · cold | 1356 | 1338 | 1476 | 1587 | −1% (-18) | within noise |
| /graph · warm | 925 | 901 | 1000 | 1047 | −3% (-24) | within noise |

## AI chat through the production server (15 runs, ms)

A stand-in provider answers with fixed timing, so this shows only whether Orbit adds delay. It does not.

| Workflow | Baseline P50 | Optimized P50 | Baseline P95 | Optimized P95 | Improvement | Status |
|---|--:|--:|--:|--:|--:|---|
| lookup: first word | 3142 | 3140 | 3174 | 3189 | −0% (-2) | within noise |
| lookup: whole answer | 6017 | 6027 | 6050 | 6065 | +0% (11) | within noise |
| open: first word | 3192 | 3180 | 3244 | 3273 | −0% (-13) | within noise |
| open: whole answer | 6066 | 6058 | 6115 | 6149 | −0% (-8) | within noise |
| person: first word | 3141 | 3146 | 3169 | 3180 | +0% (5) | within noise |
| person: whole answer | 6006 | 6017 | 6044 | 6058 | +0% (11) | within noise |

## Statements and code size

Per-operation statement counts, database time and page JavaScript: [`raw/final/static/`](raw/final/static), next to
[`raw/baseline/static/`](raw/baseline/static). Statement counts are the same for every read. The savings are in how
often reads are asked for.

Two gaps: the cold-start script prints a loading error for each route on Windows, so its timings are not used, and the
bundle report lists code by route, not by interaction.

## Waterfalls and screenshots

In [`traces/`](traces), before and after: opening Chat directly, the first click on Capture, adding a contact. The
screenshots are 150, 350 and 1,000 ms (or a little more) after the action. Full browser traces are not in the
repository because of their size; `trace.mjs` records them again.

# Baseline benchmarks

Orbit before any change: commit `6485f8390`, measured on December 30, 2026. All raw samples are in
[`raw/baseline/`](raw/baseline). Final numbers use a second, interleaved run of this version next to the
optimized one ([FINAL_BENCHMARKS.md](FINAL_BENCHMARKS.md)); this run was used to find the problems.

## Environment

| | |
|---|---|
| Machine | Laptop, Intel Core i7-13700HX, 32 GB, Windows 11 Home |
| Browser | Chrome 159.0.8154.113, headless, new profile per session |
| Runtime | Node v24.22.1, Next.js 16.4.6 production build (Turbopack), React 19.3.1 |
| Server | `next start` behind a local HTTP/2 front, one process, one copy of the account |
| Database | PGlite (Postgres in the process), with **20 ms added to every statement** to stand for a round trip to Neon |
| Outside services | none. Photo lookups answer "not found" after 400 ms |
| Desktop | 1366×850, 40 ms added to each request, no bandwidth limit, no CPU slowdown |
| Mobile | 390×844 touch, 150 ms, 1.6 Mbit/s down, 750 kbit/s up, CPU slowed 4 times |
| Slow desktop | 1366×850, 200 ms added to each request, no bandwidth limit |
| Account | made-up, 500 contacts and about 2,500 interactions unless a table says otherwise |

## What these numbers are not

- **Not production.** No Clerk, no Neon, no pgvector, no AI provider, no Vercel cold start. The 20 ms per
  statement is an assumption, so compare before with after; do not read them as what a user sees.
- **Lab, not field.** LCP, CLS and blocking time come from the browser during scripted visits. Real
  visitors' numbers are at `/admin/analytics`.
- **One shared computer.** A dev server from other work used about 7 GB of memory during the second half
  of the page loads at 500 contacts. This is why the final comparison alternates the two versions.
- **Small samples outside the main tier.** 30 runs for desktop at 500 contacts, 10 on mobile and for new
  users, 5 or 6 elsewhere. A P95 of 5 runs is simply the slowest one.

## Faults in the first measurements

- The first runs used HTTP/1.1, where Chrome allows six requests at once; photo lookups filled them and
  made pages look far slower than on HTTP/2. Discarded, kept in [`raw/superseded-http1/`](raw/superseded-http1).
- The search step failed at 2,000 and 10,000 contacts because the script could not read rows that were
  off screen. The script was wrong, not the search. Those numbers come from the final run.
- The slowest interaction of a session (a stand-in for INP) was read after a page load had erased it, so
  these runs have none. It is in the final run, for both versions.
- 4 of 1,160 page loads were lost, most likely because the front reused a connection the server had
  just closed. The front was fixed; the losses are counted as errors below.

## Using the app, desktop, 500 contacts (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| nav first /contacts | 30 | 0 | 85 | 238 | 304 | 553 | 592 | 638 | 638 | 165 |
| nav first /reminders | 30 | 0 | 45 | 85 | 138 | 110 | 679 | 746 | 746 | 182 |
| nav first /capture | 30 | 0 | 330 | 374 | 471 | 715 | 729 | 732 | 732 | 149 |
| nav first /chat | 30 | 0 | 33 | 80 | 177 | 508 | 611 | 801 | 801 | 203 |
| nav first /settings | 30 | 0 | 382 | 450 | 637 | 943 | 1299 | 1330 | 1330 | 301 |
| nav first /graph | 30 | 0 | 40 | 69 | 241 | 558 | 755 | 881 | 881 | 266 |
| nav first /radar | 30 | 0 | 18 | 35 | 86 | 90 | 514 | 515 | 515 | 146 |
| nav first /events | 30 | 0 | 27 | 40 | 90 | 138 | 470 | 671 | 671 | 144 |
| nav revisit /dashboard | 30 | 0 | 54 | 119 | 144 | 239 | 483 | 490 | 490 | 115 |
| nav revisit /contacts | 30 | 0 | 61 | 114 | 189 | 560 | 575 | 578 | 578 | 175 |
| nav quick /reminders | 30 | 0 | 55 | 391 | 457 | 673 | 686 | 823 | 823 | 193 |
| nav revisit /contacts 2 | 30 | 0 | 46 | 69 | 119 | 129 | 503 | 507 | 507 | 132 |
| search contacts | 30 | 0 | 333 | 427 | 470 | 678 | 799 | 818 | 818 | 140 |
| search clear | 30 | 0 | 50 | 144 | 209 | 403 | 456 | 501 | 501 | 131 |
| sort menu open | 30 | 0 | 22 | 43 | 79 | 65 | 483 | 733 | 733 | 148 |
| sort by closeness | 30 | 0 | 199 | 261 | 313 | 543 | 573 | 710 | 710 | 130 |
| filter gone quiet | 30 | 0 | 166 | 262 | 354 | 624 | 713 | 762 | 762 | 189 |
| filters cleared by nav | 30 | 0 | 47 | 127 | 156 | 291 | 518 | 525 | 525 | 132 |
| open profile | 30 | 0 | 116 | 303 | 379 | 662 | 792 | 1345 | 1345 | 276 |
| back to list | 30 | 0 | 39 | 75 | 77 | 102 | 108 | 153 | 153 | 23 |
| open second profile | 30 | 0 | 61 | 501 | 404 | 684 | 698 | 811 | 811 | 249 |
| edit sheet open | 30 | 0 | 18 | 27 | 46 | 48 | 55 | 488 | 488 | 84 |
| edit save | 30 | 0 | 733 | 809 | 885 | 1149 | 1235 | 1302 | 1302 | 163 |
| log sheet open | 30 | 0 | 11 | 20 | 23 | 34 | 34 | 37 | 37 | 9 |
| log note save | 30 | 0 | 651 | 812 | 877 | 1161 | 1260 | 1429 | 1429 | 209 |
| palette open | 30 | 0 | 8 | 17 | 83 | 376 | 442 | 473 | 473 | 145 |
| palette search | 30 | 0 | 6 | 254 | 319 | 490 | 659 | 710 | 710 | 149 |
| nav to reminders | 30 | 0 | 29 | 57 | 117 | 487 | 524 | 541 | 541 | 160 |
| reminder dialog open | 30 | 0 | 19 | 32 | 38 | 55 | 69 | 89 | 89 | 17 |
| reminder add | 30 | 0 | 345 | 412 | 536 | 726 | 964 | 1093 | 1093 | 196 |
| reminders done x3 | 30 | 0 | 637 | 1060 | 1138 | 1573 | 1826 | 1877 | 1877 | 350 |
| create contact | 30 | 0 | 1858 | 1936 | 2025 | 2218 | 2276 | 2647 | 2647 | 182 |

## Opening pages directly, desktop, 500 contacts: time to usable (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| / · cold | 30 | 0 | 309 | 389 | 595 | 864 | 1382 | 3090 | 3090 | 532 |
| / · warm | 30 | 0 | 122 | 165 | 229 | 365 | 480 | 612 | 612 | 120 |
| /dashboard · cold | 29 | 1 | 688 | 901 | 930 | 1145 | 1207 | 1421 | 1421 | 151 |
| /dashboard · warm | 30 | 0 | 550 | 831 | 870 | 1149 | 1177 | 1266 | 1266 | 185 |
| /contacts · cold | 30 | 0 | 443 | 744 | 779 | 1048 | 1300 | 1349 | 1349 | 228 |
| /contacts · warm | 30 | 0 | 237 | 527 | 580 | 954 | 1001 | 1022 | 1022 | 236 |
| /contacts/[id] · cold | 30 | 0 | 544 | 841 | 980 | 1325 | 1632 | 1947 | 1947 | 334 |
| /contacts/[id] · warm | 30 | 0 | 264 | 730 | 760 | 980 | 1162 | 1387 | 1387 | 228 |
| /reminders · cold | 30 | 0 | 321 | 434 | 579 | 879 | 1033 | 1270 | 1270 | 252 |
| /reminders · warm | 30 | 0 | 179 | 485 | 504 | 759 | 845 | 922 | 922 | 208 |
| /chat · cold | 30 | 0 | 1142 | 1403 | 1484 | 1826 | 2061 | 2137 | 2137 | 244 |
| /chat · warm | 30 | 0 | 737 | 956 | 974 | 1066 | 1302 | 1476 | 1476 | 139 |
| /capture · cold | 30 | 0 | 360 | 523 | 668 | 973 | 1127 | 1333 | 1333 | 276 |
| /capture · warm | 30 | 0 | 188 | 423 | 402 | 633 | 745 | 916 | 916 | 190 |
| /graph · cold | 30 | 0 | 1042 | 1333 | 1350 | 1566 | 1697 | 1840 | 1840 | 176 |
| /graph · warm | 30 | 0 | 631 | 797 | 840 | 1051 | 1160 | 1204 | 1204 | 153 |
| /radar · cold | 30 | 0 | 324 | 402 | 520 | 850 | 852 | 895 | 895 | 204 |
| /radar · warm | 30 | 0 | 166 | 423 | 476 | 817 | 911 | 1135 | 1135 | 259 |
| /meetings · cold | 30 | 0 | 363 | 430 | 593 | 848 | 873 | 1675 | 1675 | 286 |
| /meetings · warm | 30 | 0 | 156 | 264 | 383 | 686 | 789 | 855 | 855 | 203 |
| /events · cold | 30 | 0 | 365 | 608 | 629 | 845 | 913 | 1300 | 1300 | 216 |
| /events · warm | 30 | 0 | 208 | 448 | 493 | 878 | 917 | 922 | 922 | 214 |
| /knowledge · cold | 30 | 0 | 392 | 718 | 722 | 842 | 900 | 1357 | 1357 | 175 |
| /knowledge · warm | 29 | 1 | 424 | 932 | 895 | 1252 | 1345 | 1708 | 1708 | 292 |
| /settings · cold | 30 | 0 | 383 | 958 | 1041 | 1528 | 1570 | 1605 | 1605 | 317 |
| /settings · warm | 30 | 0 | 257 | 497 | 529 | 827 | 887 | 1002 | 1002 | 183 |

### Largest Contentful Paint (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| / · cold | 30 | 0 | 312 | 736 | 715 | 864 | 1508 | 3072 | 3072 | 519 |
| / · warm | 30 | 0 | 128 | 172 | 231 | 352 | 440 | 628 | 628 | 111 |
| /dashboard · cold | 29 | 1 | 640 | 1184 | 1135 | 1408 | 1508 | 1920 | 1920 | 284 |
| /dashboard · warm | 30 | 0 | 260 | 736 | 747 | 1048 | 1208 | 1304 | 1304 | 271 |
| /contacts · cold | 30 | 0 | 348 | 800 | 837 | 1236 | 1456 | 1744 | 1744 | 319 |
| /contacts · warm | 29 | 0 | 252 | 568 | 663 | 1072 | 1172 | 1276 | 1276 | 294 |
| /contacts/[id] · cold | 30 | 0 | 604 | 1024 | 1131 | 1568 | 1684 | 1968 | 1968 | 325 |
| /contacts/[id] · warm | 30 | 0 | 332 | 756 | 755 | 1004 | 1344 | 1504 | 1504 | 290 |
| /reminders · cold | 30 | 0 | 288 | 332 | 455 | 720 | 828 | 1072 | 1072 | 212 |
| /reminders · warm | 30 | 0 | 168 | 252 | 351 | 692 | 720 | 736 | 736 | 186 |
| /chat · cold | 30 | 0 | 280 | 1412 | 1377 | 1848 | 2084 | 2160 | 2160 | 422 |
| /chat · warm | 30 | 0 | 228 | 968 | 952 | 1072 | 1156 | 1324 | 1324 | 171 |
| /capture · cold | 30 | 0 | 292 | 384 | 504 | 864 | 888 | 1152 | 1152 | 236 |
| /capture · warm | 30 | 0 | 188 | 324 | 405 | 664 | 736 | 764 | 764 | 174 |
| /graph · cold | 30 | 0 | 324 | 432 | 581 | 856 | 884 | 1544 | 1544 | 272 |
| /graph · warm | 30 | 0 | 116 | 212 | 267 | 456 | 624 | 860 | 860 | 171 |
| /radar · cold | 30 | 0 | 252 | 316 | 398 | 688 | 704 | 816 | 816 | 162 |
| /radar · warm | 30 | 0 | 184 | 452 | 508 | 824 | 976 | 1192 | 1192 | 261 |
| /meetings · cold | 30 | 0 | 280 | 344 | 495 | 764 | 848 | 1908 | 1908 | 325 |
| /meetings · warm | 28 | 0 | 168 | 296 | 411 | 720 | 812 | 876 | 876 | 211 |
| /events · cold | 30 | 0 | 252 | 448 | 522 | 816 | 844 | 888 | 888 | 199 |
| /events · warm | 30 | 0 | 248 | 468 | 517 | 896 | 940 | 940 | 940 | 210 |
| /knowledge · cold | 30 | 0 | 344 | 736 | 711 | 880 | 900 | 940 | 940 | 157 |
| /knowledge · warm | 29 | 1 | 400 | 964 | 946 | 1388 | 1496 | 1760 | 1760 | 317 |
| /settings · cold | 30 | 0 | 396 | 896 | 922 | 1188 | 1484 | 1516 | 1516 | 252 |
| /settings · warm | 30 | 0 | 288 | 524 | 557 | 864 | 916 | 1024 | 1024 | 184 |

### Layout shift (CLS)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| / · cold | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| / · warm | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /dashboard · cold | 29 | 1 | 0.000 | 0.000 | 0.021 | 0.069 | 0.069 | 0.069 | 0.069 | 0.032 |
| /dashboard · warm | 30 | 0 | 0.000 | 0.000 | 0.034 | 0.069 | 0.069 | 0.069 | 0.069 | 0.035 |
| /contacts · cold | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /contacts · warm | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /contacts/[id] · cold | 30 | 0 | 0.000 | 0.003 | 0.002 | 0.003 | 0.003 | 0.003 | 0.003 | 0.002 |
| /contacts/[id] · warm | 30 | 0 | 0.000 | 0.003 | 0.002 | 0.003 | 0.003 | 0.003 | 0.003 | 0.002 |
| /reminders · cold | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /reminders · warm | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /chat · cold | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /chat · warm | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /capture · cold | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /capture · warm | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /graph · cold | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /graph · warm | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /radar · cold | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /radar · warm | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /meetings · cold | 30 | 0 | 0.000 | 0.000 | 0.005 | 0.030 | 0.030 | 0.030 | 0.030 | 0.011 |
| /meetings · warm | 30 | 0 | 0.000 | 0.000 | 0.014 | 0.030 | 0.030 | 0.030 | 0.030 | 0.015 |
| /events · cold | 30 | 0 | 0.000 | 0.000 | 0.004 | 0.015 | 0.015 | 0.015 | 0.015 | 0.007 |
| /events · warm | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /knowledge · cold | 30 | 0 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /knowledge · warm | 29 | 1 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 |
| /settings · cold | 30 | 0 | 0.000 | 0.000 | 0.001 | 0.004 | 0.004 | 0.004 | 0.004 | 0.002 |
| /settings · warm | 30 | 0 | 0.000 | 0.000 | 0.002 | 0.004 | 0.004 | 0.004 | 0.004 | 0.002 |

### Total blocking time (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| / · cold | 30 | 0 | 35 | 122 | 241 | 332 | 436 | 2648 | 2648 | 465 |
| / · warm | 30 | 0 | 0 | 2 | 101 | 434 | 484 | 490 | 490 | 184 |
| /dashboard · cold | 29 | 1 | 16 | 110 | 111 | 180 | 188 | 362 | 362 | 67 |
| /dashboard · warm | 30 | 0 | 0 | 3 | 7 | 14 | 22 | 56 | 56 | 11 |
| /contacts · cold | 30 | 0 | 0 | 90 | 94 | 161 | 169 | 290 | 290 | 62 |
| /contacts · warm | 30 | 0 | 0 | 6 | 10 | 21 | 28 | 70 | 70 | 14 |
| /contacts/[id] · cold | 30 | 0 | 10 | 85 | 85 | 140 | 146 | 270 | 270 | 52 |
| /contacts/[id] · warm | 30 | 0 | 0 | 0 | 7 | 19 | 30 | 54 | 54 | 12 |
| /reminders · cold | 30 | 0 | 0 | 57 | 61 | 105 | 111 | 214 | 214 | 42 |
| /reminders · warm | 30 | 0 | 0 | 0 | 5 | 17 | 21 | 34 | 34 | 8 |
| /chat · cold | 30 | 0 | 15 | 75 | 71 | 93 | 107 | 274 | 274 | 47 |
| /chat · warm | 30 | 0 | 0 | 0 | 4 | 13 | 17 | 19 | 19 | 6 |
| /capture · cold | 30 | 0 | 0 | 44 | 53 | 83 | 97 | 172 | 172 | 34 |
| /capture · warm | 30 | 0 | 0 | 0 | 1 | 0 | 0 | 15 | 15 | 3 |
| /graph · cold | 30 | 0 | 0 | 68 | 80 | 127 | 207 | 319 | 319 | 65 |
| /graph · warm | 30 | 0 | 0 | 0 | 1 | 7 | 9 | 9 | 9 | 3 |
| /radar · cold | 30 | 0 | 4 | 66 | 60 | 97 | 107 | 126 | 126 | 30 |
| /radar · warm | 30 | 0 | 0 | 0 | 1 | 1 | 6 | 7 | 7 | 2 |
| /meetings · cold | 30 | 0 | 0 | 65 | 63 | 98 | 103 | 134 | 134 | 33 |
| /meetings · warm | 30 | 0 | 0 | 0 | 1 | 5 | 7 | 8 | 8 | 2 |
| /events · cold | 30 | 0 | 25 | 65 | 68 | 101 | 107 | 109 | 109 | 27 |
| /events · warm | 30 | 0 | 0 | 1 | 4 | 12 | 18 | 22 | 22 | 6 |
| /knowledge · cold | 30 | 0 | 0 | 114 | 116 | 196 | 235 | 332 | 332 | 77 |
| /knowledge · warm | 29 | 1 | 0 | 29 | 26 | 42 | 48 | 61 | 61 | 15 |
| /settings · cold | 30 | 0 | 9 | 80 | 84 | 139 | 150 | 349 | 349 | 63 |
| /settings · warm | 30 | 0 | 0 | 1 | 8 | 20 | 24 | 92 | 92 | 17 |

## Opening pages directly, mobile, 500 contacts: time to usable (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| / · cold | 10 | 0 | 3028 | 3819 | 3879 | 4435 | 4817 | 4817 | 4817 | 501 |
| / · warm | 10 | 0 | 858 | 1268 | 1358 | 1672 | 1764 | 1764 | 1764 | 290 |
| /dashboard · cold | 10 | 0 | 4988 | 5630 | 5577 | 5829 | 6034 | 6034 | 6034 | 329 |
| /dashboard · warm | 10 | 0 | 1242 | 1657 | 1744 | 2061 | 2469 | 2469 | 2469 | 375 |
| /contacts · cold | 10 | 0 | 4400 | 5077 | 5020 | 5387 | 5780 | 5780 | 5780 | 438 |
| /contacts · warm | 10 | 0 | 969 | 1472 | 1590 | 2038 | 2319 | 2319 | 2319 | 428 |
| /contacts/[id] · cold | 10 | 0 | 4558 | 5356 | 5460 | 6206 | 6630 | 6630 | 6630 | 604 |
| /contacts/[id] · warm | 10 | 0 | 846 | 1523 | 1641 | 2084 | 2199 | 2199 | 2199 | 413 |
| /reminders · cold | 10 | 0 | 4353 | 4599 | 4706 | 5075 | 5262 | 5262 | 5262 | 279 |
| /reminders · warm | 10 | 0 | 698 | 1093 | 1181 | 1576 | 1721 | 1721 | 1721 | 323 |
| /chat · cold | 10 | 0 | 8129 | 9214 | 9553 | 10371 | 10614 | 10614 | 10614 | 835 |
| /chat · warm | 10 | 0 | 2552 | 3335 | 3410 | 4051 | 4354 | 4354 | 4354 | 614 |
| /graph · cold | 10 | 0 | 6973 | 8232 | 8478 | 9805 | 10424 | 10424 | 10424 | 1126 |
| /graph · warm | 10 | 0 | 2036 | 3250 | 3264 | 3914 | 3976 | 3976 | 3976 | 591 |

## Opening pages directly, desktop, 100 contacts: time to usable (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| /dashboard · cold | 5 | 0 | 647 | 873 | 888 | 1246 | 1246 | 1246 | 1246 | 245 |
| /dashboard · warm | 5 | 0 | 377 | 461 | 469 | 642 | 642 | 642 | 642 | 104 |
| /contacts · cold | 5 | 0 | 374 | 611 | 624 | 842 | 842 | 842 | 842 | 171 |
| /contacts · warm | 5 | 0 | 303 | 677 | 638 | 1066 | 1066 | 1066 | 1066 | 329 |
| /contacts/[id] · cold | 5 | 0 | 456 | 810 | 723 | 877 | 877 | 877 | 877 | 179 |
| /contacts/[id] · warm | 5 | 0 | 156 | 462 | 485 | 900 | 900 | 900 | 900 | 306 |
| /reminders · cold | 5 | 0 | 326 | 352 | 368 | 468 | 468 | 468 | 468 | 58 |
| /reminders · warm | 5 | 0 | 420 | 457 | 550 | 727 | 727 | 727 | 727 | 150 |
| /chat · cold | 5 | 0 | 1116 | 1145 | 1169 | 1307 | 1307 | 1307 | 1307 | 78 |
| /chat · warm | 5 | 0 | 653 | 869 | 823 | 890 | 890 | 890 | 890 | 97 |
| /graph · cold | 5 | 0 | 961 | 1120 | 1172 | 1545 | 1545 | 1545 | 1545 | 233 |
| /graph · warm | 5 | 0 | 556 | 595 | 642 | 820 | 820 | 820 | 820 | 109 |

## Opening pages directly, desktop, 2000 contacts: time to usable (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| /dashboard · cold | 5 | 0 | 886 | 1293 | 1227 | 1519 | 1519 | 1519 | 1519 | 235 |
| /dashboard · warm | 5 | 0 | 674 | 733 | 781 | 920 | 920 | 920 | 920 | 102 |
| /contacts · cold | 5 | 0 | 647 | 712 | 747 | 902 | 902 | 902 | 902 | 97 |
| /contacts · warm | 5 | 0 | 450 | 766 | 735 | 992 | 992 | 992 | 992 | 256 |
| /contacts/[id] · cold | 5 | 0 | 522 | 827 | 879 | 1468 | 1468 | 1468 | 1468 | 353 |
| /contacts/[id] · warm | 5 | 0 | 223 | 583 | 491 | 746 | 746 | 746 | 746 | 232 |
| /reminders · cold | 5 | 0 | 406 | 526 | 531 | 736 | 736 | 736 | 736 | 131 |
| /reminders · warm | 5 | 0 | 225 | 452 | 455 | 805 | 805 | 805 | 805 | 229 |
| /chat · cold | 5 | 0 | 1355 | 1407 | 1454 | 1672 | 1672 | 1672 | 1672 | 125 |
| /chat · warm | 5 | 0 | 899 | 1042 | 1056 | 1246 | 1246 | 1246 | 1246 | 142 |
| /graph · cold | 5 | 0 | 1205 | 1605 | 1482 | 1630 | 1630 | 1630 | 1630 | 194 |
| /graph · warm | 5 | 0 | 734 | 1006 | 988 | 1275 | 1275 | 1275 | 1275 | 220 |

## Opening pages directly, desktop, 5000 contacts: time to usable (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| /dashboard · cold | 5 | 0 | 1208 | 1333 | 1303 | 1401 | 1401 | 1401 | 1401 | 82 |
| /dashboard · warm | 5 | 0 | 742 | 1076 | 1022 | 1234 | 1234 | 1234 | 1234 | 203 |
| /contacts · cold | 5 | 0 | 662 | 784 | 775 | 896 | 896 | 896 | 896 | 102 |
| /contacts · warm | 5 | 0 | 538 | 761 | 773 | 1006 | 1006 | 1006 | 1006 | 228 |
| /contacts/[id] · cold | 5 | 0 | 526 | 580 | 701 | 998 | 998 | 998 | 998 | 212 |
| /contacts/[id] · warm | 5 | 0 | 295 | 581 | 549 | 738 | 738 | 738 | 738 | 187 |
| /reminders · cold | 5 | 0 | 371 | 423 | 476 | 763 | 763 | 763 | 763 | 162 |
| /reminders · warm | 5 | 0 | 205 | 490 | 515 | 839 | 839 | 839 | 839 | 226 |
| /chat · cold | 5 | 0 | 934 | 1305 | 1315 | 1733 | 1733 | 1733 | 1733 | 290 |
| /chat · warm | 5 | 0 | 610 | 944 | 920 | 1123 | 1123 | 1123 | 1123 | 211 |
| /graph · cold | 4 | 1 | 1302 | 1562 | 1778 | 2421 | 2421 | 2421 | 2421 | 479 |
| /graph · warm | 5 | 0 | 1282 | 1592 | 1524 | 1684 | 1684 | 1684 | 1684 | 167 |

## Opening pages directly, desktop, 10000 contacts: time to usable (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| /dashboard · cold | 5 | 0 | 980 | 1269 | 1256 | 1459 | 1459 | 1459 | 1459 | 184 |
| /dashboard · warm | 5 | 0 | 1064 | 1225 | 1291 | 1549 | 1549 | 1549 | 1549 | 202 |
| /contacts · cold | 5 | 0 | 522 | 805 | 792 | 1070 | 1070 | 1070 | 1070 | 205 |
| /contacts · warm | 5 | 0 | 555 | 869 | 810 | 1076 | 1076 | 1076 | 1076 | 236 |
| /contacts/[id] · cold | 5 | 0 | 894 | 928 | 958 | 1123 | 1123 | 1123 | 1123 | 93 |
| /contacts/[id] · warm | 5 | 0 | 255 | 929 | 937 | 1435 | 1435 | 1435 | 1435 | 460 |
| /reminders · cold | 5 | 0 | 371 | 418 | 468 | 724 | 724 | 724 | 724 | 145 |
| /reminders · warm | 5 | 0 | 385 | 441 | 528 | 937 | 937 | 937 | 937 | 231 |
| /chat · cold | 5 | 0 | 826 | 1257 | 1304 | 1619 | 1619 | 1619 | 1619 | 317 |
| /chat · warm | 5 | 0 | 759 | 891 | 985 | 1513 | 1513 | 1513 | 1513 | 308 |
| /graph · cold | 4 | 1 | 1850 | 2181 | 2273 | 2716 | 2716 | 2716 | 2716 | 360 |
| /graph · warm | 5 | 0 | 1167 | 1441 | 1586 | 2169 | 2169 | 2169 | 2169 | 386 |

## Using the app, desktop, 2000 contacts (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| search contacts | 0 | 6 | – | – | – | – | – | – | – | 0 |
| nav first /contacts | 5 | 0 | 139 | 184 | 275 | 531 | 531 | 531 | 531 | 167 |
| nav first /reminders | 5 | 0 | 55 | 90 | 84 | 104 | 104 | 104 | 104 | 18 |
| nav first /capture | 5 | 0 | 326 | 339 | 514 | 795 | 795 | 795 | 795 | 246 |
| nav first /chat | 5 | 0 | 44 | 69 | 216 | 570 | 570 | 570 | 570 | 236 |
| nav first /settings | 5 | 0 | 382 | 435 | 508 | 690 | 690 | 690 | 690 | 135 |
| nav first /graph | 5 | 0 | 38 | 55 | 54 | 78 | 78 | 78 | 78 | 16 |
| nav first /radar | 5 | 0 | 31 | 37 | 134 | 521 | 521 | 521 | 521 | 216 |
| nav first /events | 5 | 0 | 28 | 44 | 97 | 325 | 325 | 325 | 325 | 128 |
| nav revisit /dashboard | 5 | 0 | 54 | 90 | 80 | 103 | 103 | 103 | 103 | 23 |
| nav revisit /contacts | 5 | 0 | 65 | 76 | 77 | 89 | 89 | 89 | 89 | 10 |
| nav quick /reminders | 5 | 0 | 55 | 333 | 403 | 781 | 781 | 781 | 781 | 268 |
| nav revisit /contacts 2 | 5 | 0 | 59 | 88 | 165 | 492 | 492 | 492 | 492 | 183 |
| search clear | 5 | 0 | 3 | 123 | 109 | 209 | 209 | 209 | 209 | 102 |
| sort menu open | 5 | 0 | 24 | 33 | 32 | 38 | 38 | 38 | 38 | 6 |
| sort by closeness | 5 | 0 | 216 | 233 | 234 | 261 | 261 | 261 | 261 | 17 |
| filter gone quiet | 5 | 0 | 159 | 227 | 280 | 580 | 580 | 580 | 580 | 171 |
| filters cleared by nav | 5 | 0 | 62 | 69 | 79 | 121 | 121 | 121 | 121 | 25 |
| open profile | 5 | 0 | 113 | 506 | 377 | 578 | 578 | 578 | 578 | 238 |
| back to list | 5 | 0 | 34 | 169 | 130 | 231 | 231 | 231 | 231 | 91 |
| open second profile | 5 | 0 | 157 | 497 | 413 | 581 | 581 | 581 | 581 | 194 |
| edit sheet open | 5 | 0 | 16 | 25 | 24 | 34 | 34 | 34 | 34 | 6 |
| edit save | 5 | 0 | 637 | 671 | 689 | 771 | 771 | 771 | 771 | 51 |
| log sheet open | 5 | 0 | 13 | 24 | 30 | 74 | 74 | 74 | 74 | 25 |
| log note save | 5 | 0 | 531 | 562 | 629 | 879 | 879 | 879 | 879 | 143 |
| palette open | 5 | 0 | 10 | 14 | 19 | 46 | 46 | 46 | 46 | 15 |
| palette search | 5 | 0 | 250 | 366 | 370 | 500 | 500 | 500 | 500 | 115 |
| nav to reminders | 5 | 0 | 29 | 42 | 228 | 537 | 537 | 537 | 537 | 263 |
| reminder dialog open | 5 | 0 | 21 | 28 | 29 | 43 | 43 | 43 | 43 | 8 |
| reminder add | 5 | 0 | 347 | 403 | 532 | 880 | 880 | 880 | 880 | 228 |
| reminders done x3 | 5 | 0 | 819 | 1500 | 1306 | 1778 | 1778 | 1778 | 1778 | 420 |
| create contact | 5 | 0 | 1835 | 1890 | 1980 | 2391 | 2391 | 2391 | 2391 | 232 |

## Using the app, desktop, 10000 contacts (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| search contacts | 0 | 6 | – | – | – | – | – | – | – | 0 |
| nav first /contacts | 5 | 0 | 180 | 364 | 407 | 609 | 609 | 609 | 609 | 169 |
| nav first /reminders | 5 | 0 | 53 | 101 | 163 | 501 | 501 | 501 | 501 | 191 |
| nav first /capture | 5 | 0 | 335 | 354 | 577 | 1348 | 1348 | 1348 | 1348 | 437 |
| nav first /chat | 5 | 0 | 42 | 646 | 543 | 749 | 749 | 749 | 749 | 288 |
| nav first /settings | 5 | 0 | 397 | 546 | 652 | 1291 | 1291 | 1291 | 1291 | 369 |
| nav first /graph | 5 | 0 | 46 | 51 | 151 | 550 | 550 | 550 | 550 | 223 |
| nav first /radar | 5 | 0 | 21 | 25 | 127 | 515 | 515 | 515 | 515 | 218 |
| nav first /events | 5 | 0 | 33 | 34 | 93 | 324 | 324 | 324 | 324 | 129 |
| nav revisit /dashboard | 5 | 0 | 52 | 111 | 174 | 531 | 531 | 531 | 531 | 201 |
| nav revisit /contacts | 5 | 0 | 55 | 551 | 461 | 767 | 767 | 767 | 767 | 272 |
| nav quick /reminders | 5 | 0 | 36 | 324 | 235 | 383 | 383 | 383 | 383 | 163 |
| nav revisit /contacts 2 | 5 | 0 | 89 | 271 | 286 | 493 | 493 | 493 | 493 | 199 |
| search clear | 5 | 0 | 2 | 2 | 4 | 10 | 10 | 10 | 10 | 4 |
| sort menu open | 5 | 0 | 22 | 37 | 123 | 491 | 491 | 491 | 491 | 206 |
| sort by closeness | 5 | 0 | 216 | 268 | 301 | 512 | 512 | 512 | 512 | 121 |
| filter gone quiet | 5 | 0 | 218 | 263 | 314 | 501 | 501 | 501 | 501 | 115 |
| filters cleared by nav | 5 | 0 | 46 | 61 | 56 | 63 | 63 | 63 | 63 | 8 |
| open profile | 5 | 0 | 91 | 377 | 384 | 588 | 588 | 588 | 588 | 187 |
| back to list | 5 | 0 | 40 | 54 | 56 | 76 | 76 | 76 | 76 | 14 |
| open second profile | 5 | 0 | 85 | 563 | 393 | 630 | 630 | 630 | 630 | 270 |
| edit sheet open | 5 | 0 | 17 | 23 | 22 | 26 | 26 | 26 | 26 | 4 |
| edit save | 5 | 0 | 701 | 798 | 785 | 917 | 917 | 917 | 917 | 88 |
| log sheet open | 5 | 0 | 12 | 15 | 15 | 21 | 21 | 21 | 21 | 4 |
| log note save | 5 | 0 | 749 | 911 | 926 | 1228 | 1228 | 1228 | 1228 | 185 |
| palette open | 5 | 0 | 13 | 15 | 154 | 456 | 456 | 456 | 456 | 202 |
| palette search | 5 | 0 | 7 | 394 | 325 | 472 | 472 | 472 | 472 | 193 |
| nav to reminders | 5 | 0 | 28 | 32 | 34 | 46 | 46 | 46 | 46 | 7 |
| reminder dialog open | 5 | 0 | 19 | 32 | 119 | 489 | 489 | 489 | 489 | 207 |
| reminder add | 5 | 0 | 343 | 383 | 514 | 776 | 776 | 776 | 776 | 208 |
| reminders done x3 | 5 | 0 | 836 | 989 | 1105 | 1807 | 1807 | 1807 | 1807 | 399 |
| create contact | 5 | 0 | 1889 | 1918 | 1968 | 2196 | 2196 | 2196 | 2196 | 129 |

## Using the app, slow network, 500 contacts (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| nav first /contacts | 6 | 0 | 91 | 543 | 478 | 594 | 594 | 594 | 594 | 193 |
| nav first /reminders | 6 | 0 | 316 | 506 | 518 | 736 | 736 | 736 | 736 | 174 |
| nav first /capture | 6 | 0 | 335 | 631 | 606 | 741 | 741 | 741 | 741 | 139 |
| nav first /chat | 6 | 0 | 32 | 315 | 360 | 749 | 749 | 749 | 749 | 303 |
| nav first /settings | 6 | 0 | 641 | 872 | 978 | 1301 | 1301 | 1301 | 1301 | 269 |
| nav first /graph | 6 | 0 | 52 | 361 | 406 | 883 | 883 | 883 | 883 | 268 |
| nav first /radar | 6 | 0 | 32 | 322 | 417 | 727 | 727 | 727 | 727 | 244 |
| nav first /events | 6 | 0 | 41 | 328 | 381 | 656 | 656 | 656 | 656 | 224 |
| nav revisit /dashboard | 6 | 0 | 50 | 79 | 79 | 110 | 110 | 110 | 110 | 22 |
| nav revisit /contacts | 6 | 0 | 324 | 335 | 413 | 571 | 571 | 571 | 571 | 121 |
| nav quick /reminders | 6 | 0 | 54 | 326 | 298 | 514 | 514 | 514 | 514 | 203 |
| nav revisit /contacts 2 | 6 | 0 | 55 | 62 | 74 | 113 | 113 | 113 | 113 | 22 |
| search contacts | 6 | 0 | 459 | 468 | 607 | 834 | 834 | 834 | 834 | 166 |
| search clear | 6 | 0 | 49 | 98 | 136 | 339 | 339 | 339 | 339 | 107 |
| sort menu open | 6 | 0 | 22 | 27 | 30 | 42 | 42 | 42 | 42 | 7 |
| sort by closeness | 6 | 0 | 270 | 286 | 364 | 735 | 735 | 735 | 735 | 182 |
| filter gone quiet | 6 | 0 | 275 | 639 | 590 | 736 | 736 | 736 | 736 | 169 |
| filters cleared by nav | 6 | 0 | 53 | 89 | 152 | 506 | 506 | 506 | 506 | 175 |
| open profile | 6 | 0 | 230 | 237 | 257 | 293 | 293 | 293 | 293 | 27 |
| back to list | 6 | 0 | 47 | 50 | 54 | 64 | 64 | 64 | 64 | 7 |
| open second profile | 6 | 0 | 182 | 208 | 409 | 1112 | 1112 | 1112 | 1112 | 372 |
| edit sheet open | 6 | 0 | 21 | 24 | 27 | 36 | 36 | 36 | 36 | 6 |
| edit save | 6 | 0 | 728 | 761 | 902 | 1173 | 1173 | 1173 | 1173 | 201 |
| log sheet open | 6 | 0 | 13 | 17 | 17 | 22 | 22 | 22 | 22 | 4 |
| log note save | 6 | 0 | 628 | 717 | 743 | 975 | 975 | 975 | 975 | 127 |
| palette open | 6 | 0 | 9 | 13 | 13 | 18 | 18 | 18 | 18 | 4 |
| palette search | 6 | 0 | 377 | 378 | 453 | 826 | 826 | 826 | 826 | 183 |
| nav to reminders | 6 | 0 | 27 | 349 | 442 | 699 | 699 | 699 | 699 | 258 |
| reminder dialog open | 6 | 0 | 17 | 21 | 30 | 45 | 45 | 45 | 45 | 12 |
| reminder add | 6 | 0 | 463 | 474 | 571 | 1049 | 1049 | 1049 | 1049 | 235 |
| reminders done x3 | 6 | 0 | 656 | 1112 | 1110 | 1472 | 1472 | 1472 | 1472 | 314 |
| create contact | 6 | 0 | 1713 | 1720 | 1735 | 1765 | 1765 | 1765 | 1765 | 24 |

## New user (ms)

| Workflow | n | Errors | Min | P50 | Mean | P90 | P95 | P99 | Max | SD |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| server boot (copy + start) | 10 | 0 | 3438 | 3537 | 3622 | 3765 | 4061 | 4061 | 4061 | 186 |
| first page (cold server) | 10 | 0 | 461 | 530 | 667 | 915 | 1142 | 1142 | 1142 | 230 |
| open app -> welcome | 10 | 0 | 1219 | 1837 | 1845 | 2127 | 2377 | 2377 | 2377 | 371 |
| start quick setup | 10 | 0 | 240 | 305 | 493 | 716 | 766 | 766 | 766 | 243 |
| no LinkedIn | 10 | 0 | 45 | 213 | 234 | 409 | 717 | 717 | 717 | 204 |
| skip About you | 10 | 0 | 321 | 391 | 496 | 882 | 1021 | 1021 | 1021 | 246 |
| skip people | 10 | 0 | 88 | 133 | 155 | 213 | 293 | 293 | 293 | 61 |
| finish -> empty dashboard | 10 | 0 | 2908 | 3167 | 3216 | 3398 | 3643 | 3643 | 3643 | 213 |
| first visit /contacts | 10 | 0 | 85 | 495 | 624 | 1090 | 1139 | 1139 | 1139 | 388 |
| first visit /reminders | 10 | 0 | 55 | 125 | 142 | 182 | 437 | 437 | 437 | 113 |
| first visit /capture | 10 | 0 | 345 | 493 | 636 | 1098 | 1156 | 1156 | 1156 | 291 |
| first visit /chat | 10 | 0 | 116 | 517 | 538 | 784 | 834 | 834 | 834 | 245 |
| first visit /graph | 10 | 0 | 39 | 99 | 228 | 658 | 686 | 686 | 686 | 244 |
| first visit /radar | 10 | 0 | 39 | 46 | 325 | 880 | 1366 | 1366 | 1366 | 469 |
| first visit /meetings | 10 | 0 | 45 | 102 | 278 | 560 | 615 | 615 | 615 | 237 |
| first visit /knowledge | 10 | 0 | 29 | 34 | 205 | 643 | 667 | 667 | 667 | 268 |
| first visit /events | 10 | 0 | 40 | 97 | 231 | 597 | 788 | 788 | 788 | 267 |
| first visit /settings | 10 | 0 | 216 | 690 | 626 | 778 | 882 | 882 | 882 | 197 |
| add first contact | 10 | 0 | 2135 | 2212 | 2325 | 2566 | 2812 | 2812 | 2812 | 225 |
| contact is on the list | 10 | 0 | 179 | 419 | 536 | 863 | 1336 | 1336 | 1336 | 339 |
| check: persisted | 10 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

## Production, public pages only

First-byte times of plain GET requests to the live site, outside any account: [`raw/production/public-get.tsv`](raw/production/public-get.tsv).


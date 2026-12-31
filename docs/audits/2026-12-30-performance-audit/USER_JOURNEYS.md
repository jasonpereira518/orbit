# User journeys

What was simulated, step by step, and how each step's end is decided. The scripts are in [`scripts/dev/perf/journeys`](../../../scripts/dev/perf/journeys); numbers are in [BASELINE_BENCHMARKS.md](BASELINE_BENCHMARKS.md).

**How time is counted.** A step starts at the browser's own input event (or at the navigation) and ends at the first frame where the right content is on screen and no skeleton is. A skeleton never counts as loaded. For steps that change something, `settled` is when the last page render or action caused by the step has finished.

## A. New user (`newuser.mjs`)

Each run starts a new server on a new copy of an empty account, so every run really is a first visit.

| Step | Ends when |
|---|---|
| Server boot | the server answers |
| Landing page, cold server | the headline is there |
| Open the app | "Welcome to Orbit" |
| Quick setup: start, no LinkedIn, skip About you, skip people | the next screen's heading |
| Finish setup | the empty dashboard, "Your orbit is empty" |
| First visit to Contacts, Reminders, Capture, Chat, Graph, Radar, Meetings, Knowledge, Events, Settings | the page's heading, no skeleton |
| Add the first contact | the new person's profile |
| Reload the contacts list | the person is on it |

**Not covered:** Clerk's sign-up and sign-in. Local production builds have no Clerk keys, and no real account may be used. `/sign-in` was only timed from outside, as a public page.

## B. Returning user (`bench.mjs --suite=work`)

One session per run in a new browser context: open the dashboard, then the steps below in order.

| Group | Steps |
|---|---|
| Moving around | first visit to 8 pages, 3 revisits, one click without a pause |
| Contacts list | search, clear, open the sort menu, sort by closeness, filter "gone quiet", clear by navigating |
| Profiles | open one, go back, open another |
| Editing | open the edit sheet, save a new company; open the log sheet, save a note |
| Palette | open with Ctrl+K, search a name |
| Reminders | open the dialog, add one, tick off three in a row |
| Creating | add a contact with an email address |
| Persistence | reload the new profile and check that the person is stored |

A click rests on its target for 120 ms first, as a hand does; `nav quick` has no rest.

## C. Pages on their own (`bench.mjs --suite=loads`)

13 routes, each in a new browser context (cold cache) and again in the same one (warm cache).

## D. Growing accounts

The same scripts at 0, 100, 500, 2,000, 5,000 and 10,000 contacts, with about five interactions per contact, tags, reminders, companies and schools. `latency/seed.ts` writes them, into throwaway PGlite folders only.

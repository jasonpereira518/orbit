# Remaining opportunities

What is still slow, why, and what it would take. Sizes marked "estimate" were not measured here.

## Needs a decision from Jason

| Opportunity | Why it matters | What it needs |
|---|---|---|
| **Search and filter in the browser** | Contact search still takes a round trip per pause in typing, so it cannot get under 100 ms | An encrypted-at-rest or memory-only copy of names, companies and tags in the browser, rules for freshness and sign-out, and a privacy page change. This is a new architecture, not a tweak |
| **Optimistic saves** | An edit or a logged note shows only after the server has answered | Agreement on what to show when a save then fails. Reminders already work this way |
| **Server cold starts** | The first request to an idle function pays for loading the page's code. Not measurable on this machine | Either a paid plan that keeps functions warm, or accept it. The code loaded per page was reduced here (O11) |
| **AI answer time** | Nearly all of a chat answer's time is the model's own | A provider key in a test environment, then the existing evals (`npm run eval:ai`) for each model or context change. Nothing was changed here because the quality could not be checked |

## Ready branches, left for their own review

These are Jason's own branches from December 22. They were not merged into this one because their gain is
fewer database reads or function calls rather than less waiting, or because they touch files that open
pull requests also change.

| Branch or commit | What it does | Note |
|---|---|---|
| `claude/opt-outreach-queue` | Skips whole-network reads when nobody has been met yet | Conflicts with this branch in `src/lib/reminders.ts` |
| `claude/opt-idle-gates` | Lets background checks go idle, so the database can sleep | Cost, not speed |
| `claude/opt-contact-photos` | Loads stored photos straight from Blob instead of through a function | Would cut function calls on Contacts the most |
| `d2f4f1802` | App stylesheet generated from `src` only | About 1.8 KB less gzipped CSS |
| `18474633f` + `51a1675d6` | No toast code on marketing pages | About 11 KB less there (estimate), 1.6 KB more on app pages |

## Worth doing next, no decision needed

1. **First visit on a phone.** It is the weakest number in the app. Signed-in pages load 500 to 900 KB of
   JavaScript, and on a slow connection most of the wait is that download. `/chat`, `/capture` and
   `/meetings` are the heaviest. Start with what the shared shell loads on every page.
2. **Settings.** Opening it runs three Server Actions from the browser, one after the other, because Next
   sends them one at a time. Reading them in the page itself would save two round trips.
3. **Constellation above 2,000 people.** The page sends 2.5 MB of data at 5,000 contacts. A slimmer first
   payload is possible, but every person must still appear, so it needs its own design.
4. **Dashboard at 10,000 contacts.** Statement count stays flat, but the time inside the statements grows.
   Take query plans on a Neon branch before changing anything; the plans of the local database do not
   say anything about Neon.

## Better evidence

- **Real visitors.** `/admin/analytics` already collects LCP, INP and CLS. Compare the weeks before and
  after this branch ships; lab numbers cannot replace that.
- **A Neon branch.** Running the same scripts against a throwaway branch would replace the assumed 20 ms
  per statement with real round trips, and would cover meaning search (pgvector).

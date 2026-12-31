# Bottleneck analysis

What a person waits for in Orbit, and why. Measured on `6485f8390` before any change: production
build, real Chrome, 500 contacts, 40 ms of network and 20 ms per database statement. Times are P50
over 30 runs unless marked otherwise. Method and caveats: [BASELINE_BENCHMARKS.md](BASELINE_BENCHMARKS.md).

## In short

Orbit's pages are not slow to compute. Most of the waiting comes from four habits:

1. **A save waits for things the person did not ask for** (a photo lookup, a queue request).
2. **The same page is rendered two or three times for one click.**
3. **A skeleton that did not need to appear.** Once React shows a loading placeholder it keeps it for
   about 300 ms, so data that arrives after 100 ms is seen after 335 ms.
4. **Round trips in a row that could overlap.** Each database statement is its own HTTPS request on Neon.

## Findings

| # | Where | Measured | Cause | Kind |
|---|---|--:|---|---|
| B1 | Add a contact | **1,936 ms** | `createContactDetailed` waits up to 2.5 s for a photo lookup, then the form waits for a second request that only queues a work-history search | backend, external |
| B2 | Tick off three reminders | **1,060 ms**, settles after 2.2 s | 16 requests: each click is one save, two full page refreshes and two counts refreshes. The next click's save waits behind the counts, because Next sends Server Actions one at a time | frontend, duplicate requests |
| B3 | Open Chat directly | **1,403 ms** first visit, 956 ms after | The chat panel's code is requested only after the page has hydrated, and its placeholder then holds for 300 ms | frontend, code loading |
| B4 | Open the constellation directly | **1,333 ms** first visit, 797 ms after | Same: the chart's code (about 160 KB) is requested about 400 ms after the page could have asked for it | frontend, code loading |
| B5 | First click on Capture | **374 ms**, never under 330 | Data is there at about 150 ms and the code is preloaded, but `next/dynamic` still suspends once and React holds the placeholder | frontend, rendering |
| B6 | Every save | 23 to 50 extra prefetch requests | A hovered link keeps `prefetch={true}` for good, so each save renders in full every page hovered since (`/capture`, other profiles) | frontend, server load |
| B7 | Save an edit, log a note | **809 / 812 ms** | About 14 statements one after the other before the page render starts; several do not depend on each other | database round trips |
| B8 | Every contacts, reminders or capture action | one repeat read here, up to three in production | The gate reads the account row, then page and plan checks read the same row again: `cache()` does nothing inside a Server Action | database round trips |
| B9 | Events page | the event lists are read twice | `listEventsByTab()` is called by the page and again by its list | duplicate query |
| B10 | A saved capture's page | 405 KB of JavaScript, at its budget | A 40 KB markdown parser is sent to the browser to format text the server already has | bundle |

## How each was found

- **B1.** Statement trace of one create: 16 statements in a row (about 480 ms), then nothing for the
  length of the outside lookup. A contact with no email or LinkedIn does not pay it. Outside lookups
  answer in a fixed 400 ms here, so the real wait depends on the provider, up to the 2.5 s limit.
  The wait buys nothing on screen: the profile already asks for a missing photo itself
  (`resolveOnDemand` in `contact-profile-hero.tsx`), with the same sources.
- **B2.** Request log per click. Next already returns the page's new render in the response of an action
  that revalidates a path (`action-handler.js`: `skipPageRendering` is false once anything was
  revalidated), so `router.refresh()` after it is a second render.
- **B3, B4.** Request waterfalls. On `/chat` the panel's code starts at 988 ms while the document was
  complete at about 370 ms.
- **B5.** Minimum of 330 ms across 30 runs although the page's data was complete between 147 and 193 ms.
- **B7, B8.** Statement traces of each save.

## Looked at and not a problem

- **First visit to Reminders after Contacts.** An early run showed 1.6 s. That was the test server:
  over HTTP/1.1 Chrome allows six requests at a time, and photo lookups filled them. Over HTTP/2, as
  in production, it is 85 ms. Those first results are kept in `raw/superseded-http1/` and used nowhere.
- **Related people on a profile** (about 120 ms of database time at 500 contacts here). The query is
  already indexed for Postgres, and streams in after the page is usable.
- **The end of onboarding** (3 s). It is the "Enter orbit" animation, which is deliberate.
- **Layout shift, blocking time, LCP.** All inside the targets on desktop at P50.

## Database design

No missing index was found on the paths measured. Earlier passes (v171 and later) covered them, and
their plans were taken on Postgres 16 at 100,000 contacts. This audit had no Postgres server to
re-run them on; PGlite plans would not say anything about Neon.

## Local-first and sync

Orbit has no local copy of the data in the browser: every page is server-rendered, with a small queue
for reminder actions taken offline. So "local search under 100 ms" is not reachable without a new
architecture (see [REMAINING_OPPORTUNITIES.md](REMAINING_OPPORTUNITIES.md)). The queue was not changed.

## AI

The chat and capture paths were read, not changed. Their time is the model's own, and this machine has
no provider key, so quality after a change could not have been checked.

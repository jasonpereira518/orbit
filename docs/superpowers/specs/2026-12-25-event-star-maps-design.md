# Event star maps: design and plan

2026-12-25. Approved by Jason the same day ("Build it").

## What and why

An event with no cover photo shows a flat color gradient today, on its card and on its page. It says nothing about the event. Replace it with a night sky in the event's own color, where the guests are the stars.

**Success:** an event without a photo looks finished, no two look alike, and the picture changes as you connect with people.

## Jason's choices (Dec 25)

| | |
|---|---|
| Look | A, the constellation (over B, star atlas, and C, galaxy) |
| Movement | Gold stars light one after another when an event is opened, then rest. Cards on the list stay still |

## What it shows

- **Sky:** dark, glowing in the event's color. The same in light and dark mode, as a photo would be.
- **Constellation:** every event has its own shape, worked out from its id, so it is the same every time.
  - A guest who is already in your network is a **gold star**, joined by a fine gold line.
  - The shape starts with 7 faint stars on dotted lines and lights up as you connect. From the 8th person it grows, up to 14.
  - Past 14, extra people you know are small gold stars in the sky around it.
- **White stars:** the other guests, one each. At most 40 on a card and 160 on the event page, to keep pages light.
- **No guest list yet:** the faint shape alone. It stands for nobody, so it never turns gold by itself.
- **Stars never move.** Connecting with someone lights a star or adds one. The rest stay where they were.

"In your network" is the count the card already prints ("11 of 42 connected"), so the picture and the words always agree.

## Where

| Place | Change |
|---|---|
| Event card (Upcoming, Past, hidden events) | Star map, still |
| Event page header | Star map, lights up. Title on the left, shape on the right; on a phone the shape sits above the title |
| Recommended tab | Faint shape only, since there are no guests yet |

Events with a cover photo do not change. A color chosen in the palette picker recolors the sky.

## Not doing

- Names on hover or clickable stars. The guest list is on the same page.
- Any movement on the list.
- Any database change, new query or download.

## Approaches

1. **Drawn on the server as a small SVG (chosen).** No script in the browser and no flash on load. The markup must stay small, because a list can hold 100 cards. Guests are packed into a few paths instead of one shape each: 1 to 3.4 KB a card in the mockups.
2. **Canvas in the browser.** Smaller page, but cards stay blank until the script runs, and each card needs one.
3. **A picture saved per event.** Has to be redrawn on every new connection, and needs storage.

## Build steps

Each step starts with a failing test.

**0. Catch up with `main`.** It is 69 commits ahead and changed the event card. Merge it in first.

**1. The drawing rules.** New `src/lib/events/star-map.ts`, with no browser, database or Next code in it.
- `eventStarMap({ id, guests, known, shape })`, where `shape` is `card` or `hero`, returns where every star goes. A phone uses the `hero` drawing: the shape has a frame of its own, and the stylesheet puts it above the title there and beside it on a wide screen.
- `eventSky(color)` in `src/lib/events/theme.ts` replaces `eventGradient`. It keeps a `linear-gradient` base.
- Tests, in new `scripts/smoke-event-star-map.ts`:
  - same input, same drawing; different events, different shapes
  - going from `known` to `known + 1` moves no star, for every step from 0 to 20
  - gold stars equal `known` up to the cap; no gold at 0
  - lines never cross, and every star is inside the frame
  - 0, 1, 7, 8, 14, 15, 40 and 5,000 guests all draw; more known than guests does not break it
  - a card is at most 3.5 KB, and the event page at most 12 KB

**2. The cards.** New `src/components/events/event-star-map.tsx`, hidden from screen readers because the counts are already in words. Used by `event-card.tsx` and `recommended-events-tab.tsx`.

**3. The event page.** `event-hero.tsx` shows the faint shape at once, then the lit one when the guest list arrives. The page already loads that list, so there is no new query. If it fails to load, the faint shape stays.
- Each star fades and grows in over 320ms, 45ms apart, all done in under a second. Styles go in `src/app/theme.css`.
- Connecting with someone while the page is open lights only their star.
- With reduced motion on, everything is lit from the start.

**4. Finish.** A "Star maps" entry in `docs/brand.md`, the test registered in `scripts/run-smoke.ts`, and the related event tests updated.

## Checking it

1. New and related event tests, type check, lint, and `check:sources`.
2. In the running app with sample events: 0, 1, 8, 42 and 180 guests; light and dark mode; phone, tablet and wide screens; a very long title; reduced motion; changing the color; connecting with someone; an event with a photo looking as it does today.
3. White title text at least 4.5:1 against the sky, measured across the full range of event colors.
4. Production build and page-size budget, then CI for the full suite.

Then push to PR 897, extend its description, and send Jason pictures and a short recording from the real app. Not merged.

## As built

- **Clear of the title and the Theme color button:** the stylesheet decides this, so it was measured in a browser and not in a test. Every shape sits inside one ellipse, and that ellipse clears both at every width checked from 320 to 2,200 px.
- **Sizes:** a full card is 3.0 KB and a full event page header 9.5 KB. A hundred cards take about 35 ms to draw on the server.
- **Phone cards:** one long event title used to push every card on the page past the right edge of a phone. Fixed here, with a test, because it cut the constellations in half.
- **Adding a recommended event** gives it a new id, so its constellation changes once, at that moment.

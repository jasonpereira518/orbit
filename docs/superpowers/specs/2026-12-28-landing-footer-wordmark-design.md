# Landing footer wordmark: the headline's stars become "Orbit"

2026-12-28. Status: **built.** Size: small to medium, because it changes the closing's drawing.

The word is the approved canvas board "Footer wordmark 1: stars settle" (`WordmarkSettle.dc.html`, `WordmarkSettlePhone.dc.html`). The stars that write it are the ones around "Don't lose the person who gets you hired."

## What and why

Today the rings around the headline scroll away, and the page ends on "Orbit" in a grid of dots, cut off by the bottom edge. The two have nothing to do with each other. The people you met should be the stars that write the name.

## What you see

1. The closing finishes exactly as it does now: three rings round the headline, three people named.
2. As you scroll on, the rings let go. Their lines and the three names fade, and the stars come down past the answers and the email line, staying in the window with you.
3. They pile up into the word, from the feet of the letters to the top.
4. The three people's gold stars come too. Owen's lands in the "O" and Leila's in the "b". Priya's comes in last and is the dot of the "i".

There is no separate Milky Way. The rings hold about 1,700 stars and the word needs about 7,400, so each ring star parts into a few finer ones as it falls. Every star in the word starts from a star around the headline.

## How the word looks

As on the board: fine scattered stars, white at the top and gold at the bottom, about 20 bright ones, a soft light inside the letters, and the gold star with its rays. The links sit above it. A pointer or a tap makes the stars near it glint, then they calm down. This is not today's even grid of dots.

## Rules

- It follows the scroll both ways. Nothing is held still for it and nothing plays by itself. When the page stops, it stops and draws nothing. Only the pointer's glint fades on its own.
- The page is no taller than today at any window size.
- The word is as wide as the answers above it (1024 px on a laptop). It is a little narrower below 1280 px to clear the YouTube and LinkedIn icons, and smaller on a phone held sideways so the menu bar covers no link.
- The falling stars pass behind the text, never over it, and nothing dims them near it. For that the email box loses its dark fill, and the soft gold glow behind the footer goes.
- The rings as they gather, the headline, the buttons and the starry background are not touched, but for one thing: the ring's stars used to fade out around the three names, and now they don't, so that text never dims a star.
- Reduced motion shows the finished rings and the finished word, still.
- The waitlist page (`/interest`) keeps the word it has today.

## How

- **`closing-rings.ts`** goes on drawing once the rings are finished. Its two canvases slide down with the scroll, so they keep covering the window and stay behind and in front of the headline as now. Gathering the rings is left as it is, but for the stars around the names.
- **New file, `closing-letters.ts`:** where the word's stars sit, and which ring star each one comes from. Left goes to left and right to right, so they don't cross. The matching is plain arithmetic, so it can be tested without a browser.
- **`landing-scenes.tsx`:** the footer's links, then an empty box that holds the word's place in the server's HTML, so nothing jumps.
- **`waitlist-form.tsx`:** the email box's fill.
- `footer-wordmark.tsx` stays for `/interest`. The landing page stops loading it, so its first load gets a little smaller.
- The letters are measured in the real font, and again when the window or the fonts change.

## Measured on the built page

Height is everything below the finished closing, against the page before this change.

| Window | Page height | Word |
| --- | --- | --- |
| 2560x1300 | 7 px shorter | 1408 px |
| 1920x1080 | 6 px shorter | 1229 px |
| 1512x751 | 5 px shorter | 1024 px |
| 1440x810 | 5 px shorter | 1024 px |
| 1440x640 | 5 px shorter | 1024 px |
| 1024x768 | the same | 888 px |
| 768x1024 | 19 px shorter | 632 px |
| 844x390 | 72 px shorter | 510 px |
| 430x932 | 68 px shorter | 382 px |
| 390x844 | 72 px shorter | 342 px |
| 390x664 | 71 px shorter | 342 px |
| 360x640 | 74 px shorter | 312 px |
| 320x568 | 77 px shorter | 272 px |

At each size no footer link is covered, the word does not touch the two icons, and the usual frame takes 16.7 ms (60 a second) while scrolling through it, in Chrome on this Mac.

Priya's star now comes down beside the "Get updates" button, not behind it, and turns in at the very end.

## Checks

- Browser tests at laptop, tablet and phone sizes: no taller than today, the word finished at the bottom, still when left alone, the same picture on the way back up, reduced motion.
- A test of the matching: every star of the word has a ring star, all of them land inside the letters, the same every time, and Priya's is on the dot of the "i".
- The closing's own tests still pass unchanged.
- The footer's own checks: links, then the word, with nothing after it.
- `/interest` unchanged, speed on real graphics, the first-load budget, accessibility, types, lint and a production build.
- Not covered here: a real phone, Safari and Firefox.

## Approaches

1. **Picked. The rings' own stars become the word.** One drawing from the headline to the footer.
2. The board as it stands, with a Milky Way of its own in the footer. Simpler, but the headline's stars and the word stay unrelated.
3. The ending built and undone on Dec 28. It also started from the rings, but went by way of a Milky Way and ended in today's grid of dots, with the links under the word.

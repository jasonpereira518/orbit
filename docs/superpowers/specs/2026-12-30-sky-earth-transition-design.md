# Sky to Earth: everyone flies home

Status: **approved by Jason on Dec 30 2026** and built the same day.
Belongs to "People on Earth" (`2026-12-28-people-on-earth-design.md`), same branch and pull request.

## Why

The Constellation shows the same people twice: by who they know (the sky), and by where they live (the
Earth). Today the switch is a cross-fade, so nothing says they are the same people. The first press also
goes to near-black for about half a second while the Earth loads, and going back the two pictures ghost
over each other.

Jason chose A of three moving mockups on Dec 30 2026: each person's star leaves its constellation, flies
to their city and becomes that city's gold light.

## What you see

**To the Earth, 1.9 s the first time**

1. **The constellations let go (0.3 s).** Names, lines and color fade to dark. Only the stars stay,
   exactly where they were.
2. **The Earth rises and everyone flies (1.6 s).** The globe comes up from below while the stars leave,
   the middle of the sky first, in slight curves, turning from their own color to gold.
3. **They land.** A city's light grows as its people arrive. City names, then the buttons, come last.

**Back to the sky, 1.4 s.** The same in reverse: lights go out as people leave, the Earth sinks away, the
stars reach their places, and the names and lines return around them.

**After that, about half as long** (1.0 s and 0.8 s) until the page is reloaded, so it never slows down
someone comparing the two.

One change from the mockup: there the names faded while the stars were already leaving. On the real page
the sky stays underneath untouched, so a star that left early would be seen twice. Letting the names go
first avoids that, and it covers the wait below.

## What happens when…

| | |
|---|---|
| The Earth isn't loaded yet | The stars wait where they are, on the dark sky, and leave when it is ready. Never an empty screen. "Finding your cities…" appears only after a second. Loading starts when the pointer or a finger nears the switch |
| You press the switch halfway | It turns round from where it is, as often as you like |
| You drag, scroll, tap or press a key on the way | It lands at once, and what you did counts |
| Someone has no city | Their star fades where it is. "5 people have no city yet" is unchanged |
| A city has people who aren't in the sky | Its light comes on by itself, nearest first, as now |
| You had zoomed in on the Earth | People leave from where their cities are on screen, or from the globe's edge. The Earth is where you left it next time |
| You are zoomed in on the sky, or filtering it | Stars leave from where they are, as bright as they are. Those off screen come in from the edge |
| More than 400 people | 400 stars fly: those on screen first, then an even share of the rest. 200 on a phone, where more is only a crowd (changed while building) |
| Reduced motion, no WebGL, or the sky still opening | Today's plain fade |
| Back from someone's profile | Straight to the Earth, no flight. The guided tour still has only the sky |

## How it is built

- **The sky is not touched.** The Earth's panel already lies over it. The flying stars are copies, drawn on
  one canvas above that panel and removed on landing. They use the sky's own star drawing, so nothing pops
  as they leave. No change to how the sky or its stars look.
- **One number runs it all**, 0 for the sky and 1 for the Earth: camera, stars, lights and fades are all
  drawings of it. That is why it can turn round anywhere. The Earth's own drawing loop drives it, so stars
  and cities can't drift apart, and nothing runs once it has landed.
- **Who lives where.** The page doesn't know this today, only how many people each city has. When the Earth
  loads, the page asks about the (at most 400) people it will fly, and gets back one city number each. The
  server answers only for the signed-in account's own people. No typed locations are sent, and nothing
  leaves Orbit.

| File | Change |
|---|---|
| `src/lib/earth/flight.ts` (new) | The timing, the paths, which 400, when each light is on. No drawing, so it can be tested |
| `src/components/graph/earth/earth-flight.ts` (new) | Draws the stars. Loads with the Earth, so the sky pays nothing for it |
| `src/lib/graph/sky-stars.ts` (new) | Where each star is on screen, asked for only when a flight starts |
| `graph-canvas-flow.tsx`, `window-star-canvas.tsx` | Answer that question; share the star drawing |
| `earth-scene.ts`, `earth-view.tsx`, `sky-or-earth.tsx` | Take part in the flight; buttons appear on landing. The glide down stays for when there is no flight |
| `earth-data.ts`, `earth-input.ts`, `earth-types.ts`, `actions/earth.ts` | A city number for each person asked about |

No database change, no new package, no download.

## Smoothness

Measured Dec 30 before building it, on the real page (test version, example people, 1440×900):

- 400 stars flying over the sky: no frame longer than 5 ms.
- The switch itself pauses the page, with or without flying stars: 25 to 63 ms in the first frame after the
  press, up to 33 ms more within the next tenth of a second, and about 17 ms when the sky is hidden under
  the Earth. All of it comes from handing the page from one view to the other.

So all three happen while nothing is moving. The flight's clock starts a tenth of a second after the press,
and the sky is hidden at the end of step 1, before the stars leave. The target: **once something moves, no
frame over 34 ms** on a computer, at 100 and at 5,000 people (the most the sky draws), and the same at phone
size with the processor slowed four times. If a machine can't keep up, trails go first, then
the number of stars.

### Measured once built

On the development version, which is slower than the live one: a production build answers 503 without
sign-in keys, so it could not be measured here. Frame times while stars are flying:

| | Usual frame | Slowest |
|---|---|---|
| Computer, 85 people, 6 flights | 2 to 3 ms | 19 ms |
| Computer, 5,000 people, 17 flights | 2 to 5 ms | 32 ms in 14 of them; the other three had a pause of 0.5 to 1.3 s with no page code running |
| Phone size, processor 4× slower, 5,000 people | 12 to 36 ms | 30 to 63 ms, and 117 ms on the first flight |
| Phone size, processor 4× slower, 85 people | 17 to 59 ms | 44 to 122 ms |
| Turning the Earth by hand on that same phone | 13 to 34 ms | 42 to 110 ms |

**So a computer meets the target and the slowed phone does not.** There it is about as smooth as turning the
Earth by hand. That is after halving the stars on narrow screens and letting trails go first.

- The press itself, before anything moves, takes 16 to 118 ms on a computer and 0.2 to 0.8 s on the slowed
  phone. The page restyles the whole sky when it stops being the active view. It did so before anyone flew,
  and a press with no flight is no quicker.
- Windows holds back Chrome's picture for up to half a second at a time while the screen is locked, on any
  page. The runs above used `--disable-direct-composition`, checked before and after against a page with no
  Orbit code. Without it the numbers say nothing.

Not measured: a real phone.

## Order of work

Each step starts with a test that fails.

1. The timing and paths: starts and ends exactly on the star and the city, no jump when turned round at any
   point, 400 at most, every light full at the end whoever flew.
2. Who lives where: only your own people, at most 400 asked, nobody else's ids answered.
3. Where the stars are, checked against the real stars on the page: within a pixel, zoomed in and out.
4. The flight on the page, both ways, with everything in the table above.
5. Browser tests: press the switch five times fast and end on the right view; Back from a profile; reduced
   motion; keyboard only; the existing Earth and Constellation tests unchanged.
6. Film it frame by frame at computer and phone size, measure it, then the full test run and a fresh review.
7. Commit, push, update the pull request, `docs/brand.md` and `docs/graphics-ideas.md`, and send Jason a
   film strip of the real thing.

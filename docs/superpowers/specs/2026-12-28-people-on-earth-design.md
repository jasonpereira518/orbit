# Your people on Earth: design and plan

> **Changed on 2026-12-29:** the map, the light and how close you can come. See [A sharper Earth](#a-sharper-earth-2026-12-29) at the end; where the two disagree, that section is right.

2026-12-28. Look chosen by Jason: B, low orbit. Plan approved by Jason the same day ("Build it"), including the city list download.

## What and why

The Constellation shows who you know by company and school. It can't answer "who do I know in New York?", which matters before a trip, a move or an event. This adds a second view of the same people: the Earth at night, with a gold light on each city where you know someone. Tap a light to see who is there.

**Success:** from the Constellation page, you can see who you know in a city in two taps.

## Jason's choices

| | |
|---|---|
| Idea | "Your people on Earth", from the Dec 26 list |
| Look | B, low orbit, over A (whole globe) and C (flat map) |
| The sky | Stays exactly as it is ("Keep how it is today", Dec 22) |

## How it works

- **The switch.** "Sky | Earth" in the Constellation header. The page always opens on the sky. If you open someone's profile from the Earth and go back, you return to the same city. On narrow phones the switch shows only its icons, so it fits beside today's "show everyone" switch. That one is hidden on the Earth, where it does nothing.
- **Opening.** The first time in a visit, the whole globe glides down to low orbit in about two seconds and the lights come on, nearest to you first. After that it opens at once. You can drag or tap at any point and the glide gives way.
- **Where it opens.** Over the part of the world where most of your people are.
- **Moving around.** Drag to turn. Scroll or pinch to go between low orbit and the whole globe. Home returns to the opening view. Added while building: a small button beside Home that does the same as pinching, for anyone who can't pinch or scroll.
- **Lights.** One per city, brighter with more people, with its name and count. Places within about 75 km share one light, named after the largest ("Raleigh area"). When names would overlap, the city with fewer people loses its name, not its light.
- **Who counts.** Everyone with a city, not only the people the sky shows by default.
- **Lines.** Thin, faint gold arcs from your own city to the others. Your city is the one in Settings, or the one from your LinkedIn profile. With neither, there are no lines.
- **A city's panel.** Name, count, then the people, closest first, 30 at a time. Tapping a person opens their profile. A side panel on a computer, a bottom sheet on a phone.
- **Places.** A button that lists every city with its count, most people first. It is also the full version for keyboards and screen readers.
- **Search.** Finds a person or a city and turns the Earth to it.
- **No city.** "12 people have no city yet" opens a list of them, showing what is typed now ("Remote", "California"). A state or country alone gets no light, because putting it on a city would be a guess.
- **Nobody has a city.** The Earth still shows, with one line on how to add one.
- **Reduced motion.** No glide. Turning to a city is a cut, not a sweep.
- **No 3D graphics on the device.** The Places list shows instead.

## Matching a typed place to a city

Places are free text: "NYC", "Greater Boston", "Austin, Texas, United States". Matching happens on Orbit's own server. No contact's place is sent to another company.

- **City list:** GeoNames, every town of 5,000 people or more. Free to use with credit (CC BY 4.0). It needs a one-time download of three files from download.geonames.org: `cities5000.zip` (5.7 MB), `admin1CodesASCII.txt` (0.1 MB) and `countryInfo.txt` (0.03 MB). A script trims them to one file kept in the repo and used only on the server.
- **Credit:** "City data: GeoNames" at the foot of the Places list.
- **Rules:** a state or country in the text decides between cities with the same name ("Portland, Maine"). With neither, the largest wins. "Greater", "Metro", "Area" and similar words are ignored. Short aliases cover "NYC", "SF Bay Area", "DFW" and "Bangalore Urban".
- **No city rather than a namesake** (added after the code review): a small town the list doesn't have ("Hamilton, New York"), a state or region on its own ("Goa", "North Carolina"), and a shared name followed by words we can't read ("Cambridge, near the lake") give no city.
- **Tried so far:** a rough matcher with about 150 hand-typed cities placed 80 of 85 sample people. The other 5 say "Remote". Of 28 deliberately awkward names it got 23. The 5 misses become tests.

## The main risk

Orbit's contacts often have no place. LinkedIn's connections export doesn't include one. Places come from Google and Microsoft contacts, Notion, the browser extension, notes, or typing. Nobody has counted how many of Jason's real contacts have one, so his Earth may look sparse at first. The "no city yet" list is there to make that visible and fixable.

## Not doing

- Filling in missing cities automatically.
- Showing the Earth on the dashboard.
- Using anyone's live location. That is the separate "People near you" plan.
- Remembering the Earth as your default view.
- Any database change.

## Approaches

1. **A small Earth drawn directly by the graphics chip, with names and lights as normal page elements (chosen).** Light to load, sharp text, real buttons. The mockups work this way.
2. **The three.js library, as on today's landing page.** Familiar, but a large download for one ball, and PR 899 is moving the landing page off it.
3. **A map service such as Mapbox.** Streets and search for free, but it costs money at scale, looks like a map rather than Orbit, and would send contacts' places to another company.

**Loading people:** cities and counts first, then the people of one city when you tap it. Sending everyone up front is simpler, but slow with tens of thousands of contacts.

## Build steps

Each step starts with a failing test.

**0. Catch up with `main`.** Merge it in and check the Constellation page for changes.

**1. The city list.** New `scripts/data/build-city-list.ts` writes `src/lib/earth/cities.json` (3.1 MB, server only): name, state, country, position, sorted by population. The download itself stays out of the repo.

**2. Matching.** New `src/lib/earth/match-place.ts` and `src/lib/earth/group-places.ts`, with no database code. Tests in new `scripts/smoke-earth-places.ts`:
- the 28 awkward names, plus accents, other spellings and extra spaces
- "Portland, Maine", "Paris, Texas", "Washington, United States" and "Ithaca, New York"
- "Remote", "California", "India", an empty place and a 200-character one give no city
- places within 75 km share a light; the counts add up to everyone with a city

**3. Reading the data.** New `src/actions/earth.ts`, behind the same access check as the Constellation:
- `getEarth()` returns the cities with counts, how many have no city, and your own city
- `getEarthPeople(place, page)` returns 30 people
- `findOnEarth(text)` returns up to 8 people by name, and the light for a city by any name we can read

  Tests in new `scripts/smoke-earth-data.ts`: one account never sees another's people, tour example people are left out, bad input is refused, and each call stays within 3 database reads.

**4. The camera.** New `src/lib/earth/camera.ts`: where a city falls on screen, which side of the Earth it is on, where to open, and limits on zoom. Tests in new `scripts/smoke-earth-view-camera.ts`: a city turned to is in view and clear of the panel on a computer and a phone, crossing the date line takes the short way, and names never overlap.

**5. The view.** New `src/components/graph/earth/`: the Earth, the lights and names, the panel, Places, and search. A cloud-free night map made from Orbit's own Earth picture, `public/graph/earth-night-1.webp` (138 KB, remade by `scripts/brand/render-earth-night.ts`). It loads only when Earth is first pressed, and draws only while something moves.

**6. The switch.** In `graph/page.tsx` and one new small file. The Earth lies over the sky, which stays loaded but can't be reached by mouse, keyboard or screen reader. Ctrl+F goes to the search of whichever view is showing. The guided tour always gets the sky. `network-graph.tsx` is not touched, because three open pull requests change it.

**7. Finish.** An entry in `docs/brand.md`, and the new tests registered in `scripts/run-smoke.ts`.

## Checks

1. The new tests, each seen failing first. A fourth, `scripts/smoke-earth-view.ts`, covers which view the page opens on.
2. A new browser test: switch to Earth, open a city, open a person, go back to the same city, and return to the sky unchanged. The accessibility test covers the Earth too.
3. By eye, on the running app: computer and phone sizes, light and dark mode, reduced motion, one city, 200 cities, nobody with a city, and a 10,000-person account.
4. Speed: smooth turning with the processor slowed four times, nothing drawn at rest, and the Constellation page's own load no heavier than the switch.
5. Type check, lint, production build, size budget and the full smoke suite. The known Windows failures are compared with `main`.
6. Push to `claude/sign-in-night-sky` and send Jason pictures and a short clip. PR 897 was merged before this was done, so it has a pull request of its own.

It can't be checked on a real iPhone or Android phone here, only at phone sizes in a desktop browser.

## A sharper Earth (2026-12-29)

Jason, after seeing it: "I want to use a higher quality model of the earth. I would want to zoom into cities more. Based on timezones it should also show day time night time or in between based on it." He approved the look from a picture, and the plan, the next day ("Build it").

| | Before | Now |
|---|---|---|
| Map | 2,048 pixels wide, night only | NASA's, 20,480 wide stored in Orbit and 81,920 from NASA, day and night |
| Closest view | About 5,000 km across | About 500 km across, looking straight down |
| Light | Always night | The real sun, for the date and the hour |
| Close up | One light for an area | A light for each of its towns, with the time there |

**Where the map comes from.** `scripts/brand/cut-earth-map.ts` cuts NASA's two free pictures into 512-pixel squares on the same grid NASA's own map service uses. Squares of open sea or unlit ground are left out, and `src/lib/earth/map-tiles.json` lists the ones that exist, so the browser never asks for one that doesn't. The whole Earth at once is 210 KB, and the opening view with its squares about 850 KB; the rest loads as you look at it. All of it is 7 MB.

**The closest views** are NASA's own squares, two levels finer. `src/app/earth-tiles/` fetches them for the browser: it sends NASA nothing about the visitor, refuses anything that isn't a square on the map spelled the one way the app spells it, and lets browsers and Vercel keep what it gets for a year. It is open to anyone, like any picture on the site, so it never touches the database. After three misses in a row the browser leaves it alone for a minute.

**Drawing it.** Still hand-written, with no 3D library. The whole Earth is one small picture; over it lie at most two sheets of sharper squares, the level this view wants and the best of what was there before. A sheet is filled like a treadmill, so moving along loads only the new edge. A lost graphics card is recovered from. A computer that can't keep up gets a softer Earth while it turns, and the sharp one back at rest or once it can.

**The sun and the clocks.** `src/lib/earth/sun.ts` works out where the sun is overhead from the date and time alone. Each city's time zone comes with the city list, and the browser turns it into a local time, so daylight saving is right without Orbit keeping any rules of its own.

**Towns.** An area's towns are sent with it, and each opens its own people. A town's id is below zero so it can never be mistaken for a light's.

**Left out:** street maps (they need a paid map service, or one that sees who is looking), clouds and live weather, and moving the clock to another hour.

## Sharper up close, and better dots (2026-12-29)

Jason: "I want to make it so that it is higher quality when you zoom in. The dots should also be higher quality. It should not reduce performance or add stuttering though." He picked dot A, the gold bead, from pictures of three, and approved the rest with it ("Build with A").

**Why it looked soft.** NASA's map ends at about 500 m a pixel. At the closest zoom a laptop stretches each of its pixels over one and a half of the screen's, and a sharp screen over two.

**The ground.** One more level, 250 m a pixel, from the European Space Agency's WorldCover project: Sentinel-2 satellites, 2021, land only, free to use with a credit (CC BY 4.0). It lies over NASA's closest level, never instead of it:

- NASA's comes first and always, so nobody waits longer than before. Europe's squares come in over it, from the middle outward.
- Where Europe has nothing (open sea is plain black), NASA's shows through. The sea is always NASA's, so there is one sea and no square edges in it.
- Europe's colors are calmed and pulled toward NASA's underneath, so the step from one to the other is in detail and not in color, and names stay readable.
- All of that happens on the graphics card, only where Europe's squares are.

**Being a good guest.** Their server draws each square when asked, in two to three seconds, and refused or timed out on about 25 at once. So a browser asks for three at a time and lets each one finish, because a finished one is kept by Vercel until the next deploy and by the browser for a year. Orbit's server also lets only three through at a time. That is for each running copy of it: Vercel may run several when it's busy, so it is a brake and not a promise. After three misses in a row the browser stops asking for a minute and shows NASA's, and a square that failed is tried again after a minute too. A square that is almost empty is kept for a day and not a year, in case it was a slip. The same pass-along address serves both maps, so neither of them learns who is looking.

**When it is used.** As soon as NASA's is at about full size and a sheet of Europe's covers all but the edges of the screen. That is the closest zoom on nearly every screen, phones too, up to about 60° north. It fades in on the way, so it never pops.

**Night.** City lights go one level finer as well, still NASA's.

**The dots.** A gold bead with a bright middle and a thin dark rim, drawn as shapes at the screen's own sharpness. It was a small soft picture, stretched. The glow and the pool of shade around it stay.

**Smoothness.** Quick zooming already paused for up to a quarter of a second on a slowed computer. It wasn't the map: reaching or leaving the closest zoom redrew the whole page, people and all, to gray out one button. Only the buttons redraw now.

**Considered and left out**

| | Why not |
|---|---|
| EOX's Sentinel-2 map | Its terms for a paid product are unclear, and its server limits how much you ask |
| NASA's Landsat map | Came back empty for the places tried |
| Keeping the whole level in Orbit | About 26,000 squares and 2.5 GB |
| Mixing the two maps on the server | Uses up Vercel's limits, and needs a picture library this project keeps out of its functions |
| A closer zoom | Not asked for |

**To settle before it goes live:** the company that runs the European server allows any purpose without heavy load, but another of its pages says commercial use "may entail associated costs". Ask info@terrascope.be. The map itself is free either way.

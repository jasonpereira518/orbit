# Your people on Earth: design and plan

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

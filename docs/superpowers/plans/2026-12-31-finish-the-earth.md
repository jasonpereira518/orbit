# Finish the Earth: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a missing city where you notice it, share your Earth as a picture, and open the Earth from someone's page.

**Architecture:** The server reads what is typed against the city list it already has and saves through the contact writer. The picture is drawn by a second, out-of-sight copy of the Earth's painter, so the Earth on screen is never touched. A press on someone's city is carried to `/graph` by the small store that already carries Back.

**Tech Stack:** Next.js 16 server actions, React 19, Tailwind v4, WebGL2 + 2D canvas, Drizzle on Postgres, tsx smoke scripts, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-31-finish-the-earth-design.md` (picture **B**, approved Dec 31 2026)

## Global Constraints

- No new download, package, table or setting.
- Saving a city: behind `requireUserForSurface("page.graph")` **and** `requirePageUser("page.contacts")`; only the caller's own contacts; marked as typed by the user.
- Nothing is saved for a state, a country or an unknown word. "Orbit doesn't know that city. Try the nearest bigger one."
- Only cities whose saved text `matchPlace` reads back as the same city are offered.
- The picture is a 1080 × 1350 PNG, made on the device. Lights, city names, counts, totals, "Orbit", "Map: NASA". Never a person's name, photo or company, and no lines from your own city.
- "80 people, 17 cities": cities are real cities, not areas, and count those out of view too.
- `privacy` and `terms` pages are not edited. The sky's look is not changed.
- A save must not refresh `/graph`: `skipRevalidate`, because every page re-reads itself on arrival (`FreshOnArrival`).
- Copy uses curly apostrophes, as everywhere in the app.

## Review Focus

1. Someone types "Texas" and presses Enter: Texas City must not be saved. (Task 1, Task 4)
2. Someone edits the city elsewhere between saving and Undo: Undo must not overwrite it. (Task 2)
3. People are placed, then "Load more" is pressed: nobody is skipped, nobody is listed twice. (Task 4)
4. A city link is pressed and the person goes somewhere else instead: the next visit to the Constellation still opens on the sky. (Task 5)
5. A network of 12,345 people or a very long city name: the words still fit the picture. (Task 6)

---

### Task 1: Cities to offer

**Files:** Create `src/lib/earth/suggest-cities.ts`; modify `src/lib/earth/earth-types.ts`; test `scripts/smoke-earth-city.ts` (new, registered in `scripts/run-smoke.ts`).

**Interfaces, produces:**

```ts
// earth-types.ts
export type CityOffer = { name: string; /** "Texas, United States" */ where: string; /** What is saved: "Austin, Texas" */ text: string; /** People already there. */ here: number };
export type CityOffers = { cities: CityOffer[]; /** What was typed is a state or a country, so nothing is chosen for you. */ wide: boolean };
// suggest-cities.ts
export const CITY_OFFERS = 5, FULLEST = 4;
export function cityText(index: CityIndex, city: City): string | null; // null: no text reads back as it
export function suggestCities(index: CityIndex, typed: string, here: ReadonlyMap<City, number>): CityOffers;
export function fullestCities(index: CityIndex, here: ReadonlyMap<City, number>): CityOffer[];
```

- [ ] Failing test, on the real list: "aus" leads with Austin, Texas; "nyc", "Bombay", "münch", "zurich", "austin tx", "springfield, il", "austin, m" find the right city first; with 6 people in Durham NC "dur" leads with it; "Texas" and "India" are `wide`; "remote", "zzzz", "" give none; every offer for 200 sampled prefixes reads back as itself and never repeats; 300 characters of anything answers in under 200 ms.
- [ ] Run it: fails, module not found.
- [ ] Implement. Order: the city the text reads as, when it says where or is a nickname or is one of the 2,000 largest; then cities where you know someone; then by size. A city called exactly what was typed is always among the five. Other names of a city count from 4 letters.
- [ ] Run it: passes. Commit.

### Task 2: Save a city, and undo it

**Files:** Modify `src/lib/contact-writes.ts` (`putLocationBack`), `src/lib/earth/earth-data.ts`, `src/lib/earth/earth-input.ts`, `src/actions/earth.ts`; test `scripts/smoke-earth-city.ts`.

**Interfaces, produces:**

```ts
// earth-types.ts
export type CityBefore = { location: string | null; stamp: { s: FieldSource; at: string } | null };
export type CitySaved = { text: string; before: CityBefore; /** The Earth now; `homes[0]` is their light. */ earth: EarthData };
// actions/earth.ts
suggestCities(text: string): Promise<CityOffers>          // "" gives your four fullest
saveCity(contactId: string, text: string): Promise<CitySaved>
undoCity(contactId: string, text: string, before: CityBefore): Promise<EarthData>
// contact-writes.ts
putLocationBack(userId, contactId, from: string, before: CityBefore): Promise<boolean> // false: it has changed since
```

- [ ] Failing tests: saving writes the text, stamps it `user`, and answers with the new counts and light; "Texas", "Remote", "zzzz" save nothing; another account's contact, and a made-up id, save nothing; Undo restores the text and the stamp, or no stamp; Undo after an edit elsewhere changes nothing and says so; bad input is refused by shape; an account whose plan locks contacts can't save.
- [ ] Run: fails. Implement. Run: passes, with `smoke-earth-data` and `smoke-contact-fields`. Commit.

### Task 3: A new light comes on

**Files:** Modify `src/components/graph/earth/earth-scene.ts`; test `scripts/smoke-earth-scene.ts`.

- [ ] Failing test: `setData` a second time with one more place fades that light in over 700 ms and leaves the others lit; with reduced motion it is simply there; `turned()` is null where it opened and the view after a drag.
- [ ] Implement `turned(): View | null` on `Scene`, and `fresh: Map<number, number>` (when each new light arrived) read by `on()`. Run: passes. Commit with Task 4.

### Task 4: The box in the list

**Files:** Create `src/components/graph/earth/earth-add-city.tsx`; modify `earth-people.tsx`, `earth-view.tsx`; test `e2e/08-earth-city.spec.ts` (new).

**Interfaces:** `EarthAddCity({ person, onSaved, onCancel })`, `onSaved(saved: CitySaved)`. `EarthPeopleList` gains `adding?: string` (whose box starts open), `narrow`, and `onEarth(contactId: string, earth: EarthData)`.

- [ ] Failing browser test: add by typing and by a tap on a full city; arrow keys and Enter; "Texas" + Enter saves nothing; Undo; the last person gives "Everyone has a city."; a failed save keeps the text; focus is never lost; Escape closes the box before the list; at phone size the input is 16 px and the box sits in the upper half.
- [ ] Implement as a combobox (`role="combobox"`, `aria-activedescendant`). "Load more" asks for page `floor(unplaced already listed / EARTH_PAGE)`. On a phone the sheet fills the stage while a box is open.
- [ ] Run: passes. Commit.

### Task 5: From someone's page

**Files:** Create `src/components/contacts/contact-city-link.tsx`; modify `src/lib/earth/earth-visit.ts`, `earth-view.tsx`, `contact-profile-hero.tsx`, `contacts/[id]/page.tsx`; tests `scripts/smoke-earth-view.ts`, `e2e/08-earth-city.spec.ts`.

**Interfaces, produces:** `openEarthAt(person: EarthPerson): void`, `forgetEarthAt(): void`, `EarthSpot.person?: EarthPerson`. The hero gains one prop, `onEarth: boolean` (`isSurfaceLive(userId, "page.graph")`).

- [ ] Failing tests: the page then opens on the Earth with that person; going elsewhere instead forgets it; during the tour nothing happens; a new account in the same tab never sees the last one's; Ctrl-click changes nothing here. In the browser: a city, "Remote", Back.
- [ ] Implement. A town opens its area's list, as search does. Run: passes. Commit.

### Task 6: The picture

**Files:** Create `src/lib/earth/earth-picture.ts` (what is on it and where; pure), `src/components/graph/earth/earth-lights.ts` (moved out of the scene, shared), `src/components/graph/earth/draw-picture.ts`; modify `earth-scene.ts`, `earth-painter.ts` (`readonly settled: boolean`); test `scripts/smoke-earth-picture.ts` (new).

**Interfaces, produces:**

```ts
// lib/earth/earth-picture.ts
export const PICTURE = { w: 540, h: 675, top: 96, scale: 2 };
export const pictureStage: Stage; // { w: 540, h: 579, side: 0, sheet: 0 }
export function totals(places: EarthPlace[]): { people: number; cities: number };
export function pictureView(places: EarthPlace[], turned: View | null): View; // always low orbit
// components/graph/earth/draw-picture.ts
export function drawPicture(data: EarthData, turned: View | null, fonts: { words: string; names: string }, signal: AbortSignal): Promise<Blob>;
```

- [ ] Failing tests: totals count towns; the view is yours when you turned it and there is a light in it, else the one with most people in frame; size; the words fit for 1, 80 and 1,234,567 people; "1 person, 1 city"; no text drawn is anything but city names, counts, the headline, "Orbit" and "Map: NASA"; 70 cities don't overlap; the scene's own lights are drawn exactly as before.
- [ ] Implement: painter in a canvas out of sight, drawn until `settled` or 6 s, copied in the same task. Run: passes, with every other `smoke-earth-*`. Commit.

### Task 7: The share window

**Files:** Create `src/components/graph/earth/earth-share.tsx`; modify `earth-zoom.tsx`, `earth-view.tsx`; test `e2e/08-earth-share.spec.ts` (new).

- [ ] Failing browser test: the fourth button opens "Share your Earth"; a 1080 × 1350 PNG downloads; Copy puts a PNG on the clipboard; on a phone, Share gets one PNG file; when the picture can't be made it says so and offers to try again; nothing is uploaded; the button isn't there with no cities, or no Earth.
- [ ] Implement. At phone width the "no city yet" button drops its word "people" so the four buttons fit. Run: passes. Commit.

### Task 8: Finish

- [ ] Look at every state at 1440 × 900 and 390 × 780, by day and by night.
- [ ] Frame times before and after making a picture, against the version without it, in alternating runs.
- [ ] Type check, lint, bundle budget, cycles, `check:sources`, all smokes, the unit tests, all browser tests.
- [ ] A fresh reviewer reads the whole change.
- [ ] `docs/brand.md`, `docs/graphics-ideas.md` (24, 25, 28), the spec's status, the pull request.

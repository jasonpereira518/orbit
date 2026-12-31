# Orbit brand

Decisions settled on 2026-11-09. Change this page in the same PR that changes a decision.

## What stays

- **Palette:** teal and gold on warm off-white. Dark mode is blue graphite.
- **Type:** Fraunces for display (`font-heading`), Outfit for everything else.
- **Motif:** space.
- **Always-dark navy:** landing, waitlist, pricing and the constellation. They do not follow the theme toggle.

## Marks

- **Logo:** the current logo (`public/orbit-logo.png`, drawn by `src/components/orbit-logo.tsx`) stays exactly as it is. It is the only logo, used everywhere a logo sits, including onboarding and sign-in.
- **Loading:** the planet with its moon is Orbit's one loading animation.
- **Planet mark** (onboarding's motif and chat's loader, 2026-12-09): a Blender-rendered gas giant. It has teal cloud belts (sky blue on dark pages), a Saturn-style ring of gold dust with a gap, and a small golden moon orbiting outside the ring, lit by one sun from the upper left. The planet is one still image, rendered about five times larger than it is ever shown on a 2x screen, so it stays sharp when the page is zoomed. The moon is a second small image that CSS carries round the orbit, under the planet at the back and over it at the front (`src/components/brand/planet-mark-sprite.tsx`, 2026-12-13; before that it was a 72-frame strip, which could not grow without costing memory). Marks of 28px and under use a bolder small render. The send button keeps a flat one-colour planet (`OrbitMark tone="current"`). To re-render it, render all four sets of stills into one folder, then pack them:

```bash
for t in light dark; do for v in lg sm; do /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P scripts/brand/render-planet-mark.py -- --theme $t --variant $v --out /tmp/planet-stills; done; done
```

```bash
npx tsx scripts/brand/pack-planet-mark.ts /tmp/planet-stills
```
- **Space objects** (2026-12-15): nine Blender-rendered objects for picture moments, made like the planet mark (same sun, materials and two palettes) and each standing for one idea. Shown by `OrbitArt` (`src/components/brand/orbit-art.tsx`) and `EmptyState`'s `art` prop.

  | Object | Stands for | Moving part |
  |---|---|---|
  | Comet (grey rock head, gold dust tail, teal ion tail) | things arriving: capture, imports | glides; tails breathe |
  | Moon (silver, cratered) | all quiet, nothing due | two glints twinkle |
  | Radar dish | Radar | signal arcs pulse outward in turn |
  | Telescope | search, ask, look someone up | a glint flares on the lens |
  | Star cluster (glowing stars joined by faint threads) | people, your network | three glints twinkle |
  | Satellite | connections, sync, recordings, offline | beacon blinks, gentle bob |
  | Rocket | getting started, upgrading, goals | exhaust flickers, gentle bob |
  | Black hole | not found | disc turns in its tilted plane |
  | Asteroid | something broke | rocks a few degrees, two chips drift |

  Rules: picture moments only (empty pages, errors, gates, onboarding), never sidebar, button or header icons; 48px or larger; one object per view; loops are 6s or longer except the rocket's flame, the satellite's beacon and the dish's pulse, which read wrong when slow; no object has an orbiting body, so the planet with its moon stays the one "working" signal. The one exception is the solar system: slow planets round a sun, at 160px or larger, never as a loading sign. Each object is a still body plus small parts that CSS moves with transform and opacity only, and every element's own style is the still pose, so reduced motion rests it. Placements up to 72px use the 512px renders, larger ones the 1024px. To re-render, render every object, size and theme into one folder (the loop is at the top of the pack script), then pack, which fails over budget (30 KB per 512px set, 90 KB per 1024px set, per theme):

```bash
npx tsx scripts/brand/pack-space-objects.ts /tmp/space-objects
```
- **Landing constellation** (2026-12-24): three groups of people as three constellations, in the landing page's "Who you know, where" section only (`src/components/landing/constellation-figure.tsx`). The Big Dipper is Amazon Web Services, up front with everyone named; Cassiopeia is MIT and Cygnus is an old team at Airbnb, smaller and fainter. Places, brightness and rough colour are the real stars'. One star turns gold, with fine upright rays: the person to ask first. Gold is kept for that star. Loose stars gather into the groups with the scroll and only with it, both ways, then the lines draw and the names come up (`constellation-gather.ts`). Phones get their own layout with first names. Reduced motion shows it finished. Always dark.
- **Landing Earth story** (2026-12-25): "How it works" as one person's story on a close Earth (`src/components/landing/landing-how-it-works.tsx`). You meet Owen at a career fair, Owen flies home to London, the follow-up crosses the ocean in white, Orbit keeps gold rings on Owen while they are quiet, and the reply comes back gold and stays. One card stays beside Owen's light and changes with each step. It moves with the scroll and only with it, both ways (`earth-story.ts`, drawn by the small shader in `earth-gl.ts`). Your steps are white with a dotted line, Orbit's gold with a solid one. Reduced motion, short windows and browsers without WebGL2 show all four steps beside a still Earth, which `scripts/brand/landing-earth-still.ts` renders from the same shader. Always dark.
- **Landing comet** (2026-12-22): a small grey rock in gold dust, with a thin icy-blue gas tail and a gold dust tail, in the landing page's "Before it goes cold" section only (`src/components/landing/comet-streak.tsx`). It moves with the scroll and only with it: in from far off, slowly past with the person's name under it, then out high on the right. When the page stops, it glides to rest and everything holds still. Its path, both tails and the dust share one line (`--tilt` in `comet-streak.css`), and its size and the ends of its path come from the window, so it is the same flight on every screen. The tails stream, stretch and bend with its speed, and a little dust along its path is pushed aside (`comet-flight.ts` decides, `comet-gl.ts` draws). Reduced motion rests it with the name showing, and without WebGL the still pictures fly instead. It is a scene, not an icon: the comet above keeps its own drawing. Always dark. To re-render the rock, then simulate the tails (needs Python with numpy, scipy and Pillow):

```bash
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python-exit-code 1 -P scripts/brand/landing-comet-rock.py -- /tmp
```

```bash
python3 scripts/brand/landing-comet-tails.py /tmp
```
- **Solar system** (2026-12-22): a gold sun and five planets, with Earth's moon and Saturn's ring, slowly going round it. It stands for your constellation, and appears only on `/graph`, in two places: above "Your sky is empty" when there are no contacts (160px wide, hidden on windows too short to fit it), and beside the progress bar while the constellation refreshes (`small`, 96px). Dark surfaces only. Each body is a Blender-rendered still that CSS moves with transform and opacity only (`src/components/brand/solar-system.tsx`); reduced motion rests it. To re-render, render (one at a time, on the CPU), then pack:

```bash
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python-exit-code 1 -P scripts/brand/render-solar-system.py -- --out /tmp/solar-system
```

```bash
npx tsx scripts/brand/pack-solar-system.ts /tmp/solar-system
```
- **Link picture:** `public/brand/orbit-share-1.jpg`, what an app shows when someone shares an Orbit link. Sunrise over the East Coast at night, with city lights, thin gold arcs between cities, and "Keep your connections in Orbit." under the name. `SHARE_CARD` in `src/lib/share-card.ts` puts it on every public page; it never goes in the root layout, the `(site)` layout or an `opengraph-image` file, because all three would reach the waitlist. Apps remember a picture by its address, so a changed picture gets the next number in its file name and in `SHARE_CARD`. It is drawn by a script from the Earth map in `public/landing/earth`, with no Blender. The script fails over 300 KB, or if a word leaves the middle square that some apps crop to. `--draft` is quicker for trying a change:

```bash
npx tsx scripts/brand/render-share-card.ts --out public/brand/orbit-share-2.jpg
```
- **Descriptor:** "Personal Networking Intelligence", everywhere.

## Names and wording

One name for each thing. A page or sheet title uses the same words as the button that opens it.

| Thing | Say | Not |
|---|---|---|
| Adding a person: every button, link and the palette | Add contact | Add a contact, Create contact, Add to Orbit, Add as contact |
| The toast after adding | Added to your orbit (`TOAST_COPY.contactAdded`). With a name: "Added Ada to your orbit", "Already in your orbit — updated Ada" | to your contacts, to your network |
| Adding a recruiter | Log recruiter | Add a recruiter, Log a recruiter |
| The chat page | Chat | Orbit AI, Orbit AI Chat |
| The ask bar and the chat box | Ask your network (placeholder "Ask your network…") | Ask about your network |
| Voice | Cosmo, as in "Talk to Cosmo" | Talk with Cosmo |
| The knowledge page | Knowledge | Knowledge Base |
| Capture's tab for many files | Notes library | Notes Library |
| The list of past captures | Recent captures | Capture history |
| The sheet on a profile | Log interaction | Log an interaction |
| A link to Capture for one person | Log a note ("Log meeting" on a meeting reminder) | Log, Log interaction |
| Radar's card for a person | Save person (the privacy page quotes it) | |

- Sentence case for every label, tab, title and stat. Product names keep their capitals.
- "…", never three full stops.
- No "!" in a toast. `scripts/smoke-toast-copy.ts` fails on one.

## First impressions

Sign-in and sign-up join the night sky. The switch to the light app happens once, as onboarding begins. The frame is `src/app/(clerk)/(auth)/layout.tsx`; a page in that group draws only its own card.

## Star maps

An event with no cover photo wears a night sky in its own color (`src/components/events/event-star-map.tsx`; the placing rules are in `src/lib/events/star-map.ts`). The same sky in light and dark mode, as a photo would be.

- Every star but the faint starting shape and the background dust is a guest. Gold ones are people already in the network, joined by a gold line; white ones are everyone else. The gold count is the "11 of 42 connected" printed beside it, so the two never disagree.
- The shape is worked out from the event's id: seven faint stars to start, up to fourteen. A star never moves once it is there. Connecting with someone lights one or adds one.
- Gold stars light one after another when the event page opens, once, in under a second. Cards on a list stay still.
- A real cover photo always wins.

## Your people on Earth

The Constellation's other view (`src/components/graph/earth/`; the rules are in `src/lib/earth/`): the Earth from low orbit as it is right now, day where it is day and night where it is night, with a gold light on every city where you know someone. The page always opens on the sky.

- One light per city, brighter with more people: a gold bead with a bright middle and a thin dark rim, drawn as shapes so it is sharp at any size. Towns within 75 km share one, named after the largest: "Raleigh area". Close up it comes apart into its towns. With hundreds of cities every light gets smaller, so they stay apart.
- When names would touch, the city with fewer people loses its name, never its light. The Places list always has every city.
- A place that is only a state, a country or "Remote" gets no light. Those people are counted under "no city yet", because a light in the wrong city is worse than none.
- Their city can be added right there, from a list of real cities. Orbit never guesses one: "Texas" is turned away, not taken for Texas City. The person moves off the list, their light comes on, and Undo puts back what was there.
- The city under someone's name on their own page opens the Earth turned to it, with them first in the list. If Orbit can't place them, it opens on "No city yet" with their box ready.
- Gold lines go from your own city to the others, faint until you open one. No city of your own, no lines.
- Gold lights are only ever people you know. At night the world's real city lights show too, in a dim blue that never competes. In daylight a gold light sits on a small pool of shade, so it still stands out.
- The sun is where it really is, for the date as well as the hour, and moves once a minute. Dusk is a warm band between the two. Close up, each name says what time it is there, and an open city says whether that is day, night, sunrise or sunset.
- It zooms from the whole globe to a few hundred kilometres across, and tips as it goes until you look straight down. That is where the free pictures run out of detail: they show a city's shape, not its streets.
- Going from the sky to the Earth, everyone flies home. The names and lines let go, the Earth rises from below, and each star turns gold on its way to that person's city, whose light grows as its people land. Going back is the same in reverse. About two seconds the first time and one after that, until the page is loaded again.
- Press the switch on the way and it turns round from where it is. Touch anything else and it is there at once. At most 400 stars fly, 200 on a phone; someone with no city fades where they are.
- Nobody flies with reduced motion, during the guided tour, or coming back from a profile. The views fade instead, and the first time in a visit the Earth glides down from the whole globe. With reduced motion it is simply there.
- The map is NASA's: Blue Marble by day and Black Marble by night, cut into squares in `public/graph/earth-2/` by `scripts/brand/cut-earth-map.ts` (it says where to get the originals). Browsers keep these for a year, so a changed map needs a new number in that folder's name.
- Closer up, NASA's free map service has two finer levels. Closest of all, the land is the European Space Agency's, twice as fine again, laid over NASA's: its colors are pulled toward NASA's and the sea stays NASA's, so only the detail changes. City lights are always NASA's.
- Both are passed on by Orbit (`src/app/earth-tiles/`), so neither learns who is looking or at what. When one doesn't answer, the softer map under it shows instead. Europe's server is slow and turns people away when rushed, so Orbit asks it for three squares at a time.
- **Share picture** (`src/lib/earth/earth-picture.ts` and `draw-picture.ts`): 1080 × 1350, your totals large over the horizon, day or night as it is, with your cities in the middle of the ground. City names and counts only, never a person, and no lines from your own city, since those would show where you live. It is made on the device and sent nowhere. NASA's map only, so "Map: NASA" is the whole credit and has to stay.
- The city list is GeoNames, free to use with credit (CC BY 4.0). The credit sits at the foot of the Places list, with NASA's and ESA's, and has to stay.

## Meetings

**Who spoke** is a panel of star trails on a meeting's page (`src/components/meetings/meeting-trails.tsx`; the rules are in `src/lib/meeting-trails.ts`): one trail per voice, brighter and wider where they talked, on a night sky in both modes.

- You are always teal. The others are gold, violet, rose and silver, in that order, and keep their color when a voice is renamed. From the sixth voice on, they share one silver trail.
- Every trail has its name and share beside it, so color is never the only way to tell who is who.
- Pointing at a turn shows its words, and pressing it goes to that place in the transcript.
- The trails draw in once, in under a second. The panel isn't there for one voice, or when nobody was told apart.

**The sound wave** is on the floating recorder (`src/components/capture/sound-wave.tsx`; the rules are in `src/lib/sound-wave.ts`): the last few seconds of a recording, teal when you are louder and gold when the call is.

- It only shows what Orbit really hears. Silence is a row of dots, and a muted microphone never draws as you.
- Paused, it holds still and fades. With reduced motion it steps once a second instead of sliding.
- Its colors are `--wave-you` and `--wave-call` in `src/app/theme.css`. Not gray and teal, which look alike to some color-blind people.

## Page frame

- A signed-in page's title is drawn by `PageHeader` (`src/components/layout/page-header.tsx`): title, one line on what the page is for, the page's own buttons on the right. Not by hand.
- A page opened from a list goes back to it with `BackLink` (PageHeader's `back`), labelled with the list's name; the list page renders `RememberBackHref` so the way back keeps its search and filters.
- A detail page whose record isn't there stays in the app: its route has a `not-found.tsx` that renders `InAppNotFound` with its own words and one way back.

## Panels

- A box on a page is `panel` (`src/app/theme.css`) or `Card`: the 2xl corner, the soft border, the card colour. Beside `panel`, add only what differs, such as padding. The guard caps how many are spelled out by hand.
- A box inside a panel uses `rounded-xl`.

## Lists

- A list's search box filters as you type: `LiveSearch` (`src/components/ui/live-search.tsx`), or the Contacts and Reminders pills, which carry their filters. No Search button and no Enter.
- Paging is one button, `LoadMoreButton`. It says "Load more", and "Couldn’t load more — retry" when a load didn't work. A failed load is never only a toast.
- A card you can click uses `CARD_HOVER` from `src/lib/interaction.ts`, or `CARD_HOVER_WITHIN` when its link sits beside another control. Event cards keep their own border colour.

## Tabs

- A row of tabs is `SegmentedTabs` (`src/components/ui/segmented-control.tsx`): a bordered card, the chosen tab on a primary pill, arrow keys between tabs, labels in sentence case. `sm` in a panel or card, `md` on a page. The guard fails on a hand-made tab list.
- A tab someone would want back after a reload or Back keeps its choice in the address (`replaceSearchParam`): Capture's `?mode=`, Events' `?tab=`. A tab inside a panel does not.
- Choosing a setting's value is `SegmentedControl` in settings, a radio group, not tabs. Filters that narrow a list (Meetings' source pills) stay pills.

## Rules for signed-in pages

- Gold is ambient only (glows, icons, dots). It is never a control.
- No per-page accent hues. Colour comes from tokens (`primary`, `success`, `warning`, `destructive`, `tier-*`, `muted-foreground`), not from stock Tailwind hues or hex values.
- One meaning, one mark. Overdue is `warning`; done, saved and synced are `success`. A reminder's priority is drawn by `PriorityChip` and nowhere else. Someone with no photo gets the silhouette, never initials. Icons come from lucide: no ★ ✓ ○ or emoji standing in for one.
- Two page widths: full, or `mx-auto max-w-3xl space-y-6`.
- Deleting: anything that cannot be brought back asks first in `ConfirmDialog` (Cancel on the left, the red button on the right). A single row that can be restored goes at once, with Undo in its toast (`runToastAction`). Nothing does neither. No inline confirm strips and no browser `confirm()`; the guard fails on one.
- The dashboard alone gets the large title.

## Loading

- A wait that takes a while (reading notes, summarizing a meeting, building Radar's first plan, reading an import) shows `OrbitLoader` (`src/components/brand/orbit-loader.tsx`): the planet and one line on what is happening.
- A panel waiting for its rows shows `ListSkeleton` (`src/components/ui/list-skeleton.tsx`), or a page skeleton from `src/components/loading/page-skeletons.tsx`. Never the word "Loading…" on its own; the guard fails on one.
- A button that is working keeps its spinner and says what it is doing ("Saving…", "Loading…" on Load more). The constellation keeps its own loader.

## The drift guard

`scripts/smoke-page-shell.ts` counts four things per file under `src/app/(clerk)/(app)` and `src/components`: stock Tailwind palette classes, hex colour classes, the long arbitrary-value spelling of the display font, and dashed borders (an empty list is drawn by `EmptyState`, not a hand-made dashed box). The counts on record are in `scripts/smoke-page-shell.baseline.json`. The guard fails when a file's count goes above its baseline, or when a file with no baseline has any. It runs as part of `npm test`.

The marketing folders (`landing`, `interest`, `marketing`, `pricing`) and `*brand-colors.ts` files are not counted.

Run it alone:

```bash
npx tsx scripts/smoke-page-shell.ts
```

After removing classes, or when a new one is deliberate, rewrite the baseline and commit it:

```bash
npx tsx scripts/smoke-page-shell.ts --update
```

If two branches both change the baseline and it conflicts, take either side and run `--update` again.

## Dates and times

One format for each kind, from `src/lib/dates.ts`. Never numeric (`11/2/2026`), and the month always comes before the day.

- A day: `formatDay` gives "Mon, Nov 2". The year is added when it is not this year.
- A day and time: `formatDayTime` gives "Mon, Nov 2, 8:50 AM".
- A time alone: `formatTime` gives "8:50 AM".
- When you last spoke to someone: `lastInTouchLabel` gives "Last in touch about 2 months ago". Not "Last touch", "Last spoken" or "Last interaction".
- When a reminder is due: `dueLabelFor` ("Today", "Overdue 3 days", "Fri, Sep 26"), on the Reminders page and in notifications alike.

The drift guard fails on an inline `toLocaleDateString` or `toLocaleTimeString` in a signed-in page.

## Forms

- A day is picked with `DatePickerButton` (`ui/date-picker.tsx`), never the browser's date box; left without a `label`, it shows the chosen day in the house format. A choice from a list is the shared Select (`SimpleSelect` for a plain list of options), never a native `<select>`. The guard fails on either.
- A dialog's buttons sit in `DialogFooter`: the band, default-size buttons, Cancel as `ghost`, the main action last. Inline forms keep a plain row of `sm` buttons.
- The main button says what it does: an edit says "Save"; a create says "Add X" ("Add contact", "Add reminder", "Add event").
- A field that is missing or wrong says so under the field (`Field` with `error`), not in a toast. A save the server refused, or a problem not tied to one field, is a `FormError` by the button or a toast.
- Notes save on their own, after a pause in typing and on leaving the box, and say "Saving…" then "Saved". No Save button.
- Where a create or edit opens: a dialog for a few fields, a sheet for a longer form beside its list, a page for a whole new record. New forms follow this; the existing ones stay where they open.

## Errors

- One main button. Pick the first that fits:

  | Situation | Button | Example |
  |---|---|---|
  | The person can fix it | The fix itself, in its own words | Reconnect Google · Choose another file · Open AI settings |
  | It may work next time | Try again, which really does it again | Couldn’t save your note |
  | Neither | Tell Jason | Checkout didn’t open |

- Two lines, written as one "What — then what" and split at the first " — ": what didn’t happen, then what it means for the person.
- A second line that only says "try again" is dropped beside a Try again button. Anywhere else it reads "It may work if you try again". One that says when ("Try again in a moment") stays.
- Never in the words: codes, vendor internals, setting names, "server", "deployment", "endpoint", "payload", "hex", "invalid". Naming a service the person connected (Google, Notion) is fine. `scripts/smoke-toast-copy.ts` fails on a code, a setting name or one of those words, in toasts and in what actions hand back. Admin screens and API answers may stay technical.
- A failure an action hands back is shown with `toast.failure(result)`, which keeps its code out of the words and with the report.
- A save that is safe to repeat (an edit, finishing or snoozing a reminder) goes through `runEdit`, which offers Try again.
- `retry` is never given to anything that creates, sends or charges: if the first try landed and only the answer was lost, a second makes two.
- On an error card, red is only the dot. A form field that is wrong keeps its red line under it.

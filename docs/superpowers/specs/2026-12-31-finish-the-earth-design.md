# Finish the Earth: add a city, share it, open it from someone's page

Status: **built, waiting to merge** in pull request 942 (approved Dec 31 2026: "Build with B"). Plan: `docs/superpowers/plans/2026-12-31-finish-the-earth.md`.
Ideas 24, 25 and 28 of `docs/graphics-ideas.md`. Belongs to "People on Earth"
(`2026-12-28-people-on-earth-design.md`), same branch and pull request.

## Why

The Earth shows who you know, and where. Three things are missing around it:

- **People with no city can't be fixed where you notice them.** The list only opens their profile, one
  person at a time. LinkedIn's export has no cities, so for a real network this list can be long.
- **There is no way to show it to anyone.**
- **Nothing outside the Constellation leads to it.** A city on someone's page is plain text.

## 1. Add a city in the list

Each person in "No city yet" gets an **Add city** button. It opens a box under their name.

- **Empty box:** your four fullest cities, one tap each.
- **Typing:** up to five cities Orbit knows, each with its state and country, and how many people you
  already know there. Arrow keys and Enter work.
- **Picking one saves it** to their profile, as if you had typed it there. Their light comes on, the
  Earth turns to it if it is out of sight, and the counts change.
- **They stay in the list with Undo** until you close it, so you can go straight to the next person.
  Undo puts back what was there before, and who wrote it, so Orbit can still fill it in later.

| | |
|---|---|
| Not a city Orbit knows | Nothing is saved. "Orbit doesn't know that city. Try the nearest bigger one." |
| "Texas", "Texas, USA", "Remote" | The same: a state or a country can't be a light |
| "Porto" | Porto, and not the larger Porto Alegre. A name typed in full comes first |
| Enter before the cities have come up | A city typed in full is saved. A few letters only bring up the cities, and Enter again picks |
| Cancel, or more letters, right after Enter | Nothing is saved |
| Saving takes a while | The other Add city buttons and Load more wait for it |
| Saving fails | The box stays open with what you typed, and says so |
| The last person is placed | "Everyone has a city." The button at the bottom goes when you close the list |
| Phone | The box moves above the keyboard, and typing doesn't zoom the page |

Only cities that Orbit reads back as the same city are offered, so what you pick is always what lights up.

## 2. Share your Earth

A fourth round button, beside the Home button. It opens a window with the picture already made.

- **Phone:** Share (the phone's own share sheet) and Save picture.
- **Computer:** Save picture and Copy.
- **1080 × 1350 PNG**, a tall shape that fills a phone's screen well.
- **On it:** the lights, city names, how many people in each, "80 people, 17 cities", Orbit's name, and
  "Map: NASA".
- **Never on it:** anyone's name, photo or company. The window says so.
- It is made on your own device. Nothing is uploaded, and no link is created.

A city where you know one person still shows, as "Zürich 1". Someone who knows you both might guess who.

**The look: B.** The three he chose from:

| | | |
|---|---|---|
| A | What you see now | Wide. Exactly the view on screen, small words in the corner. Cities out of view are missing |
| B | Big words over the horizon | Tall. The view you turned to, or your own cities in the middle, from low orbit, under a large headline |
| C | The whole Earth | Tall. All of the globe facing you, headline below. Names are small and crowd together |

**B** is the look Jason already chose for the Earth, and it reads at phone size.

In every version the total counts all your cities, including any not in view.

## 3. From someone's page

The city under someone's name becomes a link with a small globe. It opens the Earth turned to their city,
with that city's list open and them at the top. Back returns to their page.

- **Not a city Orbit can place** ("Remote", "Texas"): the Earth opens on "No city yet" with them first
  and their box open, ready for the city.
- **No constellation on this account, or the tour is running:** it stays plain text.
- The page doesn't look the city up first. That would load a 3 MB list for every profile opened.

## How it is built

| | |
|---|---|
| Cities to offer | `src/lib/earth/suggest-cities.ts`, on the server, from the list already there. New actions in `src/actions/earth.ts`, behind the same guard as the Earth, and the contact guard for saving |
| Saving | The same writer as the profile form (`updateContactForUser`), marked as typed by you |
| The box | `src/components/graph/earth/earth-add-city.tsx`, used by `earth-people.tsx` |
| The picture | The Earth's own drawing code, once, into a canvas out of sight, then words over it (`src/lib/earth/earth-picture.ts`). NASA's map only, so one short credit is right |
| From their page | The visit store (`earth-visit.ts`) carries the person. `contact-city-link.tsx` holds the link, so the profile header changes by one line: PR 902 is rewriting that header |

No new download, package, table or setting.

## Approaches considered

- **City: open the profile form instead.** Less to build, but still one page away for each person.
- **City: guess it from their company or school.** Tried on three sample people:
  all it had to go on was one colleague's city, or two colleagues in different cities. A light in the wrong city is worse than none.
- **Picture: made on the server.** It can't draw this Earth, and your network would have to be sent to it.
- **Picture: a public link.** A page others can open needs its own privacy decisions. Not this.
- **Link: the city in the address.** Changing the address on this page can drop a save that is waiting.

## Checked before it is done

Tests first, each seen failing:

1. Suggestions: right order, nicknames, accents, and every one offered reads back as itself.
2. Saving: only your own people; nothing saved for a state, a country or an unknown word; Undo restores
   the text and who wrote it.
3. Picture: size, credit, true totals, no person's name anywhere, one city, 70 cities, long city names.
4. From a page: a city, "Remote", the tour, Back, and a different account on the same browser.
5. In a real browser, on computer and phone sizes: add, undo, share, save, keyboard only, reduced motion.
6. The Earth stays as smooth as it is now, before and after the picture is made.

Not possible from here: a real phone's share sheet, Safari and Firefox.

## Left out

Street addresses, several cities for one person, adding cities in bulk, video, and other picture shapes.

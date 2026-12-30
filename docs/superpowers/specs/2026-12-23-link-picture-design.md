# A picture for shared Orbit links

**Date:** 2026-12-23 · **Status:** picture approved by Jason on 2026-12-23, built on jasonpereira518/orbit#897 · **Size:** small, no schema change

## Why

A shared Orbit link showed only text. A link in a post or a message is often the first thing someone sees of Orbit, so it should look like Orbit.

## What people see

Sunrise from orbit. The East Coast lies in the dark with its real cities lit, thin gold arcs link some of them, and the sun comes up over the Atlantic behind "Orbit" and "Keep your connections in Orbit."

Jason's choices, in the order he made them:

- The sunrise, out of three mockups.
- The real Earth at night, seen from above the East Coast and looking east.
- Gold arcs between cities, as the connections. Then finer, and then "less obtrusive".
- A near-black sky.
- A gold outline "along the entire earth", then a horizon that is "more prestigious and exquisite": a hairline that is widest at the sun and thins toward the corners.
- The page title says "Personal Networking Intelligence", as `docs/brand.md` already asked.

## Where it appears

The six public pages in `src/app/sitemap.ts`: landing, pricing, connect, contact, privacy and terms. Each keeps its own title and description in the preview.

Not on `/interest` or `/interest/privacy`. The waitlist has its own picture and must not describe the app.

Contact, privacy and terms get it from the layout they share. Any edit to the privacy or terms file counts as a change to the published text, which would ask every account to accept new terms, and this is not one.

## Approaches

| | How | Trade-off |
|---|---|---|
| **One shared object, spread into each public page (chosen)** | `SHARE_CARD` in `src/lib/share-card.ts` | A new public page has to add it. The test follows the sitemap, so it fails until the page does |
| Tags in the root layout | One place | They would reach the waitlist and the signed-in app |
| An `opengraph-image` file | Next's convention | It covers every page below it, so it would reach the waitlist too |

## How it is made

`scripts/brand/render-share-card.ts` works out every pixel: a camera above a sphere, the Earth map the landing page already ships, real cities by latitude, longitude and population, then the light, then the words. The same command always draws the same picture. It draws at twice the size and reduces it, so fine lines stay clean.

## Checks

- `scripts/smoke-share-card.ts`: every sitemap page carries the picture with an absolute address, size and description; the file is a 1200 by 630 JPEG under 300 KB; the waitlist never shows it.
- The script itself refuses to write a JPEG whose words leave the middle square.
- Real previews in each app can only be seen once this is live, because apps fetch the picture from the public address.

## Left alone

The privacy and terms pages describe Orbit as a "personal networking tracker" in a sentence. That is legal text, so it stays as it is.

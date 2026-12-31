# The solar system glides across to sign-in

**Date:** 2026-12-22 · **Status:** asked for by Jason on 2026-12-22, built on jasonpereira518/orbit#897 · **Size:** small, no schema change

## Why

Someone who clicks "Sign in" on the landing page leaves one night sky for another, but the planets vanish and grow in again and the stars are replaced. The two pages should read as one place.

## What people see

- **The planets move to the left of the form.** This replaces the earlier choice of planets on the right (2026-12-22-sign-in-night-sky-design.md). Jason: "the solar system is on the left of the login widget. It should glide to the other side."
- **From the landing page** the solar system crosses from the right to the left in 1.3 seconds, quickly at first and then settling, and keeps circling from where it was. It passes behind the form, never in front. The stars stay put. The form fades in on the right over the space the planets leave, and it can be used at once.
- **Going back** to the landing page, it crosses the other way.
- **If someone had scrolled,** it leaves from wherever it was, at that size and tilt.

## When it does not glide

| Case | What happens |
|---|---|
| Planets scrolled off screen, or not loaded yet | They arrive as they do today |
| Reduced motion (system or Orbit's setting) | They are simply in their new place |
| Narrower than 1024px, phones included | Sign-in has no planets; the stars carry over |
| Opening `/sign-in` directly | Today's fade in |

## Approaches

| | How | Trade-off |
|---|---|---|
| **Hand the pose over (chosen)** | The leaving solar system notes where it is; the arriving one starts there and moves home | Live planets the whole way. Tested first in a throwaway build |
| The browser's page transition | Name both solar systems and let the browser morph them | It moves a still picture, and pairs only if the new page has its planets in the same commit |
| One sky above both pages | Lift the sky into a shared layout | Nothing to hand over, but the landing page's scroll camera would have to be rebuilt |

## How it is built

- `src/lib/sky-handoff.ts`: a note that can be left once, taken once, and goes stale after a second. One for the planets, one for the stars.
- `hero-solar-system.tsx` leaves and takes the planets' note, and runs the glide on `transform` alone.
- `starfield.tsx` leaves and takes its stars when the window is the same size.
- `landing-visuals.tsx` stops waiting for an idle moment once this tab has already had one.
- `(auth)/layout.tsx` and `auth-scenery.tsx` swap the columns. The form stays first in the page's order.

# Sign-in and sign-up join the night sky

**Date:** 2026-12-22 · **Status:** approved by Jason on 2026-12-22, with the planets on the right · **Size:** one small pull request, no schema change

## Why

`docs/brand.md` ("First impressions") already says it: sign-in and sign-up join the night sky, and the switch to the light app happens once, as onboarding begins. It was never built. Today someone leaves the landing page's sky, lands on a form on a blank page, and then enters the app.

## What people see

- **1024px and wider:** the form on the left and the landing page's solar system on the right, on the landing page's stars. Jason picked this look (C, "Side by side") on 2026-12-22.
- **Narrower than 1024px, phones included:** the stars with the form centred. No solar system. A 400px form beside planets is cramped below 1024px, and a phone has no room.
- **Logo and "Orbit"** at the top left, linking to the landing page, as on `/upgrade`. These pages have no logo and no way back today.
- **The form** wears Orbit's existing dark colours for everyone. The person's own theme returns when they reach the app.
- **Which side:** changed later the same day to planets on the LEFT, with a glide from the landing page: see 2026-12-22-sign-in-glide-design.md. The first choice was planets on the right (Jason, 2026-12-22). The first drawing had them on the left; the landing page has them on the right, so they stay on the same side when someone clicks "Sign in".

## Pages covered

Sign-in and sign-up with all their steps (code entry, the return from Google or LinkedIn), their loading screens, "You've been invited to Orbit", "Authentication is not configured", and the error screen.

## Rules it must keep

- The form never waits for the sky. If the sky fails to load, the form still works on a plain dark page.
- Narrow screens download neither the solar system's code nor its pictures. Hiding it with CSS is not enough, because the pictures would still load.
- With reduced motion on, stars and planets are still.
- The scenery is hidden from screen readers, takes no clicks, and never passes over the form.
- The logo, the form's wording, and where people land afterwards do not change.
- No new colours, and no text on the scenery.

## Two problems found, fixed here

1. **The email box is hard to read in the dark.** Measured on the live site: hint text 1.8:1 and typed text 3.9:1, against a minimum of 4.5:1. People on the dark theme have this today, and this change would give it to everyone. The box takes the app's dark field colours: `--muted` fill, `--input` edge, `--muted-foreground` hint.
2. **Some of the form's Orbit styling never applies.** `clerkAppearance` sets the title in Fraunces, but it shows in Outfit. Clerk's own rules sit outside any CSS layer, so they beat our utility classes. Fixes here use style objects, which do apply. The title stays as it looks today, because changing it is a separate decision.

## Approaches

| | How | Trade-off |
|---|---|---|
| **Shared frame around both pages (chosen)** | A layout for the `(auth)` group draws the sky, the logo and the two columns. Pages draw only the form. | The sky stays put between sign-in, sign-up and each step. One place to change. |
| Sky added to each page | Each page and loading screen draws its own | Less new structure, but the sky restarts at every step and four copies can drift |
| Night colours only on the form | Leave the theme alone and hand the form a dark palette | No theme change, but a second set of dark colours to keep in step |

## How it is built

- **Frame:** `src/app/(clerk)/(auth)/layout.tsx`, using `landing-root` (dark overscroll, the landing page's scaling on big screens), the night tokens, and `LandingStarfield` and `LandingSolarSystem` unchanged.
- **Wide-only solar system:** a small client component mounts it only when the window is at least 1024px, through `src/lib/use-media-query.ts`.
- **Dark form:** `ThemeProvider` forces dark on `/sign-in` and `/sign-up` and everything under them, the way it already forces light on `/admin`. It never overwrites the saved theme.
- **Arrival:** the sky fades in over 700ms (`celestial`), opacity only.
- **Loading:** a card the size of the form holds its place on the same sky, so nothing jumps.

## How we know it works

- A test for the theme rule: forced dark on both pages and their steps, not on look-alike addresses, `/admin` still light, the saved theme untouched.
- A test that both pages, both loading screens and the invite page sit inside the frame.
- In a browser at 390, 768, 1024, 1440 and 2560 wide and at a short window: no sideways scrolling, no planet over the form, the form reachable by keyboard.
- On a narrow screen: no request for planet pictures.
- Contrast of at least 4.5:1 for the email box's hint and typed text.
- Reduced motion on: nothing moves.
- The usual type check, lint, smoke suite and bundle budget.

## Not part of this

New sign-in options, the form's wording, turning sign-ups on, onboarding, and the landing page itself.

## Still unknown

- Sign-ups are switched off on the live site, so the full sign-up form (taller, with more fields) has not been seen on this background. It is checked with the development sign-in keys while building.
- jasonpereira518/orbit#467 edits the same pages, but it has not moved since October and already conflicts with `main`.

# Solar system art for the empty Constellation page

2026-12-22. Status: approved by Jason, 2026-12-22. Size: small, one PR.

## What and why

A 3D picture that stands for the constellation and looks like a solar system: you are the sun, and your people and companies orbit you. The page already says "You are the sun."

It first appears where the constellation has nothing to draw yet: the "Your sky is empty" card on `/graph`. That card is text only today.

## What Jason decided

- 3D art, not a live 3D view of the real network.
- Slow orbits, not a still picture and not a live WebGL scene.
- A calm sun: no rays, sparks or flares.
- Planets that look like the real ones.
- Direction B, "the famous few": Earth with its moon, Mars, Jupiter, Saturn and Neptune, drawn large, with a warm gold sun.

## The look

Seen from 38 degrees above the orbits, leaning 14 degrees. Sizes are shares of a 4-unit-wide frame.

| Body | Radius | Orbit | One lap | Start angle |
|---|---|---|---|---|
| Sun | 0.32 | center | swells 2.5% over 9 s | |
| Earth | 0.128 | 0.68 | 46 s | 322 |
| Moon | 30% of Earth's picture | around Earth | 16 s | 20 |
| Mars | 0.092 | 0.94 | 64 s | 140 |
| Jupiter, with its red spot | 0.222 | 1.25 | 94 s | 35 |
| Saturn, with its ring | 0.150 | 1.58 | 126 s | 172 |
| Neptune | 0.112 | 1.86 | 160 s | 258 |

Orbit lines are 1px gold hairlines that fade out toward the back. The approved look is direction B in `2026-12-22-solar-system-art-reference/solar-system-directions.html`.

## Approaches considered

1. **Slow orbits (picked).** Each body is one small still image, and CSS carries it round, as the planet mark's moon works. No JavaScript at runtime. Each planet's night side is a CSS gradient that turns with the orbit, so the lit side faces the sun.
2. **Still planets, glowing sun.** Simplest, but it feels like a picture rather than a system.
3. **Live `three` scene.** Real light and draggable, but heavy to load and needs a still fallback, for one illustration.

## How it is built

- **Render:** `scripts/brand/render-solar-system.py`, using the shared `orbit_scene.py`. One process, CPU only, because parallel GPU renders crashed the Mac on 2026-12-22.
- **Images:** eight WebP files in `public/brand/solar-system/`: sun, Earth, moon, Mars, Jupiter, Saturn, Saturn's ring, Neptune. The rough set is 48 KB. Limit: 60 KB in total.
- **Component:** `src/components/brand/solar-system.tsx` with its own CSS module. It is separate from `OrbitArt`, whose parts have no orbits, and so is the planet mark. No hooks, decorative (`aria-hidden`).
- **Layers, back to front:** orbit lines, planets on the far half, sun, planets on the near half.
- **Motion:** transform and opacity only.
- **Placement:** above the heading in the `data.summary.total === 0` branch of `graph-canvas-flow.tsx`, 160px wide, with the empty space above and below trimmed. Phones use the same component. The art hides on windows too short to fit it.
- **Brand rule:** `docs/brand.md` gains an entry for it, and the "no object has an orbiting body" rule gains this one exception: slow planets round a sun, at 160px or larger, never as a loading sign.

## Accessibility and limits

- With reduced motion on, everything rests in the start pose above.
- Dark version only, since the Constellation page is always dark. A light version waits until a light page needs it.

## Not in this work

- The "Nobody here yet" and "No stars match" cards.
- The dashboard preview, landing page, onboarding, loading screen and the real star chart.
- Any change to the logo, the planet mark or the nine space objects.

## It has failed if

- It reads as a loading spinner.
- The card pushes "Add contact" off a small phone screen.
- The Constellation page gets slower for people who have contacts. The images must load only when the card shows.

## Checks

- A small smoke script: every image exists, the total is within 60 KB, and there are no stray files.
- Screenshots in Chrome and Safari's engine at desktop and 375px, with reduced motion on and off.
- The real card at `/graph` with an empty account, not a mock-up.

## Calls I made (correct any of these)

- **Placement.** Jason left this card plain on Dec 15 when offered the star cluster. This puts art there after all.
- 160px, dark only, one image size.
- A separate component instead of a tenth `OrbitArt` object.
- Lap times and start angles.
- The reference folder holds rough scripts with local paths. It is for the build only and must not be committed.

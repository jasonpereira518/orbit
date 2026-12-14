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
- **Planet mark** (onboarding's motif and chat's loader, 2026-12-09): a Blender-rendered gas giant. It has teal cloud belts (sky blue on dark pages), a Saturn-style ring of gold dust with a gap, and a small golden moon orbiting outside the ring, lit by one sun from the upper left. The frames are pre-rendered and the moon's lap plays as a CSS-stepped WebP strip (`src/components/brand/planet-mark-sprite.tsx`). Marks of 28px and under use a bolder small render. The send button keeps a flat one-colour planet (`OrbitMark tone="current"`). To re-render it, render all four loops into one folder, then pack them:

```bash
for t in light dark; do for v in lg sm; do /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P scripts/brand/render-planet-mark.py -- --theme $t --variant $v --out /tmp/planet-frames; done; done
```

```bash
npx tsx scripts/brand/pack-planet-mark.ts /tmp/planet-frames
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

Sign-in and sign-up join the night sky. The switch to the light app happens once, as onboarding begins.

## Rules for signed-in pages

- Gold is ambient only (glows, icons, dots). It is never a control.
- No per-page accent hues. Colour comes from tokens (`primary`, `success`, `warning`, `destructive`, `tier-*`, `muted-foreground`), not from stock Tailwind hues or hex values.
- Two page widths: full, or `mx-auto max-w-3xl space-y-6`.
- The dashboard alone gets the large title.

## The drift guard

`scripts/smoke-page-shell.ts` counts three things per file under `src/app/(clerk)/(app)` and `src/components`: stock Tailwind palette classes, hex colour classes, and the long arbitrary-value spelling of the display font. The counts on record are in `scripts/smoke-page-shell.baseline.json`. The guard fails when a file's count goes above its baseline, or when a file with no baseline has any. It runs as part of `npm test`.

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

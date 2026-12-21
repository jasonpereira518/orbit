# Job progress look: a ring for notifications, better wide bars

Date: 2026-12-21 · Status: awaiting approval · Mockups: board "4 · Color and an icon for
what's running" on the private canvas https://claude.ai/artifact/HodNhuFdoibS6tKfZZvGzS

Part of the progress and status work (`2026-12-20-progress-status-design.md`). PR 1 (#874)
gave every job one card and one set of words; #877 stopped floating layers covering each
other. This change is the look.

## Why

The person, looking at today's bars: "the notification should be nicer to look at with a
little color and an icon that refers to the actual thing that is being progressed." Today
every job is a grey spinner and a thin teal bar, whatever it is, and six surfaces draw
progress six different ways.

## Decisions made by the person

- **Notification-like surfaces use direction B, the progress ring** (mockup board 4): the
  job's icon sits inside a ring that fills in the job's color. No linear bar.
- **Wide, in-page progress keeps a full-width bar**, with better colors and UI.
- Color comes from what the job is working on, and an icon names it (a LinkedIn mark for a
  LinkedIn import, a page for reading notes, the Drive logo for Drive).

## Approaches considered (for the card)

| | What it is | Trade-off |
|---|---|---|
| A · Tinted tile | Icon in a tinted tile, bar in the same color | Most colorful; a card stays two rows |
| **B · Progress ring (picked)** | Icon inside a ring that fills | One row, so more fits on a phone; the progress figure is smaller |
| C · Color edge | Colored left edge, small icon, teal bar | Quietest; closest to today |

## What gets built

### Shared

- **One visual per job, `jobVisual(job)`** → `{ icon, tone }`. Tones are Orbit's existing
  category tokens only (Jason's Oct 13 rule: category colors, no new hues):

  | Job (by background-job kind) | Icon | Tone |
  |---|---|---|
  | LinkedIn / CSV connections import, LinkedIn refresh | LinkedIn mark (CSV: contacts) | `--import-connections` |
  | Messages import (WhatsApp, iMessage, LinkedIn messages) | message bubble | `--import-messages` |
  | Calendar import | calendar | `--import-calendar` |
  | Reading notes, scans, transcribing pages | page | `--import-scan` |
  | Drive, OneDrive, Notion, Granola picks | that source's own logo | `--import-scan` |
  | Saving a capture | people | `--primary` |
  | Constellation refresh | planet | `--gold` |
  | Anything else | Orbit's mark | `--primary` |

  Kinds the code starts that the table doesn't name map to "Anything else"; the builder
  lists the exact kind strings.
- **Outcome colors are shared, not per job:** done = gold ring and a small gold check; failed
  = red (`--destructive`) ring stopped where it failed; stopped = grey (`--muted-foreground`).
- Dark mode uses the existing dark values of the same tokens.

### Ring surfaces (notification-like)

- **Corner cards and bell job rows** (`JobCard`, both densities) become one row: ring + icon,
  title, one status line (counts and time left, or the result), Stop or dismiss.
- **Running with a count:** the ring fills to the percentage, eased with the house motion
  tokens. **Running without a count:** a short arc turns around the ring (no fake fill).
- Accessibility: the ring is the `role="progressbar"` with `aria-valuenow` when there is a
  count; the icon is decorative; the status line always says the state in words, so color is
  never the only signal.
- **Phone:** the corner shows 2 cards (not 3) below `md`, the rest behind "N more in the
  bell". This closes #877's open case (an empty chat with 3+ jobs covering the chat header).

### Wide surfaces (keep a full-width bar, better look)

- **Import panel** (`ImportProgress`): the job's icon in a tinted tile beside the heading; the
  bar and its track take the job's tone; counts and time left stay.
- **Capture's "Reading your notes" screen** (`ExtractingStage`): the source's icon and tone
  (page, or the Drive/Notion logo); a full-width bar in that tone that moves without claiming
  a percentage until PR 2 gives extraction real steps. The orbit animation stays.
- **Constellation refresh** (on the night sky): planet icon, gold bar, as today but with the
  icon and the shared bar shape.
- **Radar's refresh button**: its fill takes the shared bar color treatment; no icon change.
- **Email attachment upload bar**: shared bar shape, primary tone.
- One shared wide-bar component replaces each surface's hand-built bar, so they cannot drift
  apart again.

## Not in this change

- Real extraction steps (PR 2), the server job feed (PR 3), the "Into your orbit" reward and
  sound (PR 4).
- Outreach's bars (mail merge, outreach wizard): Outreach is "coming soon"; left for PR 5.
- Admin bars and the settings usage meter (a meter, not progress).

## Constraints

- House motion tokens (`DUR`, `EASE_HOUSE`) and the one reduced-motion mechanism: under
  reduced motion the ring jumps to its value and the arc stops.
- No new dependencies. Reuse the brand marks Orbit already draws (`IntegrationIcon` in
  `components/settings/integration-ui.tsx`, `NoteSourceMark` in
  `components/capture/note-source-mark.tsx`) rather than drawing new ones.
- The route JS budget: `/capture/[batchId]` sits at exactly 405 KB on #877. The ring card
  must stay out of the first load (the corner's cards already load lazily since #874's trim),
  and the wide bar must not grow that page; measure with a local build.

## Left to the builder

- Exact ring size and stroke (mockup: 42 px, 3 px stroke).
- Any logo those two components lack, and the exact list of kind strings per row of the table.
- Whether the wide bar's indeterminate motion is a sliding segment or a slow shimmer.

## Where it lands

Branch `feat/job-card-look`, stacked on #877 (`fix/floating-overlaps`), one PR, retargeted to
`main` as the ones below it merge.

# Who spoke, and the live sound wave: design and plan

2026-12-25. Approved by Jason on 2026-12-26 ("Build it").

## What and why

Two pieces about the same thing, sound in a meeting.

1. **Meeting page.** The transcript is folded away and hard to scan. A "Who spoke" panel shows the whole conversation at a glance and jumps to any moment in it.
2. **Floating recorder.** Its red dot pulses even in silence, so you can't tell whether Orbit hears anything. A live wave shows that it does. It also fixes a fault: during a call, "Recording" is cut to "Rec…" and the running time doesn't show at all.

**Success:** you can find "the bit where Maya talked about launch" in a few seconds, and you never wonder if a recording is working.

## Jason's choices (Dec 25)

| | |
|---|---|
| Who spoke | C, Star trails (over A, one line, and B, a row each) |
| Recorder | 3, Sound wave (over 1, bars, and 2, ring) |

Changed since those mockups, confirmed with the plan:

- **Every turn is its own shape.** In the first drawing, quick back-and-forth blurred together.
- **What was said shows in a line under the trails**, not in a pop-up, which covered other people's rows and doesn't work on a phone.
- **The call is gold in the wave, not gray.** Teal and gray look the same to some colorblind people. You are teal in both pieces.
- **Pause moves to the recorder's second row**, which makes room for "Recording" and the time.

## Who spoke

- **Where:** on the meeting's page, under "Send recap" and above the summary. The same night panel in light and dark mode.
- **Rows:** you first, then everyone else in the order they first spoke. Name on the left, share of the talking on the right, times along the bottom. A longer turn is a wider, taller glow.
- **Colors:** you are always teal. The next three people are gold, violet and rose, and keep that color when you name a voice. From the fifth voice on, everyone shares one gray row, "3 others".
- **Pointing at a turn** shows the name, the time and the first words. **Clicking** opens the transcript, scrolls to that spot and highlights it for a moment.
- **On a phone,** a tap picks the nearest turn, and "Open" in the line goes to it. The turns are too thin to hit exactly.
- **Keyboard:** one Tab stop. Arrow keys move between turns and Enter opens one. A screen reader hears each person's name, share and number of turns; the transcript stays the full text version.
- **Movement:** the trails draw in from left to right once, in under a second, then rest. With reduced motion on, they are simply there.
- **When it is hidden:** with fewer than two voices, or when the transcript doesn't say who spoke. Some recordings don't. If only part of it is unknown, that part goes in a gray "Not sure who" row.

## Sound wave

- **Row 1:** red dot (no longer pulsing), "Recording", time, mute, side note, Open. **Row 2:** the wave, and Pause.
- **The wave** is the last 5 seconds or so, moving right to left. Teal when you're louder, gold when the call is. In silence it is a line of dots.
- **Names under it:** "You" and "The call", with whoever is talking brighter. An in-person recording has only one source, so it has no names.
- **Paused:** the wave stops and fades, and Resume takes Pause's place, so nothing jumps under the mouse.
- **Every other state** (saving, summarizing, summary ready) looks as it does today.
- **Reduced motion:** the wave updates once a second and doesn't slide.
- **Size:** 112 px tall instead of 58, same width. Pop-up messages already move up to stay clear of it.

## Not doing

- Playing the audio back from a turn.
- A wave on the full recording page, which has its own level bars.
- Meetings that come from Granola. Their page doesn't show who spoke when.
- Any database change, new query or download.

## Approaches

**Who spoke**
1. **One drawing sized to the panel's real width (chosen).** Shapes look right on every screen, and one layer finds the nearest turn for mouse, finger and keyboard.
2. **A fixed drawing stretched to fit.** No script needed, but shapes squash on a phone, as the first mockups did.
3. **A button for every turn.** Simple, but a long meeting has hundreds, too thin to tap and too many to Tab through.

**Sound wave**
1. **A small canvas fed by the sound levels Orbit already measures (chosen).** One element, no work for the rest of the page.
2. **Forty bars as page elements.** Easier to style, but the browser would lay out and paint them many times a second for a whole meeting.

## Build steps

Each step starts with a failing test.

**0. Catch up with `main`.** Merge it in and check the meeting page for changes.

**1. The rules for the trails.** New `src/lib/meeting-trails.ts`, with no browser or database code.
- `meetingTrails(paragraphs, durationMs)` returns the rows (voice, name, color, share, turns), and the turns in order, each with its paragraph number. It returns `null` when the panel should be hidden.
- `turnPath(turn, width)` draws one turn. `nearestTurn(turns, x, row)` finds the one under a pointer.
- Tests, in new `scripts/smoke-meeting-trails.ts`:
  - paragraphs in a row by one voice, less than 6 seconds apart, make one turn; it points at the first paragraph
  - shares add up to 100
  - you are teal even when someone else speaks first; naming a voice changes no color
  - hidden for 0 or 1 voices and for an unlabeled transcript; part unlabeled gives the gray row
  - 2, 4, 5 and 12 voices; 1 turn and 1,000 turns; a turn past the meeting's end, or with no length, stays inside the frame
  - every shape is at least 4 px wide, and no point is outside its row

**2. The panel.** New `src/components/meetings/meeting-trails.tsx`, used by `meetings/[id]/page.tsx`. Each transcript paragraph gets an id to jump to. The first words come from the transcript already on the page, so nothing is sent twice.

**3. The wave's rules.** New `src/lib/sound-wave.ts`: keeps the last levels, picks the louder source, and treats very low levels as silence. Tests, in new `scripts/smoke-sound-wave.ts`: silence is flat, the louder source wins, a muted mic never shows as you, old levels drop off, and an in-person recording is all "you".

**4. The recorder.** New `src/components/capture/sound-wave.tsx`, and the new two rows in `meeting-widget.tsx`. It draws only while recording and while the tab is visible. It is hidden from screen readers, so the recorder's announcements don't change.

**5. Finish.** Entries in `docs/brand.md`, and both tests registered in `scripts/run-smoke.ts`.

## Checking it

1. New and related meeting tests, type check, lint, and `check:sources`.
2. Trails in the running app with sample meetings: 1, 2, 4 and 12 voices; 2 minutes and 3 hours; light and dark mode; phone, tablet and wide screens; long names; mouse, touch and keyboard; reduced motion; naming a voice; arriving from a search.
3. Recorder in the running app, driven by a test sound through the browser's fake microphone: talking, silence, muted, paused and resumed, in person, over an hour, with a side note open, on a phone. "Recording" and the time are never cut.
4. Text on the night panel at least 4.5:1. The wave uses little processor time over a full minute.
5. Production build and page-size budget, then CI for the full suite.

Then push to PR 897, extend its description, and send Jason pictures and a short recording from the real app. Not merged.

**Can't be checked here:** a real call with real voices, because that needs the live speech service. Worth one real meeting after it ships.

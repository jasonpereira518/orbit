# Cosmo

Cosmo is Orbit's voice assistant: one orb in the corner of every signed-in page that you click
and talk to. It runs on Orbit Voice's providers, **Deepgram by default** (Voice Agent API, a
Deepgram-managed OpenAI model thinks) and **ElevenLabs as an alternative**. Design and the
13-PR history: `docs/superpowers/specs/2026-11-12-cosmo-design.md`.

## What a person sees

- **Idle:** a small aurora orb at the bottom right (toasts and the job stack sit above it,
  through `--orbit-cosmo-height`). It can be dragged or moved with the arrow keys to one of six
  edge slots, steps out of the way of dialogs, focused fields and `data-cosmo-avoid` areas, and
  on a phone tucks into an edge tab while the keyboard is up. Hidden during the guided tour.
- **Nudge chip:** when something is worth a word (a meeting soon, things due, a meeting with no
  note, new on Radar; `src/lib/cosmo/nudge.ts`) the orb glows and holds one chip, shown while
  Cosmo is hovered or reached by keyboard (so not on a touch screen, where the glow is the sign) and
  dismissable for the day. A call started from it opens with that topic, worded by the server.
- **What's due, out loud:** Cosmo names only the important things due, at most three, and says
  the rest as a number. Important means a critical or high reminder, a reminder the person wrote
  themselves, or a follow-up with someone in the inner circle or marked high priority (`IMPORTANT_TIER` in `src/lib/due-counts.ts`). The
  due chip counts only those, so a pile of small things never opens a call; the bell still counts
  everything.
- **A call:** clicking the orb starts one in the day's Cosmo thread (remembered per device).
  Chat's mic button starts one in the open thread. The call survives navigation: off Chat it
  is the docked bar with cards, errors and optional captions; on Chat, in the call's thread,
  the orb flies into the big stage (`VoicePanel`) and back out when you leave.
- **Seeing and pointing:** Cosmo is told the page, the open record's id and the registered
  controls on screen (`src/lib/cosmo/screen.ts`, labels from `tour-anchors`) — never page text
  or screenshots. On desktop `point_at` flies Cosmo's buddy cursor to a control and walks the
  steps on your clicks (`src/lib/cosmo/pointing.ts`).
- **Showing vs doing** (Jason, Nov 28): "show me how / where / walk me through" is `point_at` with every
  step, fields and the final Save included; the walk adds the menu link and the control that opens a form
  (`OPENED_BY` in `pointing.ts`), and waits for the person at each step. The bubble says what to do and how
  far along ("Type here · Reminder title field · 3 of 4"); a field counts as done once it has text and the
  person leaves it (Tab, Enter, a click elsewhere), and clicking a later step's control jumps ahead. "Do it /
  set it up for me" is `click` and `type_into`, which walk the same way with Cosmo pressing each step after
  its name has typed into the bubble; it still only points at Save or Send.
- **Changing page** (`open_page`, Jason, Nov 28): on a computer the buddy flies to the page in the sidebar,
  focuses it (the sidebar's own cue to load the page ahead) and clicks it, so the dark highlight slides as on a
  person's click; a record or filtered path is pushed after the press. On a phone the bottom bar's link is
  clicked when it is the page itself; More-sheet pages, Recruiters, reduced motion and same-section moves are a
  plain push (`openPage` in `voice-engine.tsx`).
- **What it can point at:** 64 registered controls (`TOUR_ANCHORS` in `src/lib/tour/tour-anchors.ts`): each
  page's main buttons, tabs and fields. Adding one takes an id, a label, an action class and a home page
  (`ANCHOR_PAGES`, null when a plain visit doesn't show it), plus `{...tourAnchor("id")}` on the element, written
  out literally (`smoke-tour-stops` searches for it). Anything that saves, sends, starts paid AI work or changes
  a setting is `confirm`: Cosmo points, you click. The prompt carries the list as short as it can be said,
  grouped and marked, e.g. `reminders: new* title~ save!` (`pointingCatalog()`; `*` click, `~` type, `!` point
  only): about 11 characters a control, because Deepgram cuts the prompt past 25,000 and it sits near 23,200.
  `smoke-orbit-voice` fails if Cosmo's instructions outgrow the budget. Recruiters has no menu link, so its
  controls are opened with `open_page`, not walked to.
- **The buddy cursor** (Jason, Nov 27; `src/components/cosmo/cosmo-buddy.tsx`): a small violet
  arrow of Cosmo's own, on screen for the whole call on desktop. It pops out of the orb, trails
  the mouse just below and right of it, flies an arc to whatever Cosmo points at (tip first,
  swelling halfway), types the control's name in a small bubble, and flies back when the walk
  ends, on Escape, or after 30 seconds on a control nobody clicks. It shows the call's state
  too: a turning arc while thinking, a beating glow while speaking. The motion numbers are in
  `src/lib/cosmo/buddy-motion.ts` (they follow Clicky's open-source overlay) and can be tuned on
  the bench page `/bench/cosmo-buddy` (`ORBIT_BENCH=1`, launch config `orbit-bench-dev`). With
  reduced motion it waits beside the orb and jumps to the control. Not on phones, not during the
  guided tour (which has its own cursor, `TourCursor`), and never with no call.
- **Acting:** small changes you ask for apply at once with Undo (`chat-auto-apply` gates, five
  a call, off for the rest of a call once a lookup looks like an injection). Anything outward
  or destructive is a card: on Deepgram Orbit reads it back in its own words and listens for
  the verb ("send it", "delete it") only after the read-back has played
  (`src/lib/voice/confirm-window.ts`); a click works everywhere. Sends go through the outbox,
  so "undo" within ten seconds stops them. The model never has a commit tool.
- **Speaking up mid-call** (Deepgram only): only time-sensitive nudges, never while anyone
  speaks or a confirmation is open, a minute apart, three a call, once a page. "Stop
  interrupting" turns it off on the device.
- **Captions:** off by default; paced by Deepgram's playback (ElevenLabs: a speaking-rate
  estimate). Toggle in the bar or by asking.

## Who Cosmo is

Every call is Cosmo, even with `feature.cosmo` hidden (that only removes the orb and Cosmo's
powers). Its name is Cosmo and Jason created it. Asked about the model behind it, it says it is
an AI assistant Jason created for Orbit, without naming providers, and never claims to be a
person (`COSMO_IDENTITY` in `src/lib/voice/tools.ts`). Every greeting is "Hi, I'm Cosmo. What can
I help with?": Deepgram's, the admin voice preview's and the ElevenLabs template's. The template
only reaches ElevenLabs when `scripts/setup-orbit-voice.ts` is re-run.

## What people say

Decided in code, never by the model (`src/lib/voice/confirm-window.ts`, smoke-tested):

- **Normalising:** case, punctuation, fillers (um, uh, so, just, please, thanks, thank you, now)
  and misheard names ("cosmos", "kosmo", "cosimo") are cleaned up first.
- **Confirming a card:** "uh yeah send it please", "send it now", "sent it" and "Cosmos, send it"
  all send.
  - Any no, not, don't, wait, hold on, stop, cancel or actually anywhere cancels, so
    "do not send it" never sends.
  - A bare "yes" or "go ahead" to an email or a delete asks once for the verb. That line, like
    the read-back, has to finish playing before a reply counts.
  - "Send it to Bob" closes the window; the card stays.
- **Undo** within 10 seconds of a send: undo, unsend, take it back, cancel, stop, no, wait,
  don't send. Just after the window closes, Cosmo says it's too late.
- **Goodbye:** bye, goodbye, that's all, I'm done, hang up, end the call, stop listening. Cosmo
  says one goodbye and the call ends when it has played (8 s at most). "That's it" and "I'm good"
  don't count, because they often mean yes or no.
- **Interjections:** only "stop interrupting", "don't interrupt" and "no more interruptions" turn
  them off. "Be quiet" and "stop talking" only stop the current sentence.
- **Background noise** never keeps a call awake: only real words, Cosmo speaking or a tool call
  reset the quiet minute.

Left to the model (`SAID_RULES` in `tools.ts`, cases in `scripts/eval-fixtures/voice-eval.json`):
spoken emails and numbers (spelled back first), two people with one name, "send it" or "undo"
with nothing waiting, off-topic questions, other languages, "are you recording me?", "what can
you do?", bulk requests, relative dates and goodbyes.

**Clicking and hovering:**
- Clicking the idle orb (or its chip) starts a call, every time: there is no question first
  (Jason, Nov 27). The browser's own microphone prompt is the only ask.
- Clicking the live orb, docked or on Chat's stage, ends it (the canvas lets the click through to
  a button).
- Hovering the idle orb speeds its breathing and leans the lights inside it toward the pointer
  (not with reduced motion); the orb itself stays put, with no halo. It also loads the call's
  code ahead of time. Nothing is started.

## Driving the screen, lookups and dates (Nov 13 revision)

- **Clicking and typing:** `click(target)` and `type_into(target, text)` act only on registered controls
  (`TOUR_ANCHOR_ACTIONS` in `src/lib/tour/tour-anchors.ts`: click / type / confirm / view). Cosmo's cursor flies
  there first on desktop. Typing goes through the native value setter, so React sees it; nothing is ever submitted.
  It is written out a character at a time at a human pace, with a beat after punctuation, and is always done within
  seven seconds (`src/lib/cosmo/typing.ts`); all at once with reduced motion. A key or a click in the field from
  the person lands the rest at once. Writing longer than about a second answers the tool while it is still typing
  ("Cosmo is writing…"), so Cosmo keeps talking, and the end arrives as an app event. Clicks, writing and pointing
  walks take turns (`inTurn` in `voice-engine.tsx`), so nothing lands mid-sentence.
- **Writing an email:** `write_email(contactId, body, subject?)` opens the composer (`openCompose` with `fresh`, so a
  saved draft doesn't land on top) and types the subject and body in. It never sends: Send is `confirm`, so Cosmo
  points at it. Desktop only; a phone is told to use `draft_email`, and so is a composer that doesn't open. A draft
  written this way is sent by clicking Send: the spoken "send it" path belongs to `draft_email` cards.
  `confirm` controls (Save, Send, Keep, Done) are never pressed: Cosmo points at them. The cap is 30 of each per
  call, and a tainted call loses both (`src/lib/cosmo/actions.ts`).
- **Lookups:** `orbit_tool` input may arrive as a JSON string, an object, double-encoded or empty
  (`normalizeToolInput`). Server errors reach the model in their own words, and failures go to Sentry as
  `orbit:voice.tool <kind>`. Tools get 25 s. Oversized results are trimmed (`fitForVoice`, `truncated: true`),
  never refused.
- **Dates:** the prompt carries `promptNow` and a speak-dates-like-people rule. Every ISO date in a result gains a
  `*_spoken` twin (`spokenWhen` / `withSpokenDates` in `src/lib/user-clock.ts`): "next Monday at 10 AM".
- **Prompt size:** the base prompt is about 22,900 characters (tool lines are capped at 140). Deepgram cuts past
  25,000, so leave room before adding more.

## Minutes and limits

- Talk time per plan, per UTC month: Free 10 min, Pro 60, Max and Lifetime 180
  (`speech.assistantSeconds`, changeable under Admin → Product → Plans). Counted from
  `orbit_voice_sessions`: connected to ended, or to the last heartbeat while live, never past
  the call's expiry (`src/lib/voice/minutes.ts`). Never-connected calls are free.
- A call lasts at most ten minutes, cut to what is left of the month and of the **daily
  budget** across all accounts (Admin → Product → Chat, default 600 min). Out of either: the
  start is refused with plan-aware copy. In its last minute the bar says so.
- Starts are an abuse limit only: 30 an hour and 150 a day per account. A call ends after
  60 seconds with no speech either way.
- Admin → Billing → Usage shows Cosmo talk per account and per month.
- Hiding `feature.cosmo` (Admin → Product → Features) is the off switch for the orb, nudges and Cosmo's
  powers (instant changes, pointing, metering); Chat's mic still works as plain Orbit Voice.
  The **Enable Orbit Voice** master switch turns everything off.

## Deployment and setup

1. Run `npm ci` and deploy using Orbit's normal guarded `npm run db:migrate` flow.
   Schema 221 introduces voice leases; schema 222 adds runtime provider configuration,
   credential health and connection usage. Fresh settings select Deepgram with voice off.
   Existing enabled ElevenLabs configurations retain their provider on upgrade. No CRM
   data is rewritten. Do not point local/preview migrations at production.
2. For Deepgram, configure the existing server-only `DEEPGRAM_API_KEY`. It needs permission
   to mint grants and access the Voice Agent API, including Deepgram-managed LLMs. The
   existing `ORBIT_DEEPGRAM=off` deployment kill switch also disables this voice provider.
   No additional OpenAI key is needed: the managed think stage is billed through Deepgram.
   Review project privacy, recording and Model Improvement Program settings before rollout;
   configure project-level opt-out where required. Do not use the early-access Think-Fast
   models for production. This integration uses supported managed OpenAI models instead.
3. For ElevenLabs, configure server-only `ELEVENLABS_API_KEY`. Review the configuration
   printed by `npx tsx scripts/setup-orbit-voice.ts`; add `--create` to provision a new client
   tool and private agent. Save the returned `ELEVENLABS_AGENT_ID`. The script uses the
   current tool_ids API and enables system-prompt, TTS model and voice overrides.
   Restricted keys need agent/tool read/create and signed-conversation URL permissions.
   Existing private agents must enable those overrides to use the corresponding settings.
   The template disables voice recording and requests one-day retention; review this in
   ElevenLabs before rollout. No CRM knowledge is uploaded into a shared knowledge base.
4. Open **Admin → Product → Chat**. Choose the provider and its supported voice/models,
   save, check provider credentials, then enable Orbit Voice. API keys stay in the server
   environment; the admin form never accepts or returns secrets.

Changing provider, voice, models, fallback, or the master toggle requires no redeployment.
A configuration change invalidates old leases and confirmation cards. Open clients stop
within 15 seconds and require a new conversation; a call never silently moves providers.
Saving model settings cannot overwrite a concurrent master-disable action.

## Security

- Authentication, suspension and Chat visibility protect every `/api/voice` call; same-origin
  checks, bounded JSON and database rate limits apply first. Deepgram gets a 30-second grant,
  ElevenLabs a private-agent signed URL; provider keys never reach the browser.
- Prompt context is built on the server in Orbit's own words; the browser sends ids, never
  text that is spoken or prompted verbatim (screen ids, the nudge id). CRM records and history
  are labelled untrusted data. A proposal may only touch records a lookup actually returned.
- Live audio is not stored. Transcripts are ordinary messages in the call's Chat thread and
  follow export and deletion. `/privacy` (terms 2026-11-13) describes all of it.
- Orbit cannot revoke an issued provider socket: configure provider-side quotas, concurrency
  limits and billing alerts as the hard spend backstop.
- **Reload trap:** never statically import new modules into `src/lib/voice/{sessions,tools}.ts`
  or the voice route — they sit in every page's server-action graph and a wrong import sends
  next dev into a full-reload loop (e2e `page.goto` ERR_ABORTED). Use `await import()`.

## Verification

Pure smokes: `smoke-cosmo-{placement,screen,pointing,nudge}`, `smoke-caption-pace`,
`smoke-confirm-window`, `smoke-voice-minutes`. DB: `smoke-orbit-voice` (credentials, scopes,
instant apply, taint, minutes). Browser: `e2e/08-orbit-voice.spec.ts` (both SDKs) and
`e2e/10-cosmo.spec.ts` (moving, flight, captions, screen, pointing, spoken confirm, nudges,
last minute). `scripts/eval-voice.ts` validates the 28-case voice test set.

Only a real call proves: how often Deepgram accepts injected lines and echoes them as text
(the spoken-confirm window depends on it), caption sync and latency, echo and false "send it",
a real Gmail send and spoken undo, ElevenLabs alignment, phones, CPU over ten minutes, and
whether interjections feel polite.

References: [Deepgram browser SDK](https://developers.deepgram.com/docs/browser-agent-javascript),
[Voice Agent message flow](https://developers.deepgram.com/docs/voice-agent-message-flow),
[Deepgram grants](https://developers.deepgram.com/reference/auth/grant),
[ElevenLabs React SDK](https://elevenlabs.io/docs/eleven-agents/libraries/react).

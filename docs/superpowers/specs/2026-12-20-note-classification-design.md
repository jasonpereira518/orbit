# Note classification: rules screen, AI decides

Date: 2026-12-20 · Status: reviewed, awaiting approval · Area: Cloud notes (`src/lib/cloud-notes/`)

## Why

Cloud notes watches a person's Google Drive or OneDrive. It offers to extract the docs that
are notes. It decides which docs those are from the doc's title and its first ~1,500
characters (`HEAD_CHARS`). The person wants that decision to be more accurate overall.

Today the decision goes wrong in both directions. Fourteen hand-written cases were run
through `classifyNoteDoc` on 2026-12-20, and 10 came out wrong. These cases show patterns;
they are not a measured accuracy rate.

- **The rules' "yes" is final and never checked.**
  - Recipes, glossaries and weekly plans pass as chat transcripts. Three `Word: text`
    lines match `SPEAKER_LINE`.
  - Book notes pass on a lone "Takeaways" line.
  - Lecture notes pass because the title says "notes" and the first lines have a date.
  - A project doc passes on "People:".
- **A word in the title vetoes the doc before it is read.** "Budget sync – meeting notes" is
  dropped for "budget", and "Spec review" for "spec", even when the text lists attendees.
- **Plain prose about a person is dropped before the AI sees it.** "Met Priya at the
  Stripe event…" under a title like "Priya" or "Career fair" comes back "no".
- **Nothing measures accuracy.** The review dialog offers only "Not notes — dismiss all".
  A doc the person unticks stays `found`, so no wrong call is ever recorded.

The scan and its AI question (`notesKindQuestion`) also define a note too narrowly, as
"notes from a meeting, call, event". Extraction's job is pulling people out of notes, and
much of what people write about someone they met is not meeting notes.

## What counts as a note

**The person's definition:** any doc about people they've met.

**Edges, proposed during the conversation and accepted:**
- **Counts:** a doc mainly about people. That means who someone is, what you talked about,
  or what to follow up on, in work or personal life. Meeting notes, call notes, coffee
  chats, career-fair jottings, interview notes, transcripts and chat exports all count.
- **Doesn't count:** docs where people appear only in passing. Examples: a project plan
  listing owners, lecture notes naming the professor, a recipe "from Grandma". Templates,
  résumés and the person's own essays don't count either.

**Bot-generated names (the person's rule):** if the title looks auto-generated, skip the
doc. The exception is a doc that strongly signals notes from a chat or meeting.
- **Auto-generated:** for example "Untitled document", "Copy of …", "Document1",
  "IMG_4021", "export_20261003_1432", or hex/UUID strings.
- **My reading, stated and not corrected:** the exception can come from the title *or* from
  the first lines. A Zoom `GMT20261003-140000_Recording.transcript.vtt` is kept on its
  title. An "Untitled document" that opens with an Attendees list or a transcript is kept on
  its content. Every other bot-named doc is skipped. It is never offered on a guess and never
  sent to the AI.

## Goals

- Fewer non-notes offered and fewer real notes missed, with both measured.
- One definition everywhere: the scan's rules, the AI question, the Drive import card's
  pre-ticking, and the copy people read.
- A way to count real mistakes from now on.

## Non-goals

- How extraction works once a doc is picked.
- Scan cadence, look-back, and the caps: `MAX_READS` (25), `MAX_CHANGE_PAGES` and
  `MAX_AUTO_EXTRACT` stay as they are.
- Provider calls in `src/lib/cloud-files`.
- Notion, Granola and manual picks. Granola is all meetings, and a manual pick is the
  person's own choice.
- An accuracy dashboard.

## Anti-goals (a failure even if it works)

- A real note silently dropped by a rule. A rule may say "no" only for:
  - a bot name with no strong marker
  - a strong-negative title
  - an empty or tiny doc
- AI spent on junk. Bot names and templates never reach the AI.
- Auto-extract spending a full capture parse on a doc that isn't clearly a note.

## Constraints

- **The rules stay pure, free and first.** No AI runs before them.
- **AI goes through the existing decision chain.** That is Jev, then the account's
  fast model, then the rule (`src/lib/decisions/engine.ts`). It runs as a background
  operation, with `notes.detect` / `notes.detect.llm`, `budgetMs` of 8 s, chunks of 3, and
  a 30-day cache. An LLM call is about 10× the cost of a Jev call
  (`src/lib/decisions/llm.ts`), so the volume sent to the AI stays bounded by the read cap.
- **Privacy and Google verification.** The privacy page says Orbit reads "title and first
  lines of recently changed ones to spot meeting notes". Cloud notes is still `comingSoon`
  while `drive.readonly` waits on CASA (`src/lib/surfaces.ts`). The stated purpose has to
  match the feature before review, so the wording changes with it (see Copy).
- **The shared checkout switches branches.** Other sessions switch this checkout's branch.
  Build on a dedicated branch or worktree.

## Approaches considered

1. **Sharper rules.** The rules stay the judge, and the AI still only sees maybes. Fix the
   false patterns and add person-phrasing rules.
   - *For:* no extra AI cost, and every result is predictable.
   - *Against:* judging whether prose is "mainly about a person" is what patterns do worst.
     Every phrasing needs a rule, and a wrong rule "yes" is still never checked.
2. **Rules screen, AI decides. Chosen.** The rules drop the clear no's for free and pass
   unmistakable yes's straight through. Everything in between goes to the AI with the new
   question. With no AI available, a person-signal check decides.
   - *For:* the one judgment the rules cannot make goes to a model that can, and the rules
     get simpler.
   - *Against:* more AI calls, bounded by the read cap and the cache.
3. **Points score.** Signals add and subtract points. Thresholds set yes and no, and the
   band between them goes to the AI.
   - *For:* best with no AI, plus adjustable strictness.
   - *Against:* the most work. The weights over-fit sample docs, and the hard cases end up
     with the AI anyway.

**Why 2:** it hands the hard call to the AI and shrinks the rules instead of growing them.
The person picked it.

## Design

The pass keeps its shape (`scanSource` in `src/lib/cloud-notes/scan.ts`):

> title rules → read the first lines (within the cap) → content rules: **yes / no / ask**
> → AI for the asks → file `found` rows → auto-extract only the sure ones

### 1. Title rules (`triageName`, `src/lib/imports/drive-triage.ts`)

`triageName` returns a tier instead of `yes | no | unknown`:

| Tier | Meaning | Examples |
|---|---|---|
| `strong` | An unmistakable meeting or chat marker | "Notes by Gemini", "meeting notes / minutes / recap / summary", a transcript tied to a meeting or call ("Zoom transcript", "Interview transcript", "Transcript - Teams call", a `.transcript.vtt` name), a Zoom `GMT\d{8}-\d{6}` name, "WhatsApp Chat with …", "1:1" / "one-on-one", "Name <> Name" |
| `weak` | Named like notes, but not proof | "notes", "sync", "call", "meeting", "standup", "coffee", "catch up", "intro", "debrief", "interview", "1-1", "with / w/ + a capitalized name", a bare "transcript" or a `.vtt` file ("Lecture 5 transcript"), a date in the name or a title that is only a date ("2026-10-03", "Oct 3"), "A / B" |
| `negative` | Not notes: "template" whenever no `strong` marker is present; the others only when no `strong`, `bot` or `weak` rule matched | "template"; "résumé" / "CV", "invoice", "receipt" |
| `bot` | Auto-generated, and only when no `strong` marker is present | "Untitled (document\|presentation)", "Copy of Untitled…" or "Copy of" + another bot name ("Copy of Document1"; "Copy of Coffee w/ Marco" stays `weak`), "Document" / "Document1", "New document (3)", "New Microsoft Word Document", `IMG_` / `PXL_` / `DSC_`, "Scan …", "export_…" + digits, long hex or UUID strings, "Recording 12", digits and punctuation only (except a date or "1-1", which are `weak`) |
| `neutral` | Nothing either way | "Priya", "Career fair", "Q3 thoughts" |

Precedence: template (`negative`) → `strong` → `bot` → `weak` → the other negatives →
`neutral`. Template and strong read the whole name. The rest read it without a trailing
`.docx` / `.txt` / `.md` / `.vtt`, which OneDrive names carry, so "Document1.docx" is `bot`.

Changes from today:
- "budget", "roadmap", "spec", "prd", "pitch" and "deck" no longer veto. They are `neutral`,
  and the AI sees the title anyway.
- A `strong` marker beats `negative` and `bot`. "Meeting notes – 2026/10/03 – Notes by
  Gemini" is `strong`. "Meeting notes template" stays `negative`, because "template" beats
  "meeting notes".
- A notes-like title beats résumé / CV / invoice / receipt. "Resume 2026" stays `negative`;
  "Resume review with Prof. Kim" is `weak`, and the AI (whose question lists résumés as not
  notes) decides.

`triageDriveFile`, used by the Drive import card's pre-ticking, treats `strong` or `weak`
as likely and pre-ticks it. Everything else starts unticked, as today. Only the bot and
negative tiers change.

### 2. Before reading (`scanSource`)

- `negative` is skipped and never read, as today.
- `bot` is read only to look for strong content markers. Bot-named docs take read slots
  only after every other fresh doc. *(My call: the user's rule means they are rarely
  kept, so they shouldn't crowd out real docs within the 25-read cap.)*
- Past the read cap, only `strong` titles are kept without reading. Today any title "named
  like notes" is kept, which offers "Biology notes" unread.

### 3. Content rules (`classifyNoteDoc`, `src/lib/cloud-notes/detect.ts`)

`classifyNoteDoc` returns `{ verdict: "yes" | "no" | "ask"; reason; fallbackOffer }`.

**yes:** strong evidence. It passes straight through and is never asked.
- A meeting-tool marker in the text: "Notes by Gemini", "meeting summary", "recap",
  "minutes".
- A transcript heading.
- An attendees / participants / present / invitees list with at least one name-like entry,
  on the same line or the next lines. "People:" alone no longer counts. "Me", "myself" and
  "I" are never a name. Under "participants" and "present", which study write-ups use for
  their sample ("Participants: Undergraduates (N=40)"), it takes two names or one full name.
- Speaker turns: at least 3 speaker or timestamp lines from at least 2 distinct speakers,
  with labels that repeat. Label words like "Serves", "Prep", "Note", "Step" and weekday
  names never count as speakers. Requiring distinct, repeating speakers already rules out
  most recipes and glossaries.
- A `strong` title on a non-empty doc.

**no:** only these.
- An empty or tiny doc: fewer than 5 words (`TINY_DOC_WORDS = 5`). This was "about 15"
  until planning found real notes that short. Case 13 in the appendix is a 13-word note.
- A `bot` title with no strong content marker. This is the person's rule.

**ask:** everything else.
- `fallbackOffer` is true when the first lines carry a person signal (§5) or the title is
  `weak`.

These are no longer a "yes" on their own: a date at the top, a title naming two people,
and agenda / action items / next steps / takeaways / key points headings. The AI still
sees them, and they feed the fallback.

### 4. The AI question (`notesKindQuestion`, `src/lib/decisions/catalog.ts`)

The question is rewritten to the new definition. Draft:

- **Instructions:** "Is `docs.${key}` mainly about people the user has met: what they
  talked about, who someone is, or what to follow up on?"
- **true:** "Notes from or after a meeting, call, interview, coffee chat, event or
  conversation; notes about a specific person someone met, at work or in personal life; a
  meeting summary or transcript; a chat or message export between people."
- **false:** "Plans, specs, essays, drafts, résumés, templates, recipes, lists, glossaries,
  class, lecture or book notes, journal entries about the writer's own day, and documents
  where people appear only in passing: as owners or authors, or a name mentioned once."

Changes around it:
- `decideNoteDocs` (`src/lib/decisions/notes.ts`) returns the probability and which engine
  answered, not only a boolean.
- `NOTES_TUNING` gets two thresholds:
  - `offerAtOrAbove` for the review dialog, used for both engines. Start near 0.4, leaning
    toward offering. The final value comes from the eval (§9).
  - `act`, the auto-extract threshold, used for Jev only. It follows the catalog's
    convention: `null` (off) until the calibration bins show precision 1.0 on at least 20
    cases at the threshold, and then it is applied through `canAct`.
- No answer cached under the old question may be replayed for the new one. Check whether
  `aiResultCacheKey` includes the question text. If it doesn't, give the operation a new
  cache identity.
- An AI-offered doc shows a reason like "Reads like notes about someone you met" in place
  of the rules' maybe-reason.

### 5. No AI available (the rule step of the chain)

An `ask` doc is offered when `fallbackOffer` is true, leaning toward offering. Person
signals in the first lines:
- A meeting verb next to a capitalized name: met, talked to, spoke with, coffee with, call
  with, interviewed, intro to.
- An email address, a LinkedIn URL or a phone number.
- "Name (Company)", "Name from Company", or a role at a company.

The fallback never auto-extracts.

### 6. Auto-extract (`scanSource` step 6)

Auto-extract takes only these docs:
- a rules "yes"
- a Jev answer that passes `canAct` against `NOTES_TUNING.act`
- a `strong` title kept past the read cap

It never takes an answer from the account's own model. The codebase rule is that only Jev
may act alone; an LLM answer may offer, rank or veto (`engine.ts`, `llm.ts`). Today's scan
breaks that rule by auto-extracting LLM-offered maybes, and this change fixes it. Until
`act` is set, auto-extract for every account covers only rules "yes" and `strong` titles.
*(My call: it matches the anti-goal of never spending a full parse on a doc that isn't
clearly a note, and auto-extract is off by default.)*

It never takes fallback offers, and it never runs on the backlog (unchanged).

### 7. "Not a note" per doc

- Each row in `ReviewDialog` (`src/components/capture/cloud-notes-picker.tsx`, around line
  834) gets a "Not a note" button. It calls the existing `dismissCloudNotes([id])` and
  removes the row.
- "Not notes — dismiss all" stays.
- No schema change. `cloud_note_files` already keeps `status = 'dismissed'`, `detected_by`
  and `reason`.
- Auto-extracted docs skip the dialog, so they are counted through their job.
  `cloud_note_files.capture_job_id` links to `capture_jobs`, and a discarded job counts as a
  likely mistake. This is approximate: a discard can also mean "not these people".
- Counting both kinds against queued, by `detected_by`, gives each layer's error rate. A
  saved SQL query in `docs/RUNBOOK.md` is enough; there is no dashboard.
- Builder: `detected_by` today has only `rules`, `decision` and `picked`. Decide whether
  rules "yes", fallback offers and strong-title-past-cap need telling apart. If they do,
  widen the `detected_by` values (text column, type change only).

### 8. Copy and docs

"Looks like meeting notes" becomes "looks like notes about someone you met", or a shorter
house-voice equivalent. It changes in:
- `cloud-notes-picker.tsx`: the "Suggested" subtitle and the dialog title
- `cloud-notes-watcher.tsx`: both toasts
- `surfaces.ts`: the Cloud notes description
- `src/app/(site)/(docs)/privacy/page.tsx`: the cloud-notes sentence, around line 167. It
  covers both Google Drive and OneDrive.
- `src/lib/legal.ts` around line 173: the `use` text for `GOOGLE_SCOPES.driveRead`. Check
  the Microsoft `Files.Read` entry nearby for the same wording.
- comments: `google-scopes.ts`, `microsoft-scopes.ts`, the `scan.ts` header, and the
  capture-flow comment
- **Timing:** everything ships together. No verification has been filed yet (see "Answered
  by the person").

### 9. Tests and measurement

**One labeled fixture set.** File: `scripts/eval-fixtures/ai-notes-detect-eval.json`,
shaped like `ai-calendar-eval.json`.
- About 60 synthetic docs, each `{ id, name, head, note: boolean, why }`. No real user
  data.
- It includes the 14 probe cases listed in the appendix, with "Interview template answers"
  labeled *not* a note.
- It covers each failure pattern above, bot names with junk content and with strong
  content, and the definition's edges: a personal dinner note, a journal entry, a project
  plan with owners.

**`smoke-cloud-notes-detect.ts` runs the rules over that set.**
- It requires zero rules "yes" on non-notes.
- It requires zero rules "no" on notes, except bot-named notes with no strong marker,
  which are excluded by the person's rule.
- It prints how many docs go to the AI and how accurate the fallback is.
- Expected change to an existing case: "action items heading" ("Untitled document" with
  prose and an Action items list) becomes "no" under the bot rule.

**`smoke-drive-triage.ts`** covers the tiers and bot names.

**`smoke-cloud-notes-scan.ts`** covers:
- auto-extract takes only sure docs
- bot names are read last
- past the cap, only `strong` titles are kept

**A `notes` task in `scripts/eval-ai.ts`** runs the AI question over the set's ask-docs.
- It reports precision and recall at both thresholds and sets their values.
- It adds a gate to `ai-eval-thresholds.json`.
- It needs API keys, so the person or CI runs it.

## Left to the builder

- The exact patterns and the label stoplist, tuned against the fixtures.
- Exact reason strings and copy, in the house voice.
- Threshold values, from the eval.
- Whether the picker's "Suggested" rows also get "Not a note".

## Calls made during design (check these)

- The bot-name exception can come from the first lines, not only the title.
- "budget", "roadmap", "spec", "prd", "pitch" and "deck" no longer veto a doc.
- Agenda and action-item headings no longer pass a doc on their own.
- Bot-named docs are read last within the cap.
- Past the read cap, only `strong` titles are kept.
- The privacy page's cloud-notes sentence changes to the new purpose.
- Only Jev may start auto-extract. An answer from the account's own model can only offer.
- No schema change. Accuracy is counted from existing `cloud_note_files` columns, and
  auto-extracted docs are counted through their capture job.

## Answered by the person

- **Google verification (2026-12-20):** the `drive.readonly` / CASA submission has not been
  filed yet. The privacy and legal wording ships together with the code, and the submission
  will be written against the new purpose.

## Appendix: the 14 probe cases (2026-12-20)

Run through `classifyNoteDoc` at commit `7862429aa`. "Head" is the doc's opening text, and
`\n` marks a line break.

| # | Title | Head | Should be | Got |
|---|---|---|---|---|
| 1 | Biology lecture notes | `Oct 3, 2026\nCell membrane structure\nPhospholipid bilayer...` | not | yes |
| 2 | Atomic Habits | `Takeaways\n- Habits compound\n- Identity first` | not | yes |
| 3 | Lasagna | `Serves: 6\nPrep: 30 min\nCook: 1 hr\nOven: 375F` | not | yes |
| 4 | Econ glossary | `Elasticity: how demand responds\nGDP: total output\nInflation: rising prices` | not | yes |
| 5 | Week plan | `Monday: gym\nTuesday: groceries\nWednesday: dentist` | not | yes |
| 6 | Hackathon project | `People:\nWe need 3 engineers\nTimeline: 2 weeks` | not | yes |
| 7 | Q3/Q4 goals | `Grow revenue\nHire two people` | not | maybe, offered without AI |
| 8 | Journal | `Dec 3\nFelt tired today, went for a walk.` | not | maybe, dropped without AI |
| 9 | Budget sync - meeting notes | `Attendees: Ana, Raj\nAction items:\n- send numbers` | note | no |
| 10 | Spec review | `Attendees: Lena, Marco\nDecisions:\n- ship v2` | note | no |
| 11 | Priya | `Met Priya at the Stripe event. She leads platform and wants intros to infra folks. Follow up next week.` | note | no |
| 12 | Interview template answers | `Q: Tell me about yourself` | not | no (correct) |
| 13 | Call w/ Sarah (Google recruiter) | `She said the role is L5, team is Maps. Send resume by Friday.` | note | maybe, offered without AI |
| 14 | Career fair | `Talked to Dan from Ramp - wants new grads.\nMet Alicia (Figma), PM, said to email her.` | note | no |

Case 12 was mislabeled as a note in the original run. Correctly labeled, 10 of the 14 were
wrong: cases 1–6, 9–11 and 14. Under this design:
- 1–6 become "ask" or "no". None stays a rules "yes".
- 9 and 10 become "yes" on their Attendees lists.
- 11 and 14 become "ask" with `fallbackOffer` true, from their person signals.
- 7 and 8 become "ask" for the AI.

# Note Classification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cloud notes offers every doc about people the person has met, and stops offering
recipes, glossaries, lecture notes and bot-named junk.

**Architecture:** Rules stay pure and run first, with two jobs:
- drop the clear no's (bot names, strong-negative titles, tiny docs)
- pass unmistakable yes's (meeting-tool markers, transcripts, attendee lists, strong titles)

Everything else is an "ask" for the existing decision chain (Jev → account model → rule),
which gets a rewritten question. Only rules "yes" and Jev answers passing `canAct` may
auto-extract.

**Tech Stack:** TypeScript, Next.js app, Drizzle + PGlite for the smokes, the
`src/lib/decisions` engine, and `tsx` smoke scripts.

**Spec:** `docs/superpowers/specs/2026-12-20-note-classification-design.md`

## Global Constraints

- **Branch:** work on `feat/note-classification` in a worktree cut from `origin/main`.
  Other sessions switch this checkout's branch mid-task, so run `git branch --show-current`
  immediately before every commit.
- **Worktree `node_modules`:** a junction to the main checkout's `node_modules` works. Never
  `git worktree remove --force` a tree that holds the junction. Delete the junction first
  with `cmd /c rmdir <worktree>\node_modules`.
- **Running checks:** one smoke is `npx tsx scripts/<name>.ts`, and through the runner it's
  `npx tsx scripts/run-smoke.ts --only <name>`. Typecheck is `npm run typecheck`, lint is
  `npm run lint`.
- **The rules files are pure.** `src/lib/imports/drive-triage.ts` and
  `src/lib/cloud-notes/detect.ts` import nothing server-side. The Drive import card runs
  `triageDriveFile` in the browser.
- **Unchanged values:** `HEAD_CHARS = 1_500`, `MAX_READS = 25`, `MAX_CHANGE_PAGES = 4`,
  `MAX_AUTO_EXTRACT = 5`.
- **New values:**
  - `TINY_DOC_WORDS = 5`: fewer than 5 words is "no".
  - `NOTES_TUNING.offerAtOrAbove = 0.4`.
  - `NOTES_TUNING.act = null` (off).
- **No schema change.** `cloud_note_files.detected_by` keeps `rules | decision | picked`.
  AI answers file as `decision`; every rule path (including the fallback and strong titles
  past the cap) files as `rules`.
- **Every `why` / `reason` string:** non-empty, no trailing ".", no straight apostrophe
  (`smoke-drive-triage` checks this). Use ’ if one is needed.
- **The bot-name exception** can come from the title (`strong` tier) or from strong content
  in the first lines.
- **Next.js:** before touching a component, read the relevant guide in
  `node_modules/next/dist/docs/` (AGENTS.md). Only Task 6 touches a component, and it adds
  no new Next API.
- **Every commit message ends with:**
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`

## Review Focus

These inputs are implied by the spec but no task's main tests cover them. Each one has a
test added to its owning task.

1. **A Q&A template or FAQ** ("Q: … / A: …" repeating) must not pass as a two-speaker
   transcript. Expected: not "yes". Owned by Task 3.
2. **Non-English notes** ("Notas de la reunión", "Asistentes: Ana, Raúl") must never get a
   rules "no". Expected: "ask" (or "yes"), so the AI judges them. Owned by Tasks 1 and 3.
3. **Whitespace and bullet-only heads** from .docx exports ("•\t\n•\t\n") must count as
   tiny. A bulleted note about a person must not. Owned by Tasks 1 and 3.
4. **Emoji and unicode-dash titles** ("☕ Coffee w/ Marco", "Ana — 1:1"). Expected: `weak`
   and `strong`. Owned by Task 2.
5. **Real titles that start like bot names.** "Document review with Lena" is not `bot`.
   "Copy of 1:1 Priya / Jason" is `strong`. Owned by Task 2.

---

### Task 1: Worktree, spec commit, and the labeled fixture set

**Files:**
- Create: `scripts/eval-fixtures/ai-notes-detect-eval.json`
- Modify: `scripts/lib/eval-ai-fixtures.ts` (add the type next to `CalendarEvalFixture`, around line 287)
- Modify: `scripts/smoke-cloud-notes-detect.ts` (add a "Fixture" section)
- Add: `docs/superpowers/specs/2026-12-20-note-classification-design.md` and this plan, copied from the main checkout

**Interfaces:**
- Produces:
  ```ts
  export type NotesDetectEvalFixture = {
    docs: Array<{ id: string; name: string; head: string; note: boolean; why: string }>;
  };
  ```
  The fixture path is read as
  `join(process.cwd(), "scripts", "eval-fixtures", "ai-notes-detect-eval.json")`.

- [ ] **Step 1: Create the worktree** with superpowers:using-git-worktrees on branch
  `feat/note-classification` from `origin/main`. Link `node_modules` (see Global
  Constraints). Copy the spec and this plan in from the main checkout, then commit them:
  `docs: note classification design and plan`.

- [ ] **Step 2: Write the failing fixture-shape test** in `smoke-cloud-notes-detect.ts`, in a
  new `console.log("\nFixture")` section using the file's `check`:
  ```ts
  const fx: NotesDetectEvalFixture = JSON.parse(readFileSync(join(process.cwd(), "scripts", "eval-fixtures", "ai-notes-detect-eval.json"), "utf8"));
  const ids = fx.docs.map((d) => d.id);
  check("fixture ids are unique", new Set(ids).size === ids.length);
  check("at least 60 docs", fx.docs.length >= 60, String(fx.docs.length));
  check("at least 28 notes and 28 non-notes", fx.docs.filter((d) => d.note).length >= 28 && fx.docs.filter((d) => !d.note).length >= 28);
  check("every probe case is present", Array.from({ length: 14 }, (_, i) => `probe-${String(i + 1).padStart(2, "0")}`).every((id) => ids.includes(id)));
  check("every doc says why", fx.docs.every((d) => d.why.trim().length > 0));
  ```

- [ ] **Step 3: Run it to confirm it fails.**
  Run: `npx tsx scripts/smoke-cloud-notes-detect.ts`
  Expected: FAIL, because the file is missing (ENOENT).

- [ ] **Step 4: Write the fixture** in the shape of `ai-calendar-eval.json`. Include a
  `$comment` that says "Which docs are notes about people the user has met
  (cloud-notes/detect.ts + decisions/notes.ts). Synthetic; no real user data."

  Contents, all clearly labeled (no borderline cases):
  - **`probe-01` … `probe-14`:** exactly the spec appendix rows, with titles and heads
    verbatim (`\n` in the table is a newline). `note` is true for 9, 10, 11, 13 and 14 only.
  - **Notes (at least 28 in total, counting the 5 probes):**
    - meeting notes with an attendee list (4)
    - Gemini, Zoom, Teams and Otter outputs, including a Zoom
      `GMT20261003-140000_Recording.transcript.vtt` title (4)
    - WhatsApp/iMessage-style chat exports (3)
    - prose notes about one person under a plain-name title (5)
    - coffee or call notes under titles like "Coffee w/ Marco" (3)
    - career-fair or event jottings (2)
    - interview debriefs (2)
    - personal notes about someone met, such as a dinner with a friend's sister who is
      moving cities (2)
    - an "Untitled document" opening with "Attendees:" (1)
    - Spanish meeting notes with "Asistentes:" (1, Review Focus 2)
    - a bulleted note about a person (1, Review Focus 3)
    - one "Untitled document" note in prose only, labeled `note: true`, with `why`
      "excluded by the bot-name rule". It documents the person's rule.
  - **Not notes (at least 28 in total):**
    - lecture or class notes (3)
    - book notes (2)
    - recipes (2)
    - glossaries (2)
    - weekly plans (2)
    - project plans naming owners (3)
    - résumés (2)
    - templates, including "Meeting notes template" with "Attendees:\nAgenda:" and an
      interview Q&A template (3)
    - an FAQ with repeating "Q:" / "A:" lines (1, Review Focus 1)
    - essays (2)
    - journal entries about the writer's own day (2)
    - a budget (1)
    - bot-named junk: "Copy of Untitled", "IMG_4021", "export_20261003_1432" and a UUID
      name, each with short non-note text (4)
    - bullet-only or whitespace heads (2)

- [ ] **Step 5: Add `NotesDetectEvalFixture`** to `scripts/lib/eval-ai-fixtures.ts`, and
  import it in the smoke.

- [ ] **Step 6: Run the smoke and confirm the Fixture section passes.**
  Run: `npx tsx scripts/smoke-cloud-notes-detect.ts`
  Expected: every `Fixture` check prints `ok`. The existing Detection checks still pass,
  since nothing else changed yet.

- [ ] **Step 7: Commit:** `test(cloud-notes): labeled note-detection fixture set`.

---

### Task 2: Title tiers (`triageName`)

**Files:**
- Modify: `src/lib/imports/drive-triage.ts`
- Modify: `scripts/smoke-drive-triage.ts`
- Modify (call sites only): `src/lib/cloud-notes/detect.ts`, `src/lib/cloud-notes/scan.ts`

**Interfaces:**
- Produces:
  ```ts
  export type NameTier = "strong" | "weak" | "negative" | "bot" | "neutral";
  export function triageName(rawName: string): { tier: NameTier; why: string };
  // unchanged signature; likely = tier is "strong" or "weak"
  export function triageDriveFile(file: PickedDriveFile, _now: Date): { likely: boolean; why: string };
  ```
- The tier rules are the spec's §1 table. Precedence:
  - `strong` beats `bot` and `negative`.
  - `negative` beats `strong` only for "template" (so "Meeting notes template" and
    "1:1 notes template" are `negative`).
  - "budget", "roadmap", "spec", "prd", "pitch" and "deck" are no longer negative.

- [ ] **Step 1: Write the failing tests** in `smoke-drive-triage.ts`. Add
  `import { triageName } from "../src/lib/imports/drive-triage"` and:
  ```ts
  const tier = (n: string) => triageName(n).tier;
  for (const n of ["Notes by Gemini - Oct 3", "Meeting notes: Ana", "Zoom transcript", "GMT20261003-140000_Recording.transcript.vtt", "WhatsApp Chat with Priya", "1:1 Priya / Jason", "Ana — 1:1", "Jason <> Ana intro", "Copy of 1:1 Priya / Jason", "Meeting notes – 2026/10/03 – Notes by Gemini"]) check(`strong: ${n}`, tier(n) === "strong", tier(n));
  for (const n of ["Weekly sync notes", "Biology lecture notes", "☕ Coffee w/ Marco", "Call w/ Sarah (Google recruiter)", "Retro Q3", "Standup", "2026-08-14 call with Stripe", "Interview debrief — Lena Okafor", "Q3/Q4 goals"]) check(`weak: ${n}`, tier(n) === "weak", tier(n));
  for (const n of ["Resume 2026", "Meeting notes template", "1:1 notes template", "Invoice #221", "Receipt - Uber"]) check(`negative: ${n}`, tier(n) === "negative", tier(n));
  for (const n of ["Untitled document", "Untitled presentation", "Copy of Untitled", "Document1", "New document (3)", "IMG_4021", "PXL_20261003_141522", "Scan 3 Oct 2026", "export_20261003_1432", "3f2a9c1e-7b4d-4e8a-9f1c-2d3e4f5a6b7c", "Recording 12", "2026-10-03"]) check(`bot: ${n}`, tier(n) === "bot", tier(n));
  for (const n of ["Priya", "Career fair", "Q4 budget", "Product roadmap", "Spec review", "Pitch deck", "Document review with Lena", "Hackathon project"]) check(`neutral: ${n}`, tier(n) === "neutral", tier(n));
  ```
  Then:
  - Replace the old `untitled says why` check with one that `/auto-generated/i` matches
    `doc("Untitled document").why`.
  - Keep every existing `likely` and `unlikely` check. They still hold.
  - Extend `why reads clean` to cover every name above.

- [ ] **Step 2: Run them to confirm they fail.**
  Run: `npx tsx scripts/smoke-drive-triage.ts`
  Expected: FAIL. `tier` is undefined for every name.

- [ ] **Step 3: Implement `triageName`** as tiered pattern lists in `drive-triage.ts`: one
  `[RegExp, why][]` per tier, checked in precedence order. The whys are short phrases such
  as "Named like a 1:1", "Named like a transcript", "The name looks auto-generated" and
  "Looks like a template". `triageDriveFile` returns
  `likely: tier === "strong" || tier === "weak"`.

- [ ] **Step 4: Update the two call sites** so typecheck passes. Behavior is unchanged
  until Tasks 3 and 5.
  - In `detect.ts` and `scan.ts`, `name.verdict === "no" && name.why !== "The name gives
    nothing to go on"` becomes `name.tier === "negative"`.
  - `name.verdict === "yes"` becomes `name.tier === "strong" || name.tier === "weak"`.

- [ ] **Step 5: Run the checks.**
  Run: `npx tsx scripts/smoke-drive-triage.ts && npm run typecheck`
  Expected: `smoke-drive-triage: all checks passed`, and typecheck exits 0.

- [ ] **Step 6: Commit:** `feat(cloud-notes): tiered title rules with bot-name detection`.

---

### Task 3: Content rules (`classifyNoteDoc`)

**Files:**
- Modify: `src/lib/cloud-notes/detect.ts`
- Modify: `scripts/smoke-cloud-notes-detect.ts`
- Modify (call sites only): `src/lib/cloud-notes/scan.ts`

**Interfaces:**
- Consumes: `triageName(rawName): { tier: NameTier; why: string }` (Task 2).
- Produces:
  ```ts
  export const HEAD_CHARS = 1_500;
  export const TINY_DOC_WORDS = 5;
  export type NoteVerdict = { verdict: "yes" | "no" | "ask"; reason: string; fallbackOffer: boolean };
  export function classifyNoteDoc(input: { name: string; head: string }): NoteVerdict;
  ```
- The order follows spec §3:
  1. A `negative` title → no.
  2. Fewer than `TINY_DOC_WORDS` words → no. Count `\p{L}`-word tokens, so bullets and
     whitespace count zero.
  3. Strong content → yes.
  4. A `strong` title → yes.
  5. A `bot` title → no ("The name looks auto-generated").
  6. Otherwise → ask, with `fallbackOffer = hasPersonSignal(head) || tier === "weak"`.

  Person signals are spec §5. Speaker turns: at least 3 lines, at least 2 distinct
  speakers, and at least one speaker repeats. Labels that never count as speakers:
  weekdays, months, single letters, "Q", "A", "Question", "Answer", "Note", "Step",
  "Serves", "Prep", "Cook", "Total", "Time", "Date", "Definition", "Example", "Ingredients".
  The builder extends the list against the fixture.

- [ ] **Step 1: Write the failing tests.** Update the Detection section:
  - `"named like notes, nothing in the text → maybe"` now expects `"ask"`.
  - Both `offerWithoutEngine` checks read `fallbackOffer`, with the same expected values.
  - `"action items heading"` expects `"no"` (the bot rule).
  - `"plain essay → no"` is renamed `"plain essay is never a rules yes"` and expects
    `!== "yes"`.

  Then add:
  ```ts
  const c = (name: string, head: string) => classifyNoteDoc({ name, head });
  check("FAQ is not a transcript", c("Onboarding FAQ", "Q: How do I log in?\nA: Use SSO.\nQ: Where are files?\nA: In Drive.").verdict !== "yes");
  check("Spanish meeting notes are never a rules no", c("Reunión semanal", "Asistentes: Ana, Raúl\nAna se muda a Madrid. Hablar con Raúl el lunes.").verdict !== "no");
  check("bullets and whitespace are tiny", c("Thoughts", "•\t\n•\t\n  \n").verdict === "no");
  check("a bulleted person note is not tiny", c("Dan", "• Dan from Ramp\n• hiring new grads\n• email him Friday").verdict !== "no");
  check("Untitled with attendees is kept", c("Untitled document", "Attendees: Ana, Raj\nAna wants intros").verdict === "yes");
  check("a Zoom-named transcript is kept on its title", c("GMT20261003-140000_Recording.transcript.vtt", "WEBVTT stuff here today ok").verdict === "yes");
  ```
  Probe expectations come from the spec appendix, read from the fixture by id:
  ```ts
  const byId = new Map(fx.docs.map((d) => [d.id, c(d.name, d.head)]));
  for (const id of ["probe-01", "probe-02", "probe-03", "probe-04", "probe-05", "probe-06"]) check(`${id} is no longer a rules yes`, byId.get(id)!.verdict !== "yes", byId.get(id)!.reason);
  for (const id of ["probe-09", "probe-10"]) check(`${id} is a rules yes`, byId.get(id)!.verdict === "yes");
  for (const id of ["probe-11", "probe-14"]) check(`${id} asks, offered without AI`, byId.get(id)!.verdict === "ask" && byId.get(id)!.fallbackOffer);
  for (const id of ["probe-07", "probe-08", "probe-13"]) check(`${id} asks`, byId.get(id)!.verdict === "ask");
  check("probe-12 (template) is a no", byId.get("probe-12")!.verdict === "no");
  ```
  Whole-fixture gates:
  ```ts
  const wrongYes = fx.docs.filter((d) => !d.note && byId.get(d.id)!.verdict === "yes");
  const wrongNo = fx.docs.filter((d) => d.note && byId.get(d.id)!.verdict === "no" && triageName(d.name).tier !== "bot");
  check("zero rules yes on non-notes", wrongYes.length === 0, wrongYes.map((d) => d.id).join());
  check("zero rules no on notes (bot-named excluded by rule)", wrongNo.length === 0, wrongNo.map((d) => d.id).join());
  const asks = fx.docs.filter((d) => byId.get(d.id)!.verdict === "ask");
  console.log(`  info ${asks.length}/${fx.docs.length} go to the AI; fallback right on ${asks.filter((d) => byId.get(d.id)!.fallbackOffer === d.note).length}/${asks.length}`);
  ```

- [ ] **Step 2: Run them to confirm they fail.**
  Run: `npx tsx scripts/smoke-cloud-notes-detect.ts`
  Expected: FAIL on the new checks. The `"ask"` verdict doesn't exist yet, and the probes
  still return `yes`.

- [ ] **Step 3: Implement the new `classifyNoteDoc`** as described in the Interfaces block.
  `reason` for an ask:
  - "Mentions someone you met" when the person signal fires
  - otherwise the title's `why`
  - otherwise "Nothing clear either way"

- [ ] **Step 4: Update `scan.ts` so typecheck passes.**
  - `"maybe"` becomes `"ask"`.
  - `offerWithoutEngine` becomes `fallbackOffer`.
  - The past-cap literal gains `fallbackOffer: false`.

- [ ] **Step 5: Run the checks.**
  Run: `npx tsx scripts/smoke-cloud-notes-detect.ts && npm run typecheck`
  Expected: `All cloud-notes detection checks passed`, the `info` line printed, and
  typecheck exits 0. If a whole-fixture gate fails, tune the patterns, not the labels.

- [ ] **Step 6: Commit:** `feat(cloud-notes): rules pass only unmistakable notes and ask about the rest`.

---

### Task 4: The AI question, thresholds, and `decideNoteDocs`

**Files:**
- Modify: `src/lib/decisions/catalog.ts:466-486`
- Modify: `src/lib/decisions/notes.ts`
- Create: `scripts/smoke/scripted-decider.ts`
- Modify: `scripts/smoke-cloud-notes-detect.ts` (add a "The AI question" section)
- Modify (call site only): `src/lib/cloud-notes/scan.ts`

**Interfaces:**
- Produces:
  ```ts
  // catalog.ts — same signature, new text (spec §4 draft, verbatim)
  export function notesKindQuestion(key: string): NoulQuestion;
  export const NOTES_TUNING: {
    offerAtOrAbove: 0.4; act: number | null; chunkSize: 3; concurrency: 3; budgetMs: 8_000; cacheDays: 30;
  };
  // notes.ts
  export type NoteAnswer = { probability: number | null; engine: "jev" | "llm" | "rules" };
  export async function decideNoteDocs(engines: Engines, docs: ReadonlyArray<{ name: string; head: string }>): Promise<NoteAnswer[]>;
  // scripts/smoke/scripted-decider.ts — test helper
  export function scriptedDecider(probability: (title: string) => number | null): Decider & { asked: number };
  ```
- `act` carries the catalog's comment: "DISABLED until the calibration bins show precision
  1.0 on n ≥ 20 at the threshold." `offerAtOrAbove` carries "START: leans toward offering.
  Set from the `notes` eval."
- The result cache keys on `questions` (`jev.ts:264`, `llm.ts:116`), so the new text never
  replays an old answer. No cache bump is needed.

- [ ] **Step 1: Write `scriptedDecider`.** Model it on `scripted()` in
  `scripts/smoke-chat-route.ts:22-36`. The difference: it reads each question key's doc
  title from `req.state.docs[key].title` and answers
  `{ noul: probability(title) ?? 0.02 }` through `parseAnswers`. It returns `null`
  (unanswered) when every title maps to `null`.

- [ ] **Step 2: Write the failing tests** in `smoke-cloud-notes-detect.ts`:
  ```ts
  check("the question asks about people the user has met", /people the user has met/.test(notesKindQuestion("d1").instructions));
  check("auto-extract threshold ships off", NOTES_TUNING.act === null);
  check("offer threshold leans toward offering", NOTES_TUNING.offerAtOrAbove === 0.4);
  const none = await decideNoteDocs(NO_ENGINES, [{ name: "Priya", head: "Met Priya" }]);
  check("no engines → rules, no probability", none[0].engine === "rules" && none[0].probability === null);
  const llm = scriptedDecider((t) => (t === "Priya" ? 0.9 : 0.1));
  const got = await decideNoteDocs({ jev: null, llm }, [{ name: "Priya", head: "Met Priya at Stripe" }, { name: "Lasagna", head: "Serves: 6" }]);
  check("the model's probability comes back per doc", got[0].engine === "llm" && got[0].probability === 0.9 && got[1].probability === 0.1, got);
  ```

- [ ] **Step 3: Run them to confirm they fail.**
  Run: `npx tsx scripts/smoke-cloud-notes-detect.ts`
  Expected: FAIL on the question text, `act`, and `probability`, which is undefined.

- [ ] **Step 4: Implement the catalog and `decideNoteDocs` changes.**
  - `decideNoteDocs` maps `DecidedItem` to
    `{ probability: d.engine === "rules" ? null : d.answer.probability, engine: d.engine }`.
  - In `scan.ts`, the call site becomes:
    `offer = a && a.probability !== null ? a.probability >= NOTES_TUNING.offerAtOrAbove : m.verdict.fallbackOffer`
    and `detectedBy` is `"decision"` when `a.probability !== null`.

- [ ] **Step 5: Run the checks.**
  Run: `npx tsx scripts/smoke-cloud-notes-detect.ts && npx tsx scripts/smoke-ai-operations.ts && npm run typecheck`
  Expected: all pass, and typecheck exits 0.

- [ ] **Step 6: Commit:** `feat(decisions): ask whether a doc is about people the user has met`.

---

### Task 5: The scan pass

**Files:**
- Modify: `src/lib/cloud-notes/scan.ts` (steps 3, 4 and 6 of `scanSource`, and the header comment)
- Modify: `scripts/smoke-cloud-notes-scan.ts`

**Interfaces:**
- Consumes:
  - `triageName` (Task 2)
  - `classifyNoteDoc`, `NoteVerdict` (Task 3)
  - `decideNoteDocs`, `NoteAnswer`, `NOTES_TUNING` (Task 4)
  - `canAct` from `src/lib/decisions/engine.ts`
- Produces:
  ```ts
  export const AI_OFFER_REASON = "Reads like notes about someone you met";
  export function isSureNote(k: { verdict: NoteVerdict; answer: NoteAnswer | null }, act: number | null): boolean;
  // true when k.verdict.verdict === "yes", or k.answer passes canAct(k.answer.engine, k.answer.probability, act)
  ```
- Behavior (spec §2, §4, §6):
  - Fresh docs are ordered non-`bot` first, then `bot`, each group newest first.
  - `negative` titles are skipped unread.
  - Past `MAX_READS`, only `strong` titles are kept, as
    `{ verdict: "yes", reason: name.why, fallbackOffer: false }`.
  - Asks go to `decideNoteDocs`:
    - With a probability: offered at or above `offerAtOrAbove`, with `reason:
      AI_OFFER_REASON` and `detectedBy: "decision"`.
    - Without one: offered when `fallbackOffer`, with the rules' reason and `detectedBy:
      "rules"`.
  - Auto-extract picks are the inserted rows whose candidate passes
    `isSureNote(c, NOTES_TUNING.act)`.

- [ ] **Step 1: Write the failing tests.** Import `scriptedDecider` from
  `./smoke/scripted-decider`. Allow `deps()` to take an `engines` override. Add a "The new
  rules in the pass" section after "Caps":
  - A drive with `MAX_READS` neutral docs ("Thoughts N", 6-word text) plus one
    `"Untitled document"` holding `NOTES`, listed first:
    `check("bot-named docs are read last", !pass.exported.includes("doc-bot-aaaa"))`.
  - `MAX_READS` filler docs, then `"Meeting notes – Ana"` and `"Biology notes"`:
    `check("past the cap a strong title is kept unread", rows include the strong one, status found, not exported)`
    and `check("past the cap a weak title is dropped", no row for "Biology notes")`.
  - A `"Priya"` doc with `"Met Priya at the Stripe event. She leads platform and wants intros."`
    and engines `{ jev: null, llm: scriptedDecider(() => 0.95) }`, with auto-extract on and
    not backlog:
    `check("an LLM-offered doc is found but never auto-extracted", row.status === "found" && row.detectedBy === "decision" && row.reason === AI_OFFER_REASON && r.autoExtracted === 0)`.
  - The same shape at `0.1`: `check("below the offer line nothing is filed", no row)`.
  - A `"Dan"` doc with `"Talked to Dan from Ramp about new grad roles today."` and
    `NO_ENGINES`:
    `check("with no AI a person signal is offered, by rules, not auto-extracted", row.status === "found" && row.detectedBy === "rules")`.
  - Pure checks:
    ```ts
    const ask: NoteVerdict = { verdict: "ask", reason: "x", fallbackOffer: true };
    check("a rules yes is sure", isSureNote({ verdict: { verdict: "yes", reason: "x", fallbackOffer: false }, answer: null }, null));
    check("Jev at or above act is sure", isSureNote({ verdict: ask, answer: { engine: "jev", probability: 0.95 } }, 0.9));
    check("the account model is never sure", !isSureNote({ verdict: ask, answer: { engine: "llm", probability: 0.99 } }, 0.9));
    check("Jev is not sure while act is off", !isSureNote({ verdict: ask, answer: { engine: "jev", probability: 0.99 } }, null));
    ```
  - Keep every existing check. "Untitled document" with `NOTES` is still auto-extracted,
    because its content is strong.

- [ ] **Step 2: Run them to confirm they fail.**
  Run: `npx tsx scripts/smoke-cloud-notes-scan.ts`
  Expected: FAIL on the new checks. The `isSureNote` and `AI_OFFER_REASON` exports are
  missing.

- [ ] **Step 3: Implement the pass changes** listed in the Interfaces block. Update the
  file header comment to the new definition.

- [ ] **Step 4: Run the checks.**
  Run: `npx tsx scripts/smoke-cloud-notes-scan.ts && npx tsx scripts/smoke-cloud-notes-dead-cursor.ts && npm run typecheck`
  Expected: `All cloud-notes scan checks passed`, the dead-cursor smoke passes, and
  typecheck exits 0.

- [ ] **Step 5: Commit:** `feat(cloud-notes): AI decides the asks; only sure docs auto-extract`.

---

### Task 6: "Not a note" per doc, and the accuracy query

**Files:**
- Modify: `src/components/capture/cloud-notes-picker.tsx` (`ReviewDialog`, around lines 789–875)
- Modify: `docs/RUNBOOK.md` (append a section)

**Interfaces:**
- Consumes: `dismissCloudNotes(ids: string[]): Promise<ActionResult<{ dismissed: number }>>` (`src/actions/cloud-notes.ts:311`), unchanged.

- [ ] **Step 1: Add the button to each row.** It's a small ghost "Not a note" button at the
  end of the `<label>` row.
  - Clicking calls `dismissCloudNotes([f.id])` inside the existing `startDismiss`
    transition.
  - On `ok`, it removes the id from `ticked` and calls `router.refresh()`.
  - On error, it shows `toast.error(res.error)`.
  - It calls `e.preventDefault()` so the click does not toggle the checkbox.
  - Its `aria-label` is `Not a note: ${f.name}`.
  - It's disabled while `dismissing || working`.
  - "Not notes — dismiss all" stays as it is.

- [ ] **Step 2: Append "Cloud notes: classifier accuracy" to `docs/RUNBOOK.md`.** Use one
  sentence saying a dismissed doc, or a discarded job from an extracted doc, counts as a
  likely mistake, then this query:
  ```sql
  SELECT f.detected_by,
         count(*) FILTER (WHERE f.status = 'dismissed')                          AS dismissed,
         count(*) FILTER (WHERE f.status = 'queued' AND j.status = 'discarded')  AS discarded_after_extract,
         count(*) FILTER (WHERE f.status = 'queued')                             AS extracted,
         count(*)                                                                AS total
    FROM cloud_note_files f
    LEFT JOIN capture_jobs j ON j.id = f.capture_job_id
   WHERE f.created_at > now() - interval '30 days'
   GROUP BY f.detected_by;
  ```

- [ ] **Step 3: Verify.**
  - Run: `npm run typecheck && npm run lint`. Expected: both exit 0.
  - Then look in the browser. With the dev server **stopped** (PGlite is single-writer),
    insert one `cloud_note_files` row with `status = 'found'` for `demo-user`. Start
    `orbit-web`, open `/capture` on the Drive & OneDrive tab (Cloud notes is `comingSoon`,
    so use the admin preview cookie if needed), open Review, click "Not a note", and
    confirm the row disappears.
  - If the tab can't be reached in demo mode, say so in the task report: "typechecked, not
    clicked".

- [ ] **Step 4: Commit:** `feat(cloud-notes): dismiss one doc as not a note`.

---

### Task 7: Copy, privacy and legal wording

**Files and exact strings.** The left column is old, the right is new.

| File | Old | New |
|---|---|---|
| `src/components/capture/cloud-notes-picker.tsx:270` | `"No new meeting notes"` / `` `Found ${n} new meeting ${n === 1 ? "note" : "notes"}` `` | `"No new notes about people"` / `` `Found ${n} new ${n === 1 ? "note" : "notes"} about people` `` |
| same file, `:371` | `checks new ones for meeting notes` | `checks new ones for notes about people you’ve met` |
| same file, `:442` | `Auto-extract new meeting notes` | `Auto-extract new notes about people` |
| same file, `:476` | `subtitle="Looks like meeting notes"` | `subtitle="Looks like notes about people you’ve met"` |
| same file, `:825` | `1 doc looks like meeting notes` / `` `${found.length} docs look like meeting notes` `` | `1 doc looks like notes about someone you met` / `` `${found.length} docs look like notes about people you’ve met` `` |
| `src/components/notifications/cloud-notes-watcher.tsx:72` | `looks like meeting notes` | `looks like notes about someone you met` |
| same file, `:98` | `docs look like meeting notes` | `docs look like notes about people you’ve met` |
| same file, `:109` | `Extracting ${extracted.length} meeting notes from your drive` | `Extracting ${extracted.length} notes from your drive` |
| `src/lib/notification-panel.ts:373` | `` `${found.length} meeting ${…"note" : "notes"} found in ${where}` `` | `` `${found.length} ${found.length === 1 ? "note" : "notes"} about people found in ${where}` `` |
| `src/components/settings/microsoft-account-page.tsx:339,347` | `Orbit spots meeting notes you save to OneDrive…` / `Watching OneDrive for meeting notes.` | `Orbit spots notes about people you’ve met in OneDrive and offers the people in them.` / `Watching OneDrive for notes about people.` |
| `src/components/layout/command-palette-entries.ts:107` | `"Meeting notes in your cloud files"` | `"Notes about people in your cloud files"` |
| `src/components/admin/plan-rules-panel.tsx:47` | `"Meeting notes found in Google Drive and OneDrive."` | `"Notes about people you’ve met, found in Google Drive and OneDrive."` |
| `src/lib/surfaces.ts:309` | `"Finds meeting notes in Google Drive or OneDrive, …"` | `"Finds notes about people you’ve met in Google Drive or OneDrive, …"` (rest unchanged) |
| `src/app/(site)/(docs)/privacy/page.tsx:169` | `to spot meeting notes` | `to spot notes about people you’ve met` |
| `src/lib/legal.ts:173` (`driveRead.use`) | `to spot meeting notes` | `to spot notes about people you’ve met`. Apply the same change to the Microsoft `Files.Read` entry if it says "meeting notes". |
| Comments: `google-scopes.ts:24`, `microsoft-scopes.ts:38`, `app/api/cloud-notes/run/route.ts:2`, `capture-flow.tsx:138`, `db/schema.ts:203`, `cloud-notes-watcher.tsx:24` | "meeting notes" | "notes about people you've met" |

Leave alone: the manual-picker copy (`capture-tabs.tsx:44`, `google-account-page.tsx:393`),
because those describe docs the person picks, and every Granola, meetings or folder-drop
string.

- [ ] **Step 1: Update the bell test** in `smoke-cloud-notes-scan.ts`. It becomes
  `row[0].title.startsWith(\`${foundCount} notes about people found in Google Drive\`)`.

- [ ] **Step 2: Run it to confirm it fails.**
  Run: `npx tsx scripts/smoke-cloud-notes-scan.ts`
  Expected: FAIL on "one row for every doc waiting".

- [ ] **Step 3: Apply the table.**

- [ ] **Step 4: Run the checks.**
  Run: `npx tsx scripts/smoke-cloud-notes-scan.ts && npm run typecheck && npm run lint`, then
  `grep -rn "look.* like meeting notes\|spot meeting notes" src`.
  Expected: everything passes, and the grep prints nothing.

- [ ] **Step 5: Commit:** `copy(cloud-notes): notes about people you've met, in app, privacy and legal text`.

---

### Task 8: The `notes` eval task

**Files:**
- Modify: `scripts/lib/eval-ai-tasks.ts`: add `"notes"` to `TaskName` (around line 144), `TASK_NAMES` (around line 166) and `TASKS` (around line 2313), plus a `runNotesTask` next to `runCalendarTask`
- Modify: `scripts/eval-ai.ts:318-320`: add `"ai-notes-detect-eval.json"` to the decision-model fixtures in the hash list. Do **not** add `notes` to `LLM_FREE_TASKS`.
- Modify: `scripts/eval-fixtures/ai-eval-thresholds.json`: add `"notes": { "lostNotes": { "maxRise": 0 }, "overallAccuracy": { "maxDrop": 0 } }`

**Interfaces:**
- Consumes: the fixture (Task 1), `classifyNoteDoc` (Task 3), `decideNoteDocs` and `NOTES_TUNING` (Task 4), and `openEngines(userId, { llm: true })`.
- Produces: `export async function runNotesTask(opts: RunOpts): Promise<TaskResult>`.
  - **Metrics:**
    - `overallAccuracy`: end to end over all docs. A rules yes/no is final; an ask is offered
      when the probability is at or above `offerAtOrAbove`, otherwise by `fallbackOffer`.
    - `askPrecision` and `askRecall` over the asks.
    - `wrongOffers`.
    - `lostNotes`: notes not offered, excluding bot-named docs.
    - `rulesWrongYes` (must be 0).
  - **Calibration:** `calibration: { "notes.detect": calibrationBins(bins) }` from Jev
    answers only, as `runCalendarTask` does.
  - **Logging:** one `log` line per doc, in `runCalendarTask`'s format.

- [ ] **Step 1: Implement `runNotesTask`** to the metrics above.

- [ ] **Step 2: Verify that it compiles.**
  Run: `npm run typecheck && npx tsx scripts/smoke-eval-ai-score.ts`
  Expected: both pass.

- [ ] **Step 3: Run the eval only with the person's OK, since it spends on their API keys.**
  Run: `npx tsx scripts/eval-ai.ts --keys-from C:\JASON\College\Projects\orbit\.env.local --task notes --runs 1 --out runs/notes.json`
  Expected: a report with the metrics above.
  - If `lostNotes > 0` at 0.4, lower `offerAtOrAbove` to the highest value with
    `lostNotes = 0`, and record the run in the `NOTES_TUNING` comment.
  - Without the OK, ship 0.4 and say the eval has not run.

- [ ] **Step 4: Commit:** `test(eval): notes task for the cloud-notes classifier`.

---

### Finish

- [ ] Run `npx tsx scripts/run-smoke.ts --only smoke-drive-triage smoke-cloud-notes-detect smoke-cloud-notes-scan smoke-cloud-notes-dead-cursor smoke-ai-operations` (names are space-separated),
  then `npm run typecheck` and `npm run lint`. Expected: all pass. Failures listed as
  Windows-only in the windows-smoke-testing memory are not regressions.
- [ ] Hand off with superpowers:finishing-a-development-branch.

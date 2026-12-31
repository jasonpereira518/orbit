# Voice Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Drafts that read like messages the person wrote, using up to three of their own past messages as examples, without ever learning from Orbit's own drafts or repeating what was said to someone else.

**Architecture:** When a message leaves, Orbit decides whether it was the person's own words and, if not, keeps a one-way fingerprint of it. Drafting picks examples only from messages known to be theirs, and code checks the result for copying. Both ways of drafting (on a click, and Radar's overnight batch) are first joined into one prompt builder, so there is one place to change. Everything sits behind one switch that stays off until PR 4.

**Tech Stack:** Next.js (this repo's version), React, TypeScript, Drizzle on Postgres/PGlite, zod, `tsx` smoke scripts, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-one-composer-design.md` ("The engine", "The voice line", "Privacy and terms")

**Covers:** PR 3 (Tasks 1 to 8) and PR 4 (Tasks 9 to 11). Chat (PR 5) gets its own plan.

**Branches:** PR 3 on `claude/voice-engine`, cut from `claude/composer-everywhere` ([#918](https://github.com/jasonpereira518/orbit/pull/918)). PR 4 on `claude/voice-on`, cut from PR 3.

## Global Constraints

- Node 24: `export PATH="$HOME/.nvm/versions/node/v24.19.0/bin:$PATH"`. Never symlink `node_modules`.
- Read the matching guide in `node_modules/next/dist/docs/` before writing Next.js code.
- With the switch off, every prompt is byte-identical to today's: `scripts/fixtures/draft-prompt-goldens.json` does not change in PR 3.
- A draft never costs more than two AI calls. Any retry is written without examples.
- At most 3 examples, one per person, from the last two years, at least 8 words, at most 600 characters each, never from the person being written to.
- No em dashes, en dashes, exclamation marks or flattery, enforced in code, for everyone.
- Prompts never quote an example sentence of ours. Models copy them.
- No email text is stored that isn't stored today. No new Google or Microsoft permission.
- No change to `/privacy` or `/terms` before Task 11.
- Schema: one version bump, in Task 2. `main` is at 263 and one open branch already holds 264, so scan every remote branch and take the next free number right before pushing.
- Every server action argument goes through `parseInput` with a `.strict()` schema.
- `node:crypto` must not reach the browser. Types the composer needs live in `src/lib/compose-text.ts`, never in the new server files.
- A new `scripts/smoke-*.ts` must be added to `MANIFEST` in `scripts/run-smoke.ts`, or the whole suite refuses to run. Run one with `npx tsx scripts/<name>.ts`.
- Use bare `.returning()`. A field selector does not typecheck over the two database drivers.
- Commit locally after each task, with `/verify` first when the commit has product code. End messages with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Pushing, opening a PR and merging each wait for Jason.

## Review Focus

1. **A draft copied by selecting it and pressing ⌘C, not with the button.** Expect the same fingerprint, so it is recognised when LinkedIn is imported later. (Task 3)
2. **Text that Orbit put in the window and the person sent as it was:** Edit on a pending send, a meeting recap, Cosmo, or an unsent draft kept by an older version. The composer records "Orbit drafted nothing" for all four today. Expect none of them to count as own words. (Task 3)
3. **An imported message whose date can't be read.** The importer stores today's date, which looks like "after recording began". Expect it never to be an example. (Task 4)
4. **The first draft copied and the second attempt failed.** Expect the "couldn't draft" message with the text on screen unchanged, never the copied draft. (Tasks 5 and 7)
5. **The person edits their description while the 60-day rebuild is running.** Expect their edit to win. (Task 9)

## Decided while planning

The spec left these open. Jason can overrule any of them while reading.

- **One switch, per person.** A new feature row, "Writing examples", starts as coming soon and can be hidden again from `/admin/product`. Recording starts for each person the first time they draft or send after release, and that moment is stored. It keeps recording if the switch is later turned off, or the gap would be unsafe forever.
- **Fingerprints** are hashes of every four words in a row, mixed with the person's id. A message matches when a quarter of its runs are known. Too eager a match only loses an example. Too shy a match teaches Orbit its own voice.
- **Orbit-sent email counts only when the composer says who wrote it.** Mail from chat, MCP and recruiter tools is never an example. Chat joins with PR 5, when it sends through the composer.
- **Fingerprints last 760 days,** a month longer than a message can be used as an example.
- **The fingerprint check happens when examples are picked,** not at import, so the importer doesn't change.
- **Copying is judged against what the draft was allowed to use.** Six words in a row that are also in this person's context, or in the text being revised, are not copying. Neither is a name that appears there.
- **Overnight drafts can't be retried,** because their results arrive hours later. One that copied is dropped, and its card offers "Draft it" as cards without a draft do today.
- **Length:** the range is a quarter either side of the middle example, to the nearest 5 words. LinkedIn messages follow it too, within 8 to 100 words and today's 600 characters.
- **Turning the style off** keeps the fingerprints, because they stop Orbit's drafts from being mistaken for the person's writing if they turn it on again. Deleting preferences deletes them.
- **"See it" and "See them" open inside the composer,** under the line. A second dialog would fight it for focus, as the related people sheet did.
- **One small gap:** an email Orbit sent before recording began, more than 90 days ago, to someone who isn't a contact can still be among the twenty samples. Orbit no longer has its text to compare.
- **A small fix on the way:** Radar's batch drafts skip the dash and exclamation mark cleanup every other draft gets. Task 1 gives it to them.

**What it costs:** up to 1,800 more characters in each draft's prompt, and one extra AI call when a draft copied.

## File map

| File | Job |
|---|---|
| `src/lib/own-words.ts` (new, pure) | Is this text theirs, and its fingerprint |
| `src/lib/own-words-store.ts` (new) | The switch, when recording began, keeping and matching fingerprints |
| `src/lib/draft-examples.ts` (new, pure) | Cleaning examples, habits, the copying check, the prompt block |
| `src/lib/draft-examples-store.ts` (new) | Picking examples, and loading them for "See them" |
| `src/lib/follow-up-drafts.ts` | One prompt builder, examples in, copying out |
| `src/lib/message-format.ts` | Habits in the format rules, and a retry that can refuse the first draft |
| `src/lib/compose-text.ts` | `Written`, `VoiceUsed`, and the voice line's words |
| `src/components/email/compose-voice.tsx` (new) | The voice line and what opens under it |
| `scripts/eval-draft-voice.ts` (new) | The test that decides whether this ships |

---

## PR 3: built, tested, switched off

### Task 1: One prompt for both drafting paths

**Files:**
- Modify: `src/lib/follow-up-drafts.ts` (`draftFromContext`, `buildContactFollowUpDraftPrompt`, `finalizeFollowUpDraft`), `src/lib/radar/analyst.ts:63-72` and `submitRadarDraftBatch`
- Test: `scripts/smoke-radar-analyst-batch.ts`

**Interfaces:**
- Produces: `prepareDraft(input): Promise<PreparedDraft>`, module-private, where `PreparedDraft = { kind: MessageKind; email: boolean; channel: "email" | "linkedin" | "sms" | null; contactName: string; senderFullName: string | null; system: string; user: string }`. Both exported entry points keep their names. `finalizeFollowUpDraft`'s `meta` gains `senderFullName?: string | null`, and so does `RadarDraftBatchItem`.

- [ ] **Step 1: Write the failing tests**

```ts
// The stubbed wire records what a click sends for the same person, tab and intent.
check("batch and click send the same prompt", built.system === clicked.system && built.user === clicked.user);
const done = await finalizeFollowUpDraft(USER, contactId, JSON.stringify({ purpose: "p", subject: "Lunch", body: "Hi Sam,\n\nGreat news — see you soon!\n\nBest,\nJason" }), { ...meta, email: true, senderFullName: "Jason Pereira" });
check("a batch draft gets the house cleanup", !/[—–!]/.test(done.body) && done.body.endsWith("Jason Pereira"));
```

- [ ] **Step 2: Run it.** `npx tsx scripts/smoke-radar-analyst-batch.ts`. Expected: the second check FAILS.
- [ ] **Step 3: Implement.** Move everything in `draftFromContext` between the rate limit and `draftWithFormat` into `prepareDraft`, and have `buildContactFollowUpDraftPrompt` call it. In `finalizeFollowUpDraft`, run `scrubDraft` and `fullNameSignOff` before `guardModelOutput`. The batch path still takes no `purpose` and no `revise`.
- [ ] **Step 4: Run it again,** then `npx tsx scripts/smoke-draft-prompts.ts` and `npx tsx scripts/smoke-compose-revise.ts`. Expected: PASS, goldens untouched.
- [ ] **Step 5: Commit.** `refactor: one prompt builder for clicked and overnight drafts`

### Task 2: Telling your words from Orbit's

**Files:**
- Create: `src/lib/own-words.ts`, `src/lib/own-words-store.ts`, `scripts/smoke-own-words.ts`
- Modify: `src/db/schema.ts`, `src/db/index.ts`, `scripts/setup-db.ts`, `src/lib/surfaces.ts`, `src/lib/user-data.ts:791,929`, `src/lib/writing-style-profile.ts`, `src/lib/compose-text.ts`, `src/lib/retention.ts`, `scripts/smoke-purge.ts`, `scripts/smoke-surface-visibility.ts`, `scripts/smoke-housekeeping-sweeps.ts`, `scripts/run-smoke.ts`

**Interfaces:**
- Produces, schema: table `draft_fingerprints` (`id uuid` primary key, `user_id text`, `text_hash text`, `runs text[]`, `created_at timestamptz`, unique on `user_id, text_hash`); `interactions.own_words boolean`; `email_sends.own_words boolean`; `user_settings.own_words_since timestamptz`; `user_settings.writing_style_profile_auto boolean not null default false`. `own_words` is `true` or NULL. NULL means "not known to be theirs" and is never used as an example.
- Produces, `src/lib/compose-text.ts`: `type Written = { aiBody: string | null; handed?: boolean }`. `aiBody: null` means Orbit drafted nothing. `handed` means the text came from somewhere else, so nobody can say.
- Produces, `own-words.ts`: `ownText(body: string): string` (the cutting and blanking half of `cleanSentBody`, which now calls it), `isOwnWords(finalText: string, draft: string | null): boolean`, `textRuns(text: string, size: number): string[]`, `hashRun(userId: string, run: string): string`, `fingerprint(userId: string, text: string): string[]`, `matchesRuns(runs: string[], known: ReadonlySet<string>): boolean`.
- Produces, `own-words-store.ts`: `voiceOn(userId): Promise<boolean>`, `ownWordsSince(userId): Promise<Date | null>`, `wroteThis(userId, text: string, written?: Written): Promise<boolean>`, `keepFingerprint(userId, text: string): Promise<void>`, `noteMessageLeft(userId, text: string, written?: Written): Promise<boolean>`, `knownRuns(userId, runs: string[]): Promise<Set<string>>`.
- Produces, `surfaces.ts`: `VOICE_EXAMPLES_SURFACE_KEY = "feature.voice-examples"`, label "Writing examples", `comingSoon: true`.

- [ ] **Step 1: Write the failing smoke** (`"smoke-own-words": "pglite"` in `MANIFEST`)

```ts
const DRAFT = "Hi Priya,\n\nIt was good to catch up last week. How is the new role going so far, and is there anything I can help with this month?\n\nBest,\nJason Pereira";
const MINE = "hey, saw your talk got picked for the spring event. nice one. want to grab a coffee after and tell me how you pitched it";
check("nothing drafted: theirs", isOwnWords(MINE, null));
check("sent as drafted: not theirs", !isOwnWords(DRAFT, DRAFT));
check("a word or two changed: not theirs", !isOwnWords(DRAFT.replace("last week", "on Friday"), DRAFT));
check("rewritten: theirs", isOwnWords(MINE, DRAFT));
check("exactly half new counts", isOwnWords("one two three four", "one two") && !isOwnWords("one two three", "one two"));

const known = new Set(fingerprint(USER, DRAFT));
check("same text matches", matchesRuns(fingerprint(USER, DRAFT), known));
check("three words changed after pasting still matches", matchesRuns(fingerprint(USER, DRAFT.replace("Hi Priya", "hey").replace("so far", "").replace("this month", "soon")), known));
check("different text doesn't", !matchesRuns(fingerprint(USER, MINE), known));
check("another person's fingerprint never matches", !matchesRuns(fingerprint("someone-else", DRAFT), known));
check("no words are kept", !JSON.stringify([...known]).toLowerCase().includes("priya"));

// Switch off: nothing is recorded.
check("off: not theirs, nothing stored", !(await noteMessageLeft(USER, MINE, { aiBody: null })) && (await rows()) === 0 && (await ownWordsSince(USER)) === null);
await release(); // inserts `live:feature.voice-examples` into app_surface_flags
check("on: theirs, nothing stored, start stamped", (await noteMessageLeft(USER, MINE, { aiBody: null })) && (await rows()) === 0 && (await ownWordsSince(USER)) !== null);
check("handed text is not theirs", !(await noteMessageLeft(USER, MINE + " again", { aiBody: null, handed: true })));
check("no word from the caller: not theirs", !(await noteMessageLeft(USER, MINE + " and again")));
await noteMessageLeft(USER, DRAFT, { aiBody: DRAFT });
await noteMessageLeft(USER, DRAFT, { aiBody: DRAFT });
check("the same draft is kept once", (await rowsFor(DRAFT)) === 1);
check("Orbit's draft pasted in as your own is still caught", !(await wroteThis(USER, DRAFT, { aiBody: null })));
const since = await ownWordsSince(USER);
await hide(); // the emergency off switch
await noteMessageLeft(USER, DRAFT + " One more line to make it new here.", { aiBody: DRAFT });
check("switched off later: still recording, same start", (await rows()) === 4 && +(await ownWordsSince(USER))! === +since!);
```

- [ ] **Step 2: Run it.** Expected: FAIL, the modules don't exist.
- [ ] **Step 3: Implement.**
  - `isOwnWords` counts words, repeats included, lowercased and without punctuation. It is true when at least half of the final text's words are not in the draft.
  - `fingerprint` is `hashRun` over `textRuns(ownText(text), 4)`, without repeats. `hashRun` is `sha256Hex(userId + "\0" + run)`, first 16 characters. `matchesRuns` is true at 25% or more, and false for no runs.
  - `voiceOn` is `isSurfaceReleased` with the new key, false on error.
  - `ownWordsSince` returns the stored date, else stamps `now()` (keeping an earlier one with `COALESCE`) when `voiceOn`, else null. Null means don't record.
  - `wroteThis` is true only when recording is on, `written` was given and not `handed`, `isOwnWords` says so, and the text matches no fingerprint.
  - `noteMessageLeft` is `wroteThis`, then `keepFingerprint` when that is false. It never throws. `keepFingerprint` does nothing while recording is off, or for text too short to have a run.
  - `RETENTION` gains `draftFingerprintsDays: 760`, swept hourly like the rest. That is a month longer than examples can be old, so no message outlives its fingerprint.
  - `knownRuns` returns only stored rows that overlap the runs asked about (`runs && …`), never the whole history.
  - `buildStyleProfile` sets `writing_style_profile_auto` true when it stores a description. `saveStyleProfile` sets it false.
  - Purge and export `draft_fingerprints` next to `draftEdits`. Don't add the new settings columns to `PRESERVED_SETTINGS_COLUMNS`: recording must restart once the fingerprints are gone.
- [ ] **Step 4: Update the locks.** `npx tsx scripts/smoke-schema-ddl.ts --update`, and add the table to `EXPECTED_TABLES`.
- [ ] **Step 5: Pin the limit** in `smoke-housekeeping-sweeps`: a fingerprint 761 days old goes, one 759 days old stays. Run it with the new smoke, `smoke-schema-ddl`, `smoke-purge`, `smoke-surface-visibility` and `smoke-writing-style-profile`. Expected: PASS.
- [ ] **Step 6: Commit.** `feat: tell the person's own words from Orbit's drafts, switched off`

### Task 3: Recording every way a message leaves

**Files:**
- Modify: `src/lib/draft-edits.ts`, `src/actions/settings.ts` (`recordDraftOutcome`), `src/lib/email/compose.ts`, `src/lib/email/outbox.ts`, `src/lib/email/action-input.ts`, `src/actions/email-compose.ts`, `src/lib/follow-up-touch.ts`, `src/lib/reminder-input.ts`, `src/actions/reminders.ts`, `src/lib/contact-writes.ts` (`LogInteractionInput`), `src/lib/compose-text.ts`, `src/lib/compose-draft.ts`, `src/components/email/compose-dialog.tsx`, `src/components/chat/draft-editor.tsx`, `src/components/chat/draft-block.tsx`
- Test: `scripts/smoke-own-words.ts`, `scripts/smoke-composer-rules.ts`, `scripts/smoke-email-compose.ts`, `scripts/smoke-draft-edits.ts`, `e2e/12-composer.spec.ts`

**Interfaces:**
- Consumes: Task 2.
- Produces: `ComposeText.handed?: boolean`, always written as true or false when text is put away on the device; `writtenOf(text: ComposeText): Written` in `compose-text.ts`; `written?: Written` on `ComposeInput`, `composeSendInputSchema`, `followUpTouchOptionsSchema` and `completeTouchForUser`; `ownWords?: boolean` on `EnqueueInput` and `LogInteractionInput`; `recordDraftEdit` and `recordDraftOutcome` take `aiText: string | null`, where null means "handed".

- [ ] **Step 1: Write the failing tests**

```ts
// smoke-composer-rules
const opened = openTabs({ channel: "email", unsent: null, own: { subject: "Recap", body: "From our call" }, draft: false });
check("text an opener brings is marked as handed in", opened.tabs.email.now.handed === true);
check("typing on it keeps the mark", typeText(opened.tabs, "email", { body: "From our call today" }).email.now.handed === true);
check("a new draft clears it", !replaceText(opened.tabs, "email", { body: "New" }).email.now.handed);
check("the mark survives closing", roundTrip(opened.tabs).email.now.handed === true);
// Both older ways of keeping unsent text: v1, and v2 written before this change.
check("unsent text kept without a mark is handed in", [readV1("Hello there"), readV2("Hello there")].every((d) => d.tabs.email!.handed === true));
check("unless Orbit drafted it, which it still says", !readV2("Hello there", { aiBody: "Hi there" }).tabs.email!.handed);

// smoke-own-words, recording on
check("unedited draft: fingerprint kept even with edit learning off", /* writing_edit_lessons = "" */ (await outcome({ aiText: DRAFT, finalText: DRAFT })) && (await rowsFor(DRAFT)) === 1);
check("a sent email in their words is marked on the message", (await sendAndSettle({ body: MINE, written: { aiBody: null } })).ownWords === true);
check("a sent draft is not, and is fingerprinted once it goes out", (await sendAndSettle({ body: DRAFT, written: { aiBody: DRAFT } })).ownWords === null && (await rowsFor(DRAFT)) === 1);
check("a caller that says nothing (chat, MCP, recruiter) never counts", (await sendAndSettle({ body: MINE })).ownWords === null);
check("sending a failed email again keeps its mark", (await failThenRetry({ body: MINE, written: { aiBody: null } })).ownWords === true);
check("an undone send is never logged or marked", (await sendAndUndo({ body: MINE, written: { aiBody: null } })) === null);
check("marked as sent, their words", (await markSent({ notes: MINE, written: { aiBody: null } })).ownWords === true);
check("marked as sent, Orbit's draft", (await markSent({ notes: DRAFT, written: { aiBody: DRAFT } })).ownWords === null);
```

Browser test: draft on LinkedIn, select the text, press ⌘C, and expect one `recordDraftOutcome` call holding the selected text. The existing copy button test still makes one call, not two.

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `recordDraftEdit` calls `noteMessageLeft` first, before the "did they differ" and "is learning on" returns. A null `aiText` ends there: nothing to learn from.
  - `sendComposed` stores `wroteThis(userId, body, input.written)` as `email_sends.own_words` (`true` or NULL). `retryFailedSend` carries it over. `settleSent` passes it to the logged message, and calls `keepFingerprint` when it isn't true.
  - `completeTouchForUser` calls `noteMessageLeft` with the notes and marks the logged message.
  - The composer sends `writtenOf(text)` with a send and with "Mark as sent". `recordUse` also reports handed text, with `aiText: null`. It stays silent only for text Orbit never touched.
  - `onCopy` on the composer's message box and on chat's draft editor reports the selected text through the same path when it holds 8 words or more. The "once per text" guard in `recordUse` covers both.
- [ ] **Step 4: Run them,** plus `smoke-email-sends`, `smoke-compose-draft` and the composer browser tests (`E2E_PORT=3011 E2E_AI_STUB_PORT=4011`, clear `.next/dev` first). Expected: PASS.
- [ ] **Step 5: Commit.** `feat: record whether each message that leaves was the person's own words`

### Task 4: Picking the examples

**Files:**
- Create: `src/lib/draft-examples.ts`, `src/lib/draft-examples-store.ts`, `scripts/smoke-draft-examples.ts`
- Modify: `scripts/run-smoke.ts`

**Interfaces:**
- Consumes: `ownText`, `fingerprint`, `matchesRuns`, `voiceOn`, `ownWordsSince`, `knownRuns`.
- Produces, `draft-examples.ts`: `type VoiceExample = { id: string; contactId: string; channel: ComposeChannel | null; close: boolean; text: string; words: number; signOff: string | null }`; `cleanExample(raw: string, person: { fullName: string; preferredName: string | null }): Pick<VoiceExample, "text" | "words" | "signOff"> | null`.
- Produces, `draft-examples-store.ts`: `pickExamples(userId: string, to: { contactId?: string; channel?: ComposeChannel | null; tier?: ClosenessTier | null }): Promise<VoiceExample[]>`.

- [ ] **Step 1: Write the failing smoke.** Seed the account as created on Jan 1, 2026, recording since Dec 1, 2026, and "today" as Dec 24, 2026.

```ts
check("switch off: none", (await pick()).length === 0);
await release();
// Who counts
check("LinkedIn message from before the account: used", has("before-joining"));
check("between joining and recording: never", !has("june-2026"));
check("after recording, no fingerprint: used", has("dec-10-own"));
check("after recording, Orbit's draft pasted with a small edit: never", !has("dec-12-pasted-draft"));
check("a date that couldn't be read: never", !has("undated")); // interaction_date is the import time
check("received messages: never", !has("incoming"));
check("Orbit-sent with own_words: used; without: never", has("email-own") && !has("email-unmarked"));
check("older than two years: never", !has("nov-2024"));
check("under 8 words: never", !has("ok-thanks"));
check("the person being written to: never", (await pick({ contactId: priya })).every((e) => e.contactId !== priya));
check("writing style turned off: none", (await withProfile("", pick)).length === 0);
check("preferences deleted, so fingerprints are gone: only messages from before joining", await afterPurge(() => has("before-joining") && !has("dec-10-own") && !has("dec-12-pasted-draft")));
// Which three
check("same channel, then same ring, then newest", ids(await pick({ channel: "email", tier: "inner" })).join() === "email-inner-old,email-outer-new,linkedin-inner-new");
check("one per person, three at most", new Set(all.map((e) => e.contactId)).size === all.length && all.length === 3);
// Cleaning
const c = cleanExample("Hey Priya, great seeing you. Call me on +1 919 555 0100 or a@b.co, notes at https://x.co\n\nThanks,\nJay\n\nOn Tue, Nov 11, 2026 at 3:02 PM Sam <s@x.co> wrote:\n> Priya said hi", { fullName: "Priya Raman", preferredName: null })!;
check("name, contact details and the quoted reply are gone", c.text.startsWith("Hey {name},") && !/priya|919|@|https/i.test(c.text));
check("a sign-off is read before the cut", cleanExample("word ".repeat(200) + "\n\nThanks,\nJay", SAM)!.signOff === "Thanks,\nJay");
check("words are counted before the cut", cleanExample("word ".repeat(200), SAM)!.words === 200 && cleanExample("word ".repeat(200), SAM)!.text.length <= 600);
```

- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - One query for candidates: at most 3 per person and 30 in all, ordered as the test says, joined to `contacts` for the name and ring. Then clean, drop anything fingerprinted, and keep the first per person.
  - A LinkedIn row (`source = 'linkedin_messages'`, `direction = 'out'`) qualifies when it is older than `user_settings.created_at` (which survives deleting preferences), or at or after the recording start **and** more than an hour older than its own `created_at`. That second part is what drops unreadable dates.
  - Any other row qualifies only with `own_words = true` and `direction = 'out'`.
  - Channel: `email` → email, `linkedin_message` → linkedin, anything else → null, which never counts as "same channel".
  - `signOff` is the last one to three lines when each is at most 4 words, made only of letters, spaces and `, . ' ’ & -`, and at least one is a closing word or a name-like line. Otherwise null.
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: pick past messages to draft from`

### Task 5: The copying check

**Files:**
- Modify: `src/lib/draft-examples.ts`, `src/lib/message-format.ts` (`draftWithFormat`)
- Test: `scripts/smoke-draft-examples.ts`, `scripts/smoke-message-format.ts`

**Interfaces:**
- Produces: `type Avoid = { runs: string[]; names: string[] }`; `avoidFrom(userId: string, examples: VoiceExample[], context: string): Avoid`; `copies(userId: string, draft: string, avoid: Avoid): "words" | "name" | null`; `draftWithFormat` option `reject?: (draft: T) => string | null`, returning the note for the second attempt.

- [ ] **Step 1: Write the failing tests**

```ts
const EX = [example("Hey {name}, the demo at Lark went better than I hoped. Marcus wants to run it again in Boston. Thanks for pushing me on it.")];
const avoid = avoidFrom(USER, EX, "Name: Sam Lee\nCompany: Finch");
check("six words in a row", copies(USER, "Hi Sam, the demo at Lark went better today.", avoid) === "words");
check("five is fine", copies(USER, "Hi Sam, that call went better than I hoped it would.", avoid) === null);
check("a name from someone else's message", copies(USER, "Hi Sam, has Marcus been in touch?", avoid) === "name");
check("a company from someone else's message", copies(USER, "Hi Sam, are you still close with Lark?", avoid) === "name");
check("a name this person's context has is fine", copies(USER, "Hi Sam, has Marcus been in touch?", avoidFrom(USER, EX, "Notes: met through Marcus")) === null);
check("words the person typed are fine", copies(USER, "the demo at Lark went better than I hoped", avoidFrom(USER, EX, "Change to make: say the demo at Lark went better than I hoped")) === null);
check("a shared greeting and sign-off are fine", copies(USER, "Hey Sam,\n\nHow is Finch?\n\nThanks so much for all your help,\nJay", avoidFrom(USER, [example("Hey {name},\n\nLunch soon?\n\nThanks so much for all your help,\nJay")], "Sam Lee, Finch")) === null);
check("an ordinary capitalised word is not a name", copies(USER, "Will you be around? Thanks for this.", avoidFrom(USER, [example("Will you make it on Thursday? Thanks again, it means a lot.")], "")) === null);

// draftWithFormat: `calls` counts runs, `retry` is what each one was given
check("a refused draft is written once more", (await run({ reject: once })).calls === 2);
check("a refused draft is never shown when the retry fails", await throws(run({ reject: always, failSecond: true })));
check("a failed retry for format alone keeps the first draft", (await run({ hype: true, failSecond: true })).body === cleanedFirst);
check("both problems still make two calls", (await run({ reject: once, hype: true })).calls === 2);
check("nothing readable is kept", !/marcus|lark|boston|demo/i.test(JSON.stringify(avoid)));
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `Avoid` holds only hashes (`hashRun`), of six-word runs and of names, because an overnight batch stores it and no message text may be stored with it. A greeting line and the sign-off are left out on both sides. A name is a capitalised word in the middle of a sentence, or one at the start that `isCommonGivenName` knows. Leave out days, months, `I`, the placeholder, and given names that are also everyday words (Will, May, Mark, Grace, Hope, Bill, Frank, Rich, Chase, Drew). In `draftWithFormat`, a refused first draft rethrows when the second attempt fails. The second draft is not checked for copying, because it never saw the examples.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: catch a draft that repeats a past message`

### Task 6: Habits

**Files:**
- Modify: `src/lib/draft-examples.ts`, `src/lib/message-format.ts` (`FormatOptions`, `formatRules`)
- Test: `scripts/smoke-draft-examples.ts`, `scripts/smoke-message-format.ts`

**Interfaces:**
- Produces: `type Habits = { words: [number, number] | null; signOff: string | null }`, exported from `message-format.ts`; `habitsOf(examples: VoiceExample[], to: { channel: ComposeChannel | null; tier: ClosenessTier | null }): Habits | null`; `FormatOptions.habits?: Habits | null`.

- [ ] **Step 1: Write the failing tests**

```ts
check("two emails of 30 and 40 words", eq(habitsOf([email(30), email(40)], INNER)!.words, [25, 45]));
check("never under 15 or over 150", eq(habitsOf([email(9), email(10)], INNER)!.words, [15, 15]) && habitsOf([email(300), email(320)], INNER)!.words![1] === 150);
check("one email isn't a habit", habitsOf([email(30), linkedin(12)], INNER)?.words == null);
check("LinkedIn never sets an email's length", habitsOf([linkedin(12), linkedin(14)], INNER)?.words == null);
check("outer ring, or no ring: today's format", habitsOf([email(30), email(40)], OUTER) === null && habitsOf([email(30), email(40)], NO_RING) === null);
check("two emails signed the same way", habitsOf([email(30, "Cheers,\nJay"), email(40, "cheers\nJay")], INNER)!.signOff === "Cheers,\nJay");
check("signed differently: the full name stays", habitsOf([email(30, "Cheers,\nJay"), email(40, "Best,\nJay")], INNER)!.signOff === null);
const rules = formatRules("email_warm", { senderFullName: "Jason Pereira", habits: { words: [25, 45], signOff: "Cheers,\nJay" } });
check("the rules say so", rules.includes("25 to 45 words") && !rules.includes("40 to 90 words") && rules.includes("Cheers,\nJay") && !rules.includes("Jason Pereira"));
check("no habits: byte-identical", formatRules("email_warm", { senderFullName: "Jason Pereira", habits: null }) === formatRules("email_warm", { senderFullName: "Jason Pereira" }));
check("a LinkedIn message still stops at 600", formatRules("linkedin_dm", { habits: { words: [10, 20], signOff: null } }).includes("600"));
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The middle is the median. Round to the nearest 5 after taking 75% and 125%, then clamp. `signOff` is the newest example's version, and applies to email only.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: follow the person's own length and sign-off with people they know`

### Task 7: Into the engine

**Files:**
- Modify: `src/lib/follow-up-drafts.ts`, `src/lib/draft-examples.ts`, `src/lib/compose-text.ts`, `src/lib/radar/types.ts:308`, `src/lib/radar/drafts.ts`, `src/lib/radar/analyst.ts`, `src/actions/email-compose.ts`
- Test: `scripts/smoke-draft-examples.ts`, `scripts/smoke-draft-prompts.ts`, `scripts/smoke-radar-analyst-batch.ts`

**Interfaces:**
- Consumes: Tasks 1, 4, 5 and 6.
- Produces, `compose-text.ts`: `type VoiceUsed = { kind: "examples"; ids: string[]; close: boolean } | { kind: "style" } | null`.
- Produces: `examplesBlock(examples: VoiceExample[]): string` and `EXAMPLES_RULE: string` in `draft-examples.ts`; `voice: VoiceUsed` on `FollowUpDraft` and on `draftComposeWithAi`'s result; `voice?: VoiceUsed` on `RadarDraft`; `avoid?: Avoid` and `voice?: VoiceUsed` on `RadarDraftBatchItem` (payload `version` stays 1, so jobs already queued still apply).

- [ ] **Step 1: Write the failing tests,** with the AI stub returning a set reply for each call

```ts
check("switch off: the goldens hold, voice is null", off.prompt === golden && off.voice === null);
check("on: three fenced examples and the rule", (on.prompt.match(/EXAMPLE\d/g) ?? []).length >= 3 && on.prompt.includes(EXAMPLES_RULE));
check("says what was used", eq(on.voice, { kind: "examples", ids: pickedIds, close: true }));
check("one outer example: not 'people you know well'", (await draft({ oneOuter: true })).voice.close === false);
// Done when: a draft made to repeat an example is caught and rewritten without examples.
const caught = await draft({ replies: [copiedReply, cleanReply] });
check("caught, rewritten without examples", caught.calls === 2 && !caught.prompts[1].includes("EXAMPLE") && caught.body === clean);
check("and says so", caught.voice?.kind !== "examples");
check("copied, then the retry fails: no draft", await throws(draft({ replies: [copiedReply, FAIL] })));
check("format trouble, then the retry fails: the first draft, with its examples", (await draft({ replies: [hypeReply, FAIL] })).voice?.kind === "examples");
check("no examples but a description: style", (await draft({ examples: 0, profile: "- Short" })).voice?.kind === "style");
check("picking fails: a normal draft", (await draft({ pickThrows: true })).voice === null);
check("a revision that copies and can't be redone changes nothing", (await message(draft({ revise: warmer, replies: [copiedReply, FAIL] }))) === REVISE_FAILED);
// Overnight
check("a copied overnight draft is dropped", (await applyBatch(copiedReply)) === 0 && (await cardDraft()) === null);
check("a clean one keeps its voice", (await applyBatch(cleanReply)) === 1 && (await cardDraft())!.voice?.kind === "examples");
check("a job queued before this still applies", (await applyBatch(cleanReply, { oldPayload: true })) === 1);
// Done when: an unedited draft never comes back as an example. Drafted, copied, never marked as sent, then imported from LinkedIn.
check("Orbit's own draft never comes back", !(await examplesAfterImporting(copiedDraft)).some((e) => sameWords(e.text, copiedDraft)));
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `prepareDraft` picks examples alongside its other reads, and treats a failure as none. It returns the prompt twice: with examples, and `plain` without them. Habits are in both.
  - The examples go last in the user message, before the text being revised, each through `fenceUntrusted("EXAMPLE1", …)`.
  - `EXAMPLES_RULE` says, in our own words: these are messages this person wrote to other people; match how they greet, how long their sentences are, how direct they are and which words they reach for; never reuse a sentence, fact or name from them; `{name}` stands for whoever they wrote to.
  - The `run` given to `draftWithFormat` uses `plain` whenever `retry` is set. `reject` is `copies` against `avoidFrom(userId, examples, plain.system + plain.user)`.
  - With a sign-off habit, pass `senderFullName: null` to `draftWithFormat`, so code doesn't put the full name back.
  - `voice` comes from the draft that was returned, not from what was picked.
- [ ] **Step 4: Run them,** plus `smoke-compose-revise`, `smoke-draft-follow-up-result` and `smoke-radar-follow-up`. Expected: PASS, goldens untouched.
- [ ] **Step 5: Commit.** `feat: draft from the person's own messages, switched off`

### Task 8: The test that decides

**Files:**
- Create: `scripts/eval-draft-voice.ts`, `scripts/lib/draft-format-checks.ts` (the hard checks, moved out of `eval-draft-format.ts`), `scripts/lib/eval-draft-voice-cases.ts`
- Modify: `scripts/eval-draft-format.ts`, `src/lib/ai-operations.ts` (`"draft.eval": { label: "Draft voice test (eval only)", tier: "user" }`)
- Test: `scripts/smoke-draft-examples.ts` (the scoring functions only)

**Interfaces:**
- Produces: `scoreVoice(results): { judge: number; copied: number; formatFailures: number; pass: boolean }` and `scorePicks(picks: string, key: ("A" | "B")[]): { withExamples: number; pass: boolean }`, both in `scripts/lib/eval-draft-voice-cases.ts`.

- [ ] **Step 1: Write the failing checks**

```ts
check("60% passes, 59% doesn't", scoreVoice(judged(60)).pass && !scoreVoice(judged(59)).pass);
check("one copied draft fails it", !scoreVoice({ ...judged(90), copied: 1 }).pass);
check("one format failure fails it", !scoreVoice({ ...judged(90), formatFailures: 1 }).pass);
check("7 of 10 passes, 6 doesn't", scorePicks("AAAAAAABBB", KEY_A).pass && !scorePicks("AAAAAABBBB", KEY_A).pass);
```

- [ ] **Step 2: Implement the scoring.** Run the smoke. Expected: PASS.
- [ ] **Step 3: Write the invented sender.** Twelve messages to twelve people, eight as examples and four held back. The style is strong and nothing like the house format: "yo {name}" greetings, one or two short lowercase sentences, always one question, emails signed "later,\nJ". Eight drafting cases: four emails and four LinkedIn messages, to inner and middle ring people.
- [ ] **Step 4: Write the script.** Same user, same cases, both arms on the real engine in a disposable PGlite, with keys from `--keys-from` as in `eval-draft-format.ts`. The no-examples arm hides the switch. **Both arms get the same description,** distilled from the same messages, because "today" already has one.
  - For each arm, report how far the length is from the held-back messages, and how often the greeting and sign-off match.
  - The judge sees one held-back message and two drafts in shuffled order, and picks the closer one. Three rounds per case.
  - `--messages <messages.csv>` reads a LinkedIn export with `parseLinkedInMessagesCsv` in place of the invented sender. It takes ten conversations, puts those people in the middle ring so habits apply, holds back the last message the person sent in each, and drafts both ways. It writes `pairs.md` (unlabelled) and `key.json` to `.superpowers/voice-test/`, which git ignores. It prints no message text.
  - `--score AABBA…` reads `key.json` and prints the result.
- [ ] **Step 5: Run it on the invented sender,** `--runs 2`. Expected: judge at 60% or more, nothing copied, no format failure. If it fails, change `EXAMPLES_RULE` or the habits and run it again. After three failed attempts, stop and tell Jason: the spec allows shipping without examples.
- [ ] **Step 6: Run `eval-draft-format.ts --runs 2` and again with `--mirror`.** Expected: every hard check passes.
- [ ] **Step 7: Commit.** `test: a voice test for drafts written from past messages`
- [ ] **Step 8: Stop and ask Jason.** This one needs his LinkedIn `messages.csv`, and it sends some of those messages to the AI provider behind the key. Ask before running it, then give him the ten pairs. PR 4 starts only if he picks the version with examples at least 7 times.

---

## PR 4: switched on

### Task 9: Keeping the description fresh, and turning it off

**Files:**
- Modify: `src/lib/writing-style-profile.ts`, `src/lib/own-words-store.ts`, `src/actions/settings.ts`, `src/components/chat/writing-instructions-field.tsx`
- Test: `scripts/smoke-writing-style-profile.ts`

**Interfaces:**
- Produces: `orbitSentRuns(userId): Promise<Set<string>>` (fingerprints of the last year's outgoing emails in `interactions`, plus `email_sends` text not yet cleared, leaving out any marked as own words); `keepOwnSamples(userId, bodies: string[]): Promise<string[]>`; `buildStyleProfile(userId, opts?: { ifUnchangedSince?: Date })`; `turnOnStyle(): Promise<StyleProfileResult>`; `getWritingInstructions` also returns `hasExamples: boolean`, false while the switch is off.

- [ ] **Step 1: Write the failing tests,** with the mailbox and the model stubbed

```ts
check("61 days old, written by Orbit: rebuilt", (await age(61, { auto: true })).rebuilt);
check("59 days old: left", !(await age(59, { auto: true })).rebuilt);
check("edited by hand, however old: left", !(await age(400, { auto: false })).rebuilt);
check("turned off: left", !(await age(400, { auto: true, profile: "" })).rebuilt);
check("switch off: left", !(await age(61, { auto: true, on: false })).rebuilt);
check("edited while the rebuild runs: the edit stays", (await age(61, { auto: true, editDuring: "- My words" })).profile === "- My words");
check("too little mail now: the old one stays", (await age(61, { auto: true, mail: 2 })).profile === OLD);
check("samples leave out Orbit's drafts, sent or pasted", eq(await keepOwnSamples(USER, [own, sentDraft, pastedDraft]), [own]));
// Sent 200 days ago: `email_sends` text is cleared after 90 days, the logged message is not.
check("samples leave out Orbit mail from before recording", eq(await keepOwnSamples(USER, [own, oldOrbitMail]), [own]));
check("turned back on with no mailbox: examples work again", (await turnOnStyle()).status === "no_mailbox" && (await profile()) === null);
```

- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement.** `maybeBuildStyleProfile` rebuilds when the description is text, `writing_style_profile_auto` is true, it is over 60 days old and `voiceOn`. The write is conditional on the timestamp it read. `turnOnStyle` sets the column to NULL, then builds, with the same access check and metering as `refreshStyleProfile`.
- [ ] **Step 4: Change the settings screen.** With `hasExamples`, "Turn off" shows even without a description, and "Turn on" calls `turnOnStyle`. Copy, only while the switch is on:
  - Heading: "Learned from how you write"
  - With a description: "How Orbit thinks you write. Drafts may also follow up to three of your own past messages. Your notes above win where they differ."
  - With examples only: "Drafts follow up to three of your own past messages. After your first draft, Orbit also reads about 20 recent sent emails to describe your style."
  - Off: "Off. Orbit won’t use your past messages or sent mail to match your style."
- [ ] **Step 5: Run it,** then check the screen in a browser in all four states. Expected: PASS.
- [ ] **Step 6: Commit.** `feat: keep the learned style fresh, and let examples be turned off`

### Task 10: The voice line

**Files:**
- Create: `src/components/email/compose-voice.tsx`
- Modify: `src/lib/compose-text.ts`, `src/lib/compose-draft.ts`, `src/lib/draft-examples-store.ts`, `src/actions/email-compose.ts`, `src/components/email/compose-dialog.tsx`, `src/components/radar/recommendation-card.tsx:535`, `src/components/radar/opportunity-card.tsx:84`
- Test: `scripts/smoke-composer-rules.ts`, `scripts/smoke-draft-examples.ts`, `e2e/12-composer.spec.ts`

**Interfaces:**
- Consumes: `VoiceUsed`.
- Produces: `voiceLine(voice: VoiceUsed | undefined): { text: string; action: "See them" | "See it" } | null` in `compose-text.ts`; `voice?: VoiceUsed` on `ComposeText`, `StoredDraft` and `replaceText`'s `next`; `loadVoiceMessages(userId, ids: string[]): Promise<VoiceMessage[]>` with `VoiceMessage = { id: string; name: string; channel: ComposeChannel | null; month: string; text: string }`; action `getVoiceMessages(ids: string[])`, at most 3 ids.

- [ ] **Step 1: Write the failing tests**

```ts
check("three, all close", line(3, true) === "Sounds like 3 messages you wrote to people you know well.");
check("three, not all close", line(3, false) === "Sounds like 3 messages you wrote to other people.");
check("one, close", line(1, true) === "Sounds like a message you wrote to someone you know well.");
check("one, not close", line(1, false) === "Sounds like a message you wrote to someone else.");
check("only the description", voiceLine({ kind: "style" })!.text === "Follows the writing style Orbit learned.");
check("neither", voiceLine(null) === null && voiceLine(undefined) === null);
check("Undo brings back the older draft's own line", undoText(second, "email", people).tabs.email.now.voice === first.email.now.voice);
check("another account's message is never returned", (await loadVoiceMessages(OTHER, ids)).length === 0);
```

Browser tests: the line shows under a draft; "See them" opens a list with name, channel and month and closes again; "See it" shows "How I like things written"; both work by keyboard; nothing overflows at 375px; a Radar draft opened from its card shows its line.

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The line is a `button` with `aria-expanded`, and its content opens under it. Message text is fetched only when opened, as stored, not the cleaned copy. If none are left: "Those messages are no longer in Orbit." Load `WritingInstructionsField` with `next/dynamic`, so the composer doesn't grow for people who never open it. Tokens only, 44px targets on phones.
- [ ] **Step 4: Run them,** then the whole composer file. Expected: PASS.
- [ ] **Step 5: Commit.** `feat: say what a draft was modelled on`

### Task 11: Privacy, terms, and the switch

**Files:**
- Modify: `src/app/(site)/(docs)/privacy/page.tsx:425-463`, `src/lib/legal.ts` (`TERMS_VERSION`, `LEGAL_LAST_UPDATED`, the `gmail.readonly` disclosure), `scripts/legal-pages.lock.json`, `docs/google-verification.md`, `src/lib/surfaces.ts`
- Test: `scripts/smoke-legal-pages.ts`, `scripts/smoke-surface-visibility.ts`

- [ ] **Step 1: Write the failing checks.** `smoke-legal-pages`: `/privacy` says "every 60 days" and "fingerprint", and no longer says "once, after your first draft". `smoke-surface-visibility`: the new surface is released.
- [ ] **Step 2: Rewrite "Matching your writing style"** to say:

> So the messages Orbit drafts for you sound like you, Orbit uses two things. The first is a short description of how you write, made from about twenty of your recent sent emails in Gmail or Outlook. Orbit makes it after your first draft and again about every 60 days, unless you edited it yourself. It removes quoted replies, signatures, email addresses, links and phone numbers, and sends what is left to the AI provider that runs your account's AI features. Orbit keeps only the description and never stores those emails.
>
> The second is up to three messages you wrote to other people, including LinkedIn messages you imported. When Orbit drafts a message to someone, including the ones Radar prepares overnight, it sends them to the same AI provider as examples of your style, with the recipient's name, email addresses, links and phone numbers removed. Orbit checks the draft for sentences and names copied from them.
>
> So that it learns from you and not from itself, Orbit records whether a message you sent was in your own words. When you use one of its drafts mostly unchanged, it keeps a fingerprint: one-way codes made from the text, not the text itself. Fingerprints are deleted after about two years.
>
> You can read, edit or turn this off under "How I like things written". Turning it off deletes the description and stops Orbit using your messages and sent mail this way. Fingerprints stay, so Orbit's drafts aren't mistaken for your writing if you turn it on again. Deleting your preferences deletes those too.

- [ ] **Step 3: Add fingerprints to "How long data is kept"** (about two years, or when you delete your preferences). Set the dates in `legal.ts` to the day it merges, add "about every 60 days" to the `gmail.readonly` disclosure and to that row in `docs/google-verification.md`, then `npx tsx scripts/smoke-legal-pages.ts --update`.
- [ ] **Step 4: Remove `comingSoon`** from `feature.voice-examples`.
- [ ] **Step 5: Run everything:** `npm run typecheck`, `npm run lint`, `npm test`, the composer browser tests, `eval-draft-voice.ts` and `eval-draft-format.ts`. Expected: PASS.
- [ ] **Step 6: Commit.** `feat: switch on drafting from your own messages`
- [ ] **Step 7: Stop.** Merging asks every user to accept the terms again, and Google's review reads this page. When it merges is Jason's call.

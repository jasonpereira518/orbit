# Chat Drafts in the Composer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A draft written in a chat answer opens the same message window as everywhere else, still goes only to the person that answer named, and keeps every edit in the answer.

**Architecture:** The three places in chat that open today's send dialog open the composer instead, naming the answer they came from. The composer's own send action runs chat's checks when an answer is named, so there is one send path. The composer reports settled text back to the opener, which saves it in the answer. The old dialog is then deleted.

**Tech Stack:** Next.js (this repo's version), React, TypeScript, Drizzle on Postgres/PGlite, zod, `tsx` smoke scripts, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-one-composer-design.md` ("Who opens it", "What must keep working", "Length")

**Covers:** PR 5, the last one in the design.

**Branch:** `claude/chat-composer`, cut from `claude/voice-on` ([#934](https://github.com/jasonpereira518/orbit/pull/934)) with `origin/claude/ui-revision-deep-research` merged in. That branch is [#932](https://github.com/jasonpereira518/orbit/pull/932) on top of [#931](https://github.com/jasonpereira518/orbit/pull/931), the Chat redesign, which rewrites the same cards. Building on the old cards would mean doing this twice.

## Global Constraints

- Node 24: `export PATH="$HOME/.nvm/versions/node/v24.19.0/bin:$PATH"`. Never symlink `node_modules`.
- Read the matching guide in `node_modules/next/dist/docs/` before writing Next.js code.
- "A chat draft can only go to the person that answer named." The server decides it from the stored answer and the contact's record, never from the browser.
- "Edits made in the composer save back into the answer, as they do in the answer today."
- Opening a chat draft makes no AI call.
- Typed text is never lost: not a half-written message to the same person from another page, and not a draft changed in chat.
- "A LinkedIn connection note uses 200 instead of 600 when the opener says it is a note."
- `getChatSendContext` and `sendChatDraftViaGmail` stay and behave the same: Cosmo's spoken "send it" uses them.
- No schema change, no new route, no change to `/privacy` or `/terms`. `scripts/fixtures/draft-prompt-goldens.json` does not change.
- Every server action argument goes through `parseInput` with a `.strict()` schema. Bare `.returning()` only.
- No server file may reach the browser: shared types live in `src/lib/compose-text.ts` and `src/lib/compose-events.ts`.
- Toast copy has no trailing period. Prompts never quote an example sentence of ours.
- Smokes: `npx tsx scripts/<name>.ts` for one, `npx tsx scripts/run-smoke.ts --ci --only <name>` for several. Browser tests: clear `.next/dev`, then `E2E_PORT=3021 E2E_AI_STUB_PORT=4021`, one run at a time.
- Browser tests have no mailbox, so nothing there can send. They finish an email with "Open in Gmail", then "Mark as sent", as `12-composer.spec.ts` does. Real sends, schedules and refusals are proved in `smoke-chat-send.ts`.
- Commit locally after each task, with `/verify` first when it has product code. End messages with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Pushing, opening a PR and merging each wait for Jason.
- Never open or test Outlook.

## Review Focus

1. **The draft is changed in the answer after the composer was closed, then opened again.** Expect the composer to show what the answer shows, not its own older copy. (Task 3)
2. **The page is left with the browser's Back button while the composer is open.** The chat behind it is gone, the window is not. Expect later edits to still reach the answer. (Task 4)
3. **The person's email address changes, or is removed, while the window is open.** Expect a refusal that says so, and nothing sent. (Task 1)
4. **A chat email is scheduled, then opened with Edit on the contact's page.** Expect it to stay that answer's draft, so it can't go out twice. (Tasks 2 and 3)
5. **A proposed email is made longer than the 4,000 characters its card can hold.** Expect it to send and the card to be marked done. (Task 5)

## Decided while planning

The spec left these open. Jason can overrule any of them while reading.

- **To is fixed, with no Cc or Bcc,** as in today's dialog. To write to someone else, copy the text into a new message.
- **Everything else in the composer works from chat:** the From choice, your signature, attachments, Send later, continuing a conversation, "Shorter", "Draft again", and the LinkedIn and Text tabs. Signature, files and Send later are new for chat. So is sending with no mailbox connected: Gmail opens with the email filled in, and Orbit asks whether you sent it.
- **Each chat draft has its own unsent copy on the device,** apart from what you were writing to that person elsewhere. So "You started this earlier" never shows for chat, and neither text hides the other.
- **LinkedIn notes get an "Open message" button** beside "Copy note". It opens the LinkedIn tab with the 200 limit. The design asks for the limit, and chat is the only place that writes notes.
- **"Mark as sent" on an email from chat counts as that draft being sent,** so chat won't offer it again after a reload. LinkedIn and Text don't take the mark: the same answer may also hold an unsent email to them.
- **Hiding Compose in `/admin/product` now also hides sending from chat.** Copy stays. Until now the two were separate.
- **Two gaps closed on the way,** because this change would make them worse: Undo after sending from a proposed email card leaves the card marked done today, and a sent draft inside an answer offers "Send email" again after a reload.
- **Sent chat emails can become writing examples** when the words are yours, by the same rule as Compose. The privacy page already says "messages in your own words that you sent from Orbit".

---

### Task 1: The composer's send action accepts a chat draft

**Files:**
- Create: `src/lib/chat-send-target.ts`
- Modify: `src/actions/chat-send.ts`, `src/lib/email/compose.ts`, `src/lib/email/action-input.ts`, `src/actions/email-compose.ts`
- Test: `scripts/smoke-chat-send.ts`, `scripts/smoke-action-input-sending.ts`, `scripts/smoke-chat-draft-block.ts:148`

**Interfaces:**
- Consumes: `loadTarget` in `src/actions/chat-send.ts` (moves), `contactAddresses`, `sendComposed`, `guardVoiceProposal`, `chatSendExternalId`, `DEFAULT_SEND_SUBJECT`.
- Produces:
  - `chatSendTarget(userId: string, messageId: string, contactId: string): Promise<{ id: string; name: string; email: string | null; sentAt: Date | null } | null>`. Null when the answer isn't theirs, or didn't name this contact.
  - `ComposeInput.chat?: { messageId: string }`, and the same key in `composeSendInputSchema` (`z.object({ messageId: lookupId }).strict().optional()`).
  - `ComposeResult` gains the reason `"chat_refused"`.

- [ ] **Step 1: Bring in the Chat redesign.** `claude/chat-composer` exists locally and holds this plan. On it, `git fetch origin`, then `git merge --no-edit origin/claude/ui-revision-deep-research`. The one expected conflict is `src/components/chat/draft-editor.tsx`: take the redesign's file and put back the two calls that report copied text (`copiedFrom` with `noteDraftLeft`). Run `npx tsc --noEmit` and `npx tsx scripts/run-smoke.ts --ci --only smoke-chat-cards smoke-own-words smoke-compose-draft`. Expected: all pass. This is the merge commit.
- [ ] **Step 2: Write the failing checks** in `smoke-chat-send.ts`, in a section "from the composer". `compose(over)` calls `sendComposed(USER, …)` with `to: ["ben@acme-corp.io"]`, `cc: []`, `bcc: []`, `contactId: contact.id`, `chat: { messageId: msg.id }`, `fromName: null`, a subject and a body.

```ts
check("a chat draft sent from the composer is queued as chat's", row.origin === "chat" && row.originRef === msg.id && row.idempotencyKey === chatSendExternalId(msg.id, contact.id));
check("with no subject it says Following up", (await outboxAfter({ subject: "" })).subject === "Following up");
check("once sent, the thread shows it", Boolean((await getChatThread(thread.id))!.sent[msg.id]?.[contact.id]));
check("sending it again is refused, from either path", !again.ok && again.reason === "chat_refused" && !viaVoice.ok && viaVoice.reason === "already_sent");
// Each of these is refused as chat_refused, and the outbox stays empty:
// another To; a second To; a Cc; a Bcc; a contact the answer never named; someone else's message;
// the contact's address changed since; the contact's address removed.
check("a second saved address of theirs is fine", (await compose({ to: ["ben@home.io"] })).ok);
check("without chat, origin is compose and nothing is keyed", plain.origin === "compose" && plain.idempotencyKey === null);
```

In `smoke-action-input-sending.ts`: `chat: { messageId, extra: 1 }` and `origin: "chat"` are both refused as `invalid_input`.
- [ ] **Step 3: Run** `npx tsx scripts/smoke-chat-send.ts`. Expected: FAIL, `chat` is not a known key.
- [ ] **Step 4: Move `loadTarget` to `chatSendTarget`** in the new file, with the "already sent" lookup that `getChatSendContext` does today (a logged `chat-send:` interaction, else a queued or sending row) returned as `sentAt`. Both chat actions use it. Point `smoke-chat-draft-block.ts:148` at the new file.
- [ ] **Step 5: Teach `sendComposed` about `input.chat`.** Before anything is queued, in this order, each refusal with reason `chat_refused`:
  1. exactly one To and no Cc or Bcc, else `A draft from chat only goes to the person it was written for`;
  2. the target exists, else `That answer isn’t available any more — copy your message and send it from their page`;
  3. To is one of the target's `contactAddresses` now, else `Their email address changed since you opened this — close it and open the draft again`;
  4. `sentAt` is null, else `This was already sent to them, or is on its way`;
  5. `guardVoiceProposal(userId, messageId)`, imported lazily as `chat-send.ts` does.

  Then queue with `origin: "chat"`, `originRef: messageId`, `idempotencyKey: chatSendExternalId(messageId, contactId)`, `contactIds: [contactId]`, and `DEFAULT_SEND_SUBJECT` for an empty subject. A `duplicate` from the outbox gets the message of refusal 4. Signature, files, schedule, thread and `ownWords` are untouched.
- [ ] **Step 6: In `sendComposedEmail`,** pass `chat` through, and when it is set also call `requireUserForSurface("page.chat")`.
- [ ] **Step 7: Run** the three smokes and `smoke-email-origins`, `smoke-email-compose`, `smoke-orbit-voice`. Expected: PASS.
- [ ] **Step 8: Commit** `feat(chat): the composer can send a draft from an answer, checked against that answer`.

### Task 2: Chat knows what became of a draft

**Files:**
- Modify: `src/actions/chat.ts` (`getChatThread`), `src/lib/chat-send.ts`, `src/lib/follow-up-touch.ts`, `src/lib/reminder-input.ts`, `src/actions/reminders.ts`, `src/lib/email/compose.ts` (`listContactPendingSends`), `src/components/chat/cards/chat-card.tsx` (`SentLine`), `src/components/chat/cards/contact-card.tsx` and `src/components/chat/draft-block.tsx` (what they pass it)
- Test: `scripts/smoke-chat-send.ts`, `scripts/smoke-email-compose.ts`, `scripts/smoke-chat-cards.ts`

**Interfaces:**
- Consumes: `chatSendTarget` (Task 1).
- Produces:
  - `getChatThread(...).sent[messageId][contactId]`: also set for a queued or sending chat email, as its `sendAt`.
  - `isScheduledSend(at: string, now?: number): boolean` in `src/lib/chat-send.ts`: more than 30 seconds ahead, so the 10-second undo wait isn't "scheduled".
  - `SentLine({ name, maybe, at }: { name?: string | null; maybe?: boolean; at?: string })`, where `at` is now the ISO time: "Sent to Ben · …", or "Scheduled for Tue 9:00 AM" through `formatScheduled`.
  - `completeFollowUpWithTouch(contactId, { channel, notes, written, chatMessageId?: string })`.
  - `PendingSend.chatMessageId: string | null`, the `originRef` of a row with origin `chat`.

- [ ] **Step 1: Write the failing checks.**

```ts
check("a chat email still waiting to go shows in its thread", sentIn(await getChatThread(thread.id)) === row.sendAt.toISOString());
check("and not once it is cancelled", sentIn(afterCancel) === undefined);
check("an email marked as sent shows in the thread", sentIn(afterMark) !== undefined && logged.source === "chat_send" && logged.externalId === key);
check("then Orbit won't send it as well", !(await compose()).ok);
check("Undo of the mark brings the draft back", undone.restored && sentIn(afterUndo) === undefined);
check("a LinkedIn message marked as sent leaves the email draft unsent", sentIn(afterLinkedIn) === undefined && linkedin.source === "follow_up");
check("an answer that never named them marks nothing in chat", stranger.source === "follow_up" && stranger.externalId === null);
check("a scheduled chat email says which answer it is from", pending.chatMessageId === msg.id);
check("cancelled for Edit, it goes out again as that answer's draft, and only once", resent.ok && resentRow.originRef === msg.id && !(await compose()).ok); // Review Focus 4
check("30 seconds is the line", !isScheduledSend(in10s, now) && isScheduledSend(in2min, now));
// smoke-chat-cards.ts, with renderToStaticMarkup
check("the line says Sent or Scheduled", html(past).includes("Sent to Ben") && html(tomorrow).includes("Scheduled for"));
```

- [ ] **Step 2: Run** `npx tsx scripts/smoke-chat-send.ts`. Expected: FAIL on the first line.
- [ ] **Step 3: Add the queued lookup to `getChatThread`'s `Promise.all`:** `email_sends` where the user matches, origin is `chat`, status is `queued` or `sending`, and `originRef` is one of the thread's answers. A logged send wins over a queued one.
- [ ] **Step 4: Teach `completeTouchForUser` about `chatMessageId`.** Only for channel `email`, and only when `chatSendTarget` returns someone with no `sentAt`: log with `source: "chat_send"` and `externalId: chatSendExternalId(...)`. In every other case log as today. `undoTouchForUser` accepts both sources.
- [ ] **Step 5: Add `chatMessageId` to `PendingSend`,** and make `SentLine` format the ISO time itself. The person card stops calling `formatSentAt` (delete it), and the draft block starts passing `sent.at`.
- [ ] **Step 6: Run** `smoke-chat-send`, `smoke-email-compose`, `smoke-chat-cards`, `smoke-own-words`, `smoke-toast-undo`, `smoke-chat-threads`. Expected: PASS.
- [ ] **Step 7: Commit** `feat(chat): a scheduled or marked-as-sent draft shows as sent in its answer`.

### Task 3: The composer opens a chat draft

**Files:**
- Modify: `src/lib/compose-events.ts`, `src/lib/compose-text.ts`, `src/lib/compose-draft.ts`, `src/lib/compose-channels.ts`, `src/components/email/compose-dialog.tsx`, `src/components/email/pending-sends.tsx`, `src/lib/email/action-input.ts`, `src/actions/email-compose.ts`, `src/lib/follow-up-drafts.ts`
- Test: `scripts/smoke-compose-draft.ts`, `scripts/smoke-composer-rules.ts`, `scripts/smoke-compose-revise.ts`, `scripts/smoke-draft-prompts.ts`

**Interfaces:**
- Consumes: Task 1's `chat` input, Task 2's `chatMessageId`.
- Produces, on `ComposeRequest`:

```ts
/** A draft from a chat answer. It goes to `contactId` only, and the server checks that the answer named them. `draft` tells drafts in one answer apart. */
chat?: { messageId: string; draft: string };
/** The text of the tab `stored` opened, 700 ms after a change, and at once when it is sent or the window closes. Never blank. */
onKeep?: (text: { subject: string; body: string }) => void;
/** The LinkedIn text is a connection note: 200 characters. */
note?: boolean;
/** Where connecting a mailbox comes back to. Left out, the page it was opened on. */
returnTo?: string;
/** `at` is when it goes or went, as an ISO time. */
onSent?: (at: string) => void;
```

  - `StoredDraft.aiBody?: string | null`: Orbit's own text when the person has changed it since. Left out, it is `body`.
  - `chatRecord(contactId: string, chat: { messageId: string; draft: string }): string` in `compose-draft.ts`, returning `chat:<messageId>:<contactId>:<draft>`.
  - `openTabs({ …, storedWins?: boolean })`.
  - `channelLimit(channel: ComposeChannel, note?: boolean): number | null`, replacing reads of `CHANNEL_LIMIT`.
  - `followUpKind(channel, note?: boolean): MessageKind`, returning `"linkedin_note"` for LinkedIn with `note`; `note?: boolean` in `composeDraftInputSchema` and in both draft functions' options.

- [ ] **Step 1: Write the failing checks.**

```ts
// smoke-compose-draft.ts — openTabs with storedWins, stored = { channel: "email", subject: "Berlin", body: "Now", aiBody: "First" }
check("the answer's text opens, with Orbit's own kept to compare", now.body === "Now" && now.aiBody === "First" && !startedEarlier && !shouldDraft);
check("an older copy on the device is one Undo away, not on screen", undoText(tabs, "email").tabs.email.now.body === "Older");
check("the same text on the device keeps the device's subject and draft", same.now.subject === "Mine" && same.now.aiBody === "First" && same.undo.length === 0);
check("a chat draft and a half-written message to the same person are kept apart", readUnsent(s, U, chatRecord(C, chat))!.tabs.email!.body === "Chat" && readUnsent(s, U, C)!.tabs.email!.body === "Half written");
check("two drafts in one answer are kept apart", chatRecord(C, { ...chat, draft: "0" }) !== chatRecord(C, { ...chat, draft: "1" }));
check("Edit on a waiting chat email keeps its answer", editRequest(C, { ...waiting, chatMessageId: M }).chat?.messageId === M && editRequest(C, { ...waiting, chatMessageId: null }).chat === undefined); // Review Focus 4
check("signing out clears chat records too", forgetPreviousAccount("other", [s]) && s.length === 1);
// smoke-composer-rules.ts
check("a note stops at 200, a message at 600", channelLimit("linkedin", true) === 200 && channelLimit("linkedin") === 600 && channelLimit("email", true) === null);
// smoke-draft-prompts.ts
check("Draft again on a note asks for a note", prompt.includes("a LinkedIn connection note, at most 200 characters"));
```

  "The same text" means the same body once trimmed, and the same subject when `stored.subject` is given. `smoke-compose-revise.ts`: revising with `note` keeps the result at 200 or asks once more.
- [ ] **Step 2: Run** the four smokes. Expected: FAIL.
- [ ] **Step 3: Implement the pure parts** in `compose-text.ts`, `compose-draft.ts`, `compose-channels.ts` and the drafter. The prompt says "LinkedIn connection note" where it names the channel. Goldens must not change.
- [ ] **Step 4: Teach the dialog about `request.chat`.**
  - Its device record is `chatRecord(...)` wherever `request.contactId` picks the record today: `readUnsent`, `keepHeld`, `live.owner`, and `owner` in `finish`.
  - To is the contact's first address, shown as plain text ("Ben Ito · ben@acme-corp.io") in the place LinkedIn shows the name, with no Cc/Bcc button. On a phone it stays visible: this is the address the server will be held to.
  - `openTabs` gets `storedWins`. The subject's placeholder is `DEFAULT_SEND_SUBJECT`.
  - `send` passes `chat: { messageId }`. `markSent` passes `chatMessageId`. `recordUse` uses surface `chat`.
  - `finish` calls `onSent` with the send's `sendAt`, or the current time for "Mark as sent".
  - `SendMenu` gets `returnTo={request.returnTo ?? (pathname || "/contacts")}`.
- [ ] **Step 5: Add `onKeep`** as one effect in the dialog on the text of `request.stored.channel`. It starts from the text the window opened with, waits 700 ms after a change, runs at once on send, on close and on unmount, and skips blank text and text it already reported.
- [ ] **Step 6: Pass `note`** to `channelLimit`, to `draftComposeWithAi`, and to the question asked over the limit: "the 200 characters LinkedIn allows for a connection note".
- [ ] **Step 7: In `pending-sends.tsx`,** move the request Edit builds into `editRequest(contactId: string, s: PendingSend): ComposeRequest`, exported from `compose-events.ts` (type imports only), and add `chat: s.chatMessageId ? { messageId: s.chatMessageId, draft: "edit" } : undefined`. The answer keeps its own text here: there is no opener to report back to.
- [ ] **Step 8: Run** the four smokes, `npx tsc --noEmit`, and `12-composer.spec.ts`. Expected: PASS, with nothing changed for other openers.
- [ ] **Step 9: Commit** `feat(composer): open a chat draft, to one fixed person, reporting edits back`.

### Task 4: Draft blocks and person cards open the composer

**Files:**
- Modify: `src/components/chat/draft-block.tsx`, `src/components/chat/cards/contact-card.tsx`, `src/components/chat/draft-editor.tsx`, `src/components/chat/chat-panel.tsx`, `e2e/ai-stub-server.mjs`, `e2e/helpers.ts`, `e2e/12-composer.spec.ts` (the two helpers move)
- Create: `e2e/13-chat-drafts.spec.ts`

**Interfaces:**
- Consumes: everything on `ComposeRequest` from Task 3, `sent` from Task 2, `useComposeLive()`, `preloadComposer()`, `useChatThreadId()`.
- Produces: `DraftBlock` props `sentAt?: string` and `question?: string`; `DraftEditor` prop `onAiText?: (text: string) => void`, called when a rewrite lands.

- [ ] **Step 1: Give the stub three answers.** It finds the person's id in the prompt (`[id=…]` beside the name). "Draft an email to First Last" streams a `draft email to=<id>` block, "Draft a LinkedIn note to First Last" a `draft linkedin to=<id>` block, and "Who is First Last" a `::people[<id>]` line. Use the formats in `chat-draft-block.ts` and `chat-directives.ts`.
- [ ] **Step 2: Write the failing browser tests,** adding people with `addPerson` from `12-composer.spec.ts` (move it and `everyDetail` to `helpers.ts`).

```ts
test("a drafted email opens in the composer, is marked as sent, and Undo offers it again")
//  To shows the address and has no text box; no "Cc/Bcc"; /calls is unchanged by opening
//  the Gmail link carries that address, the subject and the body
//  once marked, the block says "Sent to …"; after Undo "Send email" is back, with the same text
test("a draft marked as sent still says so after a reload")
test("an edit made in the composer is in the answer after a reload")
test("an edit made in the answer is what the composer opens with")   // Review Focus 1
test("edits still reach the answer after leaving the page with Back") // Review Focus 2
test("a half-written message to the same person is untouched by a chat draft, and the other way round")
test("a LinkedIn note opens on the LinkedIn tab and counts to 200")
test("a person card's draft keeps its subject and its text")
test("the composer from chat fits a phone")                          // fitsPhone at 375 px
```

- [ ] **Step 3: Run** `13-chat-drafts.spec.ts`. Expected: FAIL.
- [ ] **Step 4: Switch the draft block.** "Send email" flushes the pending save, then calls `openCompose` with:

```ts
{
  contactId, channel, stored: { channel, subject, body, aiBody: aiBody.current }, about: question,
  chat: { messageId, draft: String(draft.index) }, note: channel === "linkedin",
  returnTo: threadId ? `/chat?thread=${encodeURIComponent(threadId)}` : "/chat",
  onKeep, onSent: (at) => setSent({ at }), onUndone: () => setSent(null),
}
```

  `onKeep` sets the block's text, marks it changed and flushes at once. It uses the refs the block already saves through, so it works after the chat has unmounted. The LinkedIn block gets "Open message" beside "Copy note", for a saved answer with a known person. `sent` starts from `sentAt`, which the panel passes from `msg.sentTo`.
- [ ] **Step 5: Switch the person card** the same way, with `draft: "card"`, `subject: subject || undefined` and `about: rec.suggested_action`. `aiBody` is a ref: the stored draft on mount, then whatever `draftContactFollowUp` or a rewrite (`onAiText`) returns. `onKeep` sets text and subject and calls `saveDraft`. Take out the resume code: the edited text is in the answer, and the subject is on the device.
- [ ] **Step 6: Hide both buttons unless `useComposeLive()`.** Copy stays. Both call `preloadComposer` on pointer enter and focus.
- [ ] **Step 7: Run** the new spec, `07-chat.spec.ts`, `smoke-chat-draft-block`, `smoke-chat-draft-save`, `smoke-chat-cards`. Expected: PASS.
- [ ] **Step 8: Commit** `feat(chat): drafts in an answer open the composer`.

### Task 5: Proposed emails, the ask bar, and the old dialog goes

**Files:**
- Modify: `src/lib/chat-draft-save.ts`, `src/lib/chat-proposed-actions.ts`, `src/actions/chat-actions.ts`, `src/lib/email/action-input.ts`, `src/components/chat/proposed-actions.tsx`, `src/components/layout/app-shell.tsx`, `src/components/layout/floating-ask-bar.tsx`, `src/lib/tools/chat-writes-features.ts` (comments only), `src/lib/local-data-owner.ts` (comment only), `scripts/smoke-page-shell.baseline.json`, `e2e/ai-stub-server.mjs`
- Delete: `src/components/chat/gmail-send-dialog.tsx`, `src/lib/chat-send-resume.ts`
- Test: `scripts/smoke-chat-actions.ts`, `scripts/smoke-compose-draft.ts:411-415`, `e2e/13-chat-drafts.spec.ts`

**Interfaces:**
- Consumes: Task 3's request, Task 4's stub helpers.
- Produces:
  - `saveProposedEmail(messageId: string, actionId: string, edit: { subject?: string; body: string }): Promise<{ saved: false } | { saved: true; action: StoredProposedAction }>` in `chat-actions.ts`, over `saveProposedEmailEdit(userId, …)` in `chat-draft-save.ts`.
  - `reopenProposedEmail(messageId: string, actionId: string): Promise<{ ok: boolean }>`: `done` back to `proposed`, for `draft_email` only.
  - `StoredProposedAction.edited?: boolean`.

- [ ] **Step 1: Write the failing checks** in `smoke-chat-actions.ts`.

```ts
check("an edited email is kept on its card, and its summary quotes the new words", saved.action.args.input.body === "New words" && saved.action.preview.includes("New words") && saved.action.edited === true);
check("a spoken send would use the edited words", (await storedAction()).args.input.body === "New words");
check("a card already done, another tool's card, and someone else's message are not touched", refused.every((r) => r.saved === false));
check("4,001 characters are not stored, and the card can still be marked done", !(await save("x".repeat(4001))).saved && (await commitProposedAction(m, a)).ok);
check("a sent email taken back is proposed again, once", (await reopen()).ok && (await storedAction()).status === "proposed" && !(await reopen()).ok);
check("a done reminder can't be reopened this way", !(await reopenProposedEmail(m, reminder)).ok);
```

- [ ] **Step 2: Run** `npx tsx scripts/smoke-chat-actions.ts`. Expected: FAIL.
- [ ] **Step 3: Implement both actions.** The save uses the guarded write its neighbours use, validates with `parseWriteInput`, and rebuilds `preview` with the tool's own `preview`, using the contact's name. The reopen reuses `claim(…, "proposed", "done")`.
- [ ] **Step 4: Switch the card.** It opens the composer with `draft: action.id`, the proposed subject (ignored today) and `aiBody` as first proposed. `onKeep` saves and settles the card. `onSent` commits as today, and `onUndone` waits for that commit, then reopens. `draftOf` cleans the punctuation only while `edited` is unset, so the person's own dash survives. With Compose hidden the button becomes "Copy email".
- [ ] **Step 5: Bring the ask bar in.** In `app-shell.tsx`, `HiddenSurfacesProvider` also wraps `<FloatingAskBar />`. It sits outside today, so its cards would show a button that does nothing when Compose is hidden. In the ask bar, Escape is ignored while a dialog is open over it.
- [ ] **Step 6: Add the browser tests.** The stub answers "Propose an email to First Last" with a `draft_email` tool call, then prose.

```ts
test("a proposed email opens in the composer; marking it sent marks it done, and Undo proposes it again")
test("an edited proposal is still edited after a reload")
test("a person card in the ask bar opens the composer, and Escape closes only the composer")
test("with Compose hidden, chat offers Copy and no send button")   // the admin switch, as 12-composer does it
```

- [ ] **Step 7: Delete the dialog and the resume helper,** the baseline line for the dialog and the checks for the helper. Keep the `orbit:chat-send-resume` prefix in `PERSONAL_KEY_PREFIXES`, with a comment, so text left by an older version is still cleared at sign-out. `grep -rn "gmail-send-dialog\|GmailSendDialog\|chat-send-resume" src scripts` finds only that prefix.
- [ ] **Step 8: Run** `13-chat-drafts.spec.ts`, `floating-ask-bar-radar.spec.ts`, `smoke-chat-actions`, `smoke-chat-writes-features`, `smoke-compose-draft`, `smoke-page-shell`, `smoke-orbit-voice`. Expected: PASS.
- [ ] **Step 9: Commit** `feat(chat): proposed emails open the composer, and the old send dialog is gone`.

### Task 6: Check it as a whole

**Files:** none planned; fixes go to the task that owns them.

- [ ] **Step 1: Run everything:** `npx tsc --noEmit`, `npx eslint .`, `npm run check:sources`, the whole smoke suite, the whole browser suite from a cleared `.next/dev`, `npm run build`, then `node scripts/check-bundle-budget.mjs`. Expected: all pass, and `/chat` is no heavier than before this branch.
- [ ] **Step 2: Look at it** in the browser pane, at desktop width and 375 px, light and dark: a draft block, a LinkedIn note, a person card, a proposed email, the ask bar, and a draft marked as sent. Save the screenshots for Jason, and say plainly that no real email was sent from chat.
- [ ] **Step 3: Ask Cosmo's path once** with `smoke-orbit-voice`: "send it" still goes out, and is refused after the composer sent the same draft.
- [ ] **Step 4: Whole-branch review** by a fresh agent on the most capable model, then one round of fixes.
- [ ] **Step 5: Stop and ask Jason** before pushing. If #931, #932 and #934 have merged by then, bring in `main` and use it as the PR's base. If not, say what the PR would sit on and let him choose.

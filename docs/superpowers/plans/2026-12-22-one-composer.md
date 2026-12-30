# One Composer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One window for writing to someone by email, LinkedIn or text, opened from every screen that has its own editor today, free on every plan.

**Architecture:** Compose (`compose-dialog.tsx`) grows into the composer and still opens through the `openCompose` event. The rules that can go wrong (what text is on which tab, which tab opens, what each send row can carry) live in small pure files with their own checks; the window only draws them. Drafting, revising and sending reuse `draftFromContext`, the outbox and `completeFollowUpWithTouch`.

**Tech Stack:** Next.js (this repo's version), React, TypeScript, Drizzle on Postgres/PGlite, zod, Base UI, `tsx` smoke scripts, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-one-composer-design.md`

**Covers:** PR 0 (Task 1), PR 1 (Tasks 2 to 11), PR 2 (Tasks 12 to 14).
**Not here, by design:** the voice engine and voice line (PR 3 and 4) and chat (PR 5) get their own plans. The 200-character connection note goes with chat, since nothing before chat opens one.

## Global Constraints

- Node 24: `export PATH="$HOME/.nvm/versions/node/v24.19.0/bin:$PATH"`, then `npm ci --ignore-scripts` in this worktree. Never symlink `node_modules`.
- Read the matching guide in `node_modules/next/dist/docs/` before writing Next.js code.
- Opening the composer never calls a model, except from the rows marked Yes in the spec's "Who opens it".
- Unsent text is never lost to a new draft.
- LinkedIn stops at 600 characters, Text at 160. Email has no limit here.
- No em dashes, en dashes, exclamation marks or flattery in anything Orbit drafts. The existing code enforces it; a revision goes through the same code.
- No new Google or Microsoft permission. No schema change in these PRs.
- No change to `/privacy` or `/terms` in these PRs.
- Free can email 40 people in 24 hours, paid plans 200. Both stay.
- Tour anchors `compose.email`, `compose.subject`, `compose.body` and `compose.send` stay on the page.
- `docs/brand.md`: tokens only, `SegmentedTabs`, `DialogFooter`, sentence case, 44px targets on phones. Toast copy passes `scripts/smoke-toast-copy.ts`.
- Every server action argument goes through `parseInput` with a `.strict()` schema.
- A new `scripts/smoke-*.ts` must be added to `MANIFEST` in `scripts/run-smoke.ts`, or the whole suite refuses to run.
- Use bare `.returning()`. A field selector does not typecheck over the two database drivers.
- Commit locally after each task, with `/verify` first when the commit has product code. End messages with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`. Pushing, opening a PR and merging each wait for Jason.

## Review Focus

1. **The browser blocks the new window.** Expect a link to press, the text still there, and no "Did you send it?" for a window that never opened. (Task 9)
2. **Undo after a meeting recap or an Edit brings back text meant for someone else.** Expect its recipients to come back with it, never the old text addressed to the new people. (Task 3)
3. **"Draft it" pressed twice, or the tab switched while a draft is being written.** Expect one AI call, and the draft on the tab that asked for it. (Tasks 3 and 9)
4. **A file, a Bcc or a reply, with no mailbox connected.** Expect the rows that would drop it to be off and say why, never a message sent without it. (Task 8)
5. **Someone with no email, LinkedIn or phone saved.** Expect a draft that can be written and copied, as the reminder card allows today. (Tasks 4 and 9)

## Decided while planning

The spec left these open. Jason can overrule any of them while reading.

- With no tab asked for, unsent text opens on the tab it was left on. Otherwise it could sit on a hidden tab.
- Sending or marking as sent clears only the tab that was used. An unsent LinkedIn message survives an email to the same person.
- A LinkedIn or Text tab with no profile or number still lets you write. Its button becomes "Copy message".
- Compose's drafting limit goes from 20 to 50 in ten minutes. That is the two old editors' limits added together (20 and 30), because both now share it and revisions count too.
- "Mark as sent" logs the message for the person the composer is about, not for others in To or Cc. With nobody saved, there is nothing to log and it doesn't ask.
- A follow-up sent with an empty subject still goes out as "Following up · Name". The empty field now shows that, so it isn't a surprise.
- The related people sheet closes as the composer opens, because two open layers fight over focus.

## File map

| File | Job |
|---|---|
| `src/lib/compose-text.ts` (new, pure) | What is on each tab, and undo |
| `src/lib/compose-draft.ts` | Keeping it on the device, now per tab |
| `src/lib/compose-channels.ts` (new, pure) | Which tabs show, which opens, what is missing |
| `src/lib/email/send-choices.ts` (new, pure) | The send menu's rows and the filled-in links |
| `src/lib/follow-up-touch.ts` (new) | "Mark as sent" and its undo |
| `src/lib/follow-up-drafts.ts`, `src/actions/email-compose.ts` | Drafting and revising |
| `src/components/email/compose-dialog.tsx` | The window: loads, wires the parts, sends |
| `src/components/email/use-compose-attachments.ts` (new) | `addFiles` and the drop handler, moved out unchanged |
| `src/components/email/compose-revise.tsx` (new) | The revise buttons, the box, Undo, failure text |
| `src/components/email/send-menu.tsx` (new) | The send button, its menu, and "Did you send it?" |
| `src/components/email/use-compose-live.ts` (new) | One answer to "is Compose on?" for every button |

---

## PR 0

### Task 1: Try the filled-in windows

Needs Jason's go-ahead and his signed-in Chrome, because Gmail and Outlook save a draft when a window opens. No code. Nothing is sent.

**Files:**
- Modify: the spec, section "Check first: do the filled-in windows work?" (add a results table)

**Interfaces:**
- Produces: for each of Gmail, Outlook and `mailto:`: whether it works, whether Cc and Bcc arrive, and the longest encoded link that keeps the whole message. Task 8 copies these into `WINDOW_SUPPORT`.

- [ ] **Step 1: Ask Jason to confirm** which accounts to use (one personal and one work account where he has them).
- [ ] **Step 2: Open each link** from the spec with `to=test@example.com`, a Cc, a Bcc, the subject `Olá & "hello" + 50%`, and a three-paragraph message containing `é`, `&`, `+`, `#` and blank lines. Repeat with messages of 1,000, 2,000, 4,000 and 8,000 characters.
- [ ] **Step 3: Record a table** in the spec: provider, account type, fields that arrived intact, longest message that arrived whole.
- [ ] **Step 4: Discard every draft** the test made.
- [ ] **Step 5: Commit** the spec, this plan and the results: `docs: one composer design, plan and window test`

A provider that fails gets `works: false` in Task 8 and its row never shows.

---

## PR 1: the composer

### Task 2: Compose is free on every plan

**Files:**
- Modify: `src/lib/plans/plan-config.ts:182`, and the comment at `:82-84` that says `compose` defaults to the paid plans
- Test: `scripts/smoke-plan-rules.ts:115-117` and its `main()`

**Interfaces:**
- Produces: `PLAN_CONFIG.free.features.compose === true`

- [ ] **Step 1: Change the tests first**

```ts
t.check("the paid-default unreleased features default to the paid plans", (["findPeople", "cloudNotes"] as const).every(
  (f) => plansWithFeature(PLAN_CONFIG, f).join() === "orbit,max,lifetime"
));
t.check("compose is on every plan", plansWithFeature(PLAN_CONFIG, "compose").join() === "free,orbit,max,lifetime");
```

In `main()`, beside the recruiters checks (import `requireReleasedSurface` from `surface-visibility`):

```ts
const compose = () => requireReleasedSurface(FREE, COMPOSE_SURFACE_KEY);
t.check("Free may use Compose", (await refused(compose)) === null);
await setFeaturePlans(ADMIN, "compose", ["orbit", "max", "lifetime"]);
t.check("a saved rule still beats the default", isPaywallError(await refused(compose)));
await resetPlanRule(ADMIN, { kind: "feature", feature: "compose" });
```

- [ ] **Step 2: Run** `npx tsx scripts/smoke-plan-rules.ts`. Expected: FAIL on "compose is on every plan".
- [ ] **Step 3: Set `compose: true` on Free** and correct the comment. Search `src` for copy that sells Compose as a paid feature and correct that too.
- [ ] **Step 4: Run it again**, plus `npx tsx scripts/smoke-surface-visibility.ts`. Expected: both pass.
- [ ] **Step 5: Commit** `feat(compose): free on every plan`

### Task 3: Text on each tab, undo, and keeping it on the device

**Files:**
- Create: `src/lib/compose-text.ts`
- Modify: `src/lib/compose-draft.ts`
- Test: `scripts/smoke-compose-draft.ts`

**Interfaces:**
- Produces:

```ts
// compose-text.ts
export const COMPOSE_CHANNELS = ["email", "linkedin", "sms"] as const;
export type ComposeChannel = (typeof COMPOSE_CHANNELS)[number];
/** `aiBody` is Orbit's last draft of this text, after revisions; null when Orbit wrote none. */
export type ComposeText = { subject: string; body: string; aiBody: string | null };
export type ComposePeople = { to: string[]; cc: string[]; bcc: string[] };
/** `people` only on text set aside from another email, which goes back to its own recipients. */
export type ComposeStep = ComposeText & { people?: ComposePeople };
export type ComposeTabs = Record<ComposeChannel, { now: ComposeText; undo: ComposeStep[] }>;
export type StoredDraft = { channel: ComposeChannel; subject?: string; body: string };

export function openTabs(input: {
  channel: ComposeChannel;
  unsent: ComposeDraft | null;
  /** Content the opener brings itself: Edit, a recap, Cosmo (empty text). Always email. */
  own?: { subject: string; body: string } | null;
  stored?: StoredDraft | null;
  draft: boolean;
}): { tabs: ComposeTabs; startedEarlier: boolean; shouldDraft: boolean };
export function typeText(tabs: ComposeTabs, channel: ComposeChannel, patch: { subject?: string; body?: string }): ComposeTabs;
/** A draft or a revision: what was on screen becomes one undo step. */
export function replaceText(tabs: ComposeTabs, channel: ComposeChannel, next: { subject?: string; body: string }): ComposeTabs;
export function undoText(tabs: ComposeTabs, channel: ComposeChannel): { tabs: ComposeTabs; people: ComposePeople | null };
/** After a send: empties that tab, and keeps text set aside from another email. */
export function clearTab(tabs: ComposeTabs, channel: ComposeChannel): ComposeTabs;
export function toStored(tabs: ComposeTabs, people: ComposePeople, channel: ComposeChannel): ComposeDraft;

// compose-draft.ts
export type ComposeDraft = ComposePeople & {
  channel: ComposeChannel;
  tabs: Partial<Record<ComposeChannel, ComposeText>>;
  /** Unsent email set aside when another email opened over it. */
  earlier?: ComposeText & ComposePeople;
};
```

`composeDraftKey` moves to `orbit:compose-draft:v2`. `readComposeDraft` falls back to the `v1` key and returns that text as the email tab with `aiBody: null`. `writeComposeDraft` removes the entry when every tab and `earlier` are blank. `clearComposeDraft` removes both versions.

- [ ] **Step 1: Write the failing checks** in `scripts/smoke-compose-draft.ts`

```ts
const text = (body: string, subject = "", aiBody: string | null = null) => ({ subject, body, aiBody });
const ada = { to: ["ada@x.io"], cc: [], bcc: [] };
const bo = { to: ["bo@y.io"], cc: [], bcc: [] };
const unsent = { ...ada, channel: "email" as const, tabs: { email: text("Old body", "Old subject") } };

const plain = openTabs({ channel: "email", unsent, draft: false });
check("opened with nothing, unsent text comes back", plain.tabs.email.now.body === "Old body" && !plain.startedEarlier && !plain.shouldDraft);
const asked = openTabs({ channel: "email", unsent, draft: true });
check("opened to draft, unsent text wins and nothing is drafted", asked.tabs.email.now.body === "Old body" && asked.startedEarlier && !asked.shouldDraft);
const offered = openTabs({ channel: "email", unsent, stored: { channel: "email", body: "Overnight" }, draft: false });
check("unsent text also wins over a stored draft", offered.tabs.email.now.body === "Old body" && offered.startedEarlier);
const otherTab = openTabs({ channel: "linkedin", unsent, draft: true });
check("an empty tab still drafts, and the email text waits", otherTab.shouldDraft && !otherTab.startedEarlier && otherTab.tabs.email.now.body === "Old body");
const stored = openTabs({ channel: "email", unsent: null, stored: { channel: "email", body: "Overnight" }, draft: false });
check("a stored draft shows and counts as Orbit's", stored.tabs.email.now.body === "Overnight" && stored.tabs.email.now.aiBody === "Overnight" && !stored.shouldDraft);

let t = replaceText(openTabs({ channel: "email", unsent: null, draft: true }).tabs, "email", { subject: "S", body: "Draft" });
t = replaceText(t, "email", { body: "Shorter" });
t = typeText(t, "email", { body: "Shorter, by hand" });
t = replaceText(t, "email", { body: "Warmer" });
check("a revision keeps the subject and is not the person's edit", t.email.now.subject === "S" && t.email.now.aiBody === "Warmer");
t = undoText(t, "email").tabs;
check("the first Undo brings back the hand edit", t.email.now.body === "Shorter, by hand" && t.email.now.aiBody === "Shorter");
t = undoText(t, "email").tabs;
check("the second Undo is the original draft", t.email.now.body === "Draft");
const both = replaceText(t, "linkedin", { body: "DM" });
check("a draft for one tab leaves the others alone", both.email.now.body === "Draft");
check("sending one tab keeps the other's text", clearTab(both, "email").linkedin.now.body === "DM" && clearTab(both, "email").email.now.body === "");

const recap = openTabs({ channel: "email", unsent, own: { subject: "Recap", body: "Notes" }, draft: false });
check("the opener's own content shows first", recap.tabs.email.now.body === "Notes" && !recap.startedEarlier);
const back = undoText(recap.tabs, "email");
check("Undo brings the unsent text back with its own recipients", back.tabs.email.now.body === "Old body" && back.people?.to[0] === "ada@x.io");
const kept = toStored(recap.tabs, bo, "email");
check("closing keeps both, each with its own recipients", kept.tabs.email?.body === "Notes" && kept.to[0] === "bo@y.io" && kept.earlier?.body === "Old body" && kept.earlier.to[0] === "ada@x.io");
const again = openTabs({ channel: "email", unsent: kept, draft: false });
check("…and the earlier one is still one Undo away next time", undoText(again.tabs, "email").tabs.email.now.body === "Old body");
const sent = toStored(clearTab(recap.tabs, "email"), bo, "email");
check("once the recap is sent, the earlier text is the draft again", sent.tabs.email?.body === "Old body" && sent.to[0] === "ada@x.io" && !sent.earlier);
```

Also check: a `v1` record reads back as the email tab; a round trip keeps three tabs, `channel` and `aiBody`; a record over seven days old is dropped; `forgetPreviousAccount` still wipes the new key.

- [ ] **Step 2: Run** `npx tsx scripts/smoke-compose-draft.ts`. Expected: FAIL, `compose-text` not found.
- [ ] **Step 3: Implement both files.** `openTabs` order for the opening tab: `own`, then unsent text, then `stored`, then empty (`shouldDraft` is `draft` only in that last case). `own` pushes the unsent email, with its recipients, as the first undo step; so does a stored `earlier`. `toStored` reads `earlier` from the one undo step that has `people`, and when the email tab is blank it stores that step as the email tab instead.
- [ ] **Step 4: Run it again.** Expected: "All compose-draft checks passed."
- [ ] **Step 5: Commit** `feat(composer): text per tab, undo, and storage`

### Task 4: Which tabs show and which one opens

**Files:**
- Create: `src/lib/compose-channels.ts`, `scripts/smoke-composer-rules.ts` (register as `"pure"`)
- Modify: `src/lib/email/compose.ts` (`ComposeContext`, `getComposeContext`)
- Test: `scripts/smoke-composer-rules.ts`, `scripts/smoke-email-compose.ts`

**Interfaces:**
- Consumes: `ComposeChannel`, `ComposePeople` from Task 3
- Produces:

```ts
export type ChannelDetails = Record<ComposeChannel, boolean>;
export const CHANNEL_LIMIT: Record<ComposeChannel, number | null>; // null, LINKEDIN_DM_MAX, SMS_MAX
export function channelsFor(i: { personId: string | null; personEmails: string[]; people: ComposePeople }): ComposeChannel[];
export function openingChannel(i: {
  asked?: ComposeChannel | null; unsent?: ComposeChannel | null;
  words: Array<string | null | undefined>; lastUsed: ComposeChannel | null; has: ChannelDetails | null;
}): ComposeChannel;
export function missingDetail(channel: ComposeChannel, has: ChannelDetails): string | null;
/** Who wrote the "What's this about?" line decides how the drafter hears it. */
export type About = { text: string; by: "opener" | "orbit" | "you" };
export function aboutPayload(about: About): { about?: string; purpose?: string };
```

`ComposeContext.contact` gains `linkedinUrl: string | null`, `phone: string | null` and `lastChannel: ComposeChannel | null` (`channelFromHistory` over their newest 25 interaction types).

- [ ] **Step 1: Write the failing checks**

```ts
const all = { email: true, linkedin: true, sms: true };
const base = { words: [], lastUsed: null, has: all };
check("the opener's tab wins", openingChannel({ ...base, asked: "sms", unsent: "email", words: ["email her"] }) === "sms");
check("then the tab unsent text was left on", openingChannel({ ...base, unsent: "linkedin", words: ["email her"] }) === "linkedin");
check("then the words", openingChannel({ ...base, words: ["DM him on LinkedIn"], lastUsed: "email" }) === "linkedin");
check("then the last one used", openingChannel({ ...base, lastUsed: "linkedin" }) === "linkedin");
check("then the first with details", openingChannel({ ...base, has: { email: false, linkedin: false, sms: true } }) === "sms");
check("nobody saved: email", openingChannel({ ...base, has: null }) === "email");
check("no details at all: email", openingChannel({ ...base, has: { email: false, linkedin: false, sms: false } }) === "email");

const person = { personId: "c1", personEmails: ["ada@x.io", "ada@home.io"] };
const to = (...list: string[]) => ({ to: list, cc: [], bcc: [] });
check("one saved person: all three", channelsFor({ ...person, people: to("ada@home.io") }).length === 3);
check("a saved person with no address: all three", channelsFor({ personId: "c1", personEmails: [], people: to() }).length === 3);
check("two people: email only", channelsFor({ ...person, people: to("ada@x.io", "bo@y.io") }).join() === "email");
check("someone in Cc: email only", channelsFor({ ...person, people: { ...to("ada@x.io"), cc: ["bo@y.io"] } }).join() === "email");
check("a typed address: email only", channelsFor({ ...person, people: to("new@z.io") }).join() === "email");
check("nobody: email only", channelsFor({ personId: null, personEmails: [], people: to() }).join() === "email");

check("an opener's reason is a hint", JSON.stringify(aboutPayload({ text: "Ask for an intro", by: "opener" })) === '{"about":"Ask for an intro"}');
check("your words are the purpose", JSON.stringify(aboutPayload({ text: " Ask for a referral ", by: "you" })) === '{"purpose":"Ask for a referral"}');
check("Orbit's own pick is not sent back, so it can pick again", JSON.stringify(aboutPayload({ text: "Say hi", by: "orbit" })) === "{}");
check("cleared: nothing", JSON.stringify(aboutPayload({ text: "  ", by: "you" })) === "{}");
```

In `smoke-email-compose.ts`, under "context": the three new fields come back for Maya, and `lastChannel` is `"linkedin"` when her newest message is a `linkedin_message` with a newer `note` after it.

- [ ] **Step 2: Run both.** Expected: FAIL.
- [ ] **Step 3: Implement.** `missingDetail` returns "No email address saved", "No LinkedIn profile saved" or "No phone number saved".
- [ ] **Step 4: Run both, then** `npm run test:check`. Expected: pass.
- [ ] **Step 5: Commit** `feat(composer): tab rules and the person's details`

### Task 5: Drafting and revising

**Files:**
- Modify: `src/lib/follow-up-drafts.ts` (`draftFromContext`, `generateFollowUpDraft`, `generateContactFollowUpDraft`), `src/actions/email-compose.ts:75`, `src/lib/email/action-input.ts`, `src/lib/rate-limit.ts:468`
- Create: `scripts/smoke-compose-revise.ts` (register as `"pglite"`)
- Test: that file, `scripts/smoke-draft-prompts.ts` (must not change), `scripts/smoke-action-input-sending.ts`

**Interfaces:**
- Consumes: `ComposeChannel`; `REFINE_KINDS` from `src/lib/chat-refine.ts`; `gainedReach` from `src/lib/chat-draft.ts`
- Produces:

```ts
// follow-up-drafts.ts
export type Revise = { how: "shorter" | "warmer" | "direct" | "custom"; instruction?: string; subject: string; body: string };
// new option on both generators and draftFromContext: revise?: Revise | null
// generateFollowUpDraft also gains: channel?, reuse?, meter?, and contactId? (refuses a reminder about someone else)

// email-compose.ts, same name so the surface guard's test keeps covering it
export async function draftComposeWithAi(rawInput: {
  contactId: string; channel: ComposeChannel; about?: string; purpose?: string;
  reminderId?: string; reuse?: boolean; revise?: Revise;
}): Promise<{ ok: true; subject: string; body: string; purpose: string } | { ok: false; message: string }>;
```

- [ ] **Step 1: Write the failing checks.** Stub the model's network reply the way `scripts/lib/draft-prompt-cases.ts` does, with a reply the script sets per case, and record the prompts sent.

```ts
const now = { subject: "Your first month", body: "Hi Maya, how is the new role going? I would love to hear more about the team." };
```

| Case | Model replies | Expect |
|---|---|---|
| `shorter` | a shorter body, subject "Changed" | new body; subject still "Your first month" |
| any kind | valid body | the prompt holds `now.body` fenced, plus `Change to make: ` and the instruction |
| `warmer` | body with an em dash and "!" | both scrubbed |
| `shorter` | a longer body | refused |
| `warmer` | body with a link the text lacked | refused |
| `custom`, "add https://cal.com/me" | body with that link, subject "Coffee?" | accepted, subject "Coffee?" |
| `custom` with an empty instruction | (not reached) | refused, no model call |
| `linkedin` + `shorter` | body over 600 characters twice | returned as today; the window's counter handles it |
| reminder about Sam, `contactId` Maya | (not reached) | refused, no model call |
| reminder about Maya, `channel: "linkedin"` | valid body | prompt holds the reminder's title and asks for a LinkedIn DM |

Every refusal is a `UserFacingError` saying "Couldn’t make that change, so your text is as it was".

- [ ] **Step 2: Run** `npx tsx scripts/smoke-compose-revise.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** With `revise`, append to the same user prompt a `fenceUntrusted("CURRENT_DRAFT", …)` block and the `Change to make:` line, and one system rule: change only what is asked, keep every fact, add none that are not in the context. Use `REFINE_KINDS` text for the first three. Check `gainedReach(current text + instruction, result)`. A revision is always a fresh call. With no `revise`, every byte of the prompt stays the same.
- [ ] **Step 4: Widen the action** with `composeDraftInputSchema` (`.strict()`, ids through `lookupId`, `instruction` at most 500 characters). Keep `deferStyleProfileBuild`, `meter: "compose"` and the released-surface guard. Set `compose: { limit: 50, windowSec: 600 }` and say why in its comment.
- [ ] **Step 5: Run** `smoke-compose-revise`, `smoke-draft-prompts`, `smoke-action-input-sending`, `smoke-rate-limit`, `smoke-surface-visibility`, `smoke-chat-refine`, then `npm run check:cycles`. Expected: all pass, with no change to the prompt fixture.
- [ ] **Step 6: Commit** `feat(composer): draft for any channel and revise the text on screen`

### Task 6: A send keeps its origin

**Files:**
- Modify: `src/lib/email/compose.ts` (`ComposeInput`, `sendComposed`), `src/lib/email/action-input.ts` (`composeSendInputSchema`), `src/actions/email-compose.ts`
- Test: `scripts/smoke-email-compose.ts`

**Interfaces:**
- Produces: `ComposeInput.origin?: "compose" | "follow_up"` (absent means `compose`)

- [ ] **Step 1: Write the failing checks.** Give Maya two pending reminders, a due follow-up and a pending `recommendations` row (as `smoke-follow-up-actions.ts:277` does).
  - `origin: "follow_up"` to Maya's address: the row has `origin = follow_up`, `originRef` = Maya. While it is queued, both reminders are still pending. After `flush()`, both are done, the due date is null and the Radar row is `accepted`.
  - The same, cancelled before it goes: reminders, due date and Radar row are untouched.
  - `origin: "follow_up"` with Maya's id but only Sam's address in To: stored as `compose`.
  - `origin: "follow_up"` with another account's contact id: stored as `compose`.
  - An empty subject: `follow_up` goes out as "Following up · Maya Lin"; `compose` stays empty.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement.** Honour `follow_up` only when `contactId` is this user's contact and one of the To addresses is theirs (primary or identity). Otherwise use `compose`.
- [ ] **Step 4: Run it, plus** `smoke-email-sends` and `smoke-action-input-sending`. Expected: pass.
- [ ] **Step 5: Commit** `feat(composer): follow-ups sent from the composer stay follow-ups`

### Task 7: "Mark as sent", with a real Undo

**Files:**
- Create: `src/lib/follow-up-touch.ts`
- Modify: `src/lib/radar/actions-core.ts:142-164`, `src/lib/job-changes.ts:65`, `src/actions/reminders.ts:779`, `src/lib/reminder-input.ts`
- Test: `scripts/smoke-toast-undo.ts`, `scripts/smoke-action-input-reminders.ts`

**Interfaces:**
- Produces:

```ts
// radar/actions-core.ts: now reports what it changed, so it can be put back
export type ReachedOut = { recommendationIds: string[]; suggestionIds: string[] };
export async function markContactReachedOutForUser(userId: string, contactId: string, at: Date): Promise<ReachedOut>;
export async function undoContactReachedOutForUser(userId: string, done: ReachedOut): Promise<void>;

// follow-up-touch.ts: no request needed, so a smoke can run it
export type TouchSnapshot = { interactionId: string; reachedOut: ReachedOut; cleared: ClearFollowUpSnapshot };
export async function completeTouchForUser(userId: string, contactId: string, o: { channel: FollowUpTouchChannel; notes?: string }): Promise<{ remindersClosed: number; snapshot: TouchSnapshot }>;
export async function undoTouchForUser(userId: string, s: TouchSnapshot): Promise<{ restored: boolean }>;

// actions/reminders.ts
export async function completeFollowUpWithTouch(contactId, rawOptions): Promise<{ ok: true; remindersClosed: number; snapshot: TouchSnapshot }>;
export async function undoFollowUpTouchAction(raw: TouchSnapshot): Promise<{ restored: boolean }>;
```

- [ ] **Step 1: Write the failing checks** in `smoke-toast-undo.ts`: a contact with an older interaction, two pending reminders, a due follow-up, a pending Radar card and a pending `job_change_congrats` suggestion.
  - `completeTouchForUser(…, { channel: "linkedin_message", notes: "Hi" })` returns `remindersClosed === 2`; there is a new outbound interaction holding "Hi"; the card is `accepted`; the suggestion is `dismissed`.
  - `undoTouchForUser` puts back all of it: both reminders pending, due date exact, interaction gone, `lastInteractionAt` back to the older one, card `pending`, its `accepted` feedback row gone, suggestion `pending`.
  - A second Undo returns `restored: false` and does not throw.
  - A snapshot naming another account's interaction, or one of this account's that isn't a `follow_up` for that contact, deletes nothing.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement**, moving the body of `completeFollowUpWithTouch` (with its comments) into the new file. Delete the interaction through `deleteInteractionForUser`, which already walks `lastInteractionAt` back. Leave a card alone if a newer one for that person took its place, as `restoreRecommendationForUser` does.
- [ ] **Step 4: Run it, plus** `smoke-follow-up-actions`, `smoke-awaiting-reply`, `smoke-activation-events`, `smoke-action-input-reminders`. Expected: pass. If `smoke-activation-events` looks for this code in `reminders.ts`, point it at the new file.
- [ ] **Step 5: Commit** `feat(composer): undo for mark as sent`

### Task 8: What each send row can do

**Files:**
- Create: `src/lib/email/send-choices.ts`
- Modify: `src/lib/outreach-channels.ts:4-22`
- Test: `scripts/smoke-composer-rules.ts`

**Interfaces:**
- Consumes: Task 1's results; `SendCapability`, `MailboxId` from `src/lib/email/sender.ts`; `ComposePeople`
- Produces:

```ts
export type SendChoice = "gmail" | "outlook" | "open_gmail" | "open_outlook" | "open_mail";
type WindowChoice = Extract<SendChoice, `open_${string}`>;
/** Measured in Task 1. */
export const WINDOW_SUPPORT: Record<WindowChoice, { works: boolean; cc: boolean; bcc: boolean; maxUrl: number }>;
export type SendRow = { id: SendChoice; label: string; group: "orbit" | "window"; off: string | null };
export function sendRows(i: { capability: SendCapability; people: ComposePeople; files: number; replying: boolean }): SendRow[];
export function pickSendChoice(rows: SendRow[], remembered: string | null, defaultMailbox: MailboxId | null): SendRow | null;
export function windowLink(choice: WindowChoice, m: ComposePeople & { subject: string; body: string }): { url: string; copyBody: boolean };
export const SEND_CHOICE_KEY = "orbit:send-choice";
```

- [ ] **Step 1: Write the failing checks**
  - Labels: "Send from Gmail", "Send from Outlook", "Open in Gmail", "Open in Outlook", "Open in my mail app".
  - Gmail connected: `pickSendChoice(rows, null, "gmail")` is `gmail`. Nothing connected: `open_gmail`.
  - `remembered: "outlook"` with Outlook not connected falls back to the default, never to a row that is off.
  - One file and no mailbox: all three window rows are off with "Can’t carry attachments", and the pick is `null`.
  - Replying: window rows are off with "Can’t continue a thread".
  - A Bcc, where `bcc` is false: that row is off with "Can’t carry Bcc". The same for Cc.
  - Daily limit reached: the Orbit rows are off with "You’ve reached today’s email limit"; the window rows are on.
  - `windowLink("open_gmail", …)` with body `a & b + c\n\né` parses back through `new URL(url).searchParams` to exactly that body, To and subject.
  - A body whose link passes `maxUrl` gives `copyBody: true`, with To and subject still in the link and no body.
  - `buildMailtoUrl` and `buildSmsUrl` encode a space as `%20`, never `+`.
- [ ] **Step 2: Run it.** Expected: FAIL. The last check fails today: both builders use `URLSearchParams`, which writes a space as `+`, and mail apps show it as "Hi+Maya".
- [ ] **Step 3: Implement.** Fix the two shared builders with `encodeURIComponent` rather than writing new ones (Outreach uses them too), add `cc` and `bcc` to `buildMailtoUrl`, and use the contact page's `sms:{number}?&body=` form, which works on both iPhone and Android. If Task 1 found no cut-off, `maxUrl` is 8000.
- [ ] **Step 4: Run it.** Expected: pass.
- [ ] **Step 5: Commit** `feat(composer): send choices and filled-in links`

### Task 9: The window

**Files:**
- Modify: `src/lib/compose-events.ts`, `src/components/email/compose-dialog.tsx`, `compose-host.tsx`, `compose-button.tsx`, `recipient-field.tsx`, `src/lib/tour/tour-anchors.ts:103,109`, `src/components/contacts/contact-edit-sheet.tsx`, `e2e/ai-stub-server.mjs`, `e2e/10-cosmo.spec.ts:405`
- Create: `src/components/email/use-compose-attachments.ts`, `compose-revise.tsx`, `send-menu.tsx`, `e2e/12-composer.spec.ts`
- Delete: `ScheduleMenu` from `schedule-menu.tsx` (keep `SchedulePicker`)

**Interfaces:**
- Consumes: everything from Tasks 3 to 8
- Produces:

```ts
export type ComposeRequest = {
  contactId: string | null;
  to?: string[]; subject?: string; body?: string; replyTo?: string; fresh?: boolean;
  attachments?: { filename: string; size: number; pathname: string }[];
  channel?: ComposeChannel;
  /** The line under the heading. */
  reason?: string;
  /** Fills "What's this about?". */
  about?: string;
  /** Write a draft on open. Only for the rows marked Yes in the spec. */
  draft?: boolean;
  stored?: StoredDraft;
  reminderId?: string;
  origin?: "compose" | "follow_up";
  onSent?: () => void;
  onUndone?: () => void;
};
export function preloadComposer(): void; // compose-host.tsx
// RecipientField gains onPick?: (person: ComposeRecipient) => void
```

- [ ] **Step 1: Teach the AI stub to draft.** When the system prompt has "You draft warm, specific follow-up messages", count it and reply with `{ purpose, subject, body }`: `Hi, stub draft {n}. How is the new role going so far?` for a draft, `Hi, short one.` when the prompt has "noticeably shorter", `Hi, so good to hear from you.` when it has "warmer". Add `GET /calls` returning `{ "drafts": n }`.
- [ ] **Step 2: Write the failing browser tests** in `e2e/12-composer.spec.ts`. Contacts are made through `/contacts/new` with the details each case needs. `calls()` reads `/calls`.
  - *Opening is free.* Press "Message" on a profile. A dialog named "Message {name}" opens with focus in "What’s this about?", and `calls()` has not moved.
  - *Undo.* "Draft it", Shorter, type " by hand", Warmer, Undo, Undo. The message reads "Hi, short one. by hand" after the first Undo and "Hi, stub draft…" after the second.
  - *One press, one draft.* Double-click "Draft it": `calls()` goes up by one. Start a draft on Email, switch to LinkedIn before it lands: the draft is on Email.
  - *A failed revision changes nothing.* Make the stub fail once: the text is unchanged and the reason shows under the buttons.
  - *Nothing connected.* The main button says "Open in Gmail". With `window.open` stubbed, the captured link holds To, subject and message but not Orbit’s signature, then the footer asks "Did you send it?". "Not yet" brings the button back with the text intact.
  - *Blocked window.* `window.open` returns `null`: an "Open Gmail" link shows, and nothing asks whether it was sent.
  - *LinkedIn.* "Copy and open LinkedIn" copies the text and opens the profile. With the clipboard refusing, nothing opens and the text is selected. At 601 characters the count is red and the button asks first.
  - *Mark as sent.* The toast says how many reminders closed, the timeline shows the message, and Undo removes it. Text on the other tabs is still there.
  - *No details saved.* The LinkedIn tab says "No LinkedIn profile saved", links to Edit, still drafts, and its button is "Copy message".
  - *Phone (375 by 812).* To is hidden for one person, the window fits the screen, and every button is at least 44px tall.
- [ ] **Step 3: Run** `npx playwright test e2e/12-composer.spec.ts` with no other dev server running in this worktree. Expected: FAIL.
- [ ] **Step 4: Move the attachment code** into `use-compose-attachments.ts` unchanged, then build the window in the spec's order. Points the spec and the tests don't settle:
  - The old "handed content" rule becomes `own`: `subject`, `body` or `fresh` on the request.
  - The "You started this earlier" line's button says "Use the new draft" when Orbit already has one, otherwise "Write a new draft".
  - Guard the draft on open with a ref. React runs effects twice in development, which would buy two drafts.
  - The first "Draft it" on an empty tab passes `reuse: true`. "Draft again" does not.
  - Switching to an empty tab drafts only if this window already drafted or opened with `draft`.
  - While a draft or revision runs, the text is `readOnly` and sending is off. When it lands, one polite live region says so once ("Draft ready", "Message updated").
  - "Send later…" is the menu's last row and opens today's schedule presets. It shows only when a row in the `orbit` group is on. With no mailbox connected, that group holds `ConnectMailboxButton` instead.
  - When `undoText` returns `people`, To, Cc and Bcc go back to them.
  - Undo on either toast (a send, or "Marked as sent") puts the text back as unsent text.
  - `window.open(url, "_blank", "noopener")` always returns `null`, so a blocked window can't be told apart. Open without it, then set `opened.opener = null`.
  - `mailto:` and `sms:` go through `window.location.assign`, so they don't leave an empty tab behind.
  - The "links to Edit" link goes to `/contacts/{id}?edit=1`, which `ContactEditSheet` reads to open itself. Nothing opens that sheet from outside today.
  - Escape in the "Tell Orbit what to change" box closes the box, not the window.
  - Picking a saved person from To in a new message makes them the window's person, so tabs and drafting appear.
  - Over a limit, use `noteStatus(text, limit)` from `chat-draft-block.ts`, with the button asking once before it continues.
  - `recordDraftOutcome` runs once per text used, with surface `follow_up` or `compose` by origin.
  - An AI refusal shows `AiKeyNotice` (`aiDenialFromMessage`) under the buttons; any other failure shows its words there.
- [ ] **Step 5: Rename** the contact page button to "Message", its anchor label to "Message button", and `compose.send`'s to "Send button". Change `e2e/10-cosmo.spec.ts:405` from "New email" to "New message": it asserts absence, so the old name would pass without checking anything.
- [ ] **Step 6: Run** the new spec, `e2e/10-cosmo.spec.ts`, `smoke-cosmo-pointing`, `smoke-cosmo-actions`, `smoke-tap-targets` and `smoke-toast-copy`. Expected: pass.
- [ ] **Step 7: Commit** `feat(composer): one window for email, LinkedIn and text`

### Task 10: The first screens open it

**Files:**
- Create: `src/components/email/use-compose-live.ts`
- Modify: `src/components/contacts/contact-follow-up-section.tsx`, `contact-related-reach-out.tsx`, `src/app/(clerk)/(app)/(main)/contacts/[id]/page.tsx:103,447,536-560`, `compose-button.tsx`, `src/components/chat/voice/voice-engine.tsx:632`, and any file the source check in Step 1 names
- Test: `e2e/12-composer.spec.ts`, `scripts/smoke-surface-visibility.ts`

**Interfaces:**
- Consumes: `openCompose(ComposeRequest)`
- Produces: `useComposeLive(): boolean`. `ContactFollowUpSection` takes `details: ChannelDetails` in place of `sendOptions` and `phone`, plus `onOpenComposer?: () => void`.

- [ ] **Step 1: Write the failing checks**
  - Browser: in the Follow up section press LinkedIn. The composer opens on LinkedIn, one draft is written, and the reminder presets and keep-in-touch are still on the page behind it.
  - Browser: type into the composer's Email tab, close it, press Email in the Follow up section. The typed text is there under "You started this earlier" and `calls()` has not moved. Press "Write a new draft", then Undo: the typed text is back.
  - Browser: related people, "Reach out", then Email. The sheet closes and "What’s this about?" holds "Ask {name} for an intro or insight related to {subject}".
  - Source: every file in `src` that calls `openCompose(` also mentions `useComposeLive`, `COMPOSE_SURFACE_KEY` or `composeLive`. `voice-engine.tsx` is the one named exception; it already tells the caller when the composer didn't open.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Delete the section's own editor: draft, subject, purpose, send, `openNative`, `markSent`, `smsHref`. Its channel buttons call:

```ts
openCompose({
  contactId, channel, draft: true, origin: "follow_up",
  about: initialIntent ?? undefined,
  reason: dueLabel ? `Follow-up due ${dueLabel}` : undefined,
});
```

  The buttons hide with Compose; the reminder and keep-in-touch parts stay. The page passes the contact's own fields, so the section no longer waits on the mailbox check. Cosmo passes `channel: "email"`.
- [ ] **Step 4: Run them, plus** `e2e/03-contact-profile.spec.ts` and `smoke-behavior-golden`. Expected: pass.
- [ ] **Step 5: Commit** `feat(composer): open it from the contact page and related people`

### Task 11: Check PR 1 and hand it over

- [ ] **Step 1: Run everything:** `npm run typecheck`, `npm run lint`, `npm run test`, `npm run test:unit`, `npm run check:cycles`, `npm run build`, and the whole browser suite. `npm run build` needs environment values in a fresh worktree. Compare any failure with a clean `main` before calling it pre-existing.
- [ ] **Step 2: Look at it** in the demo app at desktop width and 375px, light and dark, beside the [mockups](https://claude.ai/artifact/Ar2RhiQY3JYtudBUx724he): before a draft, drafted, revising, each tab, send menu open, "Did you send it?", over the limit. Do it once with no mailbox and once with a connected one seeded in the local database, so "Send from Gmail" and "Send later…" show. By keyboard only: open, draft, revise, undo, choose a send row, close. Take screenshots for Jason.
- [ ] **Step 3: Check the emergency switch.** Hide Compose in the local database (`appSurfaceFlags`), reload, and confirm no button that opens it is left on a contact page or in the palette.
- [ ] **Step 4: Tell Jason what only he can check:** in production, `/admin/product/plans` must have no saved Compose rule, because a saved rule beats the new default; and one real email sent and undone from his Gmail.
- [ ] **Step 5: Ask before pushing** and opening the PR. Say in it that it touches the contact page, which the Dec 22 UI revision redraws.

---

## PR 2: everything else opens it

### Task 12: Radar

**Files:**
- Modify: `src/lib/radar/types.ts:308`, `src/lib/radar/drafts.ts:132`, `src/lib/radar/analyst.ts:459`, `src/components/radar/recommendation-card.tsx`, `use-recommendation-actions.ts`, `morning-briefing.tsx`, `opportunity-card.tsx`
- Test: `scripts/smoke-radar-run.ts`, `scripts/smoke-radar-analyst-batch.ts`, `e2e/12-composer.spec.ts`

**Interfaces:**
- Consumes: `openCompose`, `preloadComposer`, `useComposeLive`
- Produces: `RadarDraft.subject?: string`; `openRecommendationDraft(rec: RecommendationCardData, actions): void` in `recommendation-card.tsx`, replacing `RecommendationDraftSheet` and the `draftOpen` state

- [ ] **Step 1: Write the failing checks.** Both writers store the email's subject and store none for LinkedIn. In the browser: a card with a stored draft shows it with no AI call; a card without one opens with its reason in "What’s this about?" and no AI call; marking it sent folds the card away and Undo brings it back.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Each card calls:

```ts
openCompose({
  contactId: rec.contactId, origin: "follow_up",
  reason: `From Radar: ${leadReason(rec.reasons)?.label ?? "worth a message"}`,
  about: draftIntent(rec),
  stored: rec.draft ? { ...rec.draft, subject: rec.draft.subject ?? congratsSubject } : undefined,
  onSent: actions.hide, onUndone: actions.unhide,
});
```

  `congratsSubject` is today's "Congrats on {company}" (or "Congrats on the new role") for a job move, otherwise undefined. The opportunity card passes its intro request as `about` and `For an intro to {name}` as `reason`. The `radar.draft` anchor and the draft shortcut stay.
- [ ] **Step 4: Run them.** Expected: pass.
- [ ] **Step 5: Commit** `feat(composer): open it from Radar`

### Task 13: Lists and reminders

**Files:**
- Modify: `src/components/follow-up/easy-follow-up.tsx`, `src/components/contacts/contacts-list.tsx:276,664,694-702,1342-1420`, `src/components/reminders/reminder-card.tsx`, `reminder-detail-pane.tsx`, `src/actions/reminders.ts:872`
- Test: `e2e/12-composer.spec.ts`

**Interfaces:**
- Consumes: `openCompose`, `preloadComposer`, `useComposeLive`, `channelFromWords`
- Produces: `EasyFollowUp` loses `embedDraftSheet`; `onFollowUpClick` now runs just before the composer opens, so the contacts list can close its popover

- [ ] **Step 1: Write the failing browser tests**
  - "Follow up" from a contacts row, from the dashboard's Due follow-ups and from the graph's side panel opens the composer with no AI call. The contacts row's popover is closed.
  - "Draft follow-up" on a reminder titled "Ask Ada about the role on LinkedIn" opens on LinkedIn, says `From your reminder “Ask Ada about the role on LinkedIn”`, and writes one draft. Closing and pressing it again writes no second one.
  - With unsent text for Ada on that tab, pressing "Draft follow-up" shows the unsent text and makes no AI call.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The card and the pane both call:

```ts
openCompose({
  contactId, reminderId, draft: true, origin: "follow_up",
  channel: channelFromWords([title, description]) ?? undefined,
  reason: `From your reminder “${title}”`,
});
```

  Remove the read-only draft blocks and the now unused `draftFollowUpResponse`.
- [ ] **Step 4: Run them, plus** `e2e/11-reminders-backlog.spec.ts`. Expected: pass.
- [ ] **Step 5: Commit** `feat(composer): open it from lists and reminders`

### Task 14: Delete the old editors, check PR 2, hand it over

**Files:**
- Delete: `src/components/follow-up/follow-up-draft-sheet.tsx`, `follow-up-draft-sheet-lazy.tsx`, `follow-up-draft-composer.tsx`, `draft-purpose-row.tsx`, `scripts/smoke-draft-purpose.ts` (its cases are in Task 4)
- Modify: `src/actions/contacts.ts:1831-1925` (remove `getContactFollowUpSendOptions` and `sendContactFollowUpEmail`: a server action nothing uses is still a public endpoint), `scripts/smoke-contact-brief.ts:288-290`, `scripts/smoke-behavior-golden.ts` and its fixture, `scripts/run-smoke.ts`
- Keep: `draftContactFollowUp`, which chat still calls

- [ ] **Step 1: Check open work first.** [#778](https://github.com/jasonpereira518/orbit/pull/778) edits the sheet being deleted. If it is still open, tell Jason before going on.
- [ ] **Step 2: Delete**, then search `src`, `scripts` and `e2e` for each deleted name. Expected: no matches.
- [ ] **Step 3: Replace the contact-brief check** that read the old sheet. The rule it guards (opening a person starts no model call) is now the "Opening is free" browser test; leave a one-line comment pointing there.
- [ ] **Step 4: Run everything** as in Task 11, Step 1. In the golden fixture, only the removed action's entry may change.
- [ ] **Step 5: Walk the spec's "Who opens it" table** row by row, on desktop and at 375px, light and dark: right person, reason, tab, and drafts only on the Yes rows. The chat row is not in this PR.
- [ ] **Step 6: Commit** `refactor(composer): remove the old follow-up editors`, then **ask before pushing** and opening the PR.

---

## Where each "Done when" is proven

| Spec line | Task |
|---|---|
| Every row opens the composer correctly | 10, 12, 13, 14 (chat: PR 5) |
| "No" rows make no AI call | 9, 12, 13 |
| Shorter, hand edit, Warmer, Undo twice | 3, 9 |
| Reminders close only after the email goes out | 6 |
| Unsent text survives "Draft follow-up" | 10, 13 |
| Free can do everything paid can | 2 |
| Switched off, no button is left | 10, 11 |
| "Mark as sent" on LinkedIn logs, clears and closes | 7, 9 |
| No mailbox connected, still sendable | 8, 9 |
| Existing smokes pass | 11, 14 |
| Own-words and copying lines | the voice engine's plan |

# One composer, in your voice

**Status:** approved by Jason on Dec 22, 2026. Nothing is built yet.
**Mockups:** [Orbit composer mockups](https://claude.ai/artifact/Ar2RhiQY3JYtudBUx724he) (private). Code facts were read from `origin/main` at `e7648549e` on Dec 22, 2026.

## Why

Orbit can draft a message in many places, and each place has its own editor with different abilities. Compose can send, schedule and attach, but you can't tell it what the email is about. The follow-up sheet has a purpose line but no scheduling. A reminder shows a draft you can only copy. None of them can revise a draft: you take it, retype it, or start over.

The drafts also only half sound like you. The model gets a description of your writing (600 characters at most) and, apart from your history with that one person, never sees a message you wrote.

Jason asked to refine three things: the workflow and UI for drafting a message, the engine that matches his writing style, and the way messages go out through Gmail, Outlook and browser use.

## Decisions

**Jason's:**
- One composer, instead of improving each editor in place (Dec 22).
- The whole composer is free on every plan, including attachments, scheduling, Cc/Bcc and thread replies (Dec 22, see Plans).
- Still standing from earlier work: no em or en dashes, exclamation marks or flattery, enforced in code. LinkedIn notes stop at 200 characters. Outlook uses `Mail.Send` only, never `Mail.ReadWrite`. Learning from edits is silent, and visible and removable under "How I like things written". Every plan can send, within the daily caps.

**Proposed here and approved with the document:**
- Drop the browser agent (see Sending).
- With people you know, length and sign-off follow your habits. This bends the Nov 13 rule that every email ends with your full name (see Habits).
- Everything marked *My call*.

## Goals

1. One place to write to someone by email, LinkedIn or text, opened from anywhere with the person and the reason filled in.
2. Change a draft by asking, without losing your own edits.
3. Drafts that read like messages you wrote, proven by a test before they ship.
4. A way to send even with no mailbox connected.

**Not goals:** campaigns and their preview dialog, recruiter emails, MCP tools, the Chrome extension, writing to several people with a separate message each, and new mailbox permissions.

**This has failed if:**
- Orbit starts imitating its own drafts and calls that your voice.
- A draft repeats a sentence or a fact from a message you sent someone else.
- Opening the composer costs an AI draft nobody asked for.
- Something an old editor could do is gone and nobody decided that.

## Approaches

| | What it is | Trade-off |
|---|---|---|
| **1. One composer (picked)** | Grow today's Compose window into the one place to write. Other screens open it. | Touches the most screens. The chat part waits for open PRs. |
| 2. Improve in place | Keep every editor. Upgrade only the engine and Compose. | Quickest, but the scattered workflow stays, and each new ability is built several times. |
| 3. Write inside Gmail and LinkedIn | A drafting box in the Chrome extension. | No phones, and the extension's revision is still seven open PRs. |

The Nov 13 format spec turned down one shared draft *generator* because there was no test to catch regressions. This design doesn't reopen that. Follow-ups, Compose, reminders and Radar already share `draftFromContext`. Outreach and recruiter drafts keep their own generators.

## The composer

It grows out of `src/components/email/compose-dialog.tsx` and still opens by event through `openCompose` (`src/lib/compose-events.ts`).

```
Message Priya Raman                                       x
From your reminder "Check in with Priya"
To  Priya Raman  Cc/Bcc             [Email] LinkedIn  Text
What's this about?  ask how the new role is going  [Draft again]
-----------------------------------------------------------
Your first month at Blue Cross
Hi Priya, ...

Sounds like 3 messages you wrote to people you know well. See them
[Shorter] [Warmer] [More direct] [Tell Orbit what to change]  Undo
-----------------------------------------------------------
Attach                                  [Send from Gmail | v]
```

**Heading.** "Message {name}", then one line saying why it opened. No line when there is no reason. With no person yet: "New message".

**Channel tabs.** Email, LinkedIn, Text, drawn with `SegmentedTabs`.
- The tab it opens on: the one the opener asked for, else the one your unsent text was left on, else the one you last used with this person (`channelFromHistory`), else the first one they have details for, in the order email, LinkedIn, text.
- An opener whose text is your own, such as a reminder, reads the channel from it (`channelFromWords`) and asks for that tab. Orbit's own words never pick one.
- A missing email, profile or phone number doesn't hide the tab. It says what is missing and links to the contact's edit form.
- LinkedIn and Text need exactly one saved contact in To. With nobody, a typed address, or several people, only Email shows.
- Each tab keeps its own text. Switching never loses anything.

**What's this about?** One line that replaces today's hidden `intent` and the separate purpose row.
- The opener fills it when it knows the reason.
- If it is empty when a draft is written, it shows the purpose Orbit picked.
- Once you type in it, your words are the purpose and are used as given.

**When a draft costs something.** Opening the composer never calls a model on its own. A draft is written when:
- you press "Draft it" ("Draft again" once there is one);
- you opened it from a row marked Yes under "Who opens it";
- you switch to an empty tab after already asking for a draft in this window, as the follow-up sheet does today.

A draft Orbit already has (Radar's overnight one, or a stored one for the same context) shows at no cost.

**Unsent text.** Kept per person on the device, as today, now for each tab. It must never be lost to a new draft:
- Opened with nothing of its own, the composer restores the unsent text, as today.
- Opened to draft, or with a draft Orbit already has, it shows your unsent text and drafts nothing. A line says "You started this earlier" and offers the new draft instead. Undo brings yours back.
- Edit on a pending send, a meeting recap and Cosmo show their own content first, as today. Your unsent text is one Undo away. Today it is overwritten.

*My call* on all three.

**Changing a draft.** Shorter, Warmer, More direct, and "Tell Orbit what to change", which opens a box for your own words.
- Each works on the text on screen, including your edits. It doesn't start from scratch.
- It may use the instruction and what Orbit already knows about this person, and adds no other facts.
- The first three change only the message. Your own words may change the subject too.
- The format rules and hard bans apply to the result.
- While it works, the text stays readable and can't be edited. If it fails, the text is unchanged and the reason shows under the buttons.
- Undo goes back one step at a time, through revisions and "Draft again", for as long as the window is open. It brings back your own edits as they were. After closing, one step is kept for each message: the last text you had a hand in before Orbit replaced it.

**The voice line.** It says what the draft was modelled on (see The engine):

| What Orbit used | The line |
|---|---|
| Your messages | "Sounds like 3 messages you wrote to people you know well. See them" |
| Only the description | "Follows the writing style Orbit learned. See it" (opens "How I like things written") |
| Neither, or you turned style off | No line |

"See them" shows each message with who it went to, the channel and the month. The words after "wrote to" match the group: "people you know well" only when every example went to someone in the inner or middle ring, otherwise "other people".

**Length.** LinkedIn and Text show a count ("235 of 600", "104 of 160"). Over the limit, the count turns red and the button asks before continuing, as chat's note editor does today. A LinkedIn connection note uses 200 instead of 600 when the opener says it is a note.

**Phones.** Same order, as a sheet from the bottom, with 44px targets. The heading already names the person, so To appears only when there is more than one recipient, nobody yet, or an address that isn't theirs. Cc/Bcc sits behind the heading.

**Look.** `docs/brand.md` rules: tokens only, `DialogFooter` band, sentence case. Light and dark. The mockups show light only.

**Keyboard and screen readers.** Focus starts in the first empty field, then the message. A finished draft or revision is announced once. Every control works by keyboard.

## Who opens it

| From | Today | After | Drafts right away |
|---|---|---|---|
| Contact page, Email button | Compose | "Message" button | No |
| Contact page, Follow up section | Its own three-channel editor | Keeps the reminder date and keep-in-touch parts. The channel buttons open the composer on that tab | Yes, as today |
| Related people, reach out | The same section inside a sheet | The sheet stays. Its channel buttons open the composer with the intro reason filled in | Yes, once you pick a channel, as today |
| Contacts list and Easy follow-up | Follow-up sheet | Composer | No |
| Radar cards | Follow-up sheet, with the overnight draft if there is one | Composer, with that draft loaded or the card's reason filled in | No |
| Reminders, card and detail pane | A read-only draft to copy | Composer, reason from the reminder | Yes |
| Command palette, meeting recap, Edit on a pending send | Compose | Unchanged | No |
| Cosmo "write an email" | Compose, empty | Unchanged: opens on Email, empty, never drafts | No |
| Chat | An editable draft inside the answer, and a send dialog | The draft inside the answer stays. Its send button opens the composer in place of the dialog (last PR) | No, already written |

Many Radar cards have no overnight draft. Those open with "Draft it" one press away, which costs nothing until pressed, the same as today.

Once nothing opens them, `follow-up-draft-sheet.tsx`, its lazy wrapper, `follow-up-draft-composer.tsx` and `gmail-send-dialog.tsx` are deleted.

## Plans

**Jason's call:** every plan gets the whole composer. Compose is paid by default today (`compose: false` on Free in `src/lib/plans/plan-config.ts`), while the follow-up editors it replaces are free. PR 1 turns `compose` on for Free, so nobody loses anything and there are no locked buttons to design.

- **Limits that stay:** Free can email 40 people in 24 hours and paid plans 200, counting every To, Cc and Bcc. AI drafts use each plan's allowance as they do now. Attachments are still deleted after seven days.
- **Tests and wording to change with it:** `scripts/smoke-plan-rules.ts` expects Compose to be paid. The pricing page never lists it, so its copy stays.
- **Before PR 1 ships:** check that no saved rule in `/admin/product/plans` still limits Compose to paid plans, because a saved rule beats the default. Local development skips plan checks, so this also needs a test that sets the plan to Free.
- **The admin switch that hides Compose** will now turn off every way to write to someone. *My call:* keep it as the one emergency off switch, and have every button that opens the composer hide with it, so none is left doing nothing.

## What must keep working

- **What happens after a send.** Each opener keeps its own origin (`compose`, `follow_up`, `chat`), because origin hooks and lookups depend on it: a sent follow-up clears the due date only once it has really gone, a Radar card closes, and chat still knows a draft was sent. The server checks the origin and never trusts it from the browser.
- **Chat's safety check.** A chat draft can only go to the person that answer named. Sending one from the composer still runs chat's own server check against the message and draft it came from. Edits made in the composer save back into the answer, as they do in the answer today.
- **Compose's abilities:** attachments, Cc/Bcc, replying in a thread, scheduling, the 10-second undo, unsent text kept on the device, the daily-cap notice, and a link you didn't write being flagged. The follow-up editors' notice for when AI isn't available comes along too, since Compose has only an error toast.
- **Cosmo and the help tours** find `compose.subject`, `compose.body` and `compose.send` on the page. Those anchors stay. So does `compose.email`, the contact page button that leads to them, under its new label.
- **Radar's stored drafts** hold only a message and a channel, so they gain a subject. One stored without a subject opens with that field empty.
- **Learning from edits.** Orbit's last draft, after any revisions, is compared with what you used. A revision you asked for is not counted as your edit.

**What a send closes** stays as it is today, on every channel and wherever the composer was opened: it clears the person's due follow-up and completes *every* open reminder for them (`clearContactFollowUpForUser`). An email does this only once it has really gone. *My call:* the "Marked as sent" toast says how many reminders closed, because it can include ones about something else.

## The engine

Everything here lives in `draftFromContext` (`src/lib/follow-up-drafts.ts`), so follow-ups, Compose, reminders and Radar's overnight drafts all get it. A revision is the same call with the current text and an instruction added. Drafts that chat writes inside an answer keep today's description only. Pressing "Draft again" in the composer uses the full engine.

### Real examples

Each draft sees up to three messages you wrote to other people.

**Where they come from:**
1. LinkedIn messages you imported and sent (`interactions` with source `linkedin_messages`, direction `out`).
2. Messages sent or marked as sent through Orbit that count as your own words (next section).

**Which three:** same channel first, then the same closeness ring, then newest. One per person, from the last two years, at least eight words, at most 600 characters each. Messages to the person you are writing to are left out, because the model already sees that history.

**Cleaning:** the same as the style profile's samples (no quoted replies, signatures, addresses, links or phone numbers), and the recipient's name becomes a placeholder. They are fenced as data, like every other text from outside the prompt.

With none, the draft falls back to the description, as today.

### Your own words

A message you sent may really be an Orbit draft. If those counted as your writing, Orbit would learn its own voice and drift further from yours with every message. **Nothing stored today tells the two apart.** So:

- When a message leaves by any route (sent, copied, opened in another app, marked as sent), Orbit works out whether it is in your own words.
- It is, if Orbit drafted nothing for it, or if at least half of its words were not in Orbit's last draft. *My call on half.*
- If it isn't, Orbit keeps a fingerprint: one-way hashes of its word runs, never the text. That catches the same message when it comes back in a LinkedIn import or your sent mail, even if nobody answered "Did you send it?".
- Chat, Compose, follow-ups and outreach already report sent and copied drafts to `recordDraftEdit` (`src/lib/draft-edits.ts`), so the fingerprint is taken there, whether or not learning from edits is on. Mail sent by MCP or recruiter tools never counts as your own words.
- Between joining Orbit and this recording starting, nobody can tell. Imported LinkedIn messages from that gap are never used. Ones from before your account existed always can be, and later ones can if they match no fingerprint.

**What this means at launch:** the examples will be LinkedIn messages from before you joined Orbit, even for email. Email examples build up once recording is on and you write your own. Someone who never imported LinkedIn gets today's description until then.

### No copying

Orbit has seen models repeat example sentences from a prompt word for word, which is why its prompts never quote examples today. Real messages carry a second risk: a fact about one person turning up in a message to another. The prompt will say the examples show style only, and code will check for:

- six or more words in a row shared with an example (greetings and sign-offs aside), or
- a name that appears in an example and nowhere in this person's own context.

Either one throws the draft away and writes it once more. `draftWithFormat` already allows one retry, so a draft still never costs more than two calls. Two rules keep that safe:
- Any retry, whatever caused it, is written without examples, so the second draft can't copy one.
- If that retry fails, a draft that copied is not shown. The person sees the usual "couldn't draft" message. (Today a failed retry keeps the first draft, which stays right for format problems.)

The voice line then says what was really used.

### Habits

For someone in the inner or middle ring:
- **Length** follows your examples from the same channel when there are at least two, between 15 and 150 words for email. Otherwise today's 40 to 90 words stays. LinkedIn messages never set the length of an email.
- **Sign-off** follows yours when at least two of the email examples sign off the same way. Otherwise your full name stays.

Everyone else keeps today's format. The hard bans apply to everyone. Since early examples are LinkedIn messages, emails keep today's length and sign-off at first.

### Keeping the description fresh

Today it is built once and changes only when you press Refresh.
- After a draft, if the description is more than 60 days old and a mailbox can be read, Orbit rebuilds it in the background.
- One you edited by hand is never replaced on its own. That needs a mark which doesn't exist yet, so descriptions from before the mark are left alone until you press Refresh.
- The twenty samples leave out mail Orbit sent that wasn't in your own words, and anything matching a fingerprint.

### Turning it off

Turning off the writing style under "How I like things written" also stops the examples and the refresh. Today that button appears only once a description exists, so it must now show for anyone who has examples too.

### The test

`scripts/eval-draft-format.ts` checks format, not voice. A new check decides whether examples ship:

1. **By script.** The same cases drafted with and without examples, for an invented sender with a strong style. It compares length, greeting and sign-off with messages held back, runs the copying check, and asks a judge model which draft is closer, with the order shuffled. It can also read a private file of real messages, which is never committed.
2. **By Jason.** Ten pairs from his own messages, unlabelled, picking the one that sounds more like him.

Examples ship only if he picks the version with examples at least seven times out of ten, the judge agrees at least 60% of the time, nothing is copied, and every format check still passes. *My call on the numbers.* If it fails, the composer still ships with today's description.

## Sending

The arrow beside the send button lists every way out:

| Group | Choices | What happens |
|---|---|---|
| Orbit sends it. Undo for 10 seconds. | One row per connected mailbox that can send | Today's outbox |
| Opens filled in. You press send. | Open in Gmail, Open in Outlook, Open in my mail app | A new tab or app with To, Cc, subject and message filled in |
| | Send later… | Today's schedule menu, for a connected mailbox only |

- The button starts on your default mailbox from settings. With none connected it starts on "Open in Gmail", and the first group offers to connect Gmail or Outlook.
- It remembers your last choice on that device.
- "Open in my mail app" is the `mailto:` link the contact page has today, kept so Apple Mail users lose nothing.
- The filled-in windows can't carry attachments or continue a thread. With either, those rows are off and say why.
- Orbit's plain-text signature is left out of filled-in windows, since the mailbox adds its own.

**LinkedIn.** "Copy and open LinkedIn" copies the text and opens their profile. You paste and send. If copying fails, nothing opens and the text stays selected.

**Text.** "Open in Messages" uses the `sms:` link the contact page has today.

**After anything Orbit didn't send itself,** the footer asks "Did you send it?" with "Not yet" and "Mark as sent". Marking it logs the message and closes what a send closes, as `completeFollowUpWithTouch` does today. Undo is new here: it reopens all of that, removes the logged message and brings back the Radar card. The existing helper (`undoClearContactFollowUpForUser`) restores only the reminders and the due date. Closing without answering logs nothing and keeps the text on the device.

### Why no browser agent

Jason asked for browser use. The filled-in windows cover email without one. For LinkedIn, its [rules](https://www.linkedin.com/help/linkedin/answer/a1341387/prohibited-software-and-extensions?lang=en) ban extensions and bots that automate activity, and an account can be restricted for it. That risk falls on the person's own account, for the sake of one paste. The "OpenAI Browser Use" prompt in the unreleased Outreach page has the same problem. It is outside this work, but should be settled before Outreach is released.

### Check first: do the filled-in windows work?

The Gmail and Outlook links are not officially documented. Before the menu is built, test them while signed in, with a personal and a work account, a long message, accents, line breaks and an ampersand.

- **Gmail:** `https://mail.google.com/mail/?view=cm&fs=1&to=&su=&body=`
- **Outlook:** `https://outlook.office.com/mail/deeplink/compose?to=&subject=&body=`. People report fields dropped on outlook.live.com, and spaces turned into "+" when signed out.

**Results, Dec 22, 2026.** Nothing was sent, and no test draft was left behind.

| Link | Tested with | What arrived | Longest message |
|---|---|---|---|
| Gmail | A personal account | To, Cc, Bcc, subject and message, all intact: accents, `&`, `+`, `#`, `%` and line breaks | 4,000 characters arrived whole. The limit is on the link, not the message: 8,000 characters of link open, 8,300 show a "Bad Request" page instead of Gmail |
| Outlook | Not tested, at Jason's request | Unknown | Unknown |
| Mail app (`mailto:`) | Not tested here. It is a web standard, and the app uses these links today | To, Cc, Bcc, subject and message, by the standard | Orbit stops at 2,000 characters of link, a common limit for mail apps |

So "Open in Gmail" is offered, with Cc and Bcc, up to 7,000 characters of link. "Open in Outlook" is left out. Sending from a connected Outlook mailbox is not affected.

If the Gmail or Outlook link fails or is untested, its row is left out and "Open in my mail app" covers it. If a message is too long for the link, Orbit fills in To and the subject, copies the message, and says so.

One thing to accept: with these links, the message text stays in the browser's history on that device.

## Privacy and terms

`/privacy` says Orbit reads about twenty sent emails "once" and never stores them. Before examples or the automatic refresh are turned on, it needs to say:
- a few of your own past messages, including imported LinkedIn ones, go to the AI provider when Orbit drafts to someone else;
- the description is rebuilt from sent mail about every 60 days;
- Orbit records whether a message was in your own words, and keeps a fingerprint of drafts you used unchanged.

Any change to `/privacy` has to move `TERMS_VERSION`, which asks everyone to accept again. So all of this goes live together, in one update. *My call:* that means recording starts with PR 4, not earlier, and email examples start building later. The other choice is recording from PR 1 and asking everyone twice. Google's verification review is comparing the privacy page with the app, so `docs/google-verification.md` changes in the same PR. **When it merges is Jason's call.**

No email text is stored that isn't stored today, and no new Google or Microsoft permission is asked for.

## Order of work

| PR | What | Waits for |
|---|---|---|
| 0 | Test the filled-in windows (no code). Done for Gmail on Dec 22; Outlook left out | A signed-in Gmail |
| 1 | The composer: tabs, reason line, revisions, send menu, "Did you send it?", free on every plan. Opens from the contact page, related people and everywhere Compose opens today | PR 0 |
| 2 | The other openers: contacts list, Easy follow-up, Radar, reminders. Delete the old sheet | PR 1 |
| 3 | Own-words recording, examples, copying check, habits and the voice test, all switched off | PR 1 |
| 4 | Voice line, automatic refresh, privacy and terms. Recording and examples switched on | PR 3 passing the test, and Jason's timing |
| 5 | Chat | PR 1, and [#773](https://github.com/jasonpereira518/orbit/pull/773), [#839](https://github.com/jasonpereira518/orbit/pull/839), [#841](https://github.com/jasonpereira518/orbit/pull/841) |

**Overlaps to watch:** [#778](https://github.com/jasonpereira518/orbit/pull/778) edits the follow-up sheet that PR 2 deletes. [#856](https://github.com/jasonpereira518/orbit/pull/856) edits the outbox PR 3 adds a field to. The Dec 22 UI revision redraws the contact page, reminders and dashboard, and its "Write to someone" button should open this composer. PR 3 needs a schema version. `main` is at 263, so take the next free number when merging.

## Done when

- Every row in "Who opens it" opens the composer with the right person, reason and tab, on desktop and at 375px, in light and dark.
- Opening it from a "No" row makes no AI call.
- Shorter, then a hand edit, then Warmer, then Undo twice returns the original draft, and the hand edit is there after the first Undo.
- An email sent from a reminder closes that person's reminders only after it goes out. Undoing the send leaves them open.
- Unsent text for someone survives pressing "Draft follow-up" on their reminder.
- A Free account can do everything a paid one can in the composer, up to its own limits.
- With Compose hidden by the admin switch, no button that opens it is left on screen.
- "Mark as sent" on LinkedIn logs the message, clears the follow-up and closes the Radar card.
- An unedited Orbit draft never appears as an example, even when it was copied, pasted into LinkedIn, never marked as sent, and imported later.
- A draft made to repeat an example is caught and rewritten without examples.
- With no mailbox connected, a drafted email can still be sent.
- The existing draft, outbox, surface and toast smokes pass.

## Left to the builder

How the composer splits into files, column names, where the own-words mark and fingerprints are stored and how closely one must match, how openers hear that something was sent, prompt wording, how names are found for the copying check, the invented sender and cases for the voice test, and the exact behaviour of today's stored drafts per tab.

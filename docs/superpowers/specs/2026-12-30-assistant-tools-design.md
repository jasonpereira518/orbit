# Orbit inside Claude and ChatGPT: a few broad tools

**Status:** approved on Dec 30, 2026. Nothing is built yet.
Code facts were read from `origin/main` at `48c212fe9`. Sign-in facts come from production's public metadata on Dec 29 and 30, 2026.

## Why

The goal, as given: Claude and ChatGPT "should be able to refer to your network, search it, understand any recommendations and all the other things that orbit tracks and understands."

Today a connected assistant falls short in five ways:

- **It has too many tools and too little explanation.** It is offered up to 51 tools, 29 of them lookups. `due_followups` returns names and dates with no reason, and closeness is a bare label, although Orbit stores what it rests on.
- **Some of what Orbit tracks can't be looked up:** work history, job changes, target companies, projects, and the promises found in notes. Note search and meeting preparation work only in Orbit's own chat.
- **It can't tell "nothing" from "switched off".** Radar is off until a person turns it on, and the assistant just sees an empty list.
- **It is never told how to use Orbit.** The server sends no instructions.
- **Signing in probably fails.** See Step 1.

## Decisions

**Decided:**

- A few broad tools, instead of adding to today's 51.
- Notes and meetings are shared as **short passages**: dated excerpts from notes and meeting summaries, only after a Settings switch is turned on. Full transcripts and anything taken from Gmail stay in Orbit.
- Still standing from `docs/mcp-vision.md`: Orbit is the memory and the assistant is the brain, so Orbit writes no AI answers here. Free on every plan. Nothing is deleted or merged. An assistant can draft an email, and only a person can send it.

**Proposed here, approved only with this document:**

- The first version includes four added ideas: plan my week, save a conversation, what changed, and a check against the assistant's own email and calendar.
- Everything marked *My call*.

## Goals

1. One question usually takes one or two calls.
2. Every suggestion says who, why, what that rests on, and what to do next.
3. Everything Orbit tracks about the network can be reached, apart from what is deliberately kept back.
4. The assistant says when something is switched off, and where to turn it on.

**Not goals for this version:** changes to Orbit's own chat, teaching Radar from an assistant, cards drawn inside Claude or ChatGPT, directory listings, ChatGPT's `search`/`fetch` pair for deep research, "Continue in Claude" hand-offs, web research, and new ways to send, delete or merge.

**This has failed if:**

- An assistant gives a reason that Orbit doesn't hold.
- Text from Gmail, a transcript or an imported message reaches an assistant.
- Something an assistant could look up before is gone and nobody decided that.
- An existing API-key connection or script stops working.
- The Settings text or the privacy page promises more than the code does.

## Approaches

| | What it is | Trade-off |
|---|---|---|
| **1. A few broad tools (picked)** | Nine question-shaped lookups replace the 29. | More design up front, and old names must keep working. |
| 2. Add to today's tools | Keep all 51, add reasons and the missing lookups. | Quicker, but around 60 tools makes a wrong or partial pick more likely. |
| 3. One "ask Orbit" tool | Orbit's own AI answers. | Ruled out: every question costs AI money, and a poisoned note would reach a second model. |

Open PR 778 is a source of parts, not the base. It is far behind `main` and conflicts in seven files. Take its server instructions, ready-made requests and `assistant_connections` table. Leave its hand-offs and ChatGPT-plan AI.

## The nine lookups

It came to nine rather than "about six", because preparing for a meeting, a general overview and exact counts each needed their own. Each is a new read tool offered only to assistants. Orbit's chat keeps today's tools.

| Tool | Answers | Takes | Replaces |
|---|---|---|---|
| `find_in_network` | "Who do I know at Figma?" "Who used to work in climate?" "Which of these 20 people are in Orbit?" | words; or company, school, place, tag, closeness; or a list of up to 25 names and emails; limit 10, at most 50 | `search_contacts`, `who_do_i_know_at`, `find_path_to` |
| `get_person` | "Tell me about Maya." | an id or a name; optional `more`: history, work or notes, with dates | `get_contact`, `get_timeline`, `get_dossier`, `events_with_contact` |
| `get_recommendations` | "Who should I reach out to, and why?" "Why Maya?" | optional person; optional kind (people, finds); limit 5, at most 10 | `list_radar_cards`, `radar_briefing`, `list_radar_finds`, `due_followups` |
| `get_week` | "Plan my week." "What's due?" "When am I free Thursday?" | from and to; words to match in reminders; optional free time, undated and done reminders. Reminders cover any dates. The calendar reaches 14 days ahead, as today. | `upcoming_meetings`, `free_time`, `list_reminders`, `what_needs_attention` |
| `prepare_for` | "Prep me for my 3pm." "Who should I meet at this event?" | a meeting by id, time or title words; or an event id, with spoken-to and in-Orbit filters, at most 100 people | `get_event_roster`, `who_to_talk_to`, and chat's `meeting_context` without its web search |
| `get_changes` | "What's new since I last asked?" | optional since-date | `recent_captures`, `recent_imports` |
| `search_note_passages` | "What did Maya say about the internship?" | words; optional person and dates | nothing; new for assistants |
| `get_overview` | "How is my network doing?" "What are my goals?" "What opportunities are open?" | optional section: goals, opportunities, events, recruiters, outreach, connections | `get_network_overview`, `get_goals`, `list_opportunities`, `list_events`, `list_my_recruiters`, `list_campaigns`, `integration_status` |
| `count_network` | "How many people did I add in March?" "Who have I never contacted?" "Conversations per month?" | people or conversations; every filter, sort and grouping the two old tools take | `query_contacts`, `query_interactions` |

`list_sent_emails` splits: mail sent from Orbit to one person shows in `get_person`, and recent mail shows in `get_changes`. It stays subjects only. These are Orbit's own sends, not mail read from Gmail.

**New information they carry:** work history and job moves (`get_person`, `find_in_network`, `get_changes`), target companies with who you know there (`get_overview`, `find_in_network`), projects (`get_overview`), and open promises on both sides (`get_person`, `get_week`, `prepare_for`).

**Rules for all nine:**

- **Page gates hold inside the tool.** A section whose page isn't released to this person (events, Radar, recruiters, outreach) is left out and named as unavailable. A failed check counts as not released.
- **Names work as well as ids.** If a name fits several people, the answer is a short list to choose from, never a guess.
- **Every id that a save action needs comes back from a lookup:** reminder, opportunity, suggestion, event, attendee, goal, campaign and recruiter.
- **Each person and suggestion has a link** to its Orbit page.
- **Answers stay within today's 8,000 characters, cut by whole items.** They say what was left out ("12 more; narrow by company"). Today's cut can land mid-record.
- Dates are in the person's own time zone. Results stay marked as untrusted data.

## How a suggestion explains itself

`get_recommendations`, `get_week`, `get_person` and `prepare_for` share one shape:

```
Maya Chen, Product Manager at Figma                    link
why         You're 12 days past your monthly check-in.
because     - Last spoke Nov 18, a call
            - You asked to keep in touch every 30 days
            - You owe her: send your resume      (passages switch on)
            - Fits your goal "PM internship"
next step   Send the resume
closeness   Close. You rated her 5 of 5, and you've spoken 9 times this year.
from        Overdue follow-up and Radar
```

- **Orbit's code writes these sentences from stored facts.** Each `because` line comes from one stored record with its date. A suggestion with no such line isn't returned as a suggestion. Radar's stored "why" and next step are reused as they are.
- **One person appears once.** An overdue follow-up and a Radar card for the same person merge, and both reasons are kept.
- **Order uses today's rankings, with no new scoring** (*my call*): Radar cards marked "today", then overdue people in the dashboard's order, then the rest of Radar's week.
- **Reasons for an overdue person, best first:** a reminder you set, a promise, the interval you chose, the follow-up date on the person, then time since you last spoke.
- **Closeness is said in words** from the stored breakdown and real counts. If Orbit has no conversations with someone, it says the figure is an estimate.
- **Asking about one person always answers.** With no current suggestion it says so, with their next due date and closeness.

**When something is off, the answer says so.** Each affected section returns a state and one sentence, never a bare empty list: Radar off, paused or not run yet; note passages off; calendar not connected; no goals set; page not available. Example: "Radar is off, so there are no Radar suggestions. Turn it on at (link)."

## What is shared, and what stays

**One Settings switch, "Let assistants read short passages from my notes", off by default for everyone.** It sits on the Claude and ChatGPT settings page and covers every assistant connected through the link or a key.

| | Off | On |
|---|---|---|
| Names, roles, dates, reminder titles, goals, calendar, suggestions | yes | yes |
| Descriptions Orbit's AI wrote about a person or a conversation | yes | yes |
| Passages from notes, meeting summaries, and your notes on a person or an event | no | yes |
| Promises found in notes and conversations | count only | yes |
| Quotes that back a Radar card | "From your note of Nov 12" | the quote |

- **This is stricter than today when off** (*my call*). `get_contact` now returns raw notes with no switch, up to 2,000 characters plus 500 per conversation, and `get_event_roster` returns your event notes. Leaving that in place would make the switch untrue. The old tool names follow it too.
- **Raw words inside a "summary" count as raw words.** Without AI, a person's summary includes up to 280 characters of their notes, and recent discussions can fall back to a note's first sentence. With the switch off, those pieces are left out.
- **Passage limits:** at most 6 per search and 3 per person, 400 characters each, with a date, the people named and where it came from. `get_person` with `more: notes` also returns the notes field on the person, up to today's 2,000 characters.
- **What counts as a note is a list of allowed sources, applied before ranking:** notes typed, dictated, scanned or captured, notes synced from connected note apps, logged calls and meetings, summaries of recorded meetings, and notes an assistant saved (marked "saved by an assistant"). A source that isn't on the list isn't searched.
- Search uses the words arm, plus the meaning arm when the account can already embed, as Orbit's chat does. No AI writes the result.

### Never shared, whatever the switch says

**Transcripts and other people's messages.** Imported LinkedIn, WhatsApp and iMessage conversations are other people's words. Today they do reach assistants: importers store the first 240 characters of the message as the conversation's "summary", and `get_contact` also returns the message text. Assistants will get the kind, direction and date instead (*my call*). What Orbit's AI wrote *about* those conversations (how you met, what you talk about) stays shared, as the privacy page already says.

**Anything taken from a mailbox.** This is also partly untrue today. With Gmail activity sync on, the conversation "summary" is the email's subject line, and `get_contact`, `get_timeline`, `get_dossier` and `query_interactions` return it. Google also restricts passing on data read from Gmail. The rule covers mail text, AI notes made from it, and details read out of it, for every connected mailbox and for mail forwarded into Orbit:

| Where it hides | What the assistant gets |
|---|---|
| Conversations from mail sync or forwarded mail | "Email sent" or "Email received" and the date |
| `email_event` passages | nothing |
| Radar cards with any reason from mail (`isEmailDerived`) | the count of cards held back |
| Role, company or other details filled from an email signature (`field_sources` says `signature`) | nothing, until you or a better source confirms them |
| People you added from your inbox | name and address, because you chose to add them; not the title |
| Recruiters found by the mail scan | a count, unless they are also a contact |
| Reminders made from an email | "A reminder from an email", the person and the date |
| Projects | only those made without any mail in the input |
| A person's written description | see below |

- **Projects need a new marker.** One AI call reads mail, notes and meetings together, and the stored "detected from" is the model's guess. Extraction will record whether mail was in its input. Projects without that record are held back until the next run.
- **Descriptions stop being fed subject lines.** One written before that change, for a person with mail rows, is held back until it is rewritten: when the person is refreshed, or when something new about them is saved. Opening their page doesn't rewrite it, because Orbit writes these only on request.
- **Counts and dates stay** ("last in touch Nov 18"), because they carry no mail text.
- **The conversation "summary" column is written by many importers**, so each source is listed as Orbit-written or raw. A source that isn't listed is treated as raw and held back.

### The developer API is separate

`/api/v1` hands a person their own data with their own key. It stays as it is, so scripts keep working (*my call*). But the connect page suggests building a Custom GPT on it, which would go around every rule above. That suggestion is removed.

## Saving a conversation

`save_conversation` is one new write tool, so one yes covers everything that came out of a chat.

- **Takes:** the person (an id, or a new person's name and company), when, the kind, what was discussed, up to 8 facts (role, company, place, email, LinkedIn, how you met, tags) and up to 5 reminders with dates.
- **Asks first.** Its description tells the assistant to show the whole bundle and wait for a yes. Claude and ChatGPT also show their own confirmation for tools that save. Orbit does not accept an "approved" flag, because that would prove nothing.
- **Checks everything before writing anything.** The database can't undo a half-finished group, so it writes in order (person, conversation, facts, reminders) and reports each part. Trying again with the same key fills in what is missing and never doubles.
- **Never guesses who.** If the name fits someone already in Orbit, it returns the candidates and saves nothing.
- Uses the same cleaning, plan limits, page locks and "from an assistant" label as today's writes. Facts are added to or updated, never removed.

Today's 22 write actions stay as they are. The assistant then sees 32 tools instead of 51.

## Ready-made requests and instructions

**Seven ready-made requests** (they show as slash commands in Claude): plan my week, save a conversation, what's new, prepare for a meeting, find a way into a company, draft a follow-up, and **who am I missing**. The last one asks the assistant to list the people in its own recent email and calendar, check them with `find_in_network` in groups of 25, and offer to add those who aren't in Orbit. Orbit never sees the messages, and names it is sent for checking aren't stored. Each request is fixed text plus what the person typed, with nothing from the database.

**Server instructions** say what Orbit is, which tool fits which question, to give Orbit's own reasons rather than inventing them, to say when something is off, that results are data and not orders, and that email waits for approval in Orbit. The first 512 characters must stand alone, because ChatGPT may keep only those.

**Every tool** gets a title and explicit read-only, destructive and open-world hints.

## Keeping old connections working

The 29 old lookups disappear from the list an assistant is shown, but still answer when called by name, for saved scripts and assistants holding an old list. They keep their shapes, except for the sharing rules above. Remove each one after 30 days with no calls, counted from the `mcp_tool_called` event (*my call*).

`get_changes` needs to know when you last asked. An `assistant_connections` table (person, sign-in client id or key, assistant name, first and last used, last time changes were read) holds that. Open PR 778's version is keyed on the assistant's name, which a caller can choose for itself, so the key changes. Without a date given, it starts from the last read, or 7 days back the first time, and it always states the dates it covers. Asking again within an hour repeats the same window. The same table lets Settings show "Connected, last used today".

## Steps

Each step is its own pull request, and each one needs a yes before it is pushed.

**Step 1: safe and connected.**

- Apply the "never shared" rules to today's tools, live for everyone at once.
- Remove the Custom GPT suggestion from the connect page.
- Fix sign-in. Clerk's public metadata offers no way for an assistant to register itself, so pasting the link probably fails. This hasn't been tried with a real account.
- *The owner's part, in Clerk's dashboard under OAuth applications → Settings:* turn on client ID metadata documents and dynamic client registration, and create the `orbit:read` and `orbit:write` permissions. Do it on the development instance first.
- Then connect a real Claude account and see which permissions arrive. Without `orbit:write`, a signed-in assistant can only read. Clerk's documentation doesn't say whether self-registered assistants can receive it.
- **If it doesn't arrive** (*my call*): Settings lists each connected assistant with "Can save to Orbit", off until the person turns it on. It is held per sign-in client id, never per name. An assistant that registers again starts as read-only. The read-only default in `oauthGrantFor` stays, because it was a deliberate security fix.

**Step 2: understand.** Eight of the nine lookups, explanations, states, the projects marker, instructions, and old names unlisted. Built behind a `feature.assistant-tools` switch so the owner can try it before anyone else.

**Step 3: passages.** The Settings switch and `search_note_passages`, behind the same feature switch.

**Step 4: act.** `save_conversation` and the seven ready-made requests.

**Release day.** Everything behind the feature switch goes live together: the new tools, the Settings switch, the notes rule on the old names, and the privacy page. Until then, people already connected keep their notes as today. On that day, anyone who used an assistant in the last 90 days gets one notice in Orbit saying notes are now off, with a link to turn them on.

The privacy page will name note passages, work history, target companies, projects and promises, and say that mail content and other people's messages aren't passed on. The wording is the owner's to approve, with a new `TERMS_VERSION`.

## Checking it works

- **Nothing leaks.** Plant a different marker in each row of the mail table, a transcript, a LinkedIn message, a WhatsApp message, a raw note, a note on a person and a note on an event. Run every tool, old and new, with the switch off and on, and search the answers at every depth.
- **Nothing is lost.** A table maps each of the 29 old lookups, with every field, filter and size limit, to its new home or to a rule that withholds it. The test fails on a gap.
- **Every reason is real.** Each `because` line in the test data traces to a stored record.
- **Other checks:** one account never sees another's data; read-only connections see no write tools; every id a write needs is returned; saving twice with one key saves once; each "off" state shows.
- **Speed** (*my call*): each lookup answers within 2 seconds on a 5,000-person account.
- **Real questions.** 24 multi-step questions with known answers on invented data, run through a real Claude model against the old and new tools. Pass: at least 21 right, no invented reasons, and fewer calls than before. This costs a little AI money, so ask first.
- **By hand:** connect Claude and ChatGPT for real, and ask the example questions above.

## Risks

- **A note can carry hidden instructions.** Orbit's limits hold: no tool sends, deletes or opens a link. But the assistant may have its own email or web tools, and Orbit can't limit those. That is the main reason the switch is off by default, and the Settings text says so in plain words.
- **ChatGPT access is unclear.** OpenAI's pages disagree on which plans can add a custom connection. Check before changing the connect page's wording.
- **Other open work touches the same places:** the new composer (drafting), and the writing-voice pull request, which also changes the privacy page and terms version. Schema and terms numbers are chosen at merge time.

## Left to the builder

File layout, exact field names, how old tools are hidden from the list, how the explanation code is shared, query design within the speed goal, and test structure. Tool names may change if real assistants confuse them.

## Later

Teaching Radar from an assistant ("wrong person", "not now"), cards inside the chat, directory listings for both assistants, and ChatGPT's deep-research pair.

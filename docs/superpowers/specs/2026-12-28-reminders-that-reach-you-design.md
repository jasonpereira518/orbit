# Reminders that reach you, and close themselves

Status: approved by the owner on 2026-12-28. Written against `main` at 3cc8b4741.

## Why

The owner asked for the whole workflow of urgency and reminders to be planned again. In their words
it should not be intrusive, should not add work, and should help you remember what to do in the best
way possible. Asked what slips today, the answer was: "I dont get the notifications from Orbit."

That is how alerts are built, not a setting:

- `src/lib/app-pulse-store.ts` skips its read while the tab is hidden, or after five minutes without
  input. Desktop alerts for due items ride that read (`due-notifications-watcher.tsx`), so they can
  only fire while the person is already using Orbit.
- `sendPushToUser` (`src/lib/push.ts`) works with Orbit closed, but only `src/lib/radar/moments.ts`
  calls it. The switch for it lives inside Radar's settings.
- Email about due work comes only from Radar.
- There is no web app manifest, so an iPhone has nothing to install as an app, and iPhones only
  allow push for an installed one.

Two more things make reminders cost work or trust:

- Logging a meeting, or a synced email, leaves the reminder open. The person has to tick it off.
- Sending an email from Orbit closes **every** pending reminder for that person, related or not
  (`clearContactFollowUpForUser`).

## What we want

1. On a morning when something matters, the person hears about it once, with Orbit closed.
2. They are never told about something Orbit can see they already did. What it can see has limits:
   "What Orbit can see" in section 3.
3. Nothing new to fill in, sort or maintain.
4. One definition of "important", used wherever Orbit decides what to interrupt with.

**Not goals:** repeating reminders, reminders at a set time of day, a priority field, buttons inside
the notification, text messages, a native app, nudging the *other* person.

**What would make this a failure even if it works:** several alerts a day; a message on days when
nothing matters; a pile of old overdue items read out every morning; a promise that disappears
without a trace; a name on a lock screen.

## Decisions

The owner's:

- **Push first.** The same message goes by email until push is on.
- **Just close it.** When Orbit sees the person got in touch, it closes the reminder, specific
  promises included, without asking.
- **On its own.** Reminders get their own sender; Radar's alerts join it.
- **Offer it once.** Orbit offers to turn on Email activity one time, so it can notice email sent
  from outside Orbit.

Proposed in the conversation and not objected to: one push around 8am; the importance rule Cosmo
uses; at most one more push later in the day; an ignored reminder comes up once more a few days
later; the three limits on closing (see "Closing reminders").

Everything marked **(my call)** below was settled while writing and is open to change.

## Approaches considered

| Approach | Good | Cost |
| --- | --- | --- |
| **On its own (picked)** | Works for every account. One place decides what interrupts. Reuses the push, email and claim code Radar has. | The most work: four pull requests. |
| Inside Radar: reminders become a kind of card | Least new code | Radar is off until someone turns it on, so their own promises would stay silent. |
| Through the calendar: each reminder becomes an event | No push setup | Clutters the calendar, needs calendar access from everyone, one alert per reminder. |

## 1. The morning message

**When.** The first run at or after 8:00 in the person's own time zone, and before 11:00. If every
run in that window is missed, the day is skipped: a morning message at 4pm is noise. The zone is the
one already saved for the account (`user_settings.radar_digest_tz`). With no saved zone, nothing is
sent **(my call)**: guessing UTC could buzz someone at 3am.

**Who.** Accounts with the message switched on, not suspended, seen in the last 30 days, for whom
the Reminders page is visible. On by default, email included **(my call)**.

**What it may mention.** An item from the shared due list (`due-counts.ts`: reminders and
follow-ups) that is all of:

- at `IMPORTANT_TIER` or above, the rule Cosmo already uses;
- due today or earlier, but not more than 14 days late **(my call)**, so an old backlog is never
  read out;
- not mentioned before for this due date, or mentioned exactly once, at least three days ago.

"Due today" means the whole day here, for follow-ups too: one booked for 3pm is due at 8:00. An
item is one reminder; a follow-up with no reminder behind it is identified by its person. A reminder
keeps that identity after its hour passes, when `dueReminderWhereSql` starts counting it as the
person's follow-up instead, or its second mention would be lost.

A date-only follow-up is not mentioned if the person has been in touch with them since three days
before it was due. It has no reminder to close (see section 3), so this is what keeps goal 2 true.

Suggestions a person has not confirmed never appear. Changing a reminder's date starts it fresh.

**How many.** The top three by the shared ranking, the cap Cosmo has, counted as the Today list
shows them: one row per person. Anything left over is not counted as mentioned, so it comes up the
next morning. No qualifying item means no message.

**What the push says.** Never a name, and never a reminder's title, because titles contain names.

- Title: `1 thing for today` or `3 things for today`.
- Body, the first that is true of the items: `One is a promise you made last week.` (a reminder that
  came from the person's notes and is theirs to do) · `One has been waiting since Thursday.`
  (overdue) · `Tap to see it.` / `Tap to see them.`

**What the tap opens.** The dashboard, where #898 puts one Today list. The items the message was
about must be at the top of that list when it is opened from the message, even for someone with a
longer backlog. How that is passed is the builder's choice; it must not put names or titles in the
address. A Radar item the message counted appears there as a row that opens its card on Radar; Radar
items otherwise stay off the Today list **(my call)**.

**The email version** goes out instead of push when the account has no working push device, or when
every push that morning failed. Emails are private, so it lists the items: title, who, and why now.
Each links to the person, or to Reminders. It carries one-click unsubscribe, which turns off the
email only. Subject: `3 things for today`.

**Never two Orbit emails in one morning (my call).** On Mondays, someone who gets the morning
message by email and also gets Radar's weekly email receives one: the weekly email, sent in the
morning message's window instead of from 6:00, opening with the same items under "For today". It
takes that day's claim, so the separate email cannot also go. Someone with push on gets their push
as usual, and the weekly email unchanged.

**Sending safely**, the rules `moments.ts` already follows: claim the day in one statement before
sending, so two overlapping runs cannot both send; a run that dies loses a message rather than
repeating one; a refused email releases the claim so the next hour retries, inside the window.

## 2. At most one more, later that day

After the morning, one push at most, between 12:00 and 20:00 local, for something that was not
known at 8:00 and will not keep until tomorrow:

- a new item on Radar's Today strip, for accounts with Radar on; or
- an important reminder due today that was created or moved to today after the morning message, and
  is still open at 17:00.

Push only, never email **(my call)**. If the person got no morning message, this one is still
allowed. The body stays free of names, as `momentPushText` is now.

**This changes Radar alerts approved in November.** Today Radar may send two pushes a day and one
same-day email of its own. Those stop. What Radar finds before 8:00 can take one of the three places
in the morning message, ranked with tier 1. Someone who had switched off Radar's same-day email gets
no Radar items by email. Radar's Monday email stays.

## 3. Closing reminders

One function decides what has been handled. It runs just before the morning message, after an
account's email or calendar sync, and after a touch is logged or a message is sent from Orbit.

**What closes a reminder.** Contact with the reminder's person that happened after the reminder was
made:

| The reminder | Closed by |
| --- | --- |
| Something you owe, or a plain follow-up | A message you sent to them (`direction = out`), or a meeting, call, in-person or event row that has happened |
| "Waiting on them" (`category = waiting_on`) | A message they wrote (`direction = in`) |

**What never closes one (my calls):**

- **A written note, unless it was saved as a meeting, call or in-person.** Capture stores most notes
  as `meeting_note`, so "had coffee with Priya" and "her birthday is in May" look the same. Losing a
  promise to trivia is worse than ticking one off.
- **A message with no direction**, such as one logged by hand on the contact page or copied to the
  log address. Orbit cannot tell who wrote it.
- **A message the person was only copied on.** Mail sync gives everyone on an email the sender's
  direction today, so Bob's email copied to Priya reads as Priya's. The sync has to record whether
  the person was the sender or a direct recipient; rows from before that count as neither.
- **The meeting or note the reminder came from, or a later write-up of it.** Exclude the source
  interaction and everything from the same capture. Rows that hold only a day (stored at noon, or at
  the current time when logged that morning) must fall on a later day than the reminder was made.
  For a reminder made from a calendar event, contact must be after that event's day.
- **Rows a model inferred** (`AI_DERIVED_SOURCE`) and meetings still to come (`hasHappened`).

**Which reminders it may close.** Only ones about that person that are overdue or due within three
days. Never one with no date or no person, a meeting (`action_kind = meet`), or meeting prep
(`pre_meeting`). A follow-up that exists only as a date on the person is never closed this way
**(my call)**: nothing records when it was set, and there is nowhere to keep the reason or Undo.

**Buttons close what they are next to (my call).** Today several of them close everything for the
person. After this:

| What the person does | What closes |
| --- | --- |
| Sends a message from Orbit (chat, compose, follow-up, approved drafts) | The reminder it was written from, if any; the rest by the rule above |
| "Mark sent", "Log touch" | The follow-up it was pressed on; the rest by the rule, as a message sent now |
| "Clear" on the contact page, the bell or the follow-up control | That follow-up, and the reminder that is the same follow-up |

A send does not record its reminder today (`origin_ref` holds the contact), so it has to be carried
through. #918 opens the composer from reminders; build on it.

**What Orbit can see.** Messages sent from Orbit, meetings on a connected calendar and recorded
meetings are visible. Ordinary email is not: it needs a connected Gmail account **and** "Email
activity" (`email_activity_sync`), which is off by default on purpose. Outlook mail has no
equivalent, and reading it is left out of this work. For everyone without Email activity, a promise
kept by ordinary email stays open until they tick it off, and is mentioned at most twice.

**The one-time offer.** Email activity stays off until the person says yes. Orbit offers it once per
account: the first time they tick off, by hand, a reminder that a sent message would have closed.
It says what turning it on does (Orbit notices when you email someone and closes the reminder) and
what it reads (who, when and the subject line, never the message). The details are my calls:

- It is a quiet line where they ticked the reminder off, not a box over the page. Ignoring it counts
  as no. Settings stays the way to turn it on later.
- Only people with a Google account connected see it. Nobody is asked to connect one here.
- If that connection cannot read mail yet (`hasMailReadScope`), saying yes opens Google's own
  permission screen, and Email activity turns on only once the permission is granted. Until Google
  has approved Orbit for that permission, only people who already granted it see the offer. The
  builder checks where that approval stands before shipping this part.
- It never appears at the same time as the offer to turn on push.
- Turning it on closes nothing from mail sent before that moment.

**Seeing it.** Reminders shows a short "Closed for you" strip above the list: the reminder, why
("You emailed Priya on Tuesday"), and Undo. It shows what closed since the last visit, once. After
that the same reason and Undo stay on the row in Done. Nothing is pushed or emailed about closings.

**Undo** puts back everything the close changed (`reopenReminder`), and Orbit never closes that
reminder by itself again.

## 4. Turning push on

- **One switch per device, for everything (my call).** Settings' "Desktop notifications" row becomes
  "Notifications on this device". Turning it on subscribes the device to push and also allows the
  alerts that show inside Orbit. Radar's own push switch is replaced by a line pointing there. A
  device with push on through Radar counts as on. Someone who had only desktop notifications on
  keeps those, and the row offers "Turn on when Orbit is closed too". The stored account setting
  stays as it is, so nothing needs migrating.
- **Two account switches:** "Morning message", and under it "By email when push is off". The
  email's unsubscribe link turns off only the second, and Settings turns it back on.
- **Asked once, at the moment it makes sense:** the first time someone saves a reminder with a date,
  a quiet line offers "Remind me on this device". Declining, or ignoring it, means it is never
  offered again on that device. The browser's own permission box opens only after a yes. This
  replaces the box that now opens by itself after a follow-up is snoozed or booked.
- **iPhone:** Orbit gets a web app manifest and icons so it can be added to the Home Screen. In
  Safari the switch shows the steps; today it says only to add Orbit to the Home Screen first.
- **The alerts inside an open tab** for reminders and follow-ups are removed once this is live for
  everyone. They only fired for people already looking at Orbit, and would repeat the push. Alerts
  for meetings, chat answers and feedback replies stay.

## 5. One meaning of "important"

`reminderTierSql` and `followUpTierSql` in `due-counts.ts` stay the only definition. The bell sorts
its due rows by that tier, then by how late, in place of its own priority order. The bell's number
still counts everything due. The order returned by the public API, MCP and webhooks does not change.

There is no priority field **(my call)**. What the person set themselves counts as important, so
there is nothing to fill in. That is the rule already agreed for reminders, but it has a gap: a
follow-up booked with a day preset ("in 7 days") is ranked by closeness once its hour passes, so one
with someone outside the inner circle falls out of "important". **The shared rule changes:** a due
follow-up with a pending reminder the person set themselves is tier 1. Cosmo, the bell's ranking and
the dashboard's important count will include those. Radar's autopilot books through the same
function and is stamped as the person's own; its bookings must be stamped as Orbit's.

## Data

- **What has been mentioned:** one row per account and item, with how many times and the last day.
  The item key includes the due day, as the bell's ids do, so a new date starts fresh.
- **On the reminder:** what closed it automatically, what Undo needs, and whether it was undone.
- **On the account:** morning message on or off, its email on or off, the last day it was sent, when
  "Closed for you" was last seen, and whether Email activity has been offered.
- **On a synced email:** whether the person was its sender or a direct recipient, or only copied.

All of it must be covered by account deletion, export and contact merge, as the registry smokes
require. `main` is at schema 263; take the next free number when each pull request merges.

## Limits to build within

- **Vercel:** earlier plans record the deployment as at its 12-function cap (not rechecked here). Any
  new route uses `maxDuration = 300`, which exists already, so the count does not grow.
- **Database:** Neon must be able to sleep. The job goes on an existing tick mark in
  `src/lib/schedules.ts` and does no work for accounts outside their window. No new polling in the
  browser: anything the app needs joins the app pulse.
- **Email volume:** check the Resend plan's daily limit against active accounts before opening this
  to everyone.
- **Privacy page:** it says push is Radar's, and does not mention a morning email, automatic
  closing, or using Email activity to close reminders. It has to change before anyone but the owner
  gets this. The owner approves the wording.

## Order of work

1. **Reach the owner first.** The push switch in Settings and the morning push, for operator
   accounts only.
2. **Closing.** The rule, its call sites, "Closed for you", Undo, and the fix to sending from Orbit.
3. **Everyone else's way in.** The email version, the one-time offers for push and Email activity,
   the manifest and iPhone steps.
4. **Radar joins, then open to all.** The shared later push, the bell's order, the privacy wording,
   removal of the in-tab alerts, and lifting the operator-only limit.

Build after #898 and #909, which change the dashboard's Today list and the Reminders page.

**Needed from the owner before step 1 can reach them:** the three push keys set in production
(`NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`), and the half-hourly tick
confirmed running there.

## How we know it works

- For one week, the owner gets a message by 9am on each day something important is due, and none on
  other days.
- None of those messages mention something already done through a channel Orbit can see. For ordinary
  email that needs Email activity on for the owner's account; check it before the week starts.
- Tapping one shows those same items first.
- Tests hold: the 8:00–11:00 window across time zones and clock changes; one message per day under
  overlapping runs; the three-day second mention and then silence; the 14-day cutoff; that no push
  text contains a name or title; each row of the closing table, above all that a capture never
  closes the reminder it just made; and that the Email activity offer appears once and never turns
  anything on without a yes.

## Left to the builder

Names of tables, columns, routes and settings; the exact email layout, using the existing email
style; the wording of the one-time offers and iPhone steps, in the house voice; how the opened
dashboard learns which items came first; how operator-only is enforced.

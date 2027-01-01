# Orbit's emails: one look, one engine

Status: approved by the owner on 2026-12-31. Nothing is built yet.

## Why

The owner wants Orbit's emails to "bring people back into Orbit and feel premium".

Today they do neither:

- Orbit's mail to people comes from five separate senders (`interest-list-email.ts`,
  `site-invite-email.ts`, `broadcasts.ts`, `credits/notices.ts`, `radar/digest.ts`), in five looks,
  counting the feedback reply's own.
- After someone signs up, nothing arrives. If a payment fails, a connection breaks or a message does
  not send, Orbit says so only inside the app, where a person who has left will not see it.
- The only email about people they know comes from Radar, which is off until someone turns it on.
- A bounce or a spam complaint only takes the address off the interest list. Radar and credit emails
  keep going to it.
- There is no single record of what was sent to whom, so nobody can say which email works.

## What we want

1. Someone who drifts away gets a good reason to come back, and it is a person they know.
2. Every email is recognizably Orbit, on a phone and a computer, light and dark.
3. A problem that needs the person reaches them even when they are away.
4. Orbit never feels like it is emailing too much.
5. The owner can see which emails bring people back, and stop any of them at once.

**Not part of this:** mail a person sends from Orbit through their own Gmail or Outlook (Compose, chat,
assistant drafts), Outreach campaigns, push notifications, and the contact form's note to the owner.

**What would make this a failure even if it works:** upgrade pitches; "we miss you"; feature news; an
email with nothing real to say; two nudges in a day; a guess about someone's friend that is wrong; a
sunrise above a failed payment.

## Decisions

The owner's:

- **First names only in subjects**, never the reason. "Priya, and 2 more today", not "You owe Priya a
  reply".
- **The look:** night sky with the headline over the sunrise on top, the day-by-day list on light
  paper below, for all of Orbit's emails. The daily morning message has a short header with no photo.
- **The sender picture:** the current logo, unchanged, with its own blue filling the circle.
- **The list of 19 emails** below, and when each is sent.
- **At most one a day** from the "bring people back" group. The other groups do not count toward it.
- **People can turn off anything except** payment, receipt, plan, deletion and sign-in emails.
- **In the app only, never emailed:** contact limits, paused API keys, LinkedIn refresh reminders.
- **One engine inside Orbit** (see Approaches).
- **People already away at launch:** only those away under 90 days get "Someone worth a hello", once,
  spread over two weeks. Anyone away longer hears nothing.
- **A paid plan ends when Stripe stops trying the card,** not at the end of the period nobody paid for.

Everything marked **(my call)** was settled while writing and is open to change.

## Approaches considered

| Approach | Good | Cost |
| --- | --- | --- |
| **One engine inside Orbit (picked)** | One place enforces the rules, keeps the record and stops bad addresses. The owner can see what works. | The most work: every existing email moves over. |
| Shared look only: today's five senders stay, with the new design | Quickest | "One a day" has to be enforced in many places, and there is still no single record. |
| Resend's automations run the timed emails | Welcome and day 3 could be edited without a release | The emails about people need data only Orbit has, so Orbit still needs its own sender, and the rules split across two places. |

## 1. The look

Target: [Your week](2026-12-31-orbit-emails/your-week.jpg) and
[four others](2026-12-31-orbit-emails/other-emails.jpg). People and dates in them are invented.

**Header.** Night `#050a1c` with small stars. The logo (26px) and "Orbit" at the top left. The headline
in Fraunces, falling back to Georgia, `#e8f3f1`, 31px on a phone and 38px on a computer. Below it, the
sunrise: the link picture's horizon without its words, fading into the header's color.

- **Tall header, with the sunrise:** Welcome, Add your first person, Your week, Someone worth a hello,
  interest-list welcome, referral reward, invite.
- **Short header, no photo:** the morning message, everything in groups 2 and 3, letters to the
  interest list, and feedback replies **(my call for all but the morning message)**. A failed payment
  should not arrive under a sunrise, and a reply in a conversation should not open with a poster.

**Body.** Paper `#fbfbf9`, text `#1a1c1a`, quieter text `#5f6760`, lines `#e4e7e1`. System sans, 16px
text, nothing under 13px. One button per email: `#0f3d3e` with white text, full width on a phone.
600px wide on a computer. Small footer: why they got it, "Turn it off", "Choose what Orbit sends you".

**Lists** show one row per person: day, photo, what to do in bold, why in one quiet line.

**Dark mode.** Paper `#1b1d20`, text `#e7ecf1`, quieter `#a4adb5`, lines `#3b3f45`, button `#7cc3e2`
with `#0b1a20` text. The header does not change. Mail apps that recolor on their own must still be
readable, so nothing may rely on an exact color.

**It must survive real mail apps.** Tables and inline styles. The headline is always real text on a
solid color, never part of the image. With images off, or in Outlook without the stars, every email
still reads properly. Every email has a plain-text version that says the same thing. HTML stays under
Gmail's clipping point (about 100 KB).

**The sunrise** is drawn by adapting `scripts/brand/render-share-card.ts` to leave the words out, at
twice display size, under 150 KB. Like the link picture, a changed image gets a new file name.

**The preview line** beside the subject repeats the headline and never gives a reason, for the same
privacy the owner asked of subjects **(my call)**.

**The boarding pass** in the interest-list and invite emails stays as it is, sitting on the light paper
**(my call)**.

**Voice.** The house voice in `docs/brand.md`. Sending an email never calls AI **(my call)**. Sentences
come from a fixed set filled with facts, which costs nothing and cannot invent something about a
person's friend. The one exception is a reason Radar has already saved (see "Facts, not notes").

## 2. Who it comes from

| Sender | Emails |
| --- | --- |
| **Orbit**, logo picture | Everything not listed below |
| **Jason from Orbit**, the owner's photo | Welcome, interest-list welcome, referral reward, invite, letters, feedback replies |

The picture belongs to the sending address, so these are two addresses on the app's sending domain.
Interest-list mail stays on its separate domain, which the env check requires, so it needs a third.
Replies to "Jason from Orbit" reach the owner's inbox. Replies to "Orbit" do too **(my call)**, so
nobody who answers is ignored.

**Getting the picture to show is setup, not code**, and it differs by mail app:

1. A Google account on each exact address, with the picture set. Free. Sources disagree on whether
   Gmail shows it for mail sent through a service, so it is tested first.
2. Apple's Business Branded Mail, for Apple Mail. Orbit's domain already has the strict DMARC policy
   it asks for.
3. BIMI with a certificate, the official route for Gmail and Yahoo. It is a yearly cost, and the logo
   is a licensed icon, so only the certificate type without a trademark is realistic. Decide after 1.

Outlook may keep showing a letter whatever we do. The design cannot depend on the picture.

## 3. The emails

Sample names: Maya is the reader; Priya, Marcus, Tom and Elena are people she knows.

### Group 1. Bring people back

| Email | Sent | Subject | Button |
| --- | --- | --- | --- |
| Welcome | Within minutes of sign-up, once ever | You're in, Maya | Add your first person |
| Add your first person | 9:00 on day 3, if they have added nobody; once ever | Who did you meet last? | Add them to Orbit |
| Your week | Monday, 7:00–10:00 | Priya, Marcus and 2 others | Open your week |
| Morning message | 8:00–11:00, something important due, no working push | Priya, and 2 more today | Open today |
| Someone worth a hello | 9:00 on a weekday after 21 quiet days, once more after 60 | It's been a while since Elena | Write to Elena |

Times are the person's own (`user_settings.radar_digest_tz`). With no saved zone nothing is sent except
Welcome: guessing could reach someone at 3am. A missed window is skipped, not sent late.

**Quiet** means the person has not used Orbit themselves: the app, the extension or a connected
assistant. `user_settings.last_active_at` cannot answer this, because background jobs stamp it too
(through `ensureUserSettings`). A separate stamp, written only by the person's own use, starts in step 1
so that it holds several weeks of truth by the time step 4 relies on it.

**Welcome.** Never to accounts that existed before it opens to everyone, or to an account held by stealth
mode.
Without a first name: "You're in".

**Add your first person.** The example people from the guided tour do not count as added.

**Your week** goes to everyone seen in the last 21 days, not only to people with Radar on. Up to five
rows, one per person, in this order of claim:

1. meetings this week with someone in their contacts;
2. promises and reminders due this week, or overdue by up to 14 days, at `IMPORTANT_TIER` or above;
   overdue ones sit on Monday;
3. Radar's picks, for accounts with Radar on: people, and an event it found for this week. Programs and
   its other finds stay in Radar;
4. one person who has gone quiet, under "Any day", and the same person not again for 60 days.

Rows are shown by day. More than five: "and 3 more in Orbit". No rows means no email. The headline
counts what is shown ("Three messages and a meeting this week."); it says "a coffee" when the event's
own title does.

**What "Open your week" opens:** the dashboard, with these rows at the top, the way a tap on the morning
message already works in the reminders design. No new page **(my call)**.

**Morning message.** As approved in `2026-12-28-reminders-that-reach-you-design.md` (draft PR
jasonpereira518/orbit#947), whose rules for what may be mentioned stay the only ones. This design
changes three things in it:

- the subject names people, as above, instead of "3 things for today";
- its email goes through this engine, in this look;
- on Mondays, Your week goes out in its own window and is that day's email. Where it stands in for the
  morning message, only what was due by that Monday counts as mentioned. Something due on Wednesday
  is listed on Monday and still mentioned on Wednesday. For someone with push on, Your week records
  no mentions, and Monday's push goes as usual.

**Radar's same-day email** keeps going until the reminders design retires it. Until then it counts as a
group 1 email, goes last in line, and keeps its own switch in Radar **(my call)**.

**Someone worth a hello.** One person they have really met or talked with (`met-contact.ts`), close to
them, with nothing in Orbit for at least 60 days **(my call)**, not archived or ignored. The second one
names someone else. If nobody qualifies, nothing is sent. After two, silence until they come back.
Your week stops at 21 quiet days so that this takes over **(my call)**.

**Only claim what Orbit can see (my call).** Ordinary email is invisible to Orbit unless the person
turned on Email activity, which is off by default, so "it's been a while" may be wrong. With Email
activity on, the email says it as above. Without it, the subject is "How is Elena doing?" and the line
is "Last in your Orbit: October". The "Any day" row in Your week follows the same rule.

**On the day it opens,** people already quiet for 21 to 90 days get one, spread over two weeks, and not the
second. Anyone quiet for longer gets nothing until they come back. The new stamp starts from
`last_active_at`, which can make someone look more recent than they were but never older, so nobody is
wrongly treated as away.

**Facts, not notes (my call).** A reason line uses dates, reminder titles, meetings and job changes. It
never quotes a person's notes, which can hold private things about someone else. For accounts with
Radar on, it may reuse the sentence Radar already saved, as today's Monday email does. A reason that
came from someone's mail is still withheld, as the privacy page promises (`digestLineFor`). So "just
before the move to Lisbon" in the mockup appears only when Radar has saved that line.

### Group 2. Something needs them

| Email | Sent | Subject |
| --- | --- | --- |
| Payment didn't go through | At the first failure; again 2 days before the plan ends, if still unpaid | Your last payment didn't go through |
| Reconnect your account | Once per break, after Gmail, Outlook or a calendar has been disconnected for 2 days | Orbit can't reach your Gmail |
| Your message didn't send | Within the hour, for a message that failed while they were not in Orbit | Your email to Priya didn't send |
| Import finished or stuck | When an import that ran over 10 minutes ends, or is still stuck a day later, and they are not in Orbit | Your import is ready |

Several failed messages at once make one email ("3 emails didn't send"). If the problem is fixed
before the email goes, it does not go. Reconnect and failed or stuck imports reuse the findings in
`account-health.ts`, so the email and the bell always agree. Two facts are missing there and have to be
kept: when a connection broke, and when an import finished.

**When a plan ends after a failed payment.** The plan keeps working while Stripe retries the card, and
drops to Free when Stripe stops. The second email goes 2 days before that. This needs a billing fix
first, as its own pull request:

- Today a cancelled plan stays on until `subscription_period_end` (`entitlements.ts`). As we understand
  Stripe, that date moves on when the renewal starts, paid or not, so a renewal that never goes through
  leaves the plan on for a month, or a year on yearly plans. Confirm it in test mode before changing it.
- Someone who cancels themselves still keeps the time they paid for. Only a plan cancelled for not
  paying ends at once.
- Stripe must be set to cancel after its last try. It can also be set to leave the plan as it is, and
  then it would never end.
- The bell says "Your plan stays on until …" with the same wrong date, so it changes too.

### Group 3. Account and money

| Email | Sent | Subject |
| --- | --- | --- |
| Receipt | Every charge above $0; a refund uses the same email **(my call)** | Your Orbit receipt, $8.99 |
| Plan ending | When they cancel | Your Pro plan ends Jan 31 |
| Credits low or out | 80% and 100% of the month's credits, Pro and Max, as now | You've used 80% of this month's AI credits |
| Account deleted | Once, after deletion finishes | Your Orbit account is deleted |
| Sign-in code | On request | Clerk's |

**The sign-in code stays with Clerk (my call)**, restyled in Clerk's own template editor as far as it
allows. If Orbit sent it, a fault in Orbit would lock everyone out.

**Account deleted** takes the address before the account is erased and goes out straight after. Nothing
is kept, so if that send fails it is not retried **(my call)**.

### Group 4. From the owner

Interest-list welcome, referral reward, invite, letters to the interest list, feedback replies. Same
triggers and words as today, in the new look. Interest-list mail names Orbit but describes no features
or prices, as already agreed.

## 4. The rules

Every email passes the same checks, in this order, at the moment of sending:

1. This email is switched on, for everyone or only for operators.
2. The account is not suspended or held by stealth mode, and has an address.
3. The address has not bounced for good or complained.
4. The person has not turned it off.
5. It has not already been sent for this occasion (this Monday, this invoice, this break).
6. Group 1 only: nothing from group 1 has gone today, by their clock.
7. It is still true, checked on fresh data.

**When two from group 1 want the same day:** Welcome, then Your week, Morning message, Add your first
person, Someone worth a hello, and Radar's same-day email while it lasts. Add your first person and
Someone worth a hello wait for the next free day, up to a week, then are dropped.

**Never twice.** The occasion is claimed in one statement before sending, so overlapping runs cannot
both send. For group 1, a run that dies loses the email rather than repeating it. An email that may
have gone out is retried for up to 24 hours, using Resend's idempotency key so that a retry cannot
double. One that Resend turned down never went out, so it is retried for as long as it is due and still
true: a day with a broken key must not cost anyone their email. Account deleted is never retried, in
either case.

**A blocked address** stops every email, receipts included, because Resend refuses it too. The bell
then says Orbit can't email them, and links to changing the address **(my call)**.

**Under Resend's limit,** groups 2 and 3 go first. Group 1 spreads across its window and drops what
does not fit.

## 5. What people control

Settings, under Notifications, gets "Emails from Orbit":

| Switch | Covers |
| --- | --- |
| Your week | Your week |
| Morning message, by email when push is off | Morning message (the switch from the reminders design) |
| A nudge now and then | Add your first person, Someone worth a hello |
| When something stops working | Reconnect, message didn't send, import |
| AI credits | Credits low or out |

Below them, in one line, what is always sent and why. All start on. "Choose what Orbit sends you" opens
the same switches without signing in, from a signed link that can do nothing else. Every email with a
switch carries one-click unsubscribe for that switch.

Welcome and the invite are sent once, and a feedback reply answers something the person wrote, so they
have no switch **(my call)**. Interest-list mail keeps its own "leave the list".

**Nobody is switched back on.** Radar's Monday email off means Your week off. Credit emails off stays
off. Links in emails already sent keep working.

## 6. What the owner sees

In the admin console, an Emails page:

- all 19, each with a live preview: phone and computer, light and dark, plain text, and the awkward
  cases (no first name, a very long name, one row, no photo);
- "Send me this one", which goes only to the owner's own address;
- a switch for each: off, operators only, everyone;
- for the last 30 days: sent, delivered, came back, turned off, bounced.

**Came back** means they opened Orbit from the email's link within 24 hours. Orbit does not track opens
**(my call)**: Apple Mail loads images by itself, so the number is wrong, and it takes a hidden pixel.
Outreach does track them, and sends from the same address today. Resend sets tracking for a whole
domain, as far as we know, so if it is on, Outreach moves to its own subdomain **(my call)**.

## 7. The record

One row per email: the account, which email, its occasion, the local day, what happened and when, and
Resend's id, which lets delivery and bounce reports find it. Never the subject, the text or a contact's
name. Kept 12 months **(my call)**.

Blocked addresses are kept as a one-way hash with the reason, so a complaint still counts after an
account is deleted. The record is covered by account deletion and export, as the registry smokes
require. The Resend webhook's delivery log keeps addresses for 30 days, as the privacy page says; that
does not change.

**Photos.** A contact's photo needs a session today, and a mail app has none. Emails use a signed link
that serves that one photo and nothing else, for 90 days, and falls back to the silhouette, never
initials **(my call)**. Deleting the contact ends it. The link passes the image through and never
redirects, because stored photos are public files whose address is their only protection.

## 8. Limits to build within

- **Vercel:** the deployment is recorded as at its 12-function cap (not rechecked). A new route uses an
  existing `maxDuration`.
- **Database:** Neon must be able to sleep. One job on the existing half-hourly tick replaces
  `radar-digest` and `credit-notices`, and does no work for accounts outside their window. Receipts and
  failed payments go out from the event that caused them; the tick is their backstop.
- **Schema:** take the next free `SCHEMA_VERSION` when each pull request merges.
- **Privacy page:** it does not describe a weekly email for everyone, names in subjects, or photo links.
  One change covers every new email, so the terms date moves once. No new email goes to anyone but
  operators before the owner approves the words.

## 9. Order of work

New emails go to operators only until the step that opens them. Emails that exist today change their
look for everyone when their step ships.

1. **The engine and the look.** The sender, rules, record, blocked addresses, template, admin page.
   Credits and Radar's two emails move over, with today's timing. This fixes the bounce problem. The
   privacy page changes here (moved from step 2, approved 2026-12-31): this step adds a cookie and a
   blocked-address hash that outlives the account, and the page lists both kinds of thing.
2. **What people control.** The settings, the page behind the link, and the old links.
3. **Something needs them, and money.** The billing fix above, then groups 2 and 3. They open to everyone
   once each has been seen working in a real inbox.
4. **Bring people back.** Welcome, Add your first person, Your week, Someone worth a hello. The single
   half-hourly job from section 8 comes here (approved 2026-12-31), when there are windows to serve.
5. **Morning message by email.** This is step 3 of the reminders design, built on the engine, after #947.
6. **From the owner.** The five in group 4.
7. **Open group 1 to everyone,** once the owner has lived with it for two weeks.

The sender picture is tested alongside, since it needs no code.

**Needed from the owner**

- Resend's plan. The free one stops at 100 emails a day, and Your week goes to everyone on one morning.
- The two sender addresses, an inbox where replies arrive, a photo of the owner, and the Google
  accounts for the pictures.
- From Stripe's settings: whether it already sends receipts or failed-payment emails (they go off when
  ours go on), how long it retries a failed card, and what it does after the last try.
- From Resend's settings: whether open and click tracking is on for the app's domain.
- Whether the footer should carry a postal address. US rules ask for one on commercial email, and which
  of these count is a legal question this document does not answer.

## 10. How we know it works

- Of people who go quiet for 21 days and get "Someone worth a hello", at least one in ten comes back
  within a week **(my call, a first target to correct once there are real numbers)**.
- Fewer than one in fifty people turn off Your week in its first month, and complaints stay under 1 in
  1,000 **(my call, the same)**.
- The owner gets every one of the 19 in a real Gmail, Apple Mail and Outlook inbox, light and dark,
  before it opens to anyone else.
- Tests hold: each rule in section 4, above all one a day and never twice under overlapping runs; the
  windows across time zones and clock changes; no subject or preview line with a reason in it; no name
  or address in the engine's own logs or its record; an item listed on Monday and due later is still
  mentioned on its day; a background job never makes a quiet person look active; someone who cancels
  keeps the time they paid for and someone who never paid does not; a bounced address gets nothing
  more; a problem fixed in time sends nothing; every email reads properly in plain text and with images
  off.

## Left to the builder

Names of tables, columns, routes and settings; the exact sentences, in the house voice; how the
template is written; how links carry the record's id, which must not stay in the address bar; how
"seen" is recorded for the extension and assistants; the layout of the admin page.

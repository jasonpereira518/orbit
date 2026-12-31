# Errors people can act on: design

2026-12-29. Approved by Jason the same day ("Approve it"). Nothing is built yet.

Drawings: [Orbit error messages](https://claude.ai/artifact/Xx9c5sDC9gxJ8bRpni2rgD) (private to Jason). The look is "A · Quiet cards", and everything under "Everything else" on that canvas. Where a drawing and this page disagree, this page wins.

## What and why

Jason's words: as an admin he can see the real error; a person never sees anything technical; the look is more up to date; errors are less annoying; if someone can fix it or do something else, that is clear; if they can't, there is a Tell Jason button.

Today:

- There are about 520 error pop-ups in 184 files. They all look alike. Nearly all carry Tell Jason, even when the person could fix the problem. About 230 say "try again" and one has a button that does it.
- Messages can end in a code, like "(ref a1b2c3d4)", and a few say things like "Stripe did not return a checkout URL."
- When a section of a page can't load, it often vanishes, or reads as empty. On an event, "People you met" looks as if you met nobody.
- Jason can't see what people ran into. The real error is in Sentry, or in a log kept for an hour, or nowhere. A rough count found about 60 server `catch` blocks that hand back a message without recording the cause. Some are harmless.

**Success**

- No code, vendor term or setting name in anything a person who isn't an admin reads.
- Each error offers one main thing to do, and it is the right one.
- Jason can open one page and see what people hit, what they read, and what really happened.
- Fewer interruptions: nothing pops up for work the person didn't start.

## What Jason decided

| | |
|---|---|
| Where he sees the real error | Both places: on the error itself when he is signed in as admin, and on an Errors page in admin |
| The look | A, Quiet cards (over B, One-line bars, and C, Space cards) |
| How it is built | Step by step (over all at once, and over new look only with Sentry) |

Everything else on this page is Claude's call, for Jason to correct while reading. The ones most worth checking are listed at the end.

## The rule for every error

Pick the first that fits.

| Situation | Button | Example |
|---|---|---|
| The person can fix it | The fix itself, in its own words | Reconnect Google · Choose another file · Open AI settings |
| It may work next time | Try again, which really does it again | Couldn’t save your note |
| Neither | Tell Jason | Checkout didn’t open |

- **If trying again doesn't work,** the same card changes to "Still couldn’t …" and its button becomes Tell Jason.
- **A mistake in a form** is said under the field, with what to change. No pop-up and no Tell Jason. `Field` and `FormError` already do this.
- **No connection** gets no Tell Jason, because it couldn't be sent. Only one such card is ever up at a time, and the existing offline banner stays as it is.
- **Try again never risks doing something twice.** Edits, finishing or snoozing a reminder, and loading are safe to repeat. Creating is not: if the save landed but the answer got lost, a second try makes two notes (`offline-queue.ts` says the same). So new notes, reminders and contacts, and anything that sends or charges, get Try again only once the server can recognise a repeat. Step 2 adds that for new notes and reminders. Until then they keep Tell Jason, and their text stays in the box.

An error nobody has given a button yet keeps Tell Jason, as today. That is the default until step 4 reaches it.

## Words

- Two short lines. The first says what didn't happen. The second says what it means for the person: whether anything was lost, whether they were charged, what is paused.
- Never in the words: codes, vendor internals, setting names, "server", "endpoint", "invalid". Naming a service the person connected (Google, Notion) is fine.
- The existing voice stays (`scripts/smoke-toast-copy.ts`): "Couldn’t", curly apostrophes, no "failed", no closing period, no "!".
- Existing messages are written "What — then what". The card splits at the first " — ": the left part is line one, the right part is line two with a capital. So all 520 fit the new card without being rewritten. If the card has a Try again button, a second line that only says "try again" is dropped. With any other button, or none, a bare "try again" reads "It may work if you try again"; one that says when ("try again in a moment") stays. What Tell Jason sends is the message as written.
- AI failure messages keep their trigger words ("API key", "rate limit", "timed out"), which usage records depend on. They are Orbit's plain words already.

## The five places

### 1. Pop-up

- A white card (`--popover`), no red edge. Left: a neutral square with an icon of what it is about (Google's mark, a pencil, a calendar) and a small red dot on its corner. Then the two lines, then one button, all on one center line. The close button sits on the card's corner. On a very narrow phone the button goes under the words, as wide as they are. (Revised 2026-12-30: the button was under the words, which left the icon alone at the top.)
- The fix and Try again are solid. Tell Jason is outlined.
- With no icon given, a plain alert icon. The dot is decoration; the words carry the meaning. It turns green once Jason knows.
- It stays 10 seconds, pauses under the pointer, and can be swiped away, as today. It is 384px wide, and so is the job card in the same corner, because they share their edges.
- Success, info and warning pop-ups do not change.
- **The bell:** an error is filed under Missed only when it left by itself. Today it is also filed when the person closed it.

### 2. A section that didn't load

- Its heading stays. In its place: icon, "Meetings didn’t load", "The rest of this page is fine", and Try again.
- It is never shown as empty. "No meetings yet" may only appear when the load worked.
- A section that breaks while drawing takes down only itself, not the page.

### 3. A whole page that didn't load

- Asteroid (or satellite when offline), "This page didn’t load", one line of reassurance, then Try again, Go to dashboard, Tell Jason.
- The "Reference: …" line goes.
- `global-error.tsx` can't use the app's styles. It gets the same words and layout in its own plain styles.
- The "Orbit is down right now" and offline versions keep their own words.

### 4. A form

As it is now, brought to one look: red border and red line under the field; a refused save says so beside the button with `FormError`.

### 5. The bell

Missed errors show the same two lines, without codes. They keep a fix button and Tell Jason, but not Try again: pressed hours later, it could write an old save over newer changes.

## Less annoying

- **One quiet retry for loading** (pages in step 1, sections in step 3). When a page or section fails to load, Orbit tries once more, after about a second, before showing anything. Reading only. Never for anything that saves, sends, charges or uses AI credits. "Orbit already tried twice" may only be shown when it did.
- **No pop-up for work the person didn't start.** Today 14 places in effects can pop one up. Each moves into the page, or stays only if the person is waiting for that result (a file they just gave Orbit, a chat they asked).
- **One card for one cause.** The same message twice updates the card that is there, as today.

## Tell Jason

- One press sends it. The card then says "Jason knows" and "He’ll see what went wrong, so there’s nothing to explain", which is only true when a hidden code went with it. Without one it says "He’ll see this message and the page you were on". There is no way to add words to it afterwards, because a person can only write in a feedback conversation once Jason has replied, and that rule stays.
- It goes in as ordinary feedback, category bug, so the inbox, Slack message and replies all work as they do. Its limit is its own, so pressing it never uses up the messages someone can write. With it go the words the person read, the page, and the hidden code, which links it to the entry on the Errors page.
- If it can't be sent, the card says so and, inside the app, offers the feedback panel with the words filled in.
- **It works for anyone signed in, on any page.** Sending no longer goes through the feedback panel, which only exists inside the app. Checkout starts on `/pricing` and `/upgrade`, which are outside it, and checkout is exactly where this is needed. Those pages know little about the account, so the failed checkout's own answer says whether the person is signed in and whether they are an admin.
- Someone who isn't signed in gets Try again or a way back.

## What only an admin sees

### Details on the error

- A closed "Details" line at the bottom of the card, section or page error, marked "Only admins see this". Opened: what really happened, where, who else hit it and how often, Copy, and Open in Errors.
- Shown only when the account is an admin and is not viewing as a user. Inside the app the browser already knows this (`canOpenAdmin` in `loadAppPulse`). On the pricing pages the failed answer says it, as above.
- **That flag only decides whether the line is drawn.** The real error is never sent to the browser with the message. Opening Details asks the server, which checks again for an admin who isn't viewing as a user, and answers from the saved record.
- If there is no record (offline, or an error made in the browser), Details says so and shows what the browser knows.
- Its code loads only for admins, so nobody else downloads it.

### The Errors page

- `/admin/health/errors`, a tab in Ops between Systems and AI & data.
- One row per problem: what they read and on which page, what really happened, who (one name and "and 2 others"), times, last seen. Newest first. Searchable.
- Opening a row shows each person and when, the last few codes for looking it up in Sentry, and any Tell Jason message that came with it.
- It lists errors a person actually saw. A switch shows the ones nobody saw, such as a load that worked on the quiet retry.
- The tab's number counts problems from the last 24 hours that people saw and couldn't fix. Ones they can fix are listed too, marked "They can fix this".
- The "Failures that used to vanish" panel on Systems stays. It tracks a fixed list of named faults that alerts depend on.
- When the database itself is down, nothing can be saved here. The page says those are in Sentry.

## What is saved

A new table, not `error_events`. That table is a closed list by design ("THIS IS NOT A LOGGING FRAMEWORK"), and ops alerts read it. Its comment and the one in `request-errors.ts` should point to the new table.

- **One row per problem, per person, per day,** with a count. A crash loop for one person is one row that counts up, so the table can't run away and costs one small write per error.
- **A row holds:** the account, where in the code it happened, the page as a pattern (`/contacts/[id]`, never the real address), the words shown, the real error after cleaning, whether the person could fix it, whether they saw it, the count, first and last time, and the last few codes.
- **Same problem** means same place in the code and same real error once numbers, ids and quoted values are taken out.
- **Which errors:** ones that answer a person, meaning failed actions, routes, pages and sections. Background jobs (`job.…`) and best-effort warnings are not saved here. They stay in Sentry and the logs, as now.
- **Errors the person can fix** are saved only when something outside refused: a lost sign-in to a connected service, a refused AI key, an account out of credit with its provider, a file that can't be read. Today these return before anything is recorded, and `UserFacingError` also covers form mistakes, so the two look the same. These few places attach the original error as the cause, and only a `UserFacingError` with a cause is saved. Form mistakes, being offline, being out of Orbit credits and having no AI key never are.
- **People's content stays out.** The real error goes through the cleaning in [pull request 847](https://github.com/jasonpereira518/orbit/pull/847) (database values) and `scrubText`, and is cut to 500 characters. The words shown are saved without inserted values: 35 pop-ups put a name, file or number into the message, and those give a plain version for the record ("Couldn’t send to a contact").
- **Deleted after 30 days** by the existing cleanup (`event-prune.ts`), and with the account (`user-data.ts`).
- **Saving a record never gets in the way.** It can't slow, change or break the answer the person gets. If it fails, it is dropped, and Sentry still has the error as today. If the database is refusing queries, it isn't tried.

### How an error gets there

1. **Caught on the server:** `reportedFailure` knows the real error, the code and the words, so it saves the record. `actionFailure` and `routeError` go through it. Places that call `reportError` and then answer the person themselves pass the words too.
2. **Not caught:** `reportRequestError` saves it under its Next.js digest, which the browser is also given. It isn't told whose request it was, so the account comes from the next step.
3. **What the person read:** when an error with a code is shown, the browser sends the code, the plain words and the page pattern once. The server reads the account from the session, never from what was sent. This marks the error as seen, and fills in the words and the account for errors that were only thrown. It must not be a server action, because those queue behind each other.
4. **The 60 that say nothing** are gone through by hand. Each either records its cause or is noted as harmless.

### The hidden code

The code leaves the words but stays attached. `reportedFailure` already returns `{ error, ref }`, and `routeError` already sends both; the words come back clean, and callers pass the code along. `actionFailure` drops it today, so its 50 calls in 15 files, and what those actions return, are widened to carry it. For errors thrown to the browser, `friendlyError` returns clean words and keeps the code beside them, in the browser only, so the 251 pop-ups written `toast.error(friendlyError(err, …))` don't have to change. The lookup must never live on the server, where it would be shared between people.

## Order of work

Each step is one pull request, useful alone, and safe to stop after.

**Step 1: the new look, plain words, codes gone.** Pop-up, whole page, `global-error`, bell. The split into two lines. One-press Tell Jason. Buttons for Orbit's own fixed messages, which are known today (no AI key, key refused, out of provider credit, offline, too slow). The Try again button and "Still couldn’t", ready for use, wired first to contact edits and to finishing, snoozing and rescheduling a reminder. The quiet retry for whole pages. `actionFailure` carrying the code. Technical wording replaced: at least `billing.ts` 140 and 188, `notion.ts` 62, `events.ts` 309, 322 and 327, `outreach.ts` 462 and 490, `webhook-endpoints.ts` 150, `deepgram.ts` 99, and "hex code" in the theme picker. Import history's "Reference … — quote this if you ask us about it" goes, including for codes already stored in old import messages (`splitReference` reads them). Admin-only and API-only wording can stay technical.

**Step 2: what Jason sees.** The table, the four ways in, Details, the Errors page. The same database change lets the server recognise a repeated new note or reminder, which then get Try again. Needs pull request 847 first. It conflicts with main today, so that is settled at the start of this step.

**Step 3: sections.** The shared section error, the quiet retry for sections, and the boundary around sections. Then the places that hide a failure: the contact page (about 10 sections), the event page's people, recent captures, and the dashboard's suggested outreach, Radar and today's meetings. Then the 14 pop-ups nobody asked for.

**Step 4: the right button for the errors people hit most.** Taken from the Errors page once it has about two weeks of entries, 20 to 25 of them. If there are too few to tell, use the main paths: save a note, add or edit a contact, reconnect Google or Microsoft, checkout, import a file, send a chat, record a meeting, send an email.

## Not part of this

- Import and capture cards that failed. Their one reference line is the exception, in step 1. Otherwise pull requests [874](https://github.com/jasonpereira518/orbit/pull/874), [877](https://github.com/jasonpereira518/orbit/pull/877) and [885](https://github.com/jasonpereira518/orbit/pull/885) redo those.
- The Chrome extension, Cosmo's spoken answers, emails, and replies to connected assistants.
- New alerts. Slack messages for uncaught errors stay as they are.
- Marking errors as solved, assigning them, or charts. The page is for reading.

**It would be a failure if** the new card hid an error that matters, if a retry sent or charged twice, if someone's notes ended up on the Errors page, or if a person who isn't an admin could read a real error by any route.

## Limits to respect

- Read the guides in `node_modules/next/dist/docs/` before writing. This Next.js differs from what most people know, error screens included.
- Page JavaScript is capped at 400 KB (200 KB for the landing page), and `/settings` is near its limit. Pop-ups are on every page, so Details, art and the feedback panel must load on demand.
- Colors only from tokens. Red (`--destructive`) is the dot and form fields. `--warning` means overdue, so it isn't used here.
- Art only at 48px or larger, so none in pop-ups or sections.
- Light and dark, phone and desktop. 44px touch targets. Read out by screen readers once, not again when Try again changes the card. Reduced motion respected.
- A new table needs the schema version bump and the DDL lock. A new admin page needs an entry in `analytics-routes.ts`. Both have guards.
- The privacy page already says error records are deleted after 30 days. Add a sentence on what they hold: the message you saw, the page, and the technical cause, never your notes. This needs a new "last updated" date (`smoke-legal-pages`). Whether it also needs a new terms version, which asks every account to accept again, is Jason's to confirm when step 2 is reviewed. Claude's view is no: the record and the 30 days are already disclosed.
- About nine open pull requests redesign pages. Steps 1 and 2 stay in shared parts to avoid them. Step 3 edits pages, so it starts from whatever has merged by then.
- `docs/brand.md` gets a short "Errors" section in step 1, since it owns these rules.

## How we'll know it works

- A test that repeating a new note or reminder after a lost answer makes one, not two.
- Unit tests for: which button a message gets, the split into two lines, dropping "try again", cleaning and grouping, and the once-a-day row counting up.
- A guard that fails when a message shown to people contains "(ref" or "Reference", or the technical words listed under Words.
- A guard that the Details lookup refuses a normal account, a signed-out visitor, and an admin viewing as a user.
- A guard that the saved words and cause hold no inserted values: feed in an error containing a note, a name and an email, and check that none are stored.
- By eye, in light and dark, on a phone and a desktop: a failed save that then works, a failed save that fails again, Tell Jason, a section that didn't load, a whole page, offline.
- The admin console can't be opened in the local demo, so the Errors page is checked by script and then by Jason once it is live.

## Approaches

1. **Step by step** (picked). Shared parts first, then the record and admin views, then sections, then the most common errors. The change shows early and each step is small enough to check. Rarer errors keep Tell Jason until they are reached.
2. **All at once.** Every one of the 520 gets its own words and button before anything ships. Most complete, but very large, and it collides with the open page redesigns.
3. **New look only, with Sentry for the real errors.** Quickest. But Sentry doesn't know what the person read, and errors nobody records would stay lost, so there would be no real Errors page.

## Left to the builder

Names of files, components and the table; the exact shape of the pop-up's options; how the browser sends what was read; how quoted values are cleaned; spacing and motion within the drawings.

## Calls to check

1. Tell Jason sends in one press. It no longer opens the form, so people can't add their own words to it.
2. "Try again" becomes Tell Jason only after a second try doesn't work. New notes, reminders and contacts keep Tell Jason until trying again can't make a copy.
3. An error someone closed by hand is no longer filed in the bell.
4. Orbit retries loading once, quietly, before it shows an error.
5. The Errors page is for reading only. No "solved" button.
6. The Errors page is about what people saw. Errors they can fix are listed but don't add to the number on the tab, and background jobs stay in Sentry.

# Error experience, step 2: decisions made while building

The plan is `2026-12-31-error-experience-step-2.md`. This file lists what was decided on the way, and why.

## Before the build
- **Pull request 847** also closes three leaks found while it was brought up to date: the driver's own error from a grouped write, an uncaught failed query read as stack frames, and the same through Sentry's handler for unhandled rejections.
- **Errors are saved only where page views are:** not on previews, and not on `next dev` with a real database. Otherwise a developer's own crashes would land on the Errors page.

## The table
- **Its own `save_key` column** on notes and reminders. `external_id` already means "not written by hand" to the activity page and the admin trends.
- **The data export has six columns:** day, page, words, count, first and last time. Everything else is Orbit's own.

## Cleaning the words
- **The cleaner has its own walk over an error and its causes** and does not call `redactDbError`. That one reads the whole message before anything is cut, and it turns an odd cause into "[redacted]", which loses its code. `scrubText` already drops the values of a failed query.
- **Column and table names in a failed query stay**, though they stand in double quotes. Without them its first 120 characters say nothing.
- **A quoted word with an underscore stays, unless it looks like a file name.** `"contacts_user_email_uidx"` stays and `"ada_lovelace_cv.pdf"` goes.
- **Words people were shown lose every quoted value**, with no exceptions.
- **A message over 2,000 characters loses everything after its first quote**, because the end of that quote may not have been read. Only a failed query keeps its quoted names.
- **Two problems at one place are two when their status or code differs.** The key keeps a number right after `HTTP`, `status`, `code` or `error #`, so a 401 and a 500 are apart, and React's #418 and #31. It also keeps a bare 400 to 599, so `Google Calendar 403` and `Google Calendar 500` are apart, unless that number counts something (`412 people`), gives a time (`412ms`) or a position (`line 412`). In front of the message it always stays, because the AI providers write `500 status code (no body)`. What can be counted is a list of words, so a new one there can make one problem look like several. Every other number is left out.
- **A name that is not in quotes can't be recognised.** That is why the messages below were changed at the source.

## Messages that no longer hold a person's content
- `src/lib/agent-send-approve.ts`: nothing comes out, but the contact's name now stands in quotes, so the cleaner hides it.
- `src/lib/ai.ts`: the first 200 characters of the model's answer. Its length stays.
- `src/lib/ai-batch.ts`: the provider's sentence about one request of a batch. Its code stays.
- `src/lib/apollo.ts`: Apollo's reply.
- `src/lib/capture-ingest.ts`: the names of files that were too large, a PDF or of a type Orbit can't read. The type stays.
- `src/lib/companies.ts`: the company's name.
- `src/lib/connectors/google-calendar.ts`: Google's reply.
- `src/lib/connectors/google-contacts.ts`: Google's reply.
- `src/lib/connectors/granola.ts`: Granola's reply, also in the errors of the MCP library. The name of the tool or the code stays.
- `src/lib/connectors/microsoft-calendar.ts`: Microsoft's reply.
- `src/lib/connectors/microsoft-contacts.ts`: Microsoft's reply.
- `src/lib/connectors/notion.ts`: Notion's sentence.
- `src/lib/connectors/oauth.ts`: the sentence of a refused sign-in.
- `src/lib/contact-message-submit.ts`: Resend's sentence, which can quote the sender's address.
- `src/lib/contacts-file.ts`: nothing comes out, but the file's column names now stand in quotes, so the cleaner hides them. In a file with no header row they are a person's details.
- `src/lib/email/attachments.ts`: the attachment's file name.
- `src/lib/email/providers/gmail.ts`: Gmail's reply to a send.
- `src/lib/email/providers/outlook.ts`: Microsoft's reply to a send.
- `src/lib/gmail.ts`: Google's reply, in six messages.
- `src/lib/linkedin-connections.ts`: the same as `contacts-file.ts`.
- `src/lib/outlook.ts`: Microsoft's reply, in seven messages.
- `src/lib/outreach-send.ts`: Resend's sentence, which can quote the address it refused.
- `src/lib/outreach-sender.ts`: Resend's sentence.
- `src/lib/tools/chat-writes.ts`: the same as `agent-send-approve.ts`.
- `src/lib/typesafe-api.ts`: TypeSafe's reply, which can repeat the text that was sent. Only the status stays: its codes would need one more file on every signed-in page.

Where a reply came out, the status and up to three of the provider's own codes stay, as in `Google Calendar 403 PERMISSION_DENIED insufficientPermissions` (`refusal` in `src/lib/http/parse-response.ts`). Resend's messages keep its error name.

## Saving
- **`reportError` hands the error over, and the server's start decides who takes it.** Nearly every page and all the scripts load `report-error.ts`, so it may bring neither the database nor `next/server`. The saver is put on `globalThis` when the server starts. In a script, and while the site is built, there is none and nothing is saved.
- **The row is written after the answer has gone out,** so nobody waits for it. If it can't be written it is dropped, with one line in the log. It never goes to `reportError`, which would hand it back.
- **Only an error with words is saved.** `reportedFailure` always has them. Code that calls `reportError` and then answers the person itself passes them. A plain report or a best-effort warning was nobody's answer.
- **Every warning a person was shown is saved,** though the log and Sentry get one a minute.
- **One statement checks the account and counts up.** An account without a `user_settings` row gets nothing: it was just deleted. Everyone who is signed in has that row, in demo mode too, because the first request makes it.
- **The rule for where errors are saved is one function,** `recordsHere` in `src/lib/records-here.ts`, for page views and for errors.
- **A code is in the list once.** Next makes an uncaught error's code from its message and stack, so the same error has the same code every time. It moves to the front and doesn't push the others out.
- **An uncaught error is saved under the code as Next made it,** because that is what the browser gets. It belongs to nobody and has no words until the browser says who read what.
- **An uncaught error is waited for, and also given to `after()`.** Next itself waits only when a page or a route handler throws, not for a component or an action, and the server could stop before the row is there.
- **What an admin is told about a customer's subscription belongs to nobody.** Under the customer's account it would be in their data export, as something they were shown. The account's id is in the log and in Sentry, as `accountId`. The dialogs and the server take the words from one file, and a grant that Stripe refused for two subscriptions is saved once, like the one warning the admin got. When Stripe can't be asked while the Lifetime dialog opens, that is saved only for an account that isn't on Lifetime yet, because the dialog that takes it away says nothing about it.
- **Each route of the browser extension says what its panel shows when it fails.** Often that is the panel's own line, not the server's message, and some calls the panel makes by itself fail in silence. When the request doesn't tell a silent call from a shown one, nothing is saved. That is so for who is on the page, and for the event picker, which is also asked when the page lists nobody.
- **A voice call that can't start is saved for its caller.** The admin's connection check runs the same code and only says that it didn't work, so it has no words.
- **An error while Next rebuilds a page it keeps a copy of isn't saved.** People get the last good copy meanwhile.
- **A rate limit or a refusal in plain words that nothing caught is saved,** though a caught one isn't. The person doesn't get its words then, only a general line.
- **The check after a checkout (`action.billing.confirm-checkout`) has no words.** The page says nothing when it goes wrong.
- **When Google or Outlook doesn't list the calendars,** the action throws, and in production the browser only gets a code. The thrown error now carries the real one as its cause, so that code leads to it. The values of a failed database statement are taken out first, because Next logs the cause too.

## Errors people can fix
- **The cause decides.** A `UserFacingError` with a `cause` was a refusal from outside: a connected service, an AI provider, a file. It is saved as fixable and its code comes back beside the words. Without one it is Orbit's own check, and nothing about its answer changes. One rule, so there is no list of messages to keep.
- **The cause is what is saved, not the error around it.** The words have their own column, and the same refusal behind two wordings is still the same refusal.
- **A cause names the service, the status and a short code,** never a sentence, which can quote a note. For an AI provider `aiRefusal` makes it. Gemini puts its code only inside the JSON that is its message, so it is picked out there by its shape. For the other services it is `refusal`, as before.
- **They don't go to Sentry or the log.** That goes for a sign-in that ended (`ReauthRequiredError`) and for an AI balance or model too, which used to be reported as errors or warnings.
- **A background job is as it was.** Nothing is saved as fixable under a `job.` place, and an empty balance there is still a warning with a code.
- **A capture or a phone scan that failed for something the person can fix is stored without its code.** Each refusal has a code of its own, so with it the desktop would show the same refused pages again every time. The code still goes back in the answer.
- **The capture page draws a card when the words have a fix or there is a code** (`isCard`). A code alone doesn't tell, and "Open AI settings" must not depend on it.
- **A plan limit is like a rate limit:** the person reads its words, and nothing is reported or saved. Being signed out, held or suspended is no fault either, but there the person reads the place's own words, as before.
- **A thing that is gone is no fault.** `GoneError` is for an answer, a contact or a reminder that isn't there any more. Its message stays in the code, and the person reads the place's own words. Which of the "not found" errors throw it, and which are still plain and count as faults, is under "The failures that said nothing".
- **A 5xx from an AI provider is a fault, whatever its words say.** "The model is overloaded" reads like a model that isn't available. The words stay, but it is reported and not marked as fixable.
- **A key refused while it is being saved counts too:** the AI providers, TypeSafe, Luma and Eventbrite. A key with a character no key has is Orbit's own check, so nothing is saved.
- **What nobody reads is not saved.** The capture page asks for a meeting's summary again and ignores a failure. That call has no browser date, which the recorder always sends, so the action can tell them apart. `checkDriveReadiness` also runs when the pointer passes over the button, and then saves nothing.
- **Some places have no card.** Compose, "About you", the key fields and the recorder show the words as plain text with no button. The code comes back to them all the same, so that the server can be told it was read, and how they look didn't change.
- **A model that is missing on Orbit's own key is Orbit's fault.** The person didn't pick it and can't change it, though the words say so. `runOnGrant` marks the error, and it is reported as before.
- **`errors.ts` saves through `hook.ts` directly.** Browsers load `errors.ts`, and `hook.ts` imports nothing, so nothing of the server comes along. In a browser there is no saver.
- **`asActionResult` is told the action and the account only where a service can refuse.** Elsewhere there is nothing to save.
- **The scan of a drive in the background saves nothing.** The same code runs when a person picks the files, and only that call says where it is.
- **Photos with no text in them count as a file that can't be read.** When a page failed for a reason that has no words of its own, there is no cause, because that isn't the photo's fault.
- **Granola's sign-in keeps only the code,** like its tool calls. The library puts Granola's whole answer in the message.

## What the person read
- **The browser says it with the page view's beacon,** as a third kind of post to `/api/p/v`: the code, the words and the address. No new route, because the hosting plan has no room for one. The answer is always the same empty 204, so nobody can use it to find out which codes exist.
- **It is not analytics.** The switches that turn analytics off don't apply to it. Where nothing is recorded (`recordsHere`), the origin check, the limit per address and bots do.
- **The server makes the page's pattern itself,** with the function page views use. The browser sends only the path, never the query, which can hold what someone searched for.
- **An error is read when its card is drawn.** A pop-up behind two others, or a card in a closed panel, counts too, because the browser can't cheaply tell. An error page counts after its quiet retry, so a page that came back by itself was read by nobody. The screens for no connection and for an outage aren't about one error, and send nothing.
- **A report looks twice,** at once and two seconds later, because the browser can be faster than the save. After that it is dropped.
- **One transaction does it all, and takes a lock on the code first.** Neon over HTTP has no transaction one can talk to, but it runs a list of statements as one. The second of two reports with the same code waits, and then sees what the first one moved. So two people get a row each, and one person's second tab moves nothing more. A row of nobody's that has none left is deleted in the same transaction.
- **One person moves one occurrence of an error a day for each page.** An uncaught error has the same code every time, so a reload of the error page can't be told from the error happening again. What stays behind is still counted, as nobody's.
- **Two pages can share a code.** Next makes it from the message and the stack. An uncaught error's place names its page in the same form as the report, so the row of the page being read comes first, then the reader's own, then the newest.
- **The row keeps the day the error happened,** also when it is read after midnight.
- **Another person's row is as good as not there.** A report can mark only a row of the reader's own, or move one of nobody's. An account that was just deleted gets no row.
- **What an admin reads as somebody else isn't marked.** With Clerk's "Impersonate user" the server saves the error under that person, who never saw it. The session says that somebody else is behind it, so the report is dropped. "View as a general user" only hides the admin's tools and never changes the account, so there the admin is the reader. A sign-in link from the admin page opens an ordinary session, which nothing tells from the person's own: what is read there counts as read by them.
- **`record` is the words without the name, file or address,** as in "Couldn't send to a contact". It goes beside the words from the place that puts the name in, because nothing can find a name in a sentence afterwards. For a list of files it is the words after the file's name. `plainWords` still runs on the server, as a second net.
- **A test reads every error pop-up in the source** (`smoke-toast-copy`, which already did), and the `failure` words of every `runEdit` and `runToastAction`, and fails for an inserted value without a `record`. Its exceptions are four places that insert only a number, listed with the reason, and one that is no longer needed fails too.
- **Most of those pop-ups have no code today.** They are Orbit's own checks in the browser, and nothing is sent for them. The `record` is there for the day a code comes along.
- **Words shown without a card are told of through `plainErrorRead`,** as in Compose, "About you", the key fields, the recorder's banner, the file chips in chat, an event's guest list and the admin's dialogs. They look as before.

## Details, on the server
- **`GET /api/admin/error-details` is the only way a saved cause leaves the server,** beside the Errors page. It decides by the session and by "View as a general user", and reads nothing else of the request but the code.
- **Everyone but an admin gets the export's 404, always the same one,** with `private, no-store` on it too, and before anything is looked up. The test compares the whole answers with each other, headers included.
- **In production a signed-out visitor doesn't get that far.** The proxy answers every address under `/api` that isn't public with the same 401, also one that doesn't exist. Making this route public, so that its own 404 is seen, would tell a stranger that it is there. The route still refuses by itself, if the proxy ever lets someone through.
- **What is no code is answered like a code that isn't there,** `{ found: false }`, without a lookup. A code is up to 64 letters, digits, dashes and underscores, as the browser's report takes them.
- **An answer looks at the last 30 days only,** also for the row with the code. A row that the hourly cleanup hasn't taken yet is as good as gone. A day's row counts by its last time.
- **Two statements, not one.** The first finds the row that speaks for the code, the second adds up its problem. In one statement every row with the code would be joined to every row of the problem, and an uncaught error has one code for everybody.
- **A lookup that breaks is reported, but not saved,** because `reportError` gets no words. The admin reads "Couldn't load the details", without a code, since no row is behind it.
- **An admin whose own account can't be read gets the 404 as well,** as on every admin route: then the server doesn't know that it is an admin.

## Details, on the error
- **The code for the line is fetched as soon as the server says who is looking,** not with the first error. A card that gets the line late would grow under the pointer, and without a connection the line would never come. When it can't be fetched, an admin sees what everyone sees.
- **Inside the app the pulse says it** (`canOpenAdmin`), and on `/admin` its own layout does. It is off again when the app's frame goes away, so the next person to sign in doesn't inherit it. An answer that comes after that is for nobody: the console may have said by then who is looking. An error before the first pulse has the line as soon as the pulse is there.
- **On the pricing pages the failed answer says it,** and only for an admin who isn't viewing as a user. A checkout that failed in the browser, without an answer, has no line there.
- **`global-error` has no Details.** It replaces the whole page, and nothing in it knows who is looking.
- **What was thrown waits beside the code,** in the same place in the browser's memory (`error-ref.ts`), for five seconds, and is handed over once. The report to Jason and the note that an error was read are made from the words and the code, so it can't get into them. On screen it goes without its code, and is cut at 500 characters. A failure that an action returned has nothing thrown, and says so, or it would show what is held for another error with the same words. Shown again under the same words, by a parent or because it failed a second time, a card keeps what was thrown.
- **What Next gives in place of an error on the server isn't shown.** It is the same for every one of them, so there it only says "No record of this one" or "Couldn't load the details". In a production build it isn't the well-known sentence but "Minified React error #441", so the line knows that number and three parts of the sentence, and one is enough. A test takes the text from the Next that is installed, and fails if an update changes it beyond that.
- **Opening it asks once.** A record stays. After "No record of this one" and "Couldn't load the details" closing and opening it asks again: an error is saved after the browser has its answer, so a quick press can be ahead of the record. Without a code there is nothing to ask, so it says at once that there is no record. A second failure under another code is asked about anew.
- **"Couldn't load the details" also shows what the browser knows,** as "No record of this one" does. It says nothing about rights, because a 404 is also what a database that is down gives.
- **Who and how often has one form:** who, then how often in 30 days, or just "once". "Only you, once", "You and 3 other people, 12 times in 30 days", "1 other person, twice in 30 days". An error can be saved without its account, so when some of the times are nobody's it says "You and maybe others", and when all are, "Not known who".
- **A page that Orbit has no pattern for is left out,** as in the admin console, where the saved page is "/unknown". The place already names it.
- **In a pop-up the line has a row of its own across the whole card.** With it the card is a grid, and the icon, the words and the button stay where they are without it. The card is held at the bottom of the window and grows upward, so its buttons are on the right: on the left, Copy would land under the pointer that just opened it.
- **A pop-up that is being read stays,** also when the connection comes back. Its timer is set to the longest a timer can be. With no timer at all, sonner takes the time spent reading off the ten seconds that follow, and the card would go the moment Details is closed. When the line goes while it is open, the card has its ten seconds again: a pop-up outlives the app's frame, for example on the way to the pricing page, and nobody could close Details then. A click on the text doesn't close it, so it can be selected.
- **On a page error the line takes no height,** because the screen is centered and would move when it opens. It hangs under the buttons and brings the empty room a page leaves above the bar at the bottom, so its last button can be scrolled clear of it.
- **It is outside what is read aloud** when an error appears. What it says after it was opened is read aloud, because someone asked for it.
- **Copy takes the words, the lines and the code.** The words are what Tell Jason sends, with the caller's own second line. The code is only there.
- **The line's own code is about 700 bytes for everyone** (compressed, on every app page), and the rest is downloaded by admins only.

## The Errors page
- **The page asks for an admin itself, before anything is looked up.** An admin who views the app as a user still gets it, as every page of the console, because the way back is there.
- **A row's numbers are those of Details:** every time in 30 days, seen or not. What it says a person read, and on which page, is only what somebody really saw. A problem nobody saw says "No words were shown", also when words were saved with it.
- **"They can fix this" needs everyone who had it to be able to.** A missing AI model is the person's to fix with their own key and Orbit's with Orbit's, and it can be the same problem. Then it isn't marked. The tab looks only at what was seen in the last 24 hours, so it counts such a problem when somebody in that time had it and couldn't fix it.
- **The number on the tab counts a day's row by its last time,** as everything about these rows does. It is one statement on the index by time, and the shell asks for it once per request. When it breaks, the tab has no number, and nothing says that something is wrong.
- **A search looks at every occurrence, not only at the words in the row.** So an older wording finds its problem too, and a name finds what that person had, with everyone's numbers. A straight apostrophe finds a curly one. An account without a name or an email is shown by its id, so the id is found as well.
- **Every code that is kept counts for a problem's Tell Jason messages,** though the page shows five. A saved row keeps the newest five of a person's day. So after five more failures of the same problem on that day a code isn't found any more, and neither Details nor the page knows it: a message that was sent with it loses its row. Only messages of the last 30 days count, because an uncaught error keeps its code for ever. An uncaught error on two pages is two problems with one code: the message is shown with the one whose page it was sent from, and with both when that doesn't tell. Only problems in the list are compared, so when a search leaves the right one out, the message is with the other.
- **A code shows every problem that has it, opened.** An uncaught error on two pages is two problems with one code, and nothing says which one was meant.
- **"The newest 100 are listed" also stands there when there are exactly 100.** It is true then too, and saves counting the rest.
- **The search and the switch are two buttons of one GET form.** The search button comes first, so Enter presses it, and it keeps the switch as it is. So the page needs no code of its own in the browser. With JavaScript off nothing is shown, though: like every tab of the console it comes after a loading screen, and Next swaps that with a script.
- **When the list can't be read it is reported, but not saved,** as for Details: looking at errors must not make one.
- **The console is always light,** so the page has no dark look.

## The failures that said nothing
- **A `catch` on the server that hands back words, an empty result or an older one either reports, or belongs to a group below.** It reports when a person asked for something and something of Orbit's or a service broke. The words stay as they were, unless they were an error's own message.
- **Reporting has two forms.** Where the person reads fixed words about the failure, it is saved with them and the code goes back beside them. Where they read nothing about it, it is a warning without words, and a warning without words is never saved: "Errors people saw" is about what somebody read.
- **Two places say words and are warnings all the same.** Chat's step "Couldn't list everyone …" (`chat.lane.list`) is one line in the list of what chat looked at, and the answer under it goes on without the list. The spoken briefing's "couldn't be read just now" (`voice.daily-briefing.*`) goes to the model, which says it in its own words. Neither has a place for a code, and nobody acts on them.
- **A failure of a kind Orbit has a sentence for says that sentence** instead of the general one of the place: it took too long, the provider is down, a limit was reached, a key is missing. So a mail merge or a bulk send can say "That took too long" where it otherwise says "That didn’t send — try again?".
- **What was left out of a page or an answer is a warning.** That is a section of a page or of the admin console, the reads chat makes before it answers and its lookups (`chat.context.*`, `chat.lane.*`, `chat.tool.*`), the parts of a spoken briefing, a photo note without its dates, talking points made by rule, a meeting's prep without its event, people to meet without your event guests, a batch with one draft missing. The rest of the page or the answer is right, and nothing on it says that something is missing.
- **That is also what keeps a page view or a poll from filling the table.** A warning is at most one line a minute per place and per server instance in the log and in Sentry, however many people open the page: each instance counts for itself, in memory, so ten busy ones can write ten. Two reads with one place would hide each other, so each read has its own. Something that is saved is one row per person, problem and day. The one page that saves is an event's: its guest list says "could not be loaded just now", so somebody read it. It is saved for whoever opened the page, and marked as read once the browser has drawn it.
- **A gate in front of a call that repeats by itself stays quiet:** meeting chunks and segments, speech usage and the feedback streams. While the account can't be read, each of them asks again every few seconds. The gates in front of something a person pressed do report. Where that ends in a sentence about the failure, it is saved with that sentence (an export, an attachment, chat). Where the browser drops the answer, it is a warning: the two gates that hand out a microphone token, looking yourself up, the link to an imported file.
- **An export that breaks off half-way is saved as one nobody is known to have read.** It has gone out as a 200 by then, so no code can reach the browser, and the Errors page lists it only with "Include errors nobody saw". The browser says the same of a lost connection, so the words blame neither: "Couldn’t build your export".
- **`/api/feedback/problem` stays quiet too.** It is the way an error is told about, so a failure of its gate would be an error about an error. For the same reason nothing in `user-errors/`, `report-error.ts`, `request-errors.ts`, `error-events.ts` or `/api/csp-report` reports its own failure. They write to the console at most.
- **"Not found" is no fault when the thing is gone or was never this account's:** `ContactNotFoundError` and `SurfaceHiddenError` are now quiet by their name, and the campaign, the message, the meeting and the reminder that are gone throw a `GoneError`. A "not found" where Orbit should have had it still counts: an import that is being stopped, a calendar subscription while it syncs, a contact in the middle of a merge.
- **An AI provider's 5xx is a fault, also when its text reads like a refusal.** "The model is overloaded" reads like a model that isn't there. So photo pages and recruiter drafts now report it. An empty answer from the provider counts as a fault as well.
- **A batch makes one report, not one for each item.** Fifty guests looked up on LinkedIn while the search is down are one report, and saved only when the press found nobody, because only then does the person read words. The same goes for rating contacts and for recruiter drafts. A mail merge and a bulk send report once at the end and give one code for the whole send: a row keeps five codes, so of fifty most would find nothing. They also return a sentence for each message, which no screen shows yet. What Orbit itself refused (no address, the day's limit) is never reported. What a service refused (a number that replied STOP) is saved only when no message met a fault. Neither hides a fault further down the batch.
- **What runs in the background keeps its `job.` place,** also when it runs the same code as a button: the campaign search, event details and a contact's work history say who asked.
- **Pressing "Import from Drive" is saved, passing over the button isn't.** `checkDriveReadiness` is told which of the two it was.
- **A sign-in that comes back broken is saved, but its code isn't in the address.** The settings page reads a fixed word from the address, and a code there would end up in the browser's history. Pressing Cancel and a state that ran out aren't saved. A code that OpenRouter turns down with a 4xx is a warning, as it mostly ran out or was used already.
- **A page for one campaign that couldn't be read still says 404,** as before, and now reports it. The same goes for a link to a contact that was merged into another one. A link that was mistyped is recognised before anything is looked up, so it reports nothing.
- **A source in chat that couldn't be opened isn't a source that is gone.** It says "Couldn’t open that source — try again?", is saved, and is asked for again the next time it is opened. "That note has been removed." is only for one that is gone.
- **What falls back to something worse reports why.** Orbit's own transcription, before the person's own key is used or asked for; the embedding of a question, before the search goes by words alone; the scores of people found; the person's own people-search key; the details of someone in a note who was asked about twice; the managed AI switch, which says "Orbit’s AI isn’t available right now" when it can't be read. All are warnings. For a question's embedding there is one place, where the provider is asked (`getQueryEmbedding`), and only a provider that broke counts: not the short wait that ran out, and not a missing or refused key.

These are harmless, and stay quiet:
- **A probe whose failure is the answer.** `new URL`, `JSON.parse`, `decodeURIComponent`, `Intl`, a schema's `.catch`, a file or a cookie that can't be read as what it should be (`parse-page.ts`, `contacts-file.ts`, `openrouter-oauth.ts`), `decryptOrNull`, `isGmailConfigured`, a host that doesn't resolve (the resolver's own error stays behind the words, as its cause). A key that couldn't be checked is "unverified", and that is what `ai-key-check` is for.
- **A malformed body.** It gets its 400.
- **An answer for another program.** The API and MCP envelopes (`api/http.ts`, `mcp/handle.ts`), the `.well-known` routes, webhook deliveries and `verifyEndpoint`, whose words are kept with the delivery. A scheduled route's failure goes into its run (`finishCronRun`), and the admin sees it there.
- **Who is asking.** A gate that can't read the account answers 401 or 404, and a check of what is released (`isSurfaceLive`, `userCanUseAi`) answers no. That is the safe side. It holds for what the page asks by itself, for pictures and for what the same fault reports a moment later. A gate in front of something a person pressed isn't in this group (see above), and neither is `releaseCheckFor`: chat would lose tools without a word, so it stays closed and reports. An admin's page gives its 404 for every reason, so it doesn't say which one. `generateMetadata` falls back to a plain title, and the page under it fails by itself.
- **Work that somebody else repeats.** Embeddings, briefs, scores, passages, brand colors, avatars and Radar's refresh after a change are done again by their sweep, and an import or a capture that didn't start is picked up by `process-stalled`. An import and a capture keep their failure on the job itself, where the person reads it, and a brief reports from the inside, so the `.catch` around the call has nothing to add.
- **Background work.** The sync scheduler, the sweeps, the queues, the batches, Radar's run, the digest and the account purge count what failed, put it back or go on without it. Nobody is waiting for them.
- **Cleaning up.** Closing a stream, letting go of a lease or a hold, deleting a file or a photo that nothing points to any more, taking back a token at Google.
- **A record of something that did happen.** Usage, page views, gate hits, timings, search and survey events, attribution, billing and webhook logs, "last active", "seen". Losing one changes nothing for the person.
- **A cache.** `ai-result-cache`, the search cache of the people search, public work history. A miss asks the source again, and that one reports. In `embedding-cache` that is only the check of which provider is in use: the embedding itself reports.
- **An optional second opinion.** The decision models (`decisions/`), the rerank, `understandQuery`, `vetoVerify`, the lookup of new people in a note, which stops when its time is up. Without them the rules decide, as they do for everyone who has none.
- **Background for a prompt.** Goals, your name and career, how you met, writing notes, vocabulary, the time zone. The draft or the answer is a little less fitted, and right. A question's embedding is not background: without it chat and the search find fewer people and notes.
- **The cause is dealt with right beside the handler.** The caller reports it, it is thrown again, it is kept on the row, or the same promise is awaited again without a `catch`.
- **A picture.** An avatar, a logo, a cover or a thumbnail that can't be had leaves the initials or the icon.
- **What is on every page.** The app's pulse, chat's suggestions, the survey prompt, the presence beacon, the look for the last email of a person when Compose opens. Each tries again with the next page.
- **A promise that is read somewhere else.** Its empty `.catch` only keeps Node from ending the process before the real reader gets there. The dashboard's Radar is read by three sections and reports once, where it starts.
- **`after()` and `revalidatePath` outside a request.** They throw in a script or a test, and there is nothing to do then.
- **The database's own setup and the demo.** An index or an extension that can't be made is written to the log at start, and Orbit runs without it.

## Try again on something new
- **The key belongs to the contents, not to the press** (`src/lib/save-key.ts`). Pressed again unchanged, or by Try again, the same words go out under the same key. Changed words get another one, and the old card goes. A key lives from the empty form until it is saved or the form is closed, because the same words days later are something new.
- **The server gives back what a key made, unchanged,** whatever is sent with it. Writing the new words over it could undo what the person did since. It looks before the daily limit is counted, so a second try takes nothing from it.
- **The key has a column of its own and is unique for each account.** Of two tries at the same moment the database lets one in, and the other gets that one's row.
- **A deleted reminder is made anew.** Deleting only marks the row, so the form would say "Reminder set" about one that isn't there. The old row stays deleted and gives up its key.
- **A note that was read and reviewed is known by its words and its person,** as it was before, and has no key. The log sheet says that it is a second try (`again`), and the server looks for what the first one left in the last hour.
- **When those words are already logged for that person, the sheet says so and writes nothing.** It stays open: "Those words are already logged — edit that note, or reword this one". Changing the old note could write old over new, and "Logged" wouldn't be true. Only a second try with the same type and day counts as the same save.
- **A second try waits for a first one that is still being written,** for about 20 seconds. Nearly every save is done by then, and the reason for a refusal wouldn't reach the browser in production. A first one older than five and a half minutes has lost its writer, since no save may run that long: the second try carries on with it, and counts the notes and reminders it finds there as its own.
- **Meeting notes in chat have one key for each guest,** made from the key of the save. So a second try writes only the guests the first one didn't reach. Undo takes back every save, one call for each, because the server takes back only so many notes at once.
- **For a date an import found, the key stands for the flag,** because its reminder is due "now" and a time would make every press something new.
- **Notes pasted about several people don't send `again`.** They can make new people, and looking for the first try is no lock: someone could be added twice. New contacts, "We talked" and everything that sends or charges keep Tell Jason too.
- **A form closes after Try again only if it still holds what was saved.** What was written since stays.
- **In production Try again also appears for a refusal in Orbit's own words,** when an action throws it, as it does for the day's limit of reminders. Next takes the words away on the way to the browser, so nothing there can tell it from a fault. It costs a useless press. To show the words the action would have to return them.

Known, and left:
- A form closed after a lost answer and written again makes a second one. It can be seen and deleted, and a lost one can't be got back.
- Changing the type or the day and pressing Save while the first save has no note yet loses that change, and the sheet says "Logged and summarized".
- A reviewed note that was deleted before Try again is still said to be logged, and "already logged" also comes for a note that has been edited into other words since.
- Undo of several saves of a meeting's notes stops at the first that can't be taken back, so one that is gone keeps the later ones.

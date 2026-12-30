# Error experience, step 1: decisions made while building

Decisions the design and the plan left open, made during the build without asking, in the order they came up. After each, what it costs if it was the wrong call. What was left for later is at the end.

Design: `docs/superpowers/specs/2026-12-29-error-experience-design.md`. Plan: `docs/superpowers/plans/2026-12-29-error-experience-step-1.md`.

## The hidden code and the report
1. A held code is dropped when the same words come back for an error without one, and an error written for people keeps the code it already carries. If wrong: a small change in `errors.ts`.
2. The code also travels through errors passed on in the browser and through the chat's stream; otherwise Tell Jason loses what people could read before. If wrong: a few one-line edits.
3. A report is cut to 500 characters, its page to the longest path the server accepts, and gives up after 15 seconds. If wrong: three numbers.
4. An error reported once keeps its first code when it is passed on. If wrong: one line.
5. A result without a code says so, so it can't pick up another error's. If wrong: one line.
6. A code stored behind words is split off in the card itself, not by every caller. If wrong: the split moves.
7. What a card is about is stored without its code, because the bell and "Write to Jason" show it. If wrong: nothing visible.
8. When a second try fails without a code, the first try's code is kept. If wrong: Jason looks at the first failure of the same action.

## The card and its button
9. A fault in the AI key Orbit pays for gets Tell Jason, not "Open AI settings". If wrong: one line.
10. The pencil and bell icons are chosen in one place. If wrong: trivial.
11. A failed save that a newer save has replaced says nothing. If wrong: an older failure goes unmentioned, though the newer save has answered.
12. A second line that isn't plain text is drawn as before. If wrong: that pop-up looks older.
13. Two cards with Try again are never merged, even with the same words. If wrong: two similar cards at once.
14. Ten files that called the pop-up library directly now go through Orbit's own. If wrong: ten imports to put back.
15. An error closed by hand doesn't fly towards the bell, because nothing is filed there. If wrong: cosmetic.
16. Each save has a name of its own, separate from its pop-up's. The pop-up library drops one sent again too soon. If wrong: nothing visible.
17. Only the close button's own focus stops the flight to the bell, and reduced motion is respected there. If wrong: cosmetic.
18. A late Try again never closes an editor with newer text, nor opens another note over the one being read. A card's button works while a dialog is open. If wrong: an editor stays open one press longer.
19. `ui/popover.tsx` was changed for that, though it wasn't on the plan's list. If wrong: a card's button closes the popover behind it.
20. Saving the order of a day's notes counts as one save per day. If wrong: nothing is lost.

## A page that didn't load
21. The card's code is not in every page's first load; it comes when a button is pressed. If wrong: pages grow by a few KB.
22. All ten page-error files use Next's new name for the retry. Without it, Try again does nothing.
23. The browser tab remembers that a retry was made. Without that, a bad answer reloaded the page ten times in 16 seconds.
24. No quiet retry during a meeting recording or a voice call. If wrong: the person presses Try again.
25. The connection is checked before the quiet retry. If wrong: the same press.
26. The last-resort error page retries only when the server had answered. If wrong: one press more, on a very rare screen.
27. A page that loaded because of a retry makes no quiet retry of its own. If wrong: that tab shows the error a second or two sooner.
28. A screen reader hears the heading and sentence at once, and Tell Jason's result separately. If wrong: something is read twice.
29. The retry when the connection returns also runs during a meeting or call, as it did before. If wrong: a rare reload in the middle of a recording.
30. After a full reload, the error counts once more and Tell Jason starts over. If wrong: one extra count.

## Pricing, words and size
31. Both checkout buttons catch a dropped connection. Without it the whole pricing page went down.
32. "Compare plans" and "Upgrade to Max" sit below the card, which is left-aligned. If wrong: spacing on one page.
33. Words returned by the server are held to the three new rules only, not to every older rule about tone. If wrong: a rewrite of hundreds of strings.
34. A webhook check still says "answered HTTP 404": it is the person's own address, and the number is how they fix it. If wrong: one line.
35. The size limit was kept, by loading some dialogs when they are opened (Task 12 was added for this and covers every app page). If wrong: the lazy loading can be undone.
36. An error's words, Try again and the way home stay in the first load, so they show with no connection. Tell Jason on the page screen stays there too, at under 1 KB. If wrong: 1 KB.
37. The size limits were not lowered, though they could be (about 396 and 187 KB). If wrong: pages can grow back unnoticed.
38. "Sending…" can last up to 30 seconds at worst. If wrong: a shorter limit.

## From looking at it
39. Beside any button but Try again, "try again?" reads "It may work if you try again". About 290 messages end that way. If wrong: one line.
40. A missed error in the bell may take two lines. If wrong: titles are cut on phones again.
41. The dark close button and the pop-ups over the Capture button were fixed here, though older. If wrong: two small style changes.
42. "Nothing to write from yet" still offers Tell Jason until step 4. "Open AI settings" stays as designed.

## From the final review
43. **Changes approved words.** "He’ll see what went wrong, so there’s nothing to explain" shows only when a code goes along. Without one it says "He’ll see this message and the page you were on", because the first isn't true then. If wrong: one line.
44. Tell Jason has its own limit, five in five minutes, so reports don't use up messages. If wrong: someone could send ten in five minutes.
45. A card that is sending or has sent ignores the same problem while it is up. If wrong: a second, separate failure with the same words shows a moment later.
46. The chat's half-finished answer has Tell Jason. The meeting recorder's inline errors wait for step 3.
47. The limit on files loaded for every signed-in page went from 113 to 114, for one file of 25 lines. If wrong: fold `error-ref.ts` into `errors.ts`.
48. The profile now shows the interval that was saved; it said "Not set" after a reload. Found on the way. If wrong: one line.
49. When only the server knows which reminders a change covers, every open Try again on a reminder goes. If wrong: someone repeats an unrelated change by hand.
50. A reminder the server changes by itself (email, Radar) doesn't end a Try again on screen. If wrong: that retry could undo the server's change; the fix would be a version check on the server.
51. The final fixes got a second, small round, because they broke two CI checks and one button. Those changes were read once more, not reviewed by a fresh reviewer. If wrong: eight small commits to look at (c432932f4 to ab2994836).
52. An older fault was left alone: see "Older than this work" below.
53. One browser test's expectation was updated for the two-line card. If wrong: one line.
54. After Jason saw the screenshots, the pop-up became one row: icon, words and button on one center line. Every pop-up and the job card went from 320px to 384px wide to make room. If wrong: `--orbit-corner-width` in `theme.css`.
55. An error under a full-width button (Start Pro, Start Max) is centered, with Tell Jason as wide as that button. Errors in a box of their own put the button at the right; chat and credit packs keep it at the left, under the words. If wrong: the `layout` prop of `InlineError`.

## Left for later
**Step 2**
- The cloud notes picker shows a stored provider error as it came.
- Whether the new sentence on the privacy page needs a new terms version. That page also says feedback comes "through the in-app feedback button", and Tell Jason now sends it too.

**Step 3**
- Inline errors without a button: the scan QR code, the meeting recorder, import and capture history rows, the job widget, the capture queue, the cancel dialog and billing button, and the Gmail and Outlook scan panels.
- Clearing a follow-up has no message when it fails; the whole page shows the error instead.
- The "Reach out" sheet of a related person says "Not set" for a saved interval.

**Step 4**
- Messages people can fix that still offer Tell Jason, such as "Nothing to write from yet" and "Couldn’t copy".

**Older than this work**
- A reminder change made while Orbit can't be reached waits in the browser and is sent when it is back. If the same reminder was changed again in between, the older change wins, and a finished reminder can reopen (`src/lib/offline-queue-store.ts`). Found by reading, not reproduced.
- Events saved earlier keep "That page returned 500." until they are read again.

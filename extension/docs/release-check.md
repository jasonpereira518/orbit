# Release check

What only a person in real Chrome can see. Go through it before every release,
with a copy of that release [loaded by hand](../README.md#loading-a-copy-by-hand).
The order keeps tab changes few, so go top to bottom. If something is not as
written, stop and fix it before you release.

It saves real things to the account you use: two notes, a follow-up date, one new
contact, an event with its guests, LinkedIn photos of people you already have, and
posts of theirs in Radar. Nothing is sent to anyone.

## Before you start

- [ ] The app is deployed with the routes this release needs, and the checks in
      the [README](../README.md#checks) pass.
- [ ] Remove Orbit from `chrome://extensions`, then load the new copy and pin its
      icon. Chrome remembers a site you once allowed, and usually gives it back
      without asking, so section 8 works once for each fresh copy. (Removing it and
      loading it can each open a tab. Close them.)
- [ ] `chrome://extensions` shows the new version on Orbit's card, with no errors.
- [ ] You are signed in to Orbit in this Chrome, and the panel's Settings show your
      account. If they don't, check the
      [two lists that can keep the copy out](../README.md#loading-a-copy-by-hand).
- [ ] You have a second Orbit account to switch to later.
- [ ] In the panel's Settings, every site under "Read these sites without asking"
      is off.
- [ ] In Orbit, "Save LinkedIn posts from the extension" is on in Radar's
      settings. It is off to begin with.
- [ ] Have these ready:
  - someone in your orbit with a LinkedIn profile, **overdue**, with one open
    reminder. Set it on their page in Orbit, under **Remind**: press **Calendar**
    and pick today. That gives the reminder and the person the same moment, noon
    UTC, and **Done** is offered only when the two match exactly. They are overdue
    once noon UTC has passed, so for an earlier check do this the day before.
  - a LinkedIn profile of someone who isn't in your orbit
  - two more reminders due today or earlier
  - an event in Orbit. Its name is enough; if it has a date, one that has come.
  - a Luma or Partiful event whose guest list you can open

## 1. Someone you know (LinkedIn, tab 1)

- [ ] Open the overdue person's profile and click the Orbit icon with the mouse.
      The panel opens and shows them, and Chrome asks nothing.
- [ ] The band shows their LinkedIn photo in a solid gold ring, and under their
      name their role and company: the page's if it gives either, else Orbit's. It
      shows their LinkedIn headline only when neither has one. The large line says
      "You were due to follow up with …".
- [ ] Press **Done**. It says "Marked done", with Undo, for about five seconds.
- [ ] Press **Undo** in that time. They are overdue again.
- [ ] Press **Snooze**. It says "Follow-up in 7 days" for about two seconds, and
      the large line no longer says they were due. In Orbit, the reminder and the
      person both have the new date.
- [ ] Make the panel as narrow as it goes, then wide. Nothing is cut off, apart
      from a long name in the band, or the line under it, ending in "…".
- [ ] Switch the computer between light and dark. The panel follows, and
      everything can be read in both.

## 2. Someone new (same tab)

- [ ] Go to the new person's profile. The panel follows without a click, because
      it is the same site. The ring is dashed, and the large line says "… is new to
      your orbit".
- [ ] Check it narrow and wide, light and dark, as above.

## 3. A half-typed note

- [ ] Go back to the person you know. Press **Note** and type half a sentence.
- [ ] Open Settings and close it again. The words are still there.
- [ ] Go to the new person's profile. The panel stays with the first person and
      says "Another page is waiting — this isn't saved yet".
- [ ] Switch to another tab and back. The words are still there.
- [ ] Press **Save note**. The panel moves on at once to the page you are on, too
      soon to say "Note added". In Orbit the note is on the person you typed it
      for.
- [ ] Go back to the person you know: someone new has no **Note** button. Type
      another note, go to the new person's profile again and press **Discard**. The
      panel moves on, and that note is nowhere in Orbit.

## 4. Other websites (tab 2)

- [ ] Open a new tab with someone's personal site. Before you click, the panel
      shows Home and "Click the Orbit icon to read this tab", with nothing left
      over from tab 1.
- [ ] Press the keyboard shortcut (`⇧⌘O` on a Mac, unless it was changed). The
      panel reads the page, as a click does.
- [ ] Close the panel and press the shortcut again. The panel opens.
- [ ] If the page is about someone new, press **Add … to your orbit**. The ring
      closes in gold, and the person is in Orbit. If this page isn't, do it on any
      ordinary website that is about one person.
- [ ] Go to a GitHub profile. The panel asks for a click, because it is another
      site. Click: it shows the person, or Home if the page doesn't say enough
      about them.
- [ ] Go to a company's team page and click. The panel answers without an error.
      It can't list a team yet: expect Home, or the first person whose LinkedIn
      profile the page links to. Such a page seldom says which name is theirs, so
      for someone new the large line can be "Someone new to your orbit".
- [ ] Switch between tabs 1 and 2 a few times. The panel always shows the tab
      you are on.

## 5. Home (tab 3, any page about no one)

- [ ] The large line says how many things are due today, and the list matches
      Orbit's.
- [ ] Turn on VoiceOver (`⌘F5`). It reads the large line as a heading.
- [ ] Press **Done** on one reminder, then on another. VoiceOver says "Marked
      done" both times.
- [ ] Press **Undo** before it goes. The second one comes back to the list. Turn
      VoiceOver off.
- [ ] Undo the first one too. The panel no longer offers that, so press **Reopen**
      on it in Orbit's Reminders.
- [ ] Search for someone by name. They appear, and pressing their row opens a box
      for a note about them.
- [ ] Open Orbit itself in this tab and click the icon. The panel stays on Home and
      says "Orbit doesn't read its own pages".

## 6. No connection

- [ ] On Home, with the panel closed, turn Wi-Fi off and open the panel. Within
      about five seconds it says "Orbit can't be reached", and never "Not signed
      in", in Settings either.
- [ ] Turn Wi-Fi on. The panel recovers, by itself or with **Try again**.
- [ ] In tab 1, go back to the person you know. Once the panel shows them, turn
      Wi-Fi off and click the icon. Within about ten seconds it says "Orbit can't be
      reached". If it still shows the person, a strip says it: "Orbit can't be
      reached — showing what it had".
- [ ] Turn Wi-Fi on and press **Try again**. The person is back and the strip is
      gone.

## 7. Lists

- [ ] LinkedIn's feed, in tab 1: the panel shows **Scan this page for people I
      know**, and reads no posts until you press it. Press it: it says whose posts
      it saved, or that no one you know posted there. (With Radar's setting off
      there is no button, only a line that says where to turn it on.)
- [ ] LinkedIn's connections page: "Log at an event" lists the people on screen, 25
      at most, and your recent events. (With only events still to come, or none, it
      says "No recent events" instead.) **Sync connection photos** scrolls the list,
      and **Stop** stops it.
- [ ] A Luma or Partiful event, with the guest list closed: the panel says "Open
      the guest list first", or lists only the few people the page itself shows.
      Open the list and click the icon: it lists the guests, and **Save … guests to
      Orbit** saves them to the event and adds nobody to your contacts.

## 8. Site switches

- [ ] In Settings, turn GitHub on and choose **Deny** when Chrome asks. The
      switch stays off.
- [ ] Turn it on again and choose **Allow**. The switch goes on. Open a GitHub
      profile in a new tab: the panel reads it without a click.
- [ ] Take GitHub away in Chrome's own menu (right-click the Orbit icon, then the
      site access choices) and come back to the panel. The switch is off.
- [ ] Turn it on once more. Chrome may not ask this time, since you allowed it
      before. Then turn it off with the switch: a new GitHub tab asks for a click
      again.

## 9. Signing out and in

The panel can be about a minute late to notice that you signed out: until then it
holds a pass that is still good. A sign-in it doesn't notice by itself. A click on the
icon, or **I've signed in**, makes it look, and neither touches what you have typed.
Closing the panel and opening it again always works, but that drops it.

- [ ] Sign out of Orbit in another tab, and come back to someone you know. Within
      about a minute the panel says "Sign in to use Orbit here". The band keeps the
      name and photo the page itself shows, and nothing Orbit knows about them is
      left.
- [ ] Press **Sign in to Orbit**. Beside the tab it opens, the panel says "Waiting
      for you to finish signing in…". Sign in there as the second account and click the
      icon: Home shows that account's own list.
- [ ] Go back to the person. The panel shows the second account's own answer. Nothing
      from the first one shows, on Home, in the search or in Settings.
- [ ] Sign out, and wait until the panel says so. Press **Sign in to Orbit**, sign in
      as the first account, and this time press **I've signed in**. Its people are
      back.
- [ ] Beside someone you know, press **Note** and type half a sentence. Sign out in
      another tab and come back. Within about a minute a strip says "Signed out —
      sign in, then click the Orbit icon again to save this", and the text is still
      there.
- [ ] Sign in as the second account in that other tab, come back and click the icon.
      The band says Orbit, with nobody in it. All there is below it is a strip:
      "Unsaved text from another Orbit account — sign in to that one to save it", with
      **Discard**. Don't press it.
- [ ] Sign out again and wait for the "Signed out" strip: the text is back. Sign in as
      the first account, come back and click the icon. The strip goes, and the person
      and the text are as you left them. Press **Save note**: in the first account's
      Orbit the note is on the person you typed it about.

## 10. The update notice

It shows only when the server is newer than the copy, so a matching pair never
has it. To see it, set `EXTENSION_CONTRACT_VERSION` in
`src/lib/extension/contract.ts` one lower, run `npm run build`, and load that
`dist/`. Then undo the change and build again. Never commit it.

- [ ] The panel says "A newer Orbit extension is ready". Type half a note about
      someone you know: it now says to save or discard that first, and **Update**
      can't be pressed.
- [ ] Press **Cancel** on the note, then **Update**. A copy loaded from a folder
      says to press the reload arrow in `chrome://extensions` once the folder has
      the new files, and the button is gone.

## After

- [ ] In Orbit, delete the test contact, the notes and any event you made for this,
      and put back the dates you changed. Guests saved to an event go with it. The
      photos and the Radar posts stay with the contacts they belong to: Orbit has no
      button to remove one.
- [ ] Reload the real build, and check its version in Settings under About.

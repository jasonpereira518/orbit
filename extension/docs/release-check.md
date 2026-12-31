# Release check

What only a person in real Chrome can see. Go through it before every release,
with a copy of that release [loaded by hand](../README.md#loading-a-copy-by-hand).
The order keeps tab changes few, so go top to bottom. If something is not as
written, stop and fix it before you release.

It saves real things to the account you use: a note or two, a follow-up date and
one new contact. Nothing is sent to anyone.

## Before you start

- [ ] The app is deployed with the routes this release needs, and the checks in
      the [README](../README.md#checks) pass.
- [ ] `chrome://extensions` shows the new version on Orbit's card, with no errors.
- [ ] You are signed in to Orbit in this Chrome, and have a second Orbit account
      to switch to later.
- [ ] In the panel's Settings, every site under "Read these sites without asking"
      is off.
- [ ] Have these ready:
  - someone in your orbit with a LinkedIn profile, **overdue**, with exactly one
    reminder on the day they were due
  - a LinkedIn profile of someone who isn't in your orbit
  - two more reminders due today or earlier

## 1. Someone you know (LinkedIn, tab 1)

- [ ] Open the overdue person's profile and click the Orbit icon with the mouse.
      The panel opens and shows them, and Chrome asks nothing.
- [ ] The band shows their LinkedIn photo in a solid gold ring, and their
      LinkedIn headline. The large line says "You were due to follow up with …".
- [ ] Press **Done**. It says "Marked done", with Undo, for about five seconds.
- [ ] Press **Undo** in that time. They are overdue again.
- [ ] Press **Snooze**. It says "Follow-up in 7 days", and the large line no
      longer says they were due. In Orbit, the reminder and the person both have
      the new date.
- [ ] Make the panel as narrow as it goes, then wide. Nothing is cut off, apart
      from a long name or headline in the band ending in "…".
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
- [ ] Press **Save note**. It says "Note added", and in Orbit the note is on the
      person you typed it for. The panel then moves on to the page you are on.
- [ ] Type another note, move to another page and press **Discard**. The panel
      moves on, and that note is nowhere in Orbit.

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
      profile the page links to.
- [ ] Switch between tabs 1 and 2 a few times. The panel always shows the tab
      you are on.

## 5. Home (tab 3, any page about no one)

- [ ] The large line says how many things are due today, and the list matches
      Orbit's.
- [ ] Turn on VoiceOver (`⌘F5`). It reads the large line as a heading.
- [ ] Press **Done** on one reminder, then on another. VoiceOver says "Marked
      done" both times.
- [ ] Undo the second one. It comes back to the list. Turn VoiceOver off.
- [ ] Search for someone by name. They appear, and their row opens.

## 6. No connection

- [ ] On Home, with the panel closed, turn Wi-Fi off and open the panel. Within
      about five seconds it says "Orbit can't be reached", and never "Not signed
      in", in Settings either.
- [ ] Turn Wi-Fi on. The panel recovers, by itself or with **Try again**.
- [ ] In tab 1, beside the person you know, turn Wi-Fi off and click the icon.
      Within about five seconds it says it is offline or can't reach Orbit. If it
      still shows the person, a strip says "Offline — showing what Orbit had".
- [ ] Turn Wi-Fi on and press **Try again**. The person is back and the strip is
      gone.

## 7. Lists

- [ ] LinkedIn's feed: the panel shows "Scan this page for people I know" and
      reads no posts until you press it. (Saving posts needs Radar's LinkedIn
      setting in Orbit.)
- [ ] LinkedIn's connections page: "Log at an event" lists the people on screen.
      **Sync connection photos** scrolls the list, and **Stop** stops it.
- [ ] A Luma or Partiful event: with the guest list closed the panel says "Open
      the guest list first". Open the list and click the icon: it lists the guests,
      and **Save … guests to Orbit** saves them to the event and adds nobody to your
      contacts.

## 8. Site switches

- [ ] In Settings, turn GitHub on and choose **Deny** when Chrome asks. The
      switch stays off.
- [ ] Turn it on again and choose **Allow**. The switch goes on. Open a GitHub
      profile in a new tab: the panel reads it without a click.
- [ ] Take GitHub away in Chrome's own menu (right-click the Orbit icon, then the
      site access choices) and come back to the panel. The switch is off.
- [ ] Turn it on once more, then off with the switch. A new GitHub tab asks for a
      click again.

## 9. Signing out and in

- [ ] Beside someone you know, sign out of Orbit in another tab. The panel says
      "Sign in to use Orbit here" and shows nothing about them.
- [ ] Sign in as the second account. The panel shows that account's own answer.
      Nothing from the first one shows, on Home, in the search or in Settings.
- [ ] Sign out, and back in as the first account. Its people are back.

## 10. The update notice

It shows only when the server is newer than the copy, so a matching pair never
has it. To see it, set `EXTENSION_CONTRACT_VERSION` in
`src/lib/extension/contract.ts` one lower, run `npm run build`, and load that
`dist/`. Then undo the change and build again. Never commit it.

- [ ] The panel says "A newer Orbit extension is ready". Press **Update**: a copy
      loaded from a folder says to press the reload arrow in `chrome://extensions`
      once the folder has the new files.
- [ ] With a half-typed note, **Update** can't be pressed and it says to save or
      discard first.

## After

- [ ] Delete the test contact and notes, and put back any dates you changed.
- [ ] Reload the real build, and check its version in Settings under About.

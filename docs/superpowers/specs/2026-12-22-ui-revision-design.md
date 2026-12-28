# UI revision: design

Date: 2026-12-22. Status: plan approved by Jason; dashboard look approved (option A). The looks
of the other five pages are drawn and still waiting for approval. No schema changes.

## Intent

Orbit's signed-in pages look unremarkable and are rough in the details. Give each page one thing
that leads, and make the same kind of thing look the same everywhere. Same brand, new layouts:
`docs/brand.md` still decides colour, type, logo and motif.

What the code and a running demo showed on 2026-12-22:

- Nothing leads. On the six pages, 819 of 875 text-size classes are 14px or smaller.
- What needs you today is split over three dashboard cards, and one person can be in two of them.
- Row padding, section titles, small labels and focus rings differ between neighbours.

Pages in scope: dashboard, contact profile, contacts, reminders, capture, chat. Out of scope:
landing, pricing, admin, settings.

## The dashboard

It is the page people are on most, so it has to be simple and put the most important things
first. In order:

1. **Night-sky band** (236px, 222px on a phone). The page name, one sentence saying what matters,
   one button, and people on three rings. People who are due wear a gold ring, and every face
   links to its profile. Reduced motion gets a still version.
2. **Four buttons**: Add someone I met (Capture), Ask my network (Chat), Write to someone (the
   email composer), Record a meeting (Meetings). One is left out when its page is hidden for the
   account.
3. **Today**: one list of up to five rows in place of the Reminders and Follow-ups cards.
   Meetings still to come first, at most two. Then what is due, by the tiers in
   `src/lib/due-counts.ts`, then longest overdue. One row per person, one button per row, the rest
   in the row's menu. "N more", All reminders and All follow-ups sit at the foot.
4. **Worth reaching out to**: three people, each with the reason and a Write button. Radar's small
   card takes this place for accounts that use Radar.
5. **Your network**, **Goals**, **Your orbit in numbers** and the plan card: every card that is
   there today stays, on white cards, each linking to its full page.

Other states:

- Drafts waiting for approval always sit directly above Today, outside the visibility switches.
- All caught up: the sentence says so and Today is one line with what comes next.
- New account: the sentence asks for a first person and the setup steps take Today's place. The
  four buttons wait until there is someone to write to or ask about.

The sentence, its button and the list come from one ranked result, so they cannot disagree with
each other or with what Cosmo names as important.

## Text styles

Five named styles in `src/app/theme.css`, so a size is a decision made once:

| Style | Looks like | For |
|---|---|---|
| `type-lead` | Fraunces, 26px, 36px from `sm` | the one sentence a page opens with |
| `type-section` | Fraunces, 22px | the title over a group of cards |
| `type-row` | Outfit, 16px, medium | a row's own name |
| `type-support` | Outfit, 14px, muted | the line under it, a label beside a number |
| `type-meta` | Outfit, 12px, muted | fine print; nothing outside a badge goes smaller |

## Approaches considered

- **A headline and one lead item, then quiet lists** (chosen). Fixes the actual fault, which is
  that nothing leads. Costs a new way to work out the sentence.
- **Restyle the cards in place.** Cheaper, but twelve sections of equal weight stay twelve
  sections of equal weight.
- **Cut the dashboard to a list and two cards** (built in November, never merged). The simplest
  page, but Jason wants every card kept. Its Today list is reused here.

For the dashboard itself Jason compared two drawings: a slim band with one Today list (chosen),
and a taller night sky over separate Reminders and Follow-ups cards.

## Order of work

One pull request at a time, each from fresh `main`. Jason merges.

1. Text styles, the headline logic and this page.
2. Dashboard.
3. Contact profile.
4. Contacts, after #877.
5. Reminders.
6. Capture, after #874, #877 and #885.
7. Chat, after #773, #839, #841 and #877.
8. A closing sweep over all six.

3 to 7 start only once that page's look is approved. The shared page header they need is added
with the first of them, not before.

# Chat cards and answer layout

Approved Dec 6 2026. Mockups: https://claude.ai/artifact/MRn62PgHSeqAZwVks1EadS

## Why

Chat's cards looked inconsistent (four radii, three fills, two contact-card implementations
that had drifted apart), answers were cluttered (up to seven stacked layers), and cards could
not do much. Jason also asked for more colour: company logos and brand colours, and people's
photos.

## Decisions (Jason's)

- **Answer first.** In order: activity as one quiet line, prose, at most 3 people then
  "+N more", confirm cards, at most 3 follow-ups, and a toolbar that stays quiet until hover or focus.
- **Card taps save now with an inline Undo**, never confirm first (PR 2).
- **Contact quick actions:** Log a touch, Remind on a chosen day, Quick note (PR 2).
- **New card kinds:** Meeting, Reminder and Company (PR 3, with a `chat_messages.blocks` column).
- **Colour:** a person's photo, ringed in their company's brand colour, with the company logo
  as a badge. The company name is shown in its brand colour (`companyBrandText`, AA-safe).
  Meetings are tinted sky and reminders gold.

## Approaches considered

1. **One card kit shared by `/chat` and the ask bar** (picked). It removes the drift at the
   source, and the ask bar gets everything `/chat` has.
2. Restyle each surface in place. This is the cheapest change, but the two contact cards would drift again.
3. Use the generic `Card` primitive. Its padding and header slots fit page sections, not
   dense inline answers, and every chat card would override most of it.

## The kit (`src/components/chat/cards/`)

- `chat-card.tsx`:
  - `ChatCard` is the shell: 12px radius, 1px border, `bg-background`, 12px padding, and a mark, title, subtitle, trailing, body and actions. It comes in `full` and `compact` densities.
  - `PersonMark` and `KindMark`.
  - `CardAction`, a 28px quiet icon button with a required label.
  - `ChatChip`, `SendEmailButton`, `SentLine` and `useCopied`.
- `contact-card.tsx`: `ContactCard`. It replaces `RecommendationCard` (`/chat`) and
  `MiniRecommendation` (ask bar, which also had an unhandled reminder rejection).
- `answer-body.tsx`: `PeopleFold` (a container-query grid, so the ask bar stays one column),
  `FollowUps`, `AnswerToolbar`, and the shared `rolesById`, `photosById` and `recsForIds`.

The confirm cards, draft blocks and draft editor are ported onto the shell. Citation
popovers and confirm cards now show real photos.

## Builder's calls

- `ChatBlockPerson` gains an optional `company`, so the brand colour shows while streaming.
  A reloaded thread has only the stored role line until PR 3 persists blocks.
- The ask bar's width spring stays a literal: it is tuned, and no motion token matches it.
- "Confirm all" uses the filled `default` variant, like a single Confirm.

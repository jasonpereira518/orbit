# People search: the new ranking

What was changed after the [baseline of 22 December 2026](2026-12-22-people-search-baseline.md), how well it does, and
what it still gets wrong. For whoever changes this search next.

"Today" is the search before this work (commit `e7648549e`), kept as a frozen copy in
`scripts/lib/legacy-hybrid-search.ts`. "New" is the code at `26a4c2443`. Three numbers in a row are best person first
/ nDCG@10 / found in 12, which the baseline note explains.

## What changed for somebody who searches

- A sentence works. Small words are read: "used to work at Google" asks for who left.
- Other ways to say it are found, as far as somebody listed them: "VCs" finds investors, "people in Texas" finds
  Austin, and "who could build me a bookcase?" finds a carpenter.
- Whoever matches part of the request is listed too, after those who match more of it.
- Among people who fit about equally, the closer contact and who fits the user's goals come first. Of a crowd who fit
  equally only the closest are read in full, 40 at most for the ask bar and 160 on Contacts, and a goal moves up nobody
  else.
- "Who should I talk to this week?" is answered from the user's goals, **but not in chat**.

All five hold for the ask bar, the v1 API and the MCP tool. Elsewhere, and for meaning:

| Where | What is different |
| --- | --- |
| Contacts | One or two letters find literal matches only, as before: "VC" does not find an "Investor". Literal matches are shown first, or, where nobody matches every word, who ranks best without goals and meaning. The new order follows a moment later, unless another sort is chosen. A filter picks from the literal matches and the best 80 |
| Chat, before it answers | Its search does not answer "who should I talk to this week?" from the goals; the tool that chat can call does. Where a model has made Google a filter, who left counts no more than who is there. When an open question finds more than 12 people, a model may choose among them, so the order here is not the last word |
| The constellation | This search lights up the best 40 at most, so the order decides who is among them |
| Somebody named in chat; the ranking of mail | Closeness and goals add nothing to the search's score. Mail gives its points for a profile that matches the role by this search's share of the best fit, and no longer by rank |
| Meaning | Contacts, the ask bar and the constellation ask for it from three words on, and so does chat's search, for any question. The API and the MCP tool do not |

| Part | What it does | Files in `src/lib` |
| --- | --- | --- |
| 1. Reading the request | which words count, what the small ones say of the others, other forms | `search-request.ts`, `search-cues.ts`, `search-vocabulary.ts`, `search-context.ts` (goals) |
| 2. Finding and shortlisting | one statement over texts, tags and work history; a rare word weighs more | `search-words-arm.ts`, `sql-text.ts`, `contact-count-memo.ts` |
| 3. The final order | fit from 0 to 1, then a small nudge for closeness and goals | `search-fit.ts`, `contact-search-rank.ts` (names first) |

`hybrid-search.ts` runs the three. Beside the statement it asks for names (`trigram-check.ts`) and, where it is given
one to look for, meaning.

## Scores

| Questions | Today | New |
| --- | --- | --- |
| **Held-back**, 40 | .525 / .570 / .613 | .825 / .901 / .960 |
| **Tuning**, 80 (tuned on, so it flatters) | .588 / .663 / .709 | .950 / .965 / .956 |
| **All**, 120 | .567 / .632 / .677 | .908 / .943 / .957 |
| **Per kind**, 15 each, 10 of them tuned on: | | |
| name | 1 / 1 / 1 | 1 / 1 / 1 |
| org | .733 / .855 / .917 | 1 / 1 / 1 |
| conditions | .600 / .683 / .790 | .933 / .957 / 1 |
| topic | .533 / .624 / .683 | .867 / .915 / .950 |
| synonym | .067 / .162 / .233 | .933 / .927 / .933 |
| notes | .733 / .760 / .783 | .867 / .943 / .989 |
| context | .200 / .309 / .344 | .733 / .872 / .852 |
| tie | .667 / .663 / .667 | .933 / .933 / .933 |

| Target | Result | Met |
| --- | --- | --- |
| Best first on held-back at least .80, and 20 points above today | .825: 33 of 40 where 32 were needed; 30 points | yes, by one question |
| nDCG@10 on held-back at least .85 | .901 | yes |
| No kind below today, over all 15 | none is | yes |

The new scores are the floors in `scripts/eval-fixtures/people-search-baseline.json`. `smoke-people-search-ranking`
fails in CI when one is not reached.

## How far to trust the scores

**The held-back set is no longer a clean test.** The result that met the targets is the third look after tuning began,
and the first two missed.

| The new search on the held-back set | Commit | Result |
| --- | --- | --- |
| First version, before any tuning, run twice | `b9e40f4a4`, `3772d3641` | .650 / .773 / .858 both times |
| First look | `bc0b937f2` | .775 / .843 / .912: both targets missed, by one question and by .007 |
| Second look, after one more round of tuning, as agreed before the start | `f58bc08d5` | the same |
| Third look, after the owner asked for one more round of tuning | `c2a68f41c` | .825 / .901 / .960 |
| To write the floors | `26a4c2443` | the same |

- Whoever tuned after a look was told only that the totals narrowly missed, never which kinds were weak. But the
  first version's scores stood in a report that whoever tuned first could read, and anybody can work out the weak
  kinds from the table above and a tuning run. Do not, if you tune.
- In the last round a text search over `scripts/` read through the held-back file. Its lines were dropped before
  anything was printed, and nobody saw a question.
- **A second check does not meet both targets.** 80 other questions came from somebody who knew neither the code nor
  the other questions, and whoever tuned has not seen them: .675 / .702 / .720 before the last round, .800 / .833 /
  .855 after, so nDCG is under .85. The totals were looked at after every change of that round. Today's search was not
  recorded on them. Nor are these 80 in the repository, nor 184 more that were tuned on.
- Held-back `tie` questions reuse the pairs of the tuning ones. Of the 23 held-back questions with one right answer,
  14 share that person with a tuning question.
- One question is 2.5 points of the held-back set and 6.7 of a kind. Read small moves with that in mind.
- The 340 people are made up and everything is in English.
- **No score has a meaning match in it,** since there was no AI key. What counts as alike (`MEANING_FLOOR` and
  `MEANING_RANGE` below) was never tried on the similarities of a real model. Two are in use, `gemini-embedding-001` and
  `text-embedding-3-small`, and their scales may differ.
- The pgvector query has run as it stands in the code, but only on PGlite with a stand-in for pgvector written in SQL
  (`smoke-hybrid-search`). There it brings the same people as the search without pgvector, in the same order and as
  alike. On pgvector itself, with its type and its index, it has not run since it was changed. Where it fails, the
  search goes on by words and names.
- **The scores are of the search alone, not of an answer in chat.** On the tuning questions Contacts and the ask bar
  score the same, and so does chat's call while no model has added filters or words. None of those questions asks for
  nobody in particular, so what is answered from goals alone has no score there.

## Speed

Milliseconds, today → new, of the search alone, on PGlite, on a shared computer whose speed swings up to threefold.
**Compare only the two numbers of one run.** "Command" is `npm run eval:search -- --set tuning --size N`, with 6
rounds at 340 and 4 above. "Production handle" adds `NODE_ENV=production`, where the server keeps its database handle.
Bold: slower than today.

| People | How | Median | p95 | Most statements |
| ---: | --- | --- | --- | --- |
| 340 | command | 14.7 → 14.3 | 25.8 → 24.1 | 4 → 3 |
| 340 | production handle, three runs | 9.2 → **9.4**; 9.7 → **9.9**; 9.8 → **10.0** | 17.2 → 16.3; 17.3 → **18.2**; 17.1 → **18.1** | |
| 5,000 | command; production handle | 63.5 → 49.3; 56.9 → 42.9 | 102.7 → 80.4; 92.9 → 67.8 | 4 → 4 |
| 50,000 | command | 50.5 → 49.9 | 285.4 → 204.2 | 4 → 4 |
| 50,000 | one round of changes earlier (`93fe4b7fc`): command, twice; production handle | 49.7 → 48.4; 50.5 → 48.1; 46.4 → 44.5 | 274.3 → 196.8; 260.9 → 197.6; 267.9 → 196.5 | 4 → 4 |

**At 340 people the new search is not faster.** With the production handle its median was .2 ms worse in all three
runs. In three others, where versions took turns, its median was a little better. Call it a tie.

| Still slower than today (median, or median / p95) | Today | New |
| --- | --- | --- |
| **First search of an account in a server process**, 340 people | 9.72 / 16.82 | 14.00 / 21.88 |
| 600 words of notes on everyone, 340 people, 5 goals and 10 projects | 15.3 / 38.6 | 20.8 / 59.3 |
| the same without goals | 13.25 / 34.8 | 13.95 / 35.5 |
| 5,000 people with such notes (a noisy run) | 146 / 546 | 155 / 709 |
| 5,000 people: "a"; "ar"; "pe"; "john" | 15.7; 7.3; 9.4; 23.3 | 34.1; 10.6; 12.5; 27.7 |
| 5,000 people: "engineers"; "get a job"; "raise money"; Stanford alumni | 28; 37; 36; 33 | 39; 47; 38; 64 |
| 50,000 people: "engineers", which 15,800 have and today's search finds nobody for | 26–36 | 117–160 |

All but the first row are from `93fe4b7fc` or shortly before it. An account that has grown to 50,000 since it was last
counted has one search of 423 ms instead of 46.

**Not measured on Neon.** The local database runs one statement at a time. Neon runs several side by side, so a search
there waits for its slowest statement, not for the sum of them. A large part of the gain at 340 comes from asking for
words and names in one statement. On Neon the two already ran side by side, so little of that gain is to be expected.
Less work in the database and the server should carry over. An early probe compared the first version of the word
statement with the slower of the two that it replaced, which is closer to Neon. It was 7–25 ms **slower** at 5,000
people, and from 137 ms faster to 116 ms slower at 50,000. Measuring takes a throwaway Neon branch with made-up
people, and the owner's yes first.

## What decides the order

**Where a word matches** (`PLACE` and `SAID` in `search-words-arm.ts`), by what the small words say of it. A form is
another ending of the word; a short form is another way of saying it.

| Match | Nothing said | "at" | "in" biotech | "near", or "in" Austin | alumni | "ex-", left |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Name | 1 | .6 | .6 | .6 | .6 | .6 |
| Company, school or title | .97 | 1 | .97 | .7 | .97 | .7 |
| Tag | .97 | .97 | .97 | .97 | .97 | .9 |
| Job they have now | .97 | 1 | .97 | .7 | .97 | .7 |
| Location, industry, how met, opportunities | .9 | .9 | 1 | 1 | .7 | .7 |
| Form in a name | .9 | .6 | .6 | .6 | .6 | .6 |
| Form in a company, school or title | .9 | .9 | .9 | .7 | .9 | .7 |
| Short form in a company, school or title | .85 | .85 | .85 | .7 | .85 | .7 |
| Short form in a tag | .85 | .85 | .85 | .85 | .85 | .85 |
| Short form in a location, industry and so on | .85 | .85 | .85 | .85 | .7 | .7 |
| Job they left | .85 | .85 | .85 | .7 | 1 | 1 |
| Form in a location, industry and so on | .81 | .81 | .9 | .9 | .6 | .6 |
| Summary or notes | .7 | .7 | .7 | .7 | .7 | .7 |
| Anything else | .6 | .6 | .6 | .6 | .6 | .6 |

- "In" or "from" before a place on the lists is read as "near", which is why "in Austin" stands there.
- In a tag or in work history a form counts like the word itself. A short form is not found in work history, nor in a
  name. An email address is found when all of it is typed, not by the company in it.
- Where the small words only suggest a meaning, a word gets the better of its column and the first one. A company typed
  as its whole name, and nothing else, gets .98 as a name does (`NAME_FIT` below).
- The first column is as first written, but for the short form in a location, once .6. The others came with the small
  words. Tuned since: "at" from .97 to 1, or "people from Bank of America" put who lives in America first; a location
  after "ex-" from .9 to .7, since where people live is not what they left.

| Constant | Value | What it does | Tuned |
| --- | ---: | --- | --- |
| **`search-words-arm.ts`**: `GUESSED_NAME` | .825 | a name that is only guessed at, "Sarah" in "ex-Google Sarah" | from .8, where "Married to Sarah" could pass her; at .85 a close Barbara from elsewhere passed who lives there for "people from Santa Barbara" |
| `MIN_WEIGHT` | .5 | the least a word weighs; else ln(1 + (all − n + .5) / (n + .5)), n people having it | no; other curves tried and dropped |
| `LIGHT_SHARE`, `LIGHT_TOTAL` | .2, .5 | a general word ("experience") against the lightest full one, and all of them | dropped entirely before |
| `SHORTLIST`, `MAX_HITS`, `MAX_EXTRA_TERMS` | 400, 200, 4 | who gets the closer look; who comes back; terms chat may add | no |
| **`search-fit.ts`**: `NAME_THRESHOLD`, `NAME_FIT` | .6, .98 | how alike the name of a person or a company must be to count; what all of it is worth | no |
| `LONGER_NAME`, `STARTED_NAME` | .99, .95 | a longer name than was typed; its beginning, or an initial | new: "Priya R" found every Priya |
| `LOOKS_ALIKE` | .2 | only starts like the word ("direction" for "directors"), beside a full word | from .003, where closeness passed it, to .3, then .2 |
| `ONLY_LOOKS_ALIKE` | .003 | the same without a full word: found, and last | at .3, "sales" put a Salesforce admin first |
| `MEANING_FLOOR`, `MEANING_RANGE`, `MEANING_SHARE` | .25, .45, .5 | meaning makes up at most half of what is missing | no, and never scored |
| `CONTEXT_CAP`, `BELOW` | .12, .99 | the most that closeness and goals add, and less than .6 of the lightest full word; goals count double | value no; general words were later left out of "lightest" |
| `NOTED`, `WORDS_TO_MATCH` | .5, 3 | a goal's word found only in the notes; words that show a goal fits | notes did not count before |
| `WEAKEST_PLACE` | .6 | the last row above; also what seeing to a need is worth, against the least telling word beside it | no |
| **`search-request.ts`**: `MAX_WORDS`, `MAX_LENGTH`, `MAX_NAME_WORDS`, `MAX_FORMS`, `MIN_MISSPELLED` | 8, 1000, 4, 6, 6 | words and characters read; words in a name; forms per word; letters a word needs to be checked for a slip | no |
| **`hybrid-search.ts`**: `SEMANTIC_SIMILARITY_FLOOR`, `RECALL_GUARD_DIVISOR`, `RRF_K`, `SPARES`, `CONTEXT_WAIT_MS` | .25, 4, 60, 3, 50 | meaning kept, which is `MEANING_FLOOR`; a filter (only chat has them) that fills under a quarter page searches wider; the last tie; spare people read; longest wait for goals, unless they are the whole request | no |
| **`trigram-check.ts`**: `TENTHS_ALIKE`; and three numbers inside `hybrid-search.ts` | 3; 2, 40, .9 | tenths alike from which a name is found at all; names and meaning each bring twice a page, 40 at least; who only the wider search finds gets .9 of the lowest | no |
| **`search-context.ts`**: `MAX_GOALS`, `MAX_PROJECTS`; **`contact-count-memo.ts`**: `TTL_MS` | 5, 10, 60000 | the newest goals and projects read; how long the size of an account is remembered, in ms | no; the last is new, for speed |

## Word lists

All are in `search-vocabulary.ts`, with some thirty short ones that `search-cues.ts` reads, but for `LEGAL_SUFFIXES` (15,
`company-name.ts`) and `FTS_STOPWORDS` (65, `search-tokens.ts`).

| Lists | Entries |
| --- | --- |
| Each finds the others: `SAME_WORK`, `SAME_ROOT`, `SAME_PLACE` | 225 groups of 722 words, 42 of 170, 26 of 58 |
| One way only: `WIDER_WORK` (with the 23 of `CRAFTS`), `PLACES_IN`, `PEOPLE_OF`, `SHORT_STATES` | 113, 188, 61, 35 |
| Who sees to what: `NEEDS`, and `SOMEBODY_ELSES_JOB` against false ones | 130 rows of 418 needs, 60 |
| Small words: `GENERAL_WORDS`, `REQUEST_FILLER`, `SAYS_NOT_WHO`, `FILLER_AFTER`, `FILLER_BEFORE`, `OWN` | 251, 29, 108, 41, 81, 35 |
| Endings and slips: `SPELLED_RIGHT`, `KEEPS_ENDING`, `WHOLE_WORDS`, `FOUND_BY_START`, `VERBS_IN_E`, `NOT_PLURAL` | 148, 47, 44, 15, 11, 4 |

- **What may go in:** what is right in a stranger's network. Never a word because a benchmark question needs it, and
  nothing that also brings people who were not meant.
- **To add one,** decide the direction first. "Vet" finds veterinarians, but "veterinarian" must not find an army vet,
  so that goes one way. Try ten requests with it, and ten where it must do nothing: in a name, in a title, in a place.
  Keep one of each in `search-request.test.ts` or `smoke-hybrid-search`.
- **The lesson of the last round:** a change that stops something must also be tried on what it should leave alone.
  The rule that kept the vet out of "who has a dog" also took the accountant from "who has tax experience". The
  benchmark did not show it. Somebody who had not written the rule found it, by trying requests of their own.

## Expectations changed in smokes and tests

| Where | Change | Why |
| --- | --- | --- |
| `smoke-behavior-golden`, "Sarah" | Marcus Webb now before David Kim | Sarah introduced both, and Marcus is closer |
| the same, relevance after the first | "OpenAI" .995 → .956; "Sarah" .492, .477 → .877, .865 | now a share of the first one's score. MCP clients get this number, and the ranking of mail multiplies by it (12 of 100 points at most). The v1 API does not return it |
| `chat-context-company.json` | relevance 1, .984, .968 → 1 for all three; `fit` 1 is new | all three are at Acme, and differed only by position |
| `chat-context-person.json` | `fit` .833 is new | "last" and "about" are general words |
| `smoke-security-lint` | four more reviewed places with raw SQL | the new statement; they hold only our own names and numbers |

Every older check of `smoke-hybrid-search` stands, and no other older unit test changed. Checks written during this work
did change. A company after "at" went from .97 to 1. In "from Austin, TX" the TX is a place, no guess at a name. "Who has
a dog" finds the owners and no vet, and "someone for a dog" the vets.

## Known limits

These are the limits known, not all there are: everybody who looked found more. They were tried on the finished code,
but for those marked ¹, which are from reports. **Worse** means that today's search has it right, or finds nobody where
the new one shows somebody wrong, or puts them first.

**Usual, and the first three worth a task of their own**
- **Needs and other names reach only what somebody listed.** Of 526 everyday requests, written with the titles that
  would answer them, 421 find one (today 198), after words were added for some of what was missed. "My tooth hurts"
  finds no dentist. The .933 for `synonym` is no measure of this: ten of its fifteen questions were tuned on, the
  bookcase among them.
- **A title with a slash.** "CEO" does not find a "Founder/CEO", nor "accountant" a "CPA/Accountant"; today neither.
  Postgres reads it as a path. It takes a change to the index or a second look at titles. "QA/Test", typed as it is
  stored, finds nobody either, and today it finds its owner. **Worse.**
- **A smaller town with a short state.** For "designers in California", one in "Fresno, CA" is level with one in Oslo.
  Towns in `PLACES_IN` are found, and "designers in CA" is right. **Worse.**
- **By place of use** (table in the first section): chat's search does not answer from the goals, and on Contacts
  "VC", "PM" and "SF" find literal matches only.

**Names and employers**
- "garcia" misses Ana García, though "Ana Garcia" is found. It takes a stored name without accents.
- "Johnson and Johnson employees" puts Boris Johnson before staff who are no closer. **Worse.**
- "Founders from Santa Barbara" puts a much closer founder called Barbara first. No value tried mends it.
- "don" beside 45 people at Don Foods misses Maya Donovan, and "dean" beside 205 deans Ann Deanfield.
- "Sales" puts somebody at Salesforce before "was in sales" in the notes. **Worse.**
- "Who worked at MIT" misses "Massachusetts Institute of Technology" in work history.
- "ex-Google or Uber" can put who is at Uber now first; "used to work at Google or Uber" does not.
- "ex-Poetry Press" puts who works there now first, since poetry is a craft; "ex-Quill Press" does not.

**Language and places**
- English only: "abogado" finds nobody. "Not" is ignored: "designers not in sales" puts sales first.
- "Bookkeepers" misses "keeps the books". "Who will be in Oslo" puts who lives there before who will be.
- "Columbus, OH": a closer contact in Columbus, Georgia comes before one in "Columbus, Ohio".
- "People in northern Italy" puts Northern Trust in Oslo before Milan.
- "Housing lawyers" puts a lawyer in Houston before one in Boston, though neither has to do with housing. **Worse.**
- "Someone from Texas Children's Hospital" puts a much closer Texan at another children's hospital first. **Worse.**

**Jobs, needs and goals**
- "Anyone doing law around Boston" and "law and public policy" do not count an attorney as law. "Someone for my car
  and my sink" finds the plumber only.
- A bare Baker, Pilot, Architect, Coach or Vet is not found for a need, since each means more than that.
- "Who has a big dog" lists the vet after the owner, "who survived cancer" an oncologist, and "the CEO of Cake" shows
  a pastry chef where nobody fits. **Worse.** "Who has a dog to walk" puts the dog walker first, today too.
- "Who could invest in my startup" has an investor relations manager level with an angel investor. **Worse.**
- Goals: with "meet founders who raised a seed round" an investor comes before a founder whose profile does not mention
  a round. "Raise money for a museum" puts an investor before the museum's director, and "land a job" finds a land
  surveyor. **Worse,** all three. Only requests worded as in `ASKS_FOR_ANYONE` are answered from goals alone: "who
  have I not talked to" is not.

**Spelling, crowds and other processes**
- Right words are taken for slips: "farrier" shows a farmer where nobody is a farrier. **Worse.** One check in the last
  round had 23 of 1,193.¹ "Boeing", "Stanford" and "Lockheed" were among them, and are mended. Under six letters nothing
  is checked: "lawer" finds nobody.
- 450 people with "Robotic" as their industry hide five with "Robotics". **Worse.** It takes over 400 matches.
- The number of contacts is remembered for a minute, and dropped when contacts are added or removed. **Another server
  process does not hear of that, and may weigh words by an old count for up to a minute.**¹

## Two commit messages are wrong

Both leave out that conditions fell. On the tuning set:

- `839e6a7a7` says that one context question moves, to a tie. Context fell from .600 / .835 / .829 to .500 / .815 /
  .829, and conditions from .900 / .962 / 1 to .900 / .949 / 1.
- `39637f31c` says "No kind fell". Conditions fell from .900 / .949 / 1 to .900 / .948 / 1. It brought context to .600
  / .859 / .829. `bc0b937f2` brought conditions back to .962.

## Running it again

| Command | Cost here |
| --- | --- |
| `npm run eval:search -- --set tuning` | 14 s, or 36 s with `--rounds 6`; 65 MB on disk while it runs |
| `npm run eval:search -- --size 5000`, and `--size 50000` | 31 s and 95 MB; 66 s and 451 MB |
| `npx tsx scripts/run-smoke.ts --only smoke-people-search-ranking` | 15 s |

- 340 people is the size that is scored. Above it an added person can match by accident, so only time is printed.
- **Whoever tunes must not open `scripts/eval-fixtures/people-search-heldback.json`, must not search over `scripts/`
  as a whole, and must always give `--set tuning` at 340.** Without it both sets are scored.
- The ranking smoke scores the held-back set too, and a failure there prints its totals: one more look. After this
  many, new held-back questions would be worth more than another run.
- To raise the floors, somebody who does not tune runs `npm run eval:search -- --json <the floors file>`, without
  `--set` or `--size`, with which it stops. That scores the held-back set. "Today" must come out the same.

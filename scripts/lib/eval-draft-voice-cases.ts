/**
 * Who `scripts/eval-draft-voice.ts` writes for, and what it takes to pass: an invented sender
 * whose style is nothing like the house format, or a real one read from a LinkedIn export.
 * Pure: the script does the seeding, the drafting and the judging.
 */
import type { ClosenessTier } from "../../src/db/schema";
import { cleanExample } from "../../src/lib/draft-examples";
import { linkedinSlug } from "../../src/lib/duplicates";
import {
  isLikelyPersonName,
  messageDirection,
  parseLinkedInMessagesCsv,
  resolveConversations,
  resolveSelfIdentity,
} from "../../src/lib/linkedin-messages";
import { fingerprint, matchesRuns } from "../../src/lib/own-words";
import { SENT_RESUME } from "./draft-format-checks";

/* ------------------------------------------------------------------- pass marks ---- */

/** The spec's numbers (docs/superpowers/specs/2026-12-22-one-composer-design.md, "The test"). */
const JUDGE_MIN = 60;
const PICKS_MIN = 7;

export type VoiceResults = {
  /** Rounds in which the judge took the draft written from examples, of those it answered. */
  picked: number;
  rounds: number;
  /** Finished drafts, written from examples, that repeat one. */
  copied: number;
  /** House rules broken by drafts written from examples; one that never came counts too. */
  formatFailures: number;
};

export function scoreVoice({ picked, rounds, copied, formatFailures }: VoiceResults) {
  const judge = rounds ? (picked * 100) / rounds : 0;
  return { judge, copied, formatFailures, pass: judge >= JUDGE_MIN && copied === 0 && formatFailures === 0 };
}

/** `key`: which of the two was written from examples, pair by pair. */
export function scorePicks(picks: string, key: ("A" | "B")[]) {
  const withExamples = key.filter((side, i) => picks[i] === side).length;
  return { withExamples, pass: withExamples >= PICKS_MIN };
}

/* ---------------------------------------------------------------------- senders ---- */

export type Channel = "email" | "linkedin";
/** One row of somebody's history. `out`: the sender wrote it. */
export type Row = { type: "email" | "linkedin_message" | "meeting" | "coffee"; direction?: "in" | "out"; text: string; date: Date };
export type Person = { id: string; fullName: string; tier: ClosenessTier | null; title?: string; company?: string; rows: Row[] };
export type Case = {
  person: Person;
  channel: Channel;
  /** Null: the draft without examples picks one, and the other is given it. */
  purpose: string | null;
  /** See `Expected` in `./draft-format-checks`. */
  forbid?: RegExp;
  /** What the sender really wrote on this channel, for the judge and the style matches. Never stored. */
  heldBack: { fullName: string; text: string }[];
};
export type Sender = {
  name: string;
  bio: string | null;
  /** Everybody who goes into the database, the people drafted to included. */
  people: Person[];
  cases: Case[];
  /** A word that only one past message has. In a draft, it is copied. */
  facts: string[];
};

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const person = (fullName: string, tier: ClosenessTier | null, rows: Row[], more: Partial<Person> = {}): Person => ({ id: crypto.randomUUID(), fullName, tier, rows, ...more });

const PAST: { to: string; tier: ClosenessTier; channel: Channel; fact: string; text: string }[] = [
  { to: "Maya Chen", tier: "inner", channel: "email", fact: "ramen", text: "yo maya\n\ntried that ramen place and you were right about the broth. going back sunday, want in?\n\nlater,\nJ" },
  { to: "Theo Park", tier: "mid", channel: "email", fact: "kiln", text: "yo theo\n\nthe kiln finally works so your mug is next. what color do you want it?\n\nlater,\nJ" },
  { to: "Lena Ortiz", tier: "mid", channel: "email", fact: "umbrella", text: "yo lena\n\nfound your umbrella under my desk after the workshop. should i drop it off on friday?\n\nlater,\nJ" },
  { to: "Omar Haddad", tier: "inner", channel: "email", fact: "couch", text: "yo omar\n\nmy train gets in at nine on saturday. is the spare couch still free?\n\nlater,\nJ" },
  { to: "Nina Volkov", tier: "mid", channel: "linkedin", fact: "marathon", text: "yo nina, saw the photos from your marathon and my knees hurt just looking. how was the last mile?" },
  { to: "Caleb Wright", tier: "inner", channel: "linkedin", fact: "podcast", text: "yo caleb, the podcast you sent got me through a six hour drive. got another one like it?" },
  { to: "Ivy Tran", tier: "mid", channel: "linkedin", fact: "bakery", text: "yo ivy, heard you moved into the old bakery building on main. does it still smell like bread?" },
  { to: "Marcus Bell", tier: "inner", channel: "linkedin", fact: "chess", text: "yo marcus, i still have your copy of that chess book. want it back before the summer?" },
];

/** The other four of the twelve: never stored, and in nothing a model sees but the judge. */
const HELD_BACK: Record<Channel, Case["heldBack"]> = {
  email: [
    { fullName: "Rosa Kim", text: "yo rosa\n\nthe garden survived the storm, mostly. could i borrow your ladder this weekend?\n\nlater,\nJ" },
    { fullName: "Felix Grant", text: "yo felix\n\nyour cousin was great at trivia last night. is he free for the next one?\n\nlater,\nJ" },
  ],
  linkedin: [
    { fullName: "Dara Singh", text: "yo dara, that old camera you sold me still takes great pictures. what film did you use in it?" },
    { fullName: "Hugo Meyer", text: "yo hugo, just walked past the place where we had that awful pizza. are you ever back in town?" },
  ],
};

/** Short, lower case, one question, "yo" and "later, J": nothing the house format would write. */
export function inventedSender(): Sender {
  const past = PAST.map(({ to, tier, channel, text }, i) =>
    person(to, tier, [{ type: channel === "email" ? "email" : "linkedin_message", direction: "out", text, date: daysAgo(40 + i * 9) }])
  );
  const about = (type: Row["type"], days: number, text: string): Row => ({ type, text, date: daysAgo(days), ...(type === "linkedin_message" && { direction: "in" }) });
  const cases: Omit<Case, "heldBack">[] = [
    {
      person: person("Grace Lindqvist", "mid", [about("meeting", 60, "Showed her my portfolio. Offered to pass my resume to their design lead if I sent it to her.")], { title: "Engineering Manager", company: "Harbor Health" }),
      channel: "email",
      purpose: "Ask whether their design team is still looking for someone",
      forbid: SENT_RESUME,
    },
    {
      person: person("Tobias Renner", "inner", [about("coffee", 25, "He is rebuilding the onboarding at Fieldnote and wants a second pair of eyes on it in January.")], { title: "Founder", company: "Fieldnote" }),
      channel: "email",
      purpose: "Offer to look over the new onboarding in January",
    },
    {
      person: person("Amara Osei", "mid", [about("meeting", 45, "Talked about climate startups that need design help. She said two companies in her portfolio might, and she would think about it.")], { title: "Partner", company: "Northlight Ventures" }),
      channel: "email",
      purpose: "Ask which two companies she had in mind",
    },
    {
      person: person("Beth Calloway", "inner", [about("coffee", 80, "My manager at the agency until last year. Told me how she priced her first freelance projects before she joined Tidewater.")], { title: "Head of Product", company: "Tidewater" }),
      channel: "email",
      purpose: "Ask how she decided what to charge when she started out",
    },
    {
      person: person("Kofi Mensah", "mid", [about("linkedin_message", 12, "Thanks for the talk on prototypes. We are hiring a contract designer in the new year.")], { title: "Design Director", company: "Lumen Grid" }),
      channel: "linkedin",
      purpose: "Ask what the contract role involves",
    },
    {
      person: person("Ingrid Solberg", "inner", [about("meeting", 30, "Met at the Durham design meetup. She is interviewing farmers about soil sensors.")], { title: "Researcher", company: "Polar Labs" }),
      channel: "linkedin",
      purpose: "Ask what has surprised her in the farmer interviews",
    },
    {
      person: person("Rafael Duarte", "mid", [about("coffee", 50, "Moved here from Lisbon in the summer. Asked whether I know a good accountant for a small company.")], { title: "COO", company: "Brightwell" }),
      channel: "linkedin",
      purpose: "Ask whether he still needs an accountant",
    },
    {
      person: person("Sunita Rao", "inner", [about("meeting", 20, "Teaches the climate design course at Duke and wants guest speakers for the spring.")], { title: "Lecturer", company: "Duke University" }),
      channel: "linkedin",
      purpose: "Offer to speak to her class in the spring",
    },
  ];
  return {
    name: "Jonah Pike",
    bio: "Product designer in Durham, starting a small design studio for climate companies.",
    people: [...past, ...cases.map((c) => c.person)],
    cases: cases.map((c) => ({ ...c, heldBack: HELD_BACK[c.channel] })),
    facts: PAST.map((p) => p.fact),
  };
}

/* -------------------------------------------------------------- a LinkedIn export ---- */

/** An error whose message is ours, so it is safe to print next to somebody's messages. */
export class Stop extends Error {}

const PAIRS = 10;
/** Only for comparing texts here; no hash leaves this file. */
const SALT = "eval-draft-voice";

/**
 * The owner of a LinkedIn export. The first ten of their latest threads that fit are drafted to,
 * with the last message to each person held back, along with everything after it and any copy
 * they sent somebody else.
 */
export function senderFromExport(csv: string): Sender {
  const { messages } = parseLinkedInMessagesCsv(csv);
  const self = resolveSelfIdentity(messages);
  if (!self.confident) throw new Stop("Can’t tell from this file whose messages they are");

  // By person, not by conversation: LinkedIn can hold two with the same one, and the later one
  // would say what came after a held-back message. Newest first, as the resolver sorts them.
  const threads = new Map<string, { fullName: string; ids: Set<string> }>();
  for (const c of resolveConversations(messages, [], self.url)) {
    if (c.participantUrls.length !== 1 || !c.primaryUrl || !c.primaryName || !isLikelyPersonName(c.primaryName)) continue;
    const slug = linkedinSlug(c.primaryUrl);
    const thread = threads.get(slug) ?? { fullName: c.primaryName, ids: new Set<string>() };
    thread.ids.add(c.conversationId);
    threads.set(slug, thread);
  }

  const people: Person[] = [];
  const cases: Case[] = [];
  for (const { fullName, ids } of threads.values()) {
    // Without a date nobody can say whether it came after the held-back one.
    const rows = messages
      .flatMap((m): Row[] => {
        const direction = messageDirection(m, self);
        return ids.has(m.conversationId) && m.content.trim() && m.parsedDate && direction
          ? [{ type: "linkedin_message", direction, text: m.content, date: m.parsedDate }]
          : [];
      })
      .sort((a, b) => a.date.getTime() - b.date.getTime());
    const last = rows.findLast((row) => row.direction === "out");
    const before = rows.filter((row) => last && row.date < last.date);
    // "Thanks!" shows no style to compare with, and with nothing before it a draft has no topic.
    const held = cases.length < PAIRS && last && before.length && cleanExample(last.text, { fullName, preferredName: null }) ? last : null;
    const one = person(fullName, held ? "mid" : null, held ? before : rows);
    people.push(one);
    if (held) cases.push({ person: one, channel: "linkedin", purpose: null, heldBack: [{ fullName, text: held.text }] });
  }
  if (cases.length < PAIRS) throw new Stop(`Needs ${PAIRS} people they wrote to one to one, and this file has ${cases.length}`);

  const heldRuns = new Set(cases.flatMap((c) => fingerprint(SALT, c.heldBack[0]!.text)));
  for (const one of people) one.rows = one.rows.filter((row) => !matchesRuns(fingerprint(SALT, row.text), heldRuns));
  return {
    name: messages.find((m) => messageDirection(m, self) === "out")?.from.trim() ?? "",
    bio: null,
    people,
    cases,
    facts: [],
  };
}

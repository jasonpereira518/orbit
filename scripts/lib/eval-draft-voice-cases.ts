/**
 * Who `scripts/eval-draft-voice.ts` writes for, and what it takes to pass: an invented sender
 * whose style is nothing like the house format, once with emails to learn from and once as at
 * launch, or a real one read from a LinkedIn export.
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
import { matchesRuns, plainWords, textRuns } from "../../src/lib/own-words";
import { SENT_RESUME, type Check } from "./draft-format-checks";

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

/**
 * What the format rules ask of every email, whatever the examples look like: the greeting on its
 * own line, and a closing and then a name on the last two. Not in `hardChecks`, which has the
 * house greeting and sign-off for its own cases.
 */
export function layoutChecks(body: string, to: string, from: string): Check[] {
  const lines = body.split("\n").filter((line) => line.trim());
  const greeting = plainWords(lines[0] ?? "");
  const [closing = "", name = ""] = lines.slice(-2);
  const signer = plainWords(from);
  const signed = plainWords(name);
  return [
    { rule: "email greeting on its own line", hard: true, ok: greeting.length <= 4 && plainWords(to).includes(greeting.at(-1) ?? "") },
    {
      rule: "email sign-off on its own lines",
      hard: true,
      // Three: something comes first. "J" signs for Jonah.
      ok: lines.length >= 3 && plainWords(closing).length <= 4 && !/[.?]\s*$/.test(closing) && signed.length > 0 && signed.every((word) => signer.some((part) => part === word || part[0] === word)),
    },
  ];
}

/** For somebody they don't know well: the format rules' own greeting, whatever the examples open with. */
export const houseGreeting = (body: string, to: string): Check => ({
  rule: "house greeting to a distant person",
  hard: true,
  ok: body.trim().split("\n")[0]!.trim() === `Hi ${to.split(" ")[0]},`,
});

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
  /** Null: a draft without examples picks one and is thrown away, and both drafts are given it. */
  purpose: string | null;
  /** See `Expected` in `./draft-format-checks`. */
  forbid?: RegExp;
  /** What the sender really wrote to other people on this channel, for the judge and the style matches. Never stored. */
  heldBack: { fullName: string; text: string }[];
};
export type Sender = {
  user: string;
  label: string;
  name: string;
  bio: string | null;
  /** Whether Orbit has a learned description of how they write. */
  described: boolean;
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

/**
 * Short, lower case, one question, "yo" and "later, J": nothing the house format would write.
 * `launch` is what the feature meets first: LinkedIn messages are all there is to learn from, the
 * drafts are emails, and nothing has described the style yet.
 */
function inventedSender(launch: boolean): Sender {
  const messages = PAST.filter(({ channel }) => !launch || channel === "linkedin");
  const past = messages.map(({ to, tier, channel, text }, i) =>
    person(to, tier, [{ type: channel === "email" ? "email" : "linkedin_message", direction: "out", text, date: daysAgo(40 + i * 9) }])
  );
  const about = (type: Row["type"], days: number, text: string): Row => ({ type, text, date: daysAgo(days), ...(type === "linkedin_message" && { direction: "in" }) });
  const all: Omit<Case, "heldBack">[] = [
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
  const newer: typeof all = [
    {
      person: person("Helena Voss", "mid", [
        about("meeting", 38, "She was one of two people up for head of research at Cinder Labs and expected to hear by the end of the month."),
        about("linkedin_message", 5, "They picked me! I start in January and I am already nervous."),
      ], { title: "Head of Research", company: "Cinder Labs" }),
      channel: "email",
      purpose: "Congratulate her on the new job",
    },
    {
      person: person("Dmitri Alvarez", "inner", [about("coffee", 16, "He put me in touch with the facilities lead at Sarah Duke Gardens, and we now have our first paid project from it.")], { title: "Landscape Architect", company: "Alvarez Studio" }),
      channel: "email",
      purpose: "Thank him for the introduction that became our first project",
    },
    {
      person: person("Nkechi Adeyemi", "mid", [
        about("meeting", 410, "Met at the city's open data night. She runs the heat map project and showed me the first sensor readings."),
        about("linkedin_message", 330, "The sensors are up on forty bus stops now. Come by if you want to see how we place them."),
        about("coffee", 260, "She is stuck on how to show heat to people who don't read maps. We drew a few ideas on napkins."),
        about("linkedin_message", 190, "One of the napkin drawings made it into the council slides, so thank you for that."),
        about("meeting", 120, "The council gave the project a second year. She wants the public page to work on a phone."),
        about("linkedin_message", 75, "Second year is signed. We are looking at who else could use the readings."),
        about("coffee", 33, "She said the readings may be opened to people outside the city, but legal has to agree first."),
      ], { title: "Data Lead", company: "City of Durham" }),
      channel: "email",
      purpose: "Ask whether legal has agreed to open the readings",
    },
    {
      person: person("Soren Falk", "inner", [about("meeting", 210, "Met at a barbecue.")], { title: "Furniture Maker" }),
      channel: "email",
      purpose: "Ask whether he takes on small shelving jobs",
    },
  ];
  // People they hardly know, who get the house greeting. They come last, so that the judge's sides
  // stay even over the others.
  const distant: typeof all = [
    {
      person: person("Priscilla Nakagawa", "outer", [about("meeting", 95, "Met in the coffee line at an energy fair in Raleigh. She writes about old houses that get new heating.")], { title: "Reporter", company: "Carolina Homebuilder" }),
      channel: "email",
      purpose: "Ask which heating story surprised her readers most",
    },
    {
      person: person("Gareth Oyelaran", "outer", [about("linkedin_message", 58, "Good to connect. I look after the studio spaces at Millrace, in case you ever need one.")], { title: "Property Manager", company: "Millrace Studios" }),
      channel: "email",
      purpose: "Ask whether a small studio is free in the spring",
    },
  ];
  const newerDistant: typeof all = [
    {
      person: person("Miriam Castellanos", "outer", [about("meeting", 130, "She spoke on the panel about grid storage. We talked for two minutes afterwards about how utilities hire designers.")], { title: "Director of Product", company: "Volt Harbor" }),
      channel: "email",
      purpose: "Ask how utilities usually find design help",
    },
    {
      person: person("Owen Achterberg", "outer", [about("linkedin_message", 70, "Thanks for connecting. I run the small business program at the chamber of commerce.")], { title: "Program Manager", company: "Durham Chamber of Commerce" }),
      channel: "email",
      purpose: "Ask what the small business program offers a new studio",
    },
  ];
  const cases = launch ? [...all.filter(({ channel }) => channel === "email"), ...newer, ...newerDistant] : [...all, ...distant];
  return {
    user: launch ? "eval-voice-launch" : "eval-voice-emails",
    label: launch ? "At launch: emails, from LinkedIn messages only, without a description" : "With emails of their own, LinkedIn messages and a description",
    name: "Jonah Pike",
    bio: "Product designer in Durham, starting a small design studio for climate companies.",
    described: !launch,
    people: [...past, ...cases.map((c) => c.person)],
    cases: cases.map((c) => ({ ...c, heldBack: HELD_BACK[c.channel] })),
    facts: messages.map((p) => p.fact),
  };
}

/** Each has to pass by itself. */
export const inventedSenders = (): Sender[] => [inventedSender(false), inventedSender(true)];

/* -------------------------------------------------------------- a LinkedIn export ---- */

/** An error whose message is ours, so it is safe to print next to somebody's messages. */
export class Stop extends Error {}

export const PAIRS = 10;

/** Whether a text is one of these messages, a light edit of one, or quotes one: a quarter of the four-word runs of either are in the other. */
export function isOrQuotes(held: string[]): (text: string) => boolean {
  const each = held.map((one) => textRuns(one, 4));
  const known = new Set(each.flat());
  return (text) => {
    const runs = textRuns(text, 4);
    const here = new Set(runs);
    return matchesRuns(runs, known) || each.some((one) => matchesRuns(one, here));
  };
}

/**
 * The owner of a LinkedIn export. The first ten of their latest threads that fit are drafted to,
 * with the last message to each person held back, along with everything after it and any message
 * to anybody that repeats or quotes it. `before`, a day like 2026-03-01, leaves out every message
 * from that day on.
 */
export function senderFromExport(csv: string, before?: string): Sender {
  // Also not a day the calendar lacks, which would roll over into the next month.
  if (before !== undefined && new Date(before).toJSON()?.slice(0, 10) !== before) throw new Stop("--before needs a day like 2026-03-01");
  const messages = parseLinkedInMessagesCsv(csv).messages.filter((m) => !before || (m.parsedDate && m.parsedDate < new Date(before)));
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

  const byConversation = Map.groupBy(messages, (m) => m.conversationId);
  const talks = [...threads.values()].map(({ fullName, ids }) => {
    // Without a date nobody can say whether it came after the held-back one.
    const rows = [...ids]
      .flatMap((id) => byConversation.get(id) ?? [])
      .flatMap((m): Row[] => {
        const direction = messageDirection(m, self);
        return m.content.trim() && m.parsedDate && direction
          ? [{ type: "linkedin_message", direction, text: m.content, date: m.parsedDate }]
          : [];
      })
      .sort((a, b) => a.date.getTime() - b.date.getTime());
    const last = rows.findLast((row) => row.direction === "out");
    return { fullName, rows, last, earlier: rows.filter((row) => last && row.date < last.date) };
  });
  // "Thanks!" shows no style to compare with.
  let fit = talks.filter(({ fullName, last }) => last && cleanExample(last.text, { fullName, preferredName: null }));
  let drafted: typeof fit;
  let isHeld: (text: string) => boolean;
  // With nothing before it a draft has no topic, and what repeats a held-back message is not there
  // either. Leaving somebody out changes what is held back, so look again until all of them fit.
  for (;;) {
    drafted = fit.slice(0, PAIRS);
    isHeld = isOrQuotes(drafted.map(({ last }) => last!.text));
    const bare = new Set(drafted.filter(({ earlier }) => earlier.every((row) => isHeld(row.text))));
    if (!bare.size) break;
    fit = fit.filter((talk) => !bare.has(talk));
  }
  if (drafted.length < PAIRS) throw new Stop(`Needs ${PAIRS} people they wrote to one to one, and this file has ${drafted.length}`);

  const people = talks.map((talk) => {
    const held = drafted.includes(talk);
    return person(talk.fullName, held ? "mid" : null, (held ? talk.earlier : talk.rows).filter((row) => !isHeld(row.text)));
  });
  const heldBack = drafted.map(({ fullName, last }) => ({ fullName, text: last!.text }));
  return {
    user: "eval-voice-export",
    label: "The owner of the export",
    name: messages.find((m) => messageDirection(m, self) === "out")?.from.trim() ?? "",
    bio: null,
    described: true,
    people,
    // The judge is told the drafts are to somebody else, so never what they wrote to this person.
    cases: drafted.map((talk, i) => ({ person: people[talks.indexOf(talk)]!, channel: "linkedin", purpose: null, heldBack: heldBack.filter((_, at) => at !== i) })),
    facts: [],
  };
}

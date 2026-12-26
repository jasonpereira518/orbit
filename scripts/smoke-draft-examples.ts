/**
 * The person's own past messages as style examples (`src/lib/draft-examples.ts`,
 * `src/lib/draft-examples-store.ts`): which messages may be used and which never are, which
 * three a draft gets, what is taken out of one before a model sees it, and what the drafter
 * (`src/lib/follow-up-drafts.ts`) does with them: the prompt, a draft that copies, and what it
 * says was used. Also what "See them" shows of them, and to whom.
 *
 * Dates are relative to now, because messages over two years old are left out. The story is the
 * plan's: joined a year ago, recording since three weeks ago.
 *
 * Local PGlite, stubbed Gemini. Run: npx tsx scripts/smoke-draft-examples.ts
 */
import "./smoke/_env";
process.env.ORBIT_AI_RESULT_CACHE = "off";
import { inspect } from "node:util";
import { eq, inArray, sql } from "drizzle-orm";
import { getVoiceMessages } from "../src/actions/email-compose";
import { getDb } from "../src/db";
import { aiResultCache, appSurfaceFlags, contacts, draftEdits, draftFingerprints, interactions, rateLimitBuckets, userSettings, type CareerProfile, type ClosenessTier } from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { AiAccessError, isAiAccessError, resolveAiAccess, type AiAccess } from "../src/lib/ai-access";
import { encrypt } from "../src/lib/crypto";
import { recordDraftEdit } from "../src/lib/draft-edits";
import { EXAMPLES_RULE, avoidFrom, cleanExample, copies, copyNote, examplesBlock, examplesRule, habitsOf, type VoiceExample } from "../src/lib/draft-examples";
import { loadVoiceMessages, pickExamples } from "../src/lib/draft-examples-store";
import { isUserFacingError } from "../src/lib/errors";
import { DEV_ENCRYPTION_FALLBACK } from "../src/lib/secrets";
import { REVISE_FAILED, buildContactFollowUpDraftPrompt, generateContactFollowUpDraft, type Revise } from "../src/lib/follow-up-drafts";
import { plainWords } from "../src/lib/own-words";
import { keepFingerprint } from "../src/lib/own-words-store";
import { invalidateHiddenSurfaceKeys } from "../src/lib/surface-visibility";
import { VOICE_EXAMPLES_SURFACE_KEY } from "../src/lib/surfaces";
import { purgeUserData } from "../src/lib/user-data";
import { MAX_WRITING_INSTRUCTIONS, STYLE_HEADING } from "../src/lib/writing-instructions";
import { loadWritingInstructions } from "../src/lib/writing-instructions-store";
import { houseGreeting, inventedSenders, isOrQuotes, layoutChecks, scorePicks, scoreVoice, senderFromExport } from "./lib/eval-draft-voice-cases";
import { checker } from "./smoke/check";

const USER = "smoke-draft-examples-user";
/** Has an account of their own, and no messages. */
const OTHER = "smoke-draft-examples-other";
/** The operator's row that hides the feature. It is released in the code, so no row means on. */
const FLAG = VOICE_EXAMPLES_SURFACE_KEY;
const { check, done } = checker();

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const JOINED = daysAgo(357);
const RECORDING = daysAgo(23);

const DRAFT = "Hi Priya, it was good to catch up last week. How is the new role going so far, and is there anything I can help with this month?";
const NAMED_DRAFT = "Priya, good news Priya, lunch on Friday Priya, or maybe Monday";
/** Eight words or more. The topic is in every four words, so no two are the same message sent round. */
const said = (topic: string) => `saw ${topic} today, ${topic} looked great, maybe ${topic} again on Friday, ${topic} people willing`;

type Message = {
  text: string | null;
  sent: Date;
  /** When the row was made: for an import, the day of the import. */
  logged?: Date;
  type?: string;
  source?: string | null;
  direction?: "in" | "out" | null;
  ownWords?: boolean | null;
  tier?: ClosenessTier | null;
  /** Whose thread it is in. Its own person when left out. */
  person?: string;
};
const linkedin = (text: string | null, sent: Date, logged: Date, more: Partial<Message> = {}): Message => ({
  text,
  sent,
  logged,
  type: "linkedin_message",
  source: "linkedin_messages",
  direction: "out",
  ...more,
});
const email = (text: string | null, sent: Date, more: Partial<Message> = {}): Message => ({
  text,
  sent,
  type: "email",
  source: "compose",
  direction: "out",
  ownWords: true,
  ...more,
});

let keys = new Map<string, string>();
let people = new Map<string, string>();
/** Exactly these messages, each to its own person unless it names one. */
async function seed(messages: Record<string, Message>) {
  const db = await getDb();
  await db.delete(contacts).where(eq(contacts.userId, USER));
  keys = new Map();
  people = new Map();
  for (const [key, m] of Object.entries(messages)) {
    const person = m.person ?? key;
    if (!people.has(person)) {
      const [made] = await db.insert(contacts).values({ userId: USER, fullName: "Priya Raman", closenessTier: m.tier ?? null }).returning();
      people.set(person, made!.id);
    }
    const [row] = await db
      .insert(interactions)
      .values({
        userId: USER,
        contactId: people.get(person)!,
        interactionType: m.type,
        source: m.source,
        direction: m.direction,
        ownWords: m.ownWords ?? null,
        rawNotes: m.text,
        interactionDate: m.sent,
        createdAt: m.logged ?? m.sent,
      })
      .returning();
    keys.set(row!.id, key);
  }
}
const pick = (to: Parameters<typeof pickExamples>[1] = {}) => pickExamples(USER, to);
const ids = (examples: { id: string }[]) => examples.map((e) => keys.get(e.id)).join();

const EVERY: Record<string, Message> = {
  "before-joining": linkedin(said("bakery"), daysAgo(420), daysAgo(350)),
  "june-2026": linkedin(said("marathon"), daysAgo(190), daysAgo(180)),
  "dec-10-own": linkedin(said("museum"), daysAgo(14), daysAgo(5)),
  // They changed the text in Orbit since, so it isn't what they sent.
  "before-joining-edited": linkedin(said("aquarium"), daysAgo(420), daysAgo(350), { ownWords: false }),
  "email-edited": email(said("chapel"), daysAgo(8), { ownWords: false }),
  // The name is in every run of this one, so it only matches as it was sent.
  "draft-full-of-their-name": linkedin(NAMED_DRAFT, daysAgo(12), daysAgo(5)),
  "dec-12-pasted-draft": linkedin(DRAFT.replace("so far", "").replace("this month", "soon"), daysAgo(12), daysAgo(5)),
  undated: linkedin(said("harbour"), daysAgo(5), daysAgo(5)),
  // Imported before the settings row was made: "before joining" by its date alone.
  "undated-first-import": linkedin(said("orchard"), daysAgo(400), daysAgo(400)),
  // A second import moves the date and keeps the row.
  "undated-imported-again": linkedin(said("lighthouse"), daysAgo(5), daysAgo(400)),
  incoming: linkedin(said("theatre"), daysAgo(420), daysAgo(350), { direction: "in" }),
  "sender-unknown": linkedin(said("bridge"), daysAgo(420), daysAgo(350), { direction: null }),
  "email-own": email(said("garden"), daysAgo(8)),
  "email-unmarked": email(said("library"), daysAgo(8), { ownWords: null }),
  "nov-2024": linkedin(said("observatory"), daysAgo(755), daysAgo(350)),
  // Long enough in bytes to reach the word count.
  "ok-thanks": email("Congratulations, wonderfully deserved recognition!", daysAgo(8)),
  "no-text": email(null, daysAgo(8)),
  "only-links": email("https://example.com/a/long/path https://example.com/another/long/path", daysAgo(8)),
  "only-a-quote": email(`On Tue, Nov 11, 2026 at 3:02 PM Sam Lee wrote:\n> ${said("quarry")}`, daysAgo(8)),
};
/** Whether a message is used when nothing else competes for the three places. */
async function has(key: string) {
  await seed({ [key]: EVERY[key]! });
  return ids(await pick()) === key;
}
const settings = async () => (await getDb()).query.userSettings.findFirst({ where: eq(userSettings.userId, USER) });
async function withProfile<T>(writingStyleProfile: string, call: () => Promise<T>): Promise<T> {
  const db = await getDb();
  await db.update(userSettings).set({ writingStyleProfile }).where(eq(userSettings.userId, USER));
  try {
    return await call();
  } finally {
    await db.update(userSettings).set({ writingStyleProfile: null }).where(eq(userSettings.userId, USER));
  }
}
async function release() {
  await (await getDb()).delete(appSurfaceFlags).where(eq(appSurfaceFlags.surfaceKey, FLAG));
  invalidateHiddenSurfaceKeys();
}
async function withhold() {
  await (await getDb()).insert(appSurfaceFlags).values({ surfaceKey: FLAG, hiddenBy: "smoke" }).onConflictDoNothing();
  invalidateHiddenSurfaceKeys();
}

/** How many messages `cleanExample` is given: a second copy of the store, loaded over a counting one. */
async function countingCleans() {
  const examples = require.cache[require.resolve("../src/lib/draft-examples")]!;
  const store = require.resolve("../src/lib/draft-examples-store");
  const [real, loaded] = [examples.exports, require.cache[store]];
  let cleans = 0;
  examples.exports = { ...real, cleanExample: (...args: Parameters<typeof cleanExample>) => (cleans++, cleanExample(...args)) };
  delete require.cache[store];
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const counting: typeof pickExamples = require(store).pickExamples;
  examples.exports = real;
  require.cache[store] = loaded;
  return { result: await counting(USER, {}), cleans };
}

/** Without the warning `parseInput` gives for each thing it refuses. */
async function quietly<T>(call: () => Promise<T>): Promise<T> {
  const { warn } = console;
  console.warn = () => {};
  return call().finally(() => {
    console.warn = warn;
  });
}

/** The smoke runner shares one PGlite across scripts, so this leaves nothing behind. */
async function cleanup() {
  const db = await getDb();
  await purgeUserData(USER, { keepSettings: false }).catch(() => {});
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(draftFingerprints).where(eq(draftFingerprints.userId, USER));
  await db.delete(draftEdits).where(eq(draftEdits.userId, USER));
  await db.delete(aiResultCache).where(eq(aiResultCache.userId, USER));
  await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.bucket, `draft:${USER}`));
  await db.delete(userSettings).where(inArray(userSettings.userId, [USER, OTHER]));
  await db.delete(appSurfaceFlags).where(eq(appSurfaceFlags.surfaceKey, FLAG));
  invalidateHiddenSurfaceKeys();
}

/** `scripts/eval-draft-voice.ts` decides whether examples ship. */
function scoring() {
  console.log("\nthe voice test's pass marks");
  const judged = (picked: number) => ({ picked, rounds: 100, copied: 0, formatFailures: 0 });
  const KEY_A = Array.from({ length: 10 }, () => "A" as const);
  check("60% passes, 59% doesn't", scoreVoice(judged(60)).pass && !scoreVoice(judged(59)).pass);
  check("...nor 59.6%", !scoreVoice({ ...judged(0), picked: 31, rounds: 52 }).pass);
  check("no answer from the judge fails it", !scoreVoice({ ...judged(0), rounds: 0 }).pass);
  check("one copied draft fails it", !scoreVoice({ ...judged(90), copied: 1 }).pass);
  check("one format failure fails it", !scoreVoice({ ...judged(90), formatFailures: 1 }).pass);
  check("7 of 10 passes, 6 doesn't", scorePicks("AAAAAAABBB", KEY_A).pass && !scorePicks("AAAAAABBBB", KEY_A).pass);
  check("a pick counts where the key says so", scorePicks("ABBA", ["A", "A", "B", "B"]).withExamples === 2);

  console.log("\n...the layout of an email");
  const text = "is the couch still free?\n\n";
  const laid: [label: string, body: string, greeting: boolean, signOff: boolean][] = [
    ["theirs", `yo grace\n\n${text}later,\nJ`, true, true],
    ["the house's", `Hi Grace,\n\n${text}Best,\nJonah Pike`, true, true],
    ["the greeting run into the text", `yo grace, ${text}later,\nJ`, false, true],
    ["...by one word", `yo grace, thanks\n\n${text}later,\nJ`, false, true],
    ["no greeting", `${text}${text}later,\nJ`, false, true],
    ["the closing at the end of the text", "Hi Grace,\n\nis the couch still free this weekend? Thanks,\nJonah Pike", true, false],
    ["closing and name on one line", `Hi Grace,\n\n${text}Thanks, Jonah`, true, false],
    ["a name alone", `Hi Grace,\n\nHope you are well.\n\n${text}Jonah Pike`, true, false],
    ["no sign-off", `Hi Grace,\n\nHope you are well.\n\n${text}`, true, false],
  ];
  for (const [label, body, greeting, signOff] of laid) {
    const got = layoutChecks(body, "Grace Lindqvist", "Jonah Pike").map((one) => one.ok);
    check(label, got[0] === greeting && got[1] === signOff, got.join());
  }

  const house = (body: string) => houseGreeting(body, "Grace Lindqvist").ok;
  check("the house greeting has its capital and its own line", house(`Hi Grace,\n\n${text}Best,\nJonah Pike`) && [`yo grace,\n\n${text}`, `Hi grace,\n\n${text}`, `hi Grace,\n\n${text}`, `Hi Grace, ${text}`, `Hey Grace,\n\n${text}`].every((body) => !house(body)));

  console.log("\n...what is held back");
  const held = "yo rosa, the garden survived the storm, mostly. could i borrow your ladder this weekend?";
  const isHeld = isOrQuotes([held]);
  check("the message, a light edit, and a long one that quotes it", [held, held.replace("rosa", "maya").replace("weekend", "friday"), `${"so much went on here. ".repeat(20)} i asked rosa: ${held} and she never wrote back`].every(isHeld));
  check("...but nothing else", !isHeld("yo rosa, how was the trip to the coast? send photos when you are back") && !isHeld("Thanks!"));
  check("none of an invented sender's is stored", inventedSenders().every(({ people, cases }) => !people.some((one) => one.rows.some((row) => isOrQuotes(cases.flatMap((c) => c.heldBack.map((m) => m.text)))(row.text)))));
  const [emails, launch] = inventedSenders();
  check("at launch: emails from LinkedIn messages, without a description", !launch!.described && launch!.cases.every((c) => c.channel === "email") && !launch!.people.some((one) => one.rows.some((row) => row.type === "email")));

  for (const [label, sender] of [["at launch", launch!], ["with emails of their own", emails!]] as const) {
    // Last, so that the judge's sides stay even over the others.
    check(`${label}: eight to close people, then two emails to distant ones, each somebody else`, sender.cases.map((c) => (c.person.tier === "outer" ? c.channel : "-")).join() === "-,-,-,-,-,-,-,-,email,email" && new Set(sender.cases.map((c) => c.person.fullName)).size === 10);
    check("...and nothing the sender wrote to any of them", sender.cases.every((c) => c.person.rows.every((row) => row.direction !== "out")));
  }
  check("no two senders share a distant person", new Set([...emails!.cases.slice(8), ...launch!.cases.slice(8)].map((c) => c.person.fullName)).size === 4);

  const topics = "kiln broth umbrella couch marathon podcast bakery chess ladder trivia camera pizza".split(" ");
  const line = (at: number, day: string, out: boolean, message: string) => {
    const them = `Maya Chen${topics[at]},https://www.linkedin.com/in/maya-${at}`;
    const jonah = "Jonah Pike,https://www.linkedin.com/in/jonah-pike";
    return `c${at},,${out ? `${jonah},${them}` : `${them},${jonah}`},${day} 10:00:00 UTC,,"${message}"`;
  };
  const HEAD = "CONVERSATION ID,CONVERSATION TITLE,FROM,SENDER PROFILE URL,TO,RECIPIENT PROFILE URLS,DATE,SUBJECT,CONTENT";
  const last = (at: number) => `yo maya, that ${topics[at]} ${topics[at]} story of yours ${topics[at]} made my whole week, got more?`;
  const talk = (at: number, opener = `did you ever see the ${topics[at]} we spoke of`) => [line(at, "2026-02-01", false, opener), line(at, `2026-03-${10 + at}`, true, last(at)), line(at, `2026-04-${10 + at}`, false, `${topics[at]} came after it`)];
  const csvOf = (...talks: string[][]) => [HEAD, ...talks.flat()].join("\n");
  const stops = (call: () => unknown) => {
    try {
      call();
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "";
    }
  };
  const eleven = topics.slice(0, 11).map((_, at) => talk(at));
  const sender = senderFromExport(csvOf(...eleven));
  const stored = (from: typeof sender) => from.people.flatMap((one) => one.rows.map((row) => row.text));
  check("ten people, and the judge never gets what they wrote to the same one", sender.cases.length === 10 && sender.cases.every((c) => c.heldBack.length === 9 && !c.heldBack.some((m) => m.fullName === c.person.fullName)));
  check("nothing held back or after it is stored", sender.cases.every((c) => c.person.rows.length === 1) && !sender.cases[0]!.heldBack.some((m) => stored(sender).includes(m.text)));
  // The newest thread is the last one's, so number ten is drafted to and number nine's message held back.
  const copy = senderFromExport(csvOf(...eleven.slice(0, 10), talk(10, `look what i sent last week: ${last(9)}`)));
  check("somebody with only a copy of a held-back message before theirs is left out", copy.cases.length === 10 && !copy.cases.some((c) => c.person.fullName.endsWith(topics[10]!)) && !stored(copy).some((row) => row.includes("look what i sent")));
  check("fewer than ten people stop it", /^Needs 10 people/.test(stops(() => senderFromExport(csvOf(...eleven.slice(0, 9)))) ?? ""));
  const until = (day: string) => stored(senderFromExport(csvOf(...eleven, [line(11, "2026-04-25", true, "sent on the day itself")]), day)).includes("sent on the day itself");
  check("a day leaves out what was sent from then on", !until("2026-04-25") && until("2026-04-26"));
  check("...and has to be one", ["", "2026-02-31", "1 March", "2026-3-1"].every((day) => /^--before needs/.test(stops(() => senderFromExport(csvOf(...eleven), day)) ?? "")));
}

const SAM = { fullName: "Sam Lee", preferredName: null };
/** What is left of a message to this person. The words after it are only there to reach eight. */
const said8 = "how did the big launch go last week";
const cleaned = (text: string, fullName: string, preferredName: string | null = null) =>
  cleanExample(`${text} ${said8}`, { fullName, preferredName })?.text.replace(` ${said8}`, "");

function cleaning() {
  console.log("cleaning");
  const c = cleanExample("Hey Priya, great seeing you. Call me on +1 919 555 0100 or a@b.co, notes at https://x.co\n\nThanks,\nJay\n\nOn Tue, Nov 11, 2026 at 3:02 PM Sam <s@x.co> wrote:\n> Priya said hi", { fullName: "Priya Raman", preferredName: null })!;
  check("name, contact details and the quoted reply are gone", c.text.startsWith("Hey {Name},") && !/priya|919|@|https/i.test(c.text), JSON.stringify(c));
  check("words are counted before the cut", cleanExample("word ".repeat(200), SAM)!.words === 200 && cleanExample("word ".repeat(200), SAM)!.text.length <= 600);
  check("the cut never leaves half a word", /^(?:word )+word$/.test(cleanExample("word ".repeat(200), SAM)!.text));
  const today = "今日は".repeat(199);
  const cut = cleanExample(`${today}山田さんと話しました。`, { fullName: "山田 太郎", preferredName: null })!.text;
  check("...nor half a placeholder where there are no spaces", cut === today, cut.slice(-8));
  const cutAt = (name: string) => cleanExample(`${"word ".repeat(118)}abc ${name} and more after it`, SAM)!.text;
  check("...nor half of either spelling at the end of a cut", cutAt("Sam").endsWith("word abc") && cutAt("sam lee").endsWith("word abc"), cutAt("Sam").slice(-12));
  check("under eight words: nothing", cleanExample("Lunch on Friday works for me", SAM) === null);
  check("only links, or only a quoted reply: nothing", cleanExample(EVERY["only-links"]!.text!, SAM) === null && cleanExample(EVERY["only-a-quote"]!.text!, SAM) === null);
  const ja = "昨日の発表、すごくよかったよ！今度ゆっくり話を聞かせてほしいな。";
  check("eight words are counted in a script without spaces too", cleanExample(ja, SAM)?.words === plainWords(ja).length);

  console.log("\nthe recipient's name");
  const names: [label: string, got: string | undefined, want: string][] = [
    ["full name, once", cleaned("Hi Priya Raman,", "Priya Raman"), "Hi {Name},"],
    ["the full name, in any case", cleaned("hi, this is for priya raman,", "Priya Raman"), "hi, this is for {name},"],
    ["a part with a capital, anywhere", cleaned("hi PRIYA, or Ms Raman, not raman,", "Priya Raman"), "hi {Name}, or Ms {Name}, not raman,"],
    ["opened in lower case: that part goes throughout", cleaned("hey priya, so good, thanks priya,", "Priya Raman"), "hey {name}, so good, thanks {name},"],
    ["...also when it opened with the full name", cleaned("hey priya raman, thanks priya,", "Priya Raman"), "hey {name}, thanks {name},"],
    ["...with both parts it opened with", cleaned("hey mary ann, thanks ann,", "Mary Ann Smith"), "hey {name}, thanks {name},"],
    ["in lower case further on, it opens nothing", cleaned("so good to see will there,", "Will Smith"), "so good to see will there,"],
    ["...and with the accent typed only once", cleaned("hola jose, gracias josé,", "José Nuñez"), "hola {name}, gracias {name},"],
    ["a name that is also a word: only the name goes", cleaned("Hi Will, I will be in town,", "Will Smith"), "Hi {Name}, I will be in town,"],
    ["...right after it", cleaned("Hi Will, will you be in town,", "Will Smith"), "Hi {Name}, will you be in town,"],
    ["...with no last name", cleaned("Hi Will, I will be in town,", "Will"), "Hi {Name}, I will be in town,"],
    ["...a last name that opens nothing", cleaned("hey tom, long time no see,", "Tom Long"), "hey {name}, long time no see,"],
    ["...and with a capital it goes, name or not", cleaned("Hi Will, great chat. Will you be in town, or will Ann,", "Will Smith"), "Hi {Name}, great chat. {Name} you be in town, or will Ann,"],
    ["known gap: all in lower case", cleaned("hi will, i will be in town,", "Will Smith"), "hi {name}, i {name} be in town,"],
    ["a nickname", cleaned("Hey Bob, Sam says hi,", "Robert Hale"), "Hey {Name}, Sam says hi,"],
    ["a nickname of the preferred name", cleaned("Hey Bob,", "R. J. Hale", "Rob"), "Hey {Name},"],
    ["a nickname opened in lower case", cleaned("hey bob, thanks bob,", "Robert Hale"), "hey {name}, thanks {name},"],
    ["a nickname that is also a word, both ways", cleaned("Hi Drew, loved what you drew,", "Andrew Lane"), "Hi {Name}, loved what you drew,"],
    ["...and another", cleaned("Hi Bill, the bill is paid and I will come,", "William Lane"), "Hi {Name}, the bill is paid and I will come,"],
    ["preferred name", cleaned("Hi Pri,", "Priya Raman", "Pri"), "Hi {Name},"],
    ["possessive", cleaned("loved Priya's talk and Priya’s slides,", "Priya Raman"), "loved {Name}'s talk and {Name}’s slides,"],
    ["whole words only", cleaned("same sample, Sam,", "Sam Lee"), "same sample, {Name},"],
    ["one-letter and empty parts change nothing", cleaned("a plan b a", "A B", " "), "a plan b a"],
    ["an initial is skipped, the last name isn't", cleaned("Hi J, a Raman", "J. Raman"), "Hi J, a {Name}"],
    ["a middle name goes too", cleaned("Hi Ann,", "Mary Ann Smith"), "Hi {Name},"],
    ["a particle on its own stays", cleaned("la casa de Juan,", "Juan de la Cruz"), "la casa de {Name},"],
    ["letters after a name", cleaned("Hi John Smith,", "John Smith, MBA"), "Hi {Name},"],
    ["characters a pattern would read", cleaned("Hi Cee (C+) Lee,", "Cee (C+) Lee"), "Hi {Name},"],
    ["an unclosed bracket", cleaned("Hi Cee,", "Cee (Lee"), "Hi {Name},"],
    ["either apostrophe", cleaned("Hi O’Brien,", "Sean O'Brien"), "Hi {Name},"],
    ["accents, typed or not", cleaned("Hola José, Jose, Núñez,", "José Nuñez"), "Hola {Name}, {Name}, {Name},"],
    ["accents stored as two characters", cleaned("Hola José,", "José Núñez".normalize("NFD")), "Hola {Name},"],
    ["an accent is part of the word", cleaned("Évariste, Éva,", "Éva Kiss"), "Évariste, {Name},"],
    ["Cyrillic", cleaned("Привет, Иван, Иванов,", "Иван Петров"), "Привет, {Name}, Иванов,"],
    ["Japanese, with nothing around the name", cleaned("山田太郎さん、山田さん、", "山田 太郎"), "{Name}さん、{Name}さん、"],
    ["Korean, with an ending on the name", cleaned("민수씨,", "김 민수"), "{Name}씨,"],
    ["Korean, never part of a syllable", cleaned("수집, 수직, 수지씨,", "김 수지"), "수집, 수직, {Name}씨,"],
    ["Japanese, where a voiced sound is another letter", cleaned("バナナ、ハナさん、", "佐藤 ハナ"), "バナナ、{Name}さん、"],
    ["a degree is not a name", cleaned("Hi John, how is the PhD going,", "John Smith PhD"), "Hi {Name}, how is the PhD going,"],
    ["...and the name without it is still the full name", cleaned("hi, this is for john smith,", "John Smith PhD"), "hi, this is for {name},"],
    ["the full name as stored", cleaned("hi, this is for john smith phd,", "John Smith PhD"), "hi, this is for {name},"],
    ["a title is not a first name", cleaned("Hey Bob,", "Dr. Robert Hale"), "Hey {Name},"],
    ["...and takes no other doctor's title with it", cleaned("Hi Robert, ask Dr. Patel about it,", "Dr. Robert Hale"), "Hi {Name}, ask Dr. Patel about it,"],
    ["stored last name first", cleaned("Hey Bob,", "Hale, Robert"), "Hey {Name},"],
    ["a company after the name is not a name", cleaned("Hi Jane, how is Acme,", "Jane Doe | Acme"), "Hi {Name}, how is Acme,"],
    ["a nickname when a comma moved the first name", cleaned("Hey Bob,", "Robert Hale, Stanford"), "Hey {Name},"],
    ["a name in brackets", cleaned("Hi Victor,", "Wei Zhang (Victor)"), "Hi {Name},"],
    ["...with the rest in another script", cleaned("Hi Kevin, 王小明你好,", "王小明 (Kevin)"), "Hi {Name}, {Name}你好,"],
    ["...in full-width brackets", cleaned("Hi Kevin, 王小明你好,", "王小明（Kevin）"), "Hi {Name}, {Name}你好,"],
    ["...a short form", cleaned("Hi Sasha,", "Alexandra Petrova [Sasha]"), "Hi {Name},"],
    ["a name stored in half-width kana", cleaned("ﾊﾅさん、", "ﾊﾅ"), "{Name}さん、"],
    ["pronouns in brackets are no name", cleaned("Hey Jane, Maya is in. She said so.", "Jane Doe (she / her)"), "Hey {Name}, Maya is in. She said so."],
    ["...all in lower case, when the whole name is", cleaned("Hi Victor,", "wei zhang (victor)"), "Hi {Name},"],
    ["nothing left of the name once it is tidied", cleaned("Hi Jane,", "(unknown)"), "Hi Jane,"],
    ["each as it was typed", cleaned("hey priya, Priya says thanks priya,", "Priya Raman"), "hey {name}, {Name} says thanks {name},"],
    ["two in a row are one, spelled as the first", cleaned("Hi Bob hale,", "Robert Hale"), "Hi {Name},"],
    ["...the other way round too", cleaned("hi bob Hale,", "Robert Hale"), "hi {name},"],
    ["other accents are left as they were", cleaned("café, Sam,", "Sam Lee"), "café, {Name},"],
  ];
  for (const [label, got, want] of names) check(label, got === want, got === want ? "" : `${JSON.stringify(got)}, not ${JSON.stringify(want)}`);

  console.log("\nthe sign-off");
  check("a sign-off is read before the cut", cleanExample("word ".repeat(200) + "\n\nThanks,\nJay", SAM)!.signOff === "Thanks,\nJay");
  const signs: [label: string, end: string, want: string | null][] = [
    ["a name alone", "Jay", "Jay"],
    ["a blank line between", "Talk soon,\n\njay", "Talk soon,\njay"],
    ["three lines", "Best regards,\nJay Pereira\nFounder & CEO", "Best regards,\nJay Pereira\nFounder & CEO"],
    ["a short last sentence above it isn't part of it", "Let me know\nCheers,\nJay", "Cheers,\nJay"],
    ["the recipient's name never gets in", "Thanks Sam", null],
    ["a closing with an exclamation mark", "Thanks!\nJay", "Thanks!\nJay"],
    ["...which only a closing may have", "Congrats!", null],
    ["...so the line above a name is left out", "Congrats!\nJay", "Jay"],
    ["a closing no list knows", "later,\nJ", "later,\nJ"],
    ["...of two words, with a blank line between", "big hug,\n\nJay", "big hug,\nJay"],
    ["...but not of three", "see you there,\nJ", "J"],
    ["...nor without its comma", "so good\nJ", "J"],
    ["...nor above anything but a name", "later,\nsee you", null],
    ["...nor with the recipient's name in it", "later Sam,\nJ", "J"],
    ["a short sentence is not one", "See you there", null],
    ["a line with a number or a link is not one", "Room 12", null],
    ["none", "and tell me how you pitched it to them", null],
  ];
  for (const [label, end, want] of signs) {
    const got = cleanExample(`${said("ferry")}\n\n${end}`, SAM)!.signOff;
    check(label, got === want, got === want ? "" : JSON.stringify(got));
  }
}

const example = (text: string): VoiceExample => ({ id: "e", contactId: "c", channel: "email", close: true, text, words: 40, signOff: null });
const CONTEXT = "Name: Sam Lee\nCompany: Finch";
/** What a draft to this person did wrong, shown these past messages. */
const copied = (draft: string, messages: string | string[], context = CONTEXT) =>
  copies(USER, draft, avoidFrom(USER, [messages].flat().map(example), context));

function copying() {
  console.log("\ncopying");
  const said = "Hey {Name}, the demo at Lark went better than I hoped. Marcus wants to run it again in Boston. Thanks for pushing me on it.";
  const avoid = avoidFrom(USER, [example(said)], CONTEXT);
  check("six words in a row", copies(USER, "Hi Sam, the demo at Lark went better today.", avoid) === "words");
  check("five is fine", copies(USER, "Hi Sam, that call went better than I hoped it would.", avoid) === null);
  check("a name from someone else's message", copies(USER, "Hi Sam, has Marcus been in touch?", avoid) === "name");
  check("a company from someone else's message", copies(USER, "Hi Sam, are you still close with Lark?", avoid) === "name");
  check("a name this person's context has is fine", copied("Hi Sam, has Marcus been in touch?", said, "Notes: met through Marcus") === null);
  check("words the person typed are fine", copied("the demo at Lark went better than I hoped", said, "Change to make: say the demo at Lark went better than I hoped") === null);
  check("a shared greeting and sign-off are fine", copied("Hey Sam,\n\nHow is Finch?\n\nThanks so much for all your help,\nJay", "Hey {name},\n\nLunch soon?\n\nThanks so much for all your help,\nJay", "Sam Lee, Finch") === null);
  check("an ordinary capitalised word is not a name", copied("Will you be around? Thanks for this.", "Will you make it on Thursday? Thanks again, it means a lot.", "") === null);
  check("nothing readable is kept", avoid.runs.length > 0 && avoid.names.length > 0 && !/marcus|lark|boston|demo/i.test(JSON.stringify(avoid)));
  const none = avoidFrom(USER, [], CONTEXT);
  check("no examples, nothing to avoid", !none.runs.length && !none.names.length && copies(USER, said, none) === null);
  check("another person's hashes never match", copies(OTHER, said, avoid) === null);
  check("...and they say nothing about the order", [avoid.runs, avoid.names].every((all) => JSON.stringify(all) === JSON.stringify([...all].sort())));
  // A batch can be out while the secret is changed.
  const was = process.env.ENCRYPTION_SECRET;
  Object.assign(process.env, { ENCRYPTION_SECRET: "smoke-draft-examples-new-0123456789", ENCRYPTION_SECRET_PREVIOUS: was ?? DEV_ENCRYPTION_FALLBACK });
  const rotated = [copies(USER, "Hi Sam, the demo at Lark went better today.", avoid), copies(USER, "Hi Sam, has Marcus been in touch?", avoid)];
  delete process.env.ENCRYPTION_SECRET_PREVIOUS;
  const finished = copies(USER, said, avoid);
  if (was === undefined) delete process.env.ENCRYPTION_SECRET;
  else process.env.ENCRYPTION_SECRET = was;
  check("a copy is still caught while the secret is changed", rotated.join() === "words,name", rotated.join());
  check("...by hashes that need it", finished === null);

  console.log("\n...names");
  const cases: [label: string, got: "words" | "name" | null, want: "words" | "name" | null][] = [
    ["opening both sentences, still a name", copied("Marcus says yes.", "Marcus says no."), "name"],
    ["in mid-sentence in the draft alone", copied("Ask Marcus.", "Marcus says no."), "name"],
    ["...as is one no table knows", copied("Denise mentioned you.", "Denise told me the news."), "name"],
    ["...but not an everyday word", copied("Grace under pressure.", "Grace be with you."), null],
    ["...which in mid-sentence is a name", copied("I saw Grace.", "I saw Grace there."), "name"],
    ["...and on a line of its own", copied("Right\nMarcus says yes", "Sure\nMarcus says no"), "name"],
    ["days, months and what everybody capitalises", copied("See you Friday in May, on Zoom or LinkedIn, I'm the CEO.", "Not Friday, not May, not Zoom or LinkedIn, I'm no CEO."), null],
    ["a possessive is the same name", copied("I liked Marcus’s talk.", "I met Marcus there."), "name"],
    ["...and in the context", copied("Ask Marcus.", "I met Marcus there.", "Marcus's deck"), null],
    ["any case in the context will do", copied("Ask Marcus.", "I met Marcus there.", "MARCUS"), null],
    ["accented capitals", copied("Say hi to Łukasz.", "I saw Łukasz there."), "name"],
    ["an apostrophe inside, either kind", copied("Ask O’Brien.", "I saw O'Brien there."), "name"],
    ["a capital inside", copied("Ask McKinsey.", "I left McKinsey then."), "name"],
    ["half of a hyphenated name", copied("Ask Marie.", "I saw Anne-Marie there."), "name"],
    ["one word of a two-word name", copied("Ask about Labs.", "I joined Finch Labs then."), "name"],
    ["a title is no name, the surname is", copied("Ask Dr. Patel.", "I saw Dr. Patel there."), "name"],
    ["the placeholder is no name", copied("Ask them.", "Tell {name} I said hello."), null],
    ["a name in the sign-off is left out", copied("Ask them.\n\nBest,\nMarcus", "Call me.\n\nBest,\nMarcus"), null],
    ["a short last line with a full stop is not one", copied("Right.\nAsk Marcus.", "I met Marcus there."), "name"],
    ["...but not in a long line that only starts with thanks", copied("How is Lark?", "Lunch soon?\n\nThanks for introducing me to the team at Lark."), "name"],
    ["...which is checked word for word too", copied("Thanks for introducing me to the team there.", "Lunch soon?\n\nThanks for introducing me to the team at Lark."), "words"],
  ];
  for (const [label, got, want] of cases) check(label, got === want, got === want ? "" : `${got}, not ${want}`);

  console.log("\n...greetings and sign-offs");
  const jay = "Hey {name}, it's Jay from Finch, are you free?";
  const greeted: [label: string, got: "words" | "name" | null, want: "words" | "name" | null][] = [
    ["a greeting to somebody else", copied("Hi Marcus,\n\nHow are you?", "I met Marcus there."), "name"],
    ["...and a signature of somebody else's", copied("How are you?\n\nBest,\nMarcus", "I met Marcus there."), "name"],
    ["a name in an example's greeting", copied("Ask Marcus.", "Hi Marcus and {name}, lunch on Friday?"), "name"],
    ["a normal greeting", copied("Hi Sam,\n\nHow are you?", jay), null],
    ["the sender's own signature, known from the context", copied("How are you?\n\nBest,\nJay Pereira", jay, "Name: Sam Lee\nSender: Jay Pereira\nCompany: Finch"), null],
    ["...and refused when the context lacks it", copied("How are you?\n\nBest,\nJay Pereira", jay), "name"],
    ["a group is no name", copied("How are you?\n\nAll the best,", "Hi All, lunch on Friday?"), null],
    ["...there", copied("Is Anyone There or not?", "Hello There, lunch on Friday?"), null],
    ["...or a team", copied("Say hello to the Team.", "Dear Team, lunch on Friday?"), null],
    ["a greeting word is no name", copied("I wanted to say Hello.", "Hello {name}, lunch on Friday?"), null],
  ];
  for (const [label, got, want] of greeted) check(label, got === want, got === want ? "" : `${got}, not ${want}`);

  console.log("\n...greetings no list knows, numbers and Chance");
  for (const hello of ["Yo", "Howdy", "G’day", "Yo,", "Oi,"]) {
    check(`"${hello}" before the recipient is no name`, copied(`${hello} Sam, been ages.`, `${hello} {name}, lunch on Friday?`) === null);
  }
  check("...but one on a line above them is", copied("Has Marcus been in touch?", "Marcus,\n\n{name} says hi.") === "name");
  check("...but a name further on still is", copied("Has Marcus been in touch?", "Yo {name}, Marcus says hi.") === "name");
  check("fifteen minutes in digits is anybody's", copied("Would you be open to a 15 minute chat this month?", "Would you be open to a 15 minute call next week?") === null);
  check("...another number says something", copied("We had a 12 percent cut to the budget.", "We had a 12 percent cut to the budget.") === "words");
  check("Chance after a word is a name", copied("How was dinner with Chance?", "I had dinner with Chance.") === "name");
  check("...and opening a sentence a word", copied("Chance to talk?", "I had dinner with Chance.") === null);

  console.log("\n...words around the name");
  const around = "We should pitch you {name} and the whole crew together soon.";
  check("six words with a name in the middle", copied("We should pitch you Sam and the crowd.", around) === "words");
  check("...a full name", copied("We should pitch you Sam Lee and the crowd.", around) === "words");
  check("...or none", copied("We should pitch you and the crowd.", around) === "words");
  check("five around it are fine", copied("We could pitch you Sam and the crowd.", "I said pitch you {name} and the crew.") === null);
  check("...and typed by the person, fine", copied("We should pitch you Sam and the crowd.", around, "Change: we should pitch you Sam and the crowd") === null);
  check("a greeting's words still count after it", copied("Hey Sam, the demo at Lark went better today.", "Hey {name}, the demo at Lark went better than planned.") === "words");
  const summit = "Hey {name}, we all loved {name}'s talk at the summit, truly.";
  check("the name's possessive goes with it", copied("Hi Sam, we all loved Sam's talk at the summit.", summit) === "words");
  check("...whatever stands there", copied("Hi Sam, we all loved your talk at the summit.", summit) === "words");

  for (const [label, text] of [["six words around it", around], ["its possessive", summit]]) {
    check(`${label} make the same hashes in either spelling`, JSON.stringify(avoidFrom(USER, [example(text)], CONTEXT)) === JSON.stringify(avoidFrom(USER, [example(text.replaceAll("{name}", "{Name}"))], CONTEXT)));
  }
  for (const spelled of ["{name}", "{Name}"]) {
    check(`"Yo ${spelled}" greets nobody else`, copied("Yo Sam, been ages.", `Yo ${spelled}, lunch on Friday?`) === null);
    check(`${spelled} in a draft is refused`, ["Hey {name}, lunch?", "Hey {Name}, lunch?"].every((line) => copied(line, `Hey ${spelled}, how is it going?`) === "name"));
    check(`a long closing to ${spelled} is still a closing`, copied("How is Finch?\n\nThanks for having me over last weekend Sam,\nJay Pereira", `Lunch soon?\n\nThanks for having me over last weekend ${spelled},\nJay`, `${CONTEXT}\nJay Pereira`) === null);
  }

  console.log("\n...everyday words");
  const stock = [
    "It was great to meet you", "Let me know if you have", "Looking forward to hearing from you", "Hope you had a great weekend",
    "Thank you so much for your time", "Would love to hear how it", "I would love to hear more about", "Let me know what works for you", "If you have time in the next",
  ];
  for (const line of stock) check(`"${line}" is anybody's`, copied(`How is Finch?\n${line} at this point.`, `How is the garden?\n${line} and so forth.`) === null);
  check("...and isn't stored", avoidFrom(USER, [example("it was great to meet you and i hope to see you again soon.")], "").runs.length === 0);
  check("one word of substance makes a run count", copied("It was great to meet your investor.", "It was great to meet your investor.") === "words");

  console.log("\n...closings");
  const lunch = "Lunch soon?\n\n";
  const farah = `${lunch}Thanks again for the intro to Farah,\nJay`;
  check("a long closing that names somebody gives the name", copied("How is Farah doing?", farah) === "name");
  check("...and its words count", copied("How is Finch?\n\nThanks again for the intro to Farah,\nJay Pereira", farah, `${CONTEXT}\nFarah, Jay Pereira`) === "words");
  check("a short closing's name is read", copied("How is Farah doing?", `${lunch}Thanks to Farah,\nJay`) === "name");
  check("...up to its last comma", copied("How is Marcus?", `${lunch}Best to Marcus,\nJay`) === "name");
  check("...and what follows is the signature", copied("Ask Jay.", `${lunch}Thanks, Jay`) === null);
  check("a closing no list knows is no wording of theirs", copied("How is Finch?\n\nlater,\nJay", `${lunch}later,\nJay`, `${CONTEXT}\nJay`) === null);
  check("...but a name in it is read", copied("How is Marcus?", `${lunch}later Marcus,\nJay`) === "name");
  check("a greeting alone on its line, above one line, is no closing", copied("Ask Marcus.", "yo there,\nMarcus") === null);

  console.log("\n...capitals that are no names");
  const opened: [label: string, draft: string, message: string][] = [
    ["after a greeting's comma", "Hi Sam,\n\nHope the new office works.", "Hi {name}, Hope you had a good trip."],
    ["after an emoji", "Let me know which day.", "Great seeing you 😊 Let me know about lunch."],
    ["after a smiley", "We should talk about Finch.", "Thanks for that :) We had a lovely time."],
    ["after a spaced dash", "Thanks for the pointer.", "Back at last - Thanks for the note."],
    ["after a colon", "Could you tell me how Finch is?", "One more thing: Could you send the address?"],
    ["after a number", "Would 2 PM on Tuesday work?", "Would 3 PM on Thursday work?"],
    ["VP and Head are no names", "Who is the VP, or the Head?", "I met the VP and the Head there."],
  ];
  for (const [label, draft, message] of opened) check(label, copied(draft, message) === null);
  check("a name is one after a comma, in a bracket or in quotes", ["I saw them, Marcus too.", "I saw them (Marcus too).", "I saw “Marcus” there."].every((message) => copied("Ask Marcus.", message) === "name"));
  check("a surname after an initial", copied("Do you know J. Whitlock?", "I had lunch with J. Whitlock there.") === "name");

  const polite = ["Please let me know if you have any questions.", "I hope this email finds you well.", "Thanks for getting back to me so quickly."];
  for (const line of polite) check(`"${line}" is anybody's`, copied(line, line) === null);
  check("\"How\" after an initial-like stop is no name", copied("How are you celebrating?", "Saw you closed the Series A. How are you celebrating?") === null);
  check("he, she and they make a run count", ["We had to let her go last week.", "We had to let him go last week.", "I think it is their last week here."].every((line) => copied(line, line) === "words"));
  const news = [
    "I have an offer for you.",
    "We are moving at the end of the month.",
    "It ended last week for all of us.",
    "I am joining you all next week.",
    "We can do it in the next quarter.",
    "We are expecting it early next year.",
    "I was dropped from the last two.",
  ];
  for (const line of news) check(`"${line}" says something`, copied(line, line) === "words");
  check("...and are no names", copied("I asked them. They agreed. She did too.", "They said yes. She said no.") === null);
  check("contractions are no names", copied("So it’s on. Let’s see. That’s all, and I’m glad.", "It’s here. Let’s go. That’s it, I’m sure.") === null);

  console.log("\n...everyday given names");
  const will = "I had lunch with Will there.";
  check("\"she will\" in the context doesn't clear Will", copied("Have you talked to Will lately?", will, `${CONTEXT}\nNotes: she will send the deck`) === "name");
  const hopes: [draft: string, message: string][] = [
    ["Hope all is well.", "Hi Priya Hope you are well."],
    ["Hope all is well.", "Hi Priya, Hope you are well."],
    ["Will you be around?", "I had lunch with Will there."],
  ];
  check("opening a sentence, they are words", hopes.every(([draft, message]) => copied(draft, message) === null));
  check("...after a greeting word they are names", copied("Hi Will,\n\nHow is Finch?", will) === "name");
  check("...and so when only the example has one so", copied("I saw Grace.", "Hi Grace, lunch soon?") === "name");
  check("...\"Name: Will Chen\" does", copied("Hi Will,\n\nHow is Finch?", will, "Name: Will Chen\nCompany: Finch") === null);

  check("a note for each kind, quoting nothing", /wording/.test(copyNote("words")) && /name/.test(copyNote("name")));
}

function theRule() {
  console.log("\nthe rule");
  const bullets = EXAMPLES_RULE.split("\n");
  check("layout stays with the format rules, whatever the examples look like", bullets.some((line) => /layout/i.test(line) && /line breaks/i.test(line) && /greeting/i.test(line) && /sign-off/i.test(line) && /rules above/i.test(line)));
  check("it says what {name} and {Name} mean", bullets.some((line) => /\{name\}[^.]*lower case/.test(line) && /\{Name\}[^.]*capital/.test(line)));
  check("theirs wins over a greeting the format rules spell out, and over their capital letters", bullets.some((line) => /win over the rules above/.test(line) && /capital letters/.test(line) && /words of the greeting/.test(line)));
  check("no long dash, no exclamation mark", !/[—–!]/.test(EXAMPLES_RULE));

  const far = examplesRule("outer");
  check("the inner and middle ring get it as it is", examplesRule("inner") === EXAMPLES_RULE && examplesRule("mid") === EXAMPLES_RULE);
  check("anybody else, and no ring, gets another", far !== EXAMPLES_RULE && examplesRule(null) === far);
  check("...where the examples decide tone and wording only", /decide tone and wording only/.test(far) && !/how they greet|whether they start sentences|use this person's/.test(far));
  check("...the greeting and capital letters stay with the format rules", far.split("\n").some((line) => /greeting, capital letters,[^.]*stay with the rules above/.test(line)));
  check("...and the name has its capital", /\{name\} and \{Name\}[^.]*\. Never write either[^.]*with its capital\./.test(far) && !/in lower case/.test(far));
  check("...the rest is the same", ["Layout stays", "Never reuse a sentence", "When a message is already written"].every((start) => far.includes(`- ${start}`)) && !/[—–!]/.test(far));

  console.log("\nwhat an email is shown of a LinkedIn message");
  const inEmail = (text: string, from: VoiceExample["channel"] = "linkedin", to: "email" | "linkedin" = "email") =>
    /<<<EXAMPLE_\w+\n([^]*?)\nEXAMPLE_/.exec(examplesBlock([{ ...example(text), channel: from }], to))?.[1];
  const apart: [label: string, text: string, want: string][] = [
    ["a greeting and a comma", "yo {name}, saw the photos", "yo {name},\n\nsaw the photos"],
    ["no comma", "Hey {Name} saw the photos", "Hey {Name}\n\nsaw the photos"],
    ["another mark", "Hey {Name}! Saw the photos", "Hey {Name}!\n\nSaw the photos"],
    ["a dash", "hey {name} - saw the photos", "hey {name} -\n\nsaw the photos"],
    ["a smiley is text", "hey {name} :) saw the photos", "hey {name}\n\n:) saw the photos"],
    ["two words", "good morning {name}, saw the photos", "good morning {name},\n\nsaw the photos"],
    ["a comma before the name", "Hi, {Name}, saw the photos", "Hi, {Name},\n\nsaw the photos"],
    ["a greeting without a name", "Hi there, saw the photos", "Hi there,\n\nsaw the photos"],
    ["two people", "Hey {Name} and Marcus, saw the photos", "Hey {Name} and Marcus,\n\nsaw the photos"],
    ["the lines below stay", "yo {name}, saw the photos\nall of them\n\nlater", "yo {name},\n\nsaw the photos\nall of them\n\nlater"],
    ["already on its own line", "yo {name},\nsaw the photos", "yo {name},\nsaw the photos"],
    ["...with a space after it", "yo {name}, \n\nsaw the photos", "yo {name}, \n\nsaw the photos"],
    ["no greeting", "saw the photos from {name}, wow", "saw the photos from {name}, wow"],
    ["a possessive is none", "loved {name}'s photos", "loved {name}'s photos"],
    ["nor is a question", "you around {name}? saw the photos", "you around {name}? saw the photos"],
    ["three words are none", "so great seeing {name}, really", "so great seeing {name}, really"],
    ["a greeting further down is none", "saw the photos\nyo {name}, wow", "saw the photos\nyo {name}, wow"],
  ];
  for (const [label, text, want] of apart) check(label, inEmail(text) === want, inEmail(text) === want ? "" : JSON.stringify(inEmail(text)));
  const plainOne = "yo {name}, saw the photos";
  check("an email is shown as it is, and so is anything in a LinkedIn draft", inEmail(plainOne, "email") === plainOne && inEmail(plainOne, "linkedin", "linkedin") === plainOne && inEmail(plainOne, "email", "linkedin") === plainOne);
}

function habits() {
  console.log("\nhabits");
  const past = (channel: "email" | "linkedin") => (words: number, signOff: string | null = null): VoiceExample => ({ ...example(""), channel, words, signOff });
  const email = past("email");
  const linkedin = past("linkedin");
  const INNER = { channel: "email", tier: "inner" } as const;
  const MID = { channel: "email", tier: "mid" } as const;
  const OUTER = { channel: "email", tier: "outer" } as const;
  const NO_RING = { channel: "email", tier: null } as const;
  const DM = { channel: "linkedin", tier: "inner" } as const;
  const same = (got: unknown, want: unknown) => JSON.stringify(got) === JSON.stringify(want);
  const thirty = [email(30), email(40)];

  check("two emails of 30 and 40 words", same(habitsOf(thirty, INNER)!.words, [25, 45]));
  check("the middle ring too", same(habitsOf(thirty, MID)!.words, [25, 45]));
  check("the middle is the median", same(habitsOf([email(40), email(200), email(30)], INNER)!.words, [30, 50]));
  check("never under 15 or over 150", same(habitsOf([email(9), email(10)], INNER)!.words, [15, 15]) && habitsOf([email(300), email(320)], INNER)!.words![1] === 150);
  check("LinkedIn has no floor", same(habitsOf([linkedin(12), linkedin(14)], DM)!.words, [10, 15]));
  check("and stops at 100", same(habitsOf([linkedin(90), linkedin(110)], DM)!.words, [75, 100]) && same(habitsOf([linkedin(200), linkedin(220)], DM)!.words, [100, 100]));
  check("one email isn't a habit", habitsOf([email(30), linkedin(12)], INNER)?.words == null);
  check("LinkedIn never sets an email's length", habitsOf([linkedin(12), linkedin(14)], INNER)?.words == null);
  check("nothing to follow: null", habitsOf([email(30)], INNER) === null);
  check("outer ring, or no ring: today's format", habitsOf(thirty, OUTER) === null && habitsOf(thirty, NO_RING) === null);
  check("two emails signed the same way", habitsOf([email(30, "Cheers,\nJay"), email(40, "cheers\nJay")], INNER)!.signOff === "Cheers,\nJay");
  check("signed differently: the full name stays", habitsOf([email(30, "Cheers,\nJay"), email(40, "Best,\nJay")], INNER)!.signOff === null);
  check("two of three is enough", habitsOf([email(30, "Best,\nJay"), email(40, "Cheers,\nJay"), email(35, "cheers\nJay")], INNER)!.signOff === "Cheers,\nJay");
  const toSam = ["ferry", "museum"].map((topic) => ({ ...email(30), ...cleanExample(`${said(topic)}\n\nCheers,\nSam`, SAM)! }));
  const later = ["ferry", "museum"].map((topic) => ({ ...email(30), ...cleanExample(`${said(topic)}\n\nlater,\nJ`, SAM)! }));
  check("a closing no list knows is a habit, with the name under it", habitsOf(later, INNER)!.signOff === "later,\nJ");
  check("signed with a name the recipient has too: none, never {name}", toSam.every((e) => e.text.endsWith("Cheers,\n{Name}")) && !habitsOf(toSam, INNER)?.signOff);
  check("no exclamation mark is carried over", habitsOf([email(30, "Thanks!\nJay"), email(40, "Thanks!\nJay")], INNER)!.signOff === "Thanks\nJay");
  check("a LinkedIn draft has no sign-off", habitsOf([email(30, "Cheers,\nJay"), email(40, "Cheers,\nJay")], DM) === null);
}

/* ---------------------------------------------------------------- the drafter ---- */

type Reply = { purpose: string; subject: string; body: string };
/** The provider refuses this call. */
const FAIL = "fail";
/** What the model answers, call by call; the last one repeats. */
let answers: Array<Reply | typeof FAIL> = [];
let asked: Array<{ system: string; user: string }> = [];
/** Runs as a call is answered, with how many there have been. */
let onCall: (count: number) => void = () => {};
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!/generativelanguage/.test(url)) return realFetch(input, init);
  type Parts = { parts?: Array<{ text?: string }> };
  const body = JSON.parse(String(init?.body)) as { systemInstruction?: Parts; contents?: Parts[] };
  const text = (from: Array<Parts | undefined> = []) => from.flatMap((c) => (c?.parts ?? []).map((p) => p.text ?? "")).join("");
  asked.push({ system: text([body.systemInstruction]), user: text(body.contents) });
  onCall(asked.length);
  const answer = answers[Math.min(asked.length, answers.length) - 1]!;
  if (answer === FAIL) return Response.json({ error: { code: 403, message: "refused", status: "PERMISSION_DENIED" } }, { status: 403 });
  return Response.json({
    candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(answer) }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
  });
}) as typeof fetch;

const PAST: Record<string, string> = {
  demo: "Hey Priya, the demo at Lark went better than I hoped. Marcus wants to run it again in Boston. Lunch soon?",
  shed: "Hey Priya, finally finished the shed roof, it only leaks in two places now. Come see it before it snows.",
  books: "Hey Priya, quick one on the reading group, can you bring the projector on Thursday? Snacks are on me.",
};
const past = (more: (key: string) => Partial<Message> = () => ({}), sign = "") =>
  Object.fromEntries(Object.entries(PAST).map(([key, text], i) => [key, email(text + sign, daysAgo(i + 2), { tier: "inner", ...more(key) })]));

const CLEAN: Reply = { purpose: "Hear how the spring hiring is going", subject: "Spring hiring at Finch", body: "Hey Sam, how is the spring hiring at Finch coming along?" };
const COPIED: Reply = { ...CLEAN, body: "Hey Sam, the demo at Lark went better than I hoped. How is Finch?" };
const HYPED: Reply = { ...CLEAN, body: "Hey Sam, Finch has an amazing team. How is the spring hiring coming along?" };
const NOW_ON_SCREEN = { subject: "Finch", body: "Hi Sam, how is Finch?" };
const CAREER: CareerProfile = { role: { title: "Engineer", company: "Larkspur" }, profile: { summary: "Builder.\nQuillfeather alum." } };

type Setup = {
  messages?: Record<string, Message>;
  replies?: Array<Reply | typeof FAIL>;
  /** What Sam wrote to them before. */
  history?: string;
  /** Sam's ring. */
  tier?: ClosenessTier | null;
  channel?: "email" | "linkedin" | "sms";
  /** The learned description, and their own notes above it. */
  profile?: string;
  notes?: string;
  career?: CareerProfile | null;
  revise?: Revise;
  purpose?: string;
  reuse?: boolean;
  access?: AiAccess;
  signal?: AbortSignal;
};
/** One draft to Sam at Finch, and every prompt it took. */
async function draft({ messages = past(), replies = [CLEAN], history, tier = "inner", channel = "email", profile, notes, career = null, ...options }: Setup = {}) {
  const db = await getDb();
  await seed(messages);
  await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.bucket, `draft:${USER}`));
  await db.update(userSettings).set({ writingStyleProfile: profile ?? null, writingInstructions: notes ?? null, careerProfile: career }).where(eq(userSettings.userId, USER));
  const [sam] = await db.insert(contacts).values({ userId: USER, fullName: "Sam Lee", company: "Finch", closenessTier: tier }).returning();
  if (history) await db.insert(interactions).values({ userId: USER, contactId: sam!.id, interactionType: "email", direction: "in", rawNotes: history, interactionDate: daysAgo(1) });
  answers = replies;
  asked = [];
  let value: Awaited<ReturnType<typeof generateContactFollowUpDraft>> | undefined;
  let threw: unknown;
  try {
    value = await generateContactFollowUpDraft(USER, sam!.id, [], { channel, writingInstructions: await loadWritingInstructions(USER), ...options });
  } catch (err) {
    threw = err;
  }
  return { ...value, value, threw, prompts: asked, calls: asked.length, first: asked.length ? `${asked[0]!.system}\n${asked[0]!.user}` : "" };
}
const fences = (text: string) => (text.match(/<<<EXAMPLE_/g) ?? []).length;
/** What one of a draft's calls was sent; empty when it was never made. */
const call = (o: { prompts: typeof asked }, i: number) => o.prompts[i] ?? { system: "", user: "" };
const usedOf = (voice: unknown) => (voice as { kind?: string } | null | undefined)?.kind ?? null;
/** Refused with the line that says their text is as it was. */
const unchanged = (o: { threw: unknown }) => isUserFacingError(o.threw) && o.threw.message === REVISE_FAILED;

async function drafting() {
  const db = await getDb();
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await db.insert(userSettings).values({
    userId: USER,
    createdAt: JOINED,
    ownWordsSince: RECORDING,
    firstName: "Jason",
    lastName: "Pereira",
    aiProvider: "gemini",
    aiModel: "gemini-3.5-flash",
    geminiApiKeyEncrypted: encrypt("fake-gemini"),
  });

  console.log("\nwhat a draft is asked for");
  await withhold();
  const off = await draft();
  const offStyled = await draft({ profile: "- Short" });
  await release();
  const none = await draft({ messages: {} });
  check("switch off: the prompt is the one without any messages", off.calls === 1 && off.first === none.first && !off.first.includes("EXAMPLE"));
  check("...and nothing is said to be used, a description included", off.value?.voice === null && offStyled.value?.voice === null && offStyled.first.includes("| - Short"));
  const on = await draft();
  check("on: three fenced examples and the rule", fences(on.first) === 3 && call(on, 0).system.includes(EXAMPLES_RULE));
  check("...after everything else that was there", call(on, 0).user.startsWith(call(none, 0).user) && call(on, 0).user.length > call(none, 0).user.length);
  check("...without the name of whoever got them", !on.first.includes("Priya") && on.first.includes("Hey {Name}, the demo at Lark"));
  check("one draft, one call", on.calls === 1 && on.body === CLEAN.body);
  const picked = ids(await pick({ channel: "email", tier: "inner" }));
  check("says what was used", on.voice?.kind === "examples" && on.voice.close && on.voice.ids.length === 3 && picked === "demo,shed,books");
  const oneOuter = await draft({ messages: past((key) => (key === "books" ? { tier: "outer" } : {})) });
  check("one outer example: not “people you know well”", oneOuter.voice?.kind === "examples" && oneOuter.voice.ids.length === 3 && oneOuter.voice.close === false);
  check("no examples but a description: style", usedOf((await draft({ messages: {}, profile: "- Short" })).voice) === "style");
  const fill = "x".repeat(MAX_WRITING_INSTRUCTIONS - STYLE_HEADING.length - 2);
  const pushedOut = await draft({ messages: {}, profile: "- Short", notes: fill });
  check("...but not one their own notes left no room for", pushedOut.first.includes(STYLE_HEADING) && pushedOut.value?.voice === null);
  check("neither: null", none.value?.voice === null);

  const onLinkedIn = Object.fromEntries(Object.entries(PAST).map(([key, text], i) => [key, linkedin(text, daysAgo(420 + i), daysAgo(350), { tier: "inner" })]));
  const afterThem = async (setup: Setup) => {
    const { user } = call(await draft(setup), 0);
    return fences(user) ? user.slice(user.lastIndexOf("EXAMPLE_")) : "no examples";
  };
  check("an email from LinkedIn messages: its layout is said again, right after them", /not emails[^]*greeting[^]*first line[^]*lines of their own/.test(await afterThem({ messages: onLinkedIn })));
  check("...also when only one of them is no email", /not emails/.test(await afterThem({ messages: { ...past(), demo: onLinkedIn.demo! } })));
  check("...but not from emails, nor for a LinkedIn message", !/emails/.test(await afterThem({})) && !/emails/.test(await afterThem({ messages: onLinkedIn, channel: "linkedin" })));

  const fromLinkedIn = call(await draft({ messages: onLinkedIn }), 0).user;
  check("...and their greetings stand alone", fences(fromLinkedIn) === 3 && fromLinkedIn.includes("Hey {Name},\n\nthe demo at Lark") && !/Hey \{Name\}, \S/.test(fromLinkedIn));
  check("...which hides no copy", (await draft({ messages: onLinkedIn, replies: [COPIED, CLEAN] })).calls === 2);
  for (const channel of ["email", "linkedin"] as const) {
    const systemFor = async (tier: ClosenessTier | null) => call(await draft({ tier, channel }), 0).system;
    const rules = { inner: await systemFor("inner"), mid: await systemFor("mid"), outer: await systemFor("outer"), none: await systemFor(null) };
    check(`${channel}: only close people get the person's own greeting`, rules.inner.includes(EXAMPLES_RULE) && rules.mid.includes(EXAMPLES_RULE) && [rules.outer, rules.none].every((one) => one.includes(examplesRule(null)) && !one.includes("use this person's instead")));
  }

  console.log("\na draft that copies");
  const caught = await draft({ replies: [COPIED, CLEAN] });
  check("caught, rewritten without examples", caught.calls === 2 && !`${call(caught, 1).system}${call(caught, 1).user}`.includes("EXAMPLE") && caught.body === CLEAN.body);
  check("...told why, quoting nothing", call(caught, 1).user.includes(copyNote("words")) && !call(caught, 1).user.includes("Lark"));
  check("...and says so", caught.value?.voice === null);
  check("...or that the description is what is left", usedOf((await draft({ replies: [COPIED, CLEAN], profile: "- Short" })).voice) === "style");
  const failed = await draft({ replies: [COPIED, FAIL] });
  check("copied, then the retry fails: no draft", failed.value === undefined && failed.threw instanceof Error && failed.calls === 2);
  const hyped = await draft({ replies: [HYPED, FAIL] });
  check("format trouble, then the retry fails: the first draft, with its examples", hyped.body === HYPED.body && usedOf(hyped.voice) === "examples" && hyped.calls === 2);
  check("format trouble, then a retry: written without examples, and says so", (await draft({ replies: [HYPED, CLEAN] })).value?.voice === null && asked.length === 2 && !asked[1]!.user.includes("EXAMPLE"));
  check("never a third call", (await draft({ replies: [COPIED, COPIED, CLEAN] })).calls === 2);
  check("a name from an example in the subject", (await draft({ replies: [{ ...CLEAN, subject: "Marcus and Finch" }, CLEAN] })).calls === 2);
  check("...or in the purpose Orbit picked", (await draft({ replies: [{ ...CLEAN, purpose: "Get an intro to Marcus" }, CLEAN] })).calls === 2);
  check("...but not in what the model says of one the person gave", (await draft({ purpose: "Hear about hiring", replies: [{ ...CLEAN, purpose: "Get an intro to Marcus" }, CLEAN] })).calls === 1);

  const toNobody: Reply = { ...CLEAN, body: CLEAN.body.replace("Sam", "{name}") };
  const unnamed = await draft({ replies: [toNobody, CLEAN] });
  check("the examples' {name} for a name: written again without them", unnamed.calls === 2 && call(unnamed, 1).user.includes(copyNote("name")) && fences(call(unnamed, 1).user) === 0 && unnamed.body === CLEAN.body);
  check("...in the subject and in Orbit's purpose too", (await draft({ replies: [{ ...CLEAN, subject: "For {Name}" }, CLEAN] })).calls === 2 && (await draft({ replies: [{ ...CLEAN, purpose: "Hear how {name}’s hiring is going" }, CLEAN] })).calls === 2);
  const noExamples = await draft({ messages: {}, replies: [toNobody, CLEAN] });
  check("...and left as it is when there were none", noExamples.calls === 1 && noExamples.body === toNobody.body);
  // The learned description writes its placeholders that way (`cleanProfile`).
  const OPENS = 'Opens with "Hey {name},"';
  const described = await draft({ profile: OPENS, replies: [toNobody, CLEAN] });
  check("a description with a {name} in it excuses none", call(described, 0).user.includes(OPENS) && described.calls === 2 && fences(call(described, 1).user) === 0 && described.body === CLEAN.body);
  const describedOnly = await draft({ messages: {}, profile: OPENS, replies: [toNobody, CLEAN] });
  check("...and refuses none without examples", describedOnly.calls === 1 && describedOnly.body === toNobody.body);
  const STILL: Reply = { ...CLEAN, body: "Hey {name}, how is Finch these days?" };
  const mailMerged = await draft({ history: "Hi {name}, we are hiring at Finch again", replies: [toNobody, STILL, CLEAN] });
  check("one in this contact's own history costs a second draft, which is kept", call(mailMerged, 0).user.includes("Hi {name}, we are hiring") && mailMerged.calls === 2 && mailMerged.body === STILL.body);

  console.log("\nwhat is the person's own is no copy");
  const about = { hello: email("Hey Priya, this is Jason, since I joined Larkspur in March the whole Quillfeather crew has doubled in size.", daysAgo(3), { tier: "inner" }) };
  const theirs = (body: string): Reply => ({ ...CLEAN, body });
  for (const channel of ["email", "linkedin"] as const) {
    check(`their name, ${channel}`, (await draft({ channel, messages: about, replies: [theirs("Hey Sam, Jason here. How is Finch?"), CLEAN] })).calls === 1);
    check(`their company and what else their profile holds, ${channel}`, (await draft({ channel, messages: about, career: CAREER, replies: [theirs("Hey Sam, Larkspur and Quillfeather say hello. How is Finch?"), CLEAN] })).calls === 1);
  }
  check("...which without a profile are only names", (await draft({ messages: about, replies: [theirs("Hey Sam, Larkspur says hello. How is Finch?"), CLEAN] })).calls === 2);

  console.log("\nhabits");
  const signed = past(undefined, "\n\nCheers,\nJason");
  const SIGNED: Reply = { ...CLEAN, body: `${CLEAN.body}\n\nCheers,\nJason` };
  const own = await draft({ messages: signed, replies: [SIGNED] });
  check("their own sign-off is asked for, and stays", call(own, 0).system.includes("Cheers,\nJason") && !call(own, 0).system.includes("Jason Pereira") && own.body === SIGNED.body);
  const again = await draft({ messages: signed, replies: [{ ...SIGNED, body: SIGNED.body.replace("spring", "amazing spring") }, SIGNED] });
  check("...also in a second attempt", again.calls === 2 && call(again, 1).system.includes("Cheers,\nJason") && again.body === SIGNED.body);
  const outer = await draft({ messages: signed, tier: "outer", replies: [SIGNED] });
  check("someone further out gets the full name", call(outer, 0).system.includes("Jason Pereira") && outer.body!.endsWith("Cheers,\nJason Pereira"));

  console.log("\na change to the text on screen");
  const warmer: Revise = { how: "warmer", ...NOW_ON_SCREEN };
  const warmed = await draft({ revise: warmer });
  const { system = "", user = "" } = warmed.prompts[0] ?? {};
  check("the examples come before the text, their rule before the change's", fences(user) === 3 && user.lastIndexOf("<<<EXAMPLE_") < user.indexOf("<<<CURRENTDRAFT_") && system.includes(EXAMPLES_RULE) && system.indexOf(EXAMPLES_RULE) < system.indexOf("This time the message is already written"));
  check("...and it says what was used", usedOf(warmed.voice) === "examples");
  const kept = "the demo at Lark went better than I hoped";
  check("what the text already says is no copy", (await draft({ revise: { ...warmer, body: `Hi Sam, ${kept}.` }, replies: [COPIED, CLEAN] })).calls === 1);
  check("...nor what they ask for", (await draft({ revise: { ...warmer, how: "custom", instruction: `say ${kept}` }, replies: [COPIED, CLEAN] })).calls === 1);
  check("...nor a {name} of their own", (await draft({ revise: { ...warmer, body: "Hi {name}, how is Finch?" }, replies: [toNobody, CLEAN] })).calls === 1);
  check("...or one they ask for", (await draft({ revise: { ...warmer, how: "custom", instruction: "open with Hey {name}" }, replies: [toNobody, CLEAN] })).calls === 1);
  const NAMED_SUBJECT: Reply = { ...CLEAN, subject: "Marcus and Finch" };
  const sameSubject = await draft({ revise: warmer, replies: [NAMED_SUBJECT, CLEAN] });
  check("a subject nobody will see refuses nothing, and theirs stays", sameSubject.calls === 1 && sameSubject.body === CLEAN.body && sameSubject.value?.subject === NOW_ON_SCREEN.subject);
  const newSubject = await draft({ revise: { ...warmer, how: "custom", instruction: "a better subject" }, replies: [NAMED_SUBJECT, CLEAN] });
  check("...but one they asked for counts", newSubject.calls === 2 && newSubject.value?.subject === CLEAN.subject);
  const redone = await draft({ revise: warmer, replies: [COPIED, CLEAN] });
  check("a change that copies is made again without examples", redone.calls === 2 && redone.body === CLEAN.body && fences(call(redone, 1).user) === 0 && call(redone, 1).user.includes("<<<CURRENTDRAFT_"));
  const undone = await draft({ revise: warmer, replies: [COPIED, FAIL] });
  check("one that copies and can't be redone changes nothing", unchanged(undone) && undone.calls === 2);
  const access = await resolveAiAccess(USER);
  const completion = access.completion.bind(access);
  let grants = 0;
  access.completion = async (...args) => {
    if (++grants > 1) throw new AiAccessError("managed_limit");
    return completion(...args);
  };
  const refused = await draft({ revise: warmer, replies: [COPIED, CLEAN], access });
  check("...unless AI access ran out, which says so", isAiAccessError(refused.threw) && grants === 2);
  const stop = new AbortController();
  onCall = (count) => void (count === 2 && stop.abort());
  const cancelled = await draft({ revise: warmer, replies: [COPIED, FAIL], signal: stop.signal });
  onCall = () => {};
  check("...or it was cancelled, which stays that", cancelled.value === undefined && !unchanged(cancelled) && cancelled.threw instanceof Error);

  console.log("\nwhat is stored of a reply");
  /** One draft with the cache on and empty, and everything the cache holds after it. */
  const cached = async (setup: Setup) => {
    await db.delete(aiResultCache).where(eq(aiResultCache.userId, USER));
    process.env.ORBIT_AI_RESULT_CACHE = "on";
    try {
      const made = await draft(setup);
      const rows = await db.select().from(aiResultCache).where(eq(aiResultCache.userId, USER));
      return { ...made, rows: rows.map((row) => JSON.stringify(row.result)) };
    } finally {
      process.env.ORBIT_AI_RESULT_CACHE = "off";
    }
  };
  const holds = (rows: string[], words: RegExp) => rows.some((row) => words.test(row));
  for (const [label, setup] of [
    ["a new draft", { reuse: true }],
    ["“Draft again”", {}],
    ["a change to the text", { revise: warmer }],
  ] as Array<[string, Setup]>) {
    const o = await cached({ ...setup, replies: [COPIED, CLEAN] });
    check(`${label}: a caught copy isn't, its second attempt is`, o.calls === 2 && o.body === CLEAN.body && o.rows.length === 1 && holds(o.rows, /spring hiring/) && !holds(o.rows, /Lark/));
  }
  const unseen = await cached({ revise: warmer, replies: [NAMED_SUBJECT] });
  check("a copy in a part nobody will see isn't either", unseen.calls === 1 && unseen.body === CLEAN.body && !holds(unseen.rows, /Marcus/));
  const extra = await cached({ replies: [{ ...CLEAN, notes: "the demo at Lark went better than I hoped" } as Reply] });
  check("...nor one in a part nobody asked for", extra.calls === 1 && extra.body === CLEAN.body && !holds(extra.rows, /Lark/));
  const first = await cached({ reuse: true });
  process.env.ORBIT_AI_RESULT_CACHE = "on";
  const second = await draft({ reuse: true, replies: [FAIL] }).finally(() => {
    process.env.ORBIT_AI_RESULT_CACHE = "off";
  });
  check("a clean draft is, and asking again makes no call", first.calls === 1 && first.rows.length === 1 && fences(first.first) === 3 && second.calls === 0 && second.body === CLEAN.body && usedOf(second.voice) === "examples");

  console.log("\npicking fails");
  const { warn } = console;
  const warned: string[] = [];
  console.warn = (...args: unknown[]) => void warned.push(inspect(args, { depth: 6 }));
  await db.execute(sql`alter table draft_fingerprints rename to draft_fingerprints_away`);
  // Only a message nobody vouched for is looked up.
  const inDoubt = { ...past(), shed: linkedin(PAST.shed!, daysAgo(3), daysAgo(0), { tier: "inner" }) };
  const without = await draft({ messages: inDoubt }).finally(async () => {
    await db.execute(sql`alter table draft_fingerprints_away rename to draft_fingerprints`);
    console.warn = warn;
  });
  check("a normal draft", without.body === CLEAN.body && without.value?.voice === null && without.first === none.first);
  check("...reported once, with nothing they wrote", warned.length === 1 && warned[0]!.includes("[orbit:draft.examples]") && !/Lark|shed roof|projector/.test(warned[0]!));

  console.log("\nOrbit's own draft never comes back");
  const { body: ours } = await draft({ messages: {} });
  // Copied, and nobody answered "Did you send it?".
  await recordDraftEdit(USER, { surface: "compose", kind: "linkedin", aiText: ours!, finalText: ours! });
  await seed({ ours: linkedin(ours!, daysAgo(2), daysAgo(0)), "their-own": linkedin(PAST.shed!, daysAgo(3), daysAgo(0)) });
  check("copied, then imported from LinkedIn: not an example", ids(await pick()) === "their-own");

  console.log("\nno settings yet");
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await seed({ "june-2026": EVERY["june-2026"]! });
  const [sam] = await db.insert(contacts).values({ userId: USER, fullName: "Sam Lee" }).returning();
  const built = await buildContactFollowUpDraftPrompt(USER, sam!.id);
  check("a draft that makes the settings row doesn't pass for joining", !built.user.includes("EXAMPLE") && Boolean(await settings()));
}

async function main() {
  theRule();
  habits();
  cleaning();
  copying();
  scoring();
  await cleanup();
  const db = await getDb();
  try {
    console.log("\nwho counts");
    await seed({ "before-joining": EVERY["before-joining"]! });
    await release();
    check("no settings, so nobody knows when they joined: none", (await pick()).length === 0 && !(await settings()));
    await withhold();
    await db.insert(userSettings).values({ userId: USER, createdAt: JOINED, ownWordsSince: RECORDING });
    await keepFingerprint(USER, DRAFT);
    await keepFingerprint(USER, NAMED_DRAFT);
    check("switch off: none", (await pick()).length === 0);
    await release();
    check("LinkedIn message from before the account: used", await has("before-joining"));
    check("between joining and recording: never", !(await has("june-2026")));
    check("after recording, no fingerprint: used", await has("dec-10-own"));
    check("after recording, Orbit's draft pasted with a small edit: never", !(await has("dec-12-pasted-draft")));
    check("...or one that is mostly their name", !(await has("draft-full-of-their-name")));
    check("a date that couldn't be read: never", !(await has("undated")));
    check("...nor when it was imported before the account's own date", !(await has("undated-first-import")));
    check("...nor after a second import", !(await has("undated-imported-again")));
    check("received messages: never", !(await has("incoming")) && !(await has("sender-unknown")));
    check("Orbit-sent with own_words: used; without: never", (await has("email-own")) && !(await has("email-unmarked")));
    check("edited since, imported or sent from Orbit: never", !(await has("before-joining-edited")) && !(await has("email-edited")));
    check("older than two years: never", !(await has("nov-2024")));
    check("under 8 words: never", !(await has("ok-thanks")));
    check("no text, only links, only a quoted reply: never", !(await has("no-text")) && !(await has("only-links")) && !(await has("only-a-quote")));
    await seed({ "email-own": EVERY["email-own"]! });
    await seed({ "before-joining": EVERY["before-joining"]!, "email-own": EVERY["email-own"]! });
    const reading = (on: 0 | 1) => db.update(userSettings).set({ relationshipEngineEnabled: on }).where(eq(userSettings.userId, USER));
    await reading(0);
    check("Read imported messages off: no LinkedIn example, still one in their own words", ids(await pick()) === "email-own");
    check("...whatever the style switch would give back", ids(await pickExamples(USER, {}, { evenIfOff: true })) === "email-own");
    await reading(1);
    check("on: both", ids(await pick()).split(",").sort().join() === "before-joining,email-own");
    await seed({ "email-own": EVERY["email-own"]! });
    check("writing style turned off: none", (await withProfile("", pick)).length === 0);
    check("a style that was built: used", (await withProfile("Short and direct.", pick)).length === 1);
    // With settings of their own, so it is the query that has to leave these out.
    await db.insert(userSettings).values({ userId: OTHER, createdAt: JOINED, ownWordsSince: RECORDING });
    check("somebody else's messages: never", (await pick()).length === 1 && (await pickExamples(OTHER, {})).length === 0);

    console.log("\nwhich three");
    const crowd: Record<string, Message> = {
      "linkedin-inner-new": linkedin(said("canal"), daysAgo(3), daysAgo(1), { tier: "inner" }),
      "linkedin-outer-newest": linkedin(said("castle"), daysAgo(2), daysAgo(1), { tier: "outer" }),
      "email-inner-old": email(said("market"), daysAgo(300), { tier: "inner" }),
      "email-outer-new": email(said("stadium"), daysAgo(4), { tier: "outer" }),
      "note-mid": email(said("vineyard"), daysAgo(6), { type: "note", tier: "mid" }),
    };
    await seed(crowd);
    const all = await pick({ channel: "email", tier: "inner" });
    check("same channel, then same ring, then newest", ids(all) === "email-inner-old,email-outer-new,linkedin-inner-new", ids(all));
    check("one per person, three at most", new Set(all.map((e) => e.contactId)).size === all.length && all.length === 3);
    check("each says its channel, and whether they are close", JSON.stringify(all.map((e) => [e.channel, e.close])) === JSON.stringify([["email", true], ["email", false], ["linkedin", true]]));
    check("LinkedIn first for a LinkedIn message", ids(await pick({ channel: "linkedin", tier: "outer" })) === "linkedin-outer-newest,linkedin-inner-new,email-outer-new", ids(await pick({ channel: "linkedin", tier: "outer" })));
    check("no channel and no ring: newest", ids(await pick()) === "linkedin-outer-newest,linkedin-inner-new,email-outer-new", ids(await pick()));
    const mid = await pick({ channel: "sms", tier: "mid" });
    check("a text matches no channel, so the ring decides", ids(mid) === "note-mid,linkedin-outer-newest,linkedin-inner-new" && mid[0]!.channel === null && mid[0]!.close, ids(mid));

    const many = Object.fromEntries(Array.from({ length: 101 }, (_, n) => [`priya-${n}`, email(said(`harbour${n}`), daysAgo(n + 1), { person: "priya" })]));
    await seed({ ...many, sam: email(said("tram"), daysAgo(200)) });
    check("a hundred messages to one person leave room for the others", ids(await pick()) === "priya-0,sam", ids(await pick()));
    const priya = people.get("priya")!;
    const others = await pick({ contactId: priya });
    check("the person being written to: never", others.length === 1 && others.every((e) => e.contactId !== priya));
    const imported = (text: string, sent: number, more: Partial<Message> = {}) => linkedin(text, daysAgo(sent), daysAgo(0), more);
    await seed({
      "their-draft": imported(DRAFT, 1, { person: "priya" }),
      "their-own": email(said("summit"), daysAgo(2), { person: "priya" }),
    });
    check("a draft doesn't cost its person their place", ids(await pick()) === "their-own", ids(await pick()));
    const replies = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`reply-${n}`, email("sounds good, thanks", daysAgo(n), { person: "priya" })]));
    await seed({ ...replies, "old-long": email(said("glacier"), daysAgo(200), { person: "priya" }) });
    check("very short replies don't use up a person's places", ids(await pick()) === "old-long", ids(await pick()));
    const crowdOfReplies = Object.fromEntries(Array.from({ length: 101 }, (_, n) => [`reply-${n}`, email("sounds good, thanks", daysAgo(1))]));
    await seed({ ...crowdOfReplies, "old-long": email(said("glacier"), daysAgo(200)) });
    check("...nor everybody's", ids(await pick()) === "old-long", ids(await pick()));
    const drafted = Object.fromEntries(Array.from({ length: 40 }, (_, n) => [`drafted-${n}`, imported(DRAFT, 1 + n / 2)]));
    await seed({ ...drafted, "old-own": email(said("lagoon"), daysAgo(90)) });
    check("someone who drafts with Orbit every day still gets their own", ids(await pick()) === "old-own", ids(await pick()));

    // Six words once the link is gone, so it is turned down, and a later message has its every run.
    const short = "lunch on Friday works for me";
    await seed({
      "turned-down": email(`${short} https://example.com/a/long/path`, daysAgo(1), { person: "priya" }),
      "same-words": email(`${short}, see you then`, daysAgo(2)),
      "their-next": email(said("glacier"), daysAgo(3), { person: "priya" }),
    });
    check("a message that is turned down takes no place, and doesn't count as shown", ids(await pick()) === "same-words,their-next", ids(await pick()));
    await seed(Object.fromEntries(Array.from({ length: 20 }, (_, n) => [`to-${n}`, email(said(`jetty${n}`), daysAgo(n + 1))])));
    const counted = await countingCleans();
    check("only the messages a draft uses are cleaned", counted.result.length === 3 && counted.cleans === 3, `${counted.cleans} cleaned`);

    // Drafts are written after the examples, so the closer they get, the more they look like them.
    const learnedFrom = { bakery: linkedin(said("bakery"), daysAgo(420), daysAgo(350)), garden: email(said("garden"), daysAgo(8)), museum: email(said("museum"), daysAgo(9)) };
    await seed(learnedFrom);
    for (const topic of Object.keys(learnedFrom)) await keepFingerprint(USER, said(topic).replace("looked great", "looked really great"));
    check("three drafts that follow three examples closely cost none of them", ids(await pick()) === "garden,museum,bakery", ids(await pick()));
    await seed({ back: imported(said("museum"), 2) });
    check("...while the same words imported since are held against them", (await pick()).length === 0);

    const asked = (name: string, when = "this spring") => `Hi ${name}, we are hiring two engineers ${when} and I would love your help finding them`;
    await seed({
      "asked-1": email(asked("Priya"), daysAgo(1)),
      "asked-2": email(asked("Sam"), daysAgo(2)),
      "asked-3": email(asked("Ben", "before the summer starts"), daysAgo(3)),
      different: email(said("orchestra"), daysAgo(50)),
    });
    check("one message sent to several people counts once, and the next one is found", ids(await pick()) === "asked-1,different", ids(await pick()));
    await seed({
      "well-1": email("Hi Priya, hope you are well! The mentoring group meets again in March and we still need two speakers, could you tell a story about your first job?", daysAgo(1)),
      "well-2": email("Hi Priya, hope you are well! My sister just moved near your office, she knows nobody there yet, any chance of a coffee with her next week?", daysAgo(2)),
    });
    check("two messages that share only a greeting are both kept", ids(await pick()) === "well-1,well-2", ids(await pick()));

    console.log("\nwhat \"See them\" shows");
    // As stored: the greeting, the link and the quoted reply that a model never sees.
    const whole = `Hi Priya,\n\n${said("bakery")}\nhttps://example.com/menu\n\nOn Tue, Nov 11, 2026 at 3:02 PM Sam Lee wrote:\n> older`;
    const lateInMarch = new Date("2026-04-01T02:00:00Z");
    await seed({
      whole: email(whole, new Date("2026-02-10T12:00:00Z")),
      late: linkedin(said("museum"), lateInMarch, daysAgo(1)),
      text: email(said("vineyard"), daysAgo(6), { type: "note" }),
      incoming: linkedin(said("theatre"), daysAgo(9), daysAgo(1), { direction: "in" }),
      empty: email(null, daysAgo(8)),
    });
    const idOf = (key: string) => [...keys].find(([, k]) => k === key)![0];
    const show = (...of: string[]) => loadVoiceMessages(USER, of.map(idOf));
    const [late, asStored] = await show("late", "whole");
    check("in the order asked for", late?.id === idOf("late") && asStored?.id === idOf("whole"));
    check(
      "who, where, when, and the text as it is stored",
      JSON.stringify(asStored) === JSON.stringify({ id: idOf("whole"), name: "Priya Raman", channel: "email", month: "February 2026", text: whole }),
      JSON.stringify(asStored)
    );
    check("LinkedIn says so, and a kind of message no tab writes says nothing", late?.channel === "linkedin" && (await show("text"))[0]?.channel === null);
    check("the month is UTC's until their time zone is known", late?.month === "April 2026", late?.month);
    await db.update(userSettings).set({ radarDigestTz: "America/New_York" }).where(eq(userSettings.userId, USER));
    check("...then theirs", (await show("late"))[0]?.month === "March 2026");
    await db.update(contacts).set({ preferredName: "Pri" }).where(eq(contacts.id, people.get("late")!));
    check("the name they go by", (await show("late"))[0]?.name === "Pri");
    const every = [...keys.keys()];
    check("another account's message is never returned", (await loadVoiceMessages(OTHER, every)).length === 0);
    check("nor one they received, or one with no text", (await show("incoming", "empty")).length === 0);
    await db.delete(interactions).where(eq(interactions.id, idOf("whole")));
    check("one that is gone leaves the others", (await show("whole", "late")).map((m) => m.id).join() === idOf("late"));
    const refused = await quietly(() => Promise.all([[], every.slice(0, 4), ["not-an-id"], [idOf("late"), 7], idOf("late"), { ids: every }, null].map((ids) => getVoiceMessages(ids as never))));
    check("the action takes one to three ids and nothing else", every.length > 3 && refused.every((r) => !r.ok && r.error === INVALID_INPUT_MESSAGE), JSON.stringify(refused));

    console.log("\nwhat a failure does");
    check("an error reaches the caller", await pickExamples("smoke-draft-examples\0", {}).then(() => false, () => true));

    console.log("\npreferences deleted");
    await purgeUserData(USER, { keepSettings: true, only: ["preferences"] });
    check("joining survives, fingerprints and the recording start don't", (await settings())?.createdAt.getTime() === JOINED.getTime() && (await settings())?.ownWordsSince === null && (await db.$count(draftFingerprints, eq(draftFingerprints.userId, USER))) === 0);
    check(
      "so only messages from before joining",
      (await has("before-joining")) && !(await has("dec-10-own")) && !(await has("dec-12-pasted-draft"))
    );
    check("drafting started recording again", ((await settings())?.ownWordsSince?.getTime() ?? 0) > Date.now() - 600_000);

    await drafting();
  } finally {
    await cleanup();
  }
  done("Draft examples");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

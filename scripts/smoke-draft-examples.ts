/**
 * The person's own past messages as style examples (`src/lib/draft-examples.ts`,
 * `src/lib/draft-examples-store.ts`): which messages may be used and which never are, which
 * three a draft gets, and what is taken out of one before a model sees it.
 *
 * Dates are relative to now, because messages over two years old are left out. The story is the
 * plan's: joined a year ago, recording since three weeks ago.
 *
 * Local PGlite. Run: npx tsx scripts/smoke-draft-examples.ts
 */
import "./smoke/_env";
import { eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { appSurfaceFlags, contacts, draftFingerprints, interactions, userSettings, type ClosenessTier } from "../src/db/schema";
import { cleanExample } from "../src/lib/draft-examples";
import { pickExamples } from "../src/lib/draft-examples-store";
import { plainWords } from "../src/lib/own-words";
import { keepFingerprint } from "../src/lib/own-words-store";
import { invalidateHiddenSurfaceKeys } from "../src/lib/surface-visibility";
import { VOICE_EXAMPLES_SURFACE_KEY } from "../src/lib/surfaces";
import { purgeUserData } from "../src/lib/user-data";
import { checker } from "./smoke/check";

const USER = "smoke-draft-examples-user";
const FLAG = `live:${VOICE_EXAMPLES_SURFACE_KEY}`;
const { check, done } = checker();

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const JOINED = daysAgo(357);
const RECORDING = daysAgo(23);

const DRAFT = "Hi Priya, it was good to catch up last week. How is the new role going so far, and is there anything I can help with this month?";
const NAMED_DRAFT = "Priya, good news Priya, lunch on Friday Priya, or maybe Monday";
/** Eight words or more, and no two alike. */
const said = (topic: string) => `saw the news about ${topic} and thought of you straight away, want to compare notes over lunch`;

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
  "before-joining": linkedin(said("the bakery"), daysAgo(420), daysAgo(350)),
  "june-2026": linkedin(said("the marathon"), daysAgo(190), daysAgo(180)),
  "dec-10-own": linkedin(said("the museum"), daysAgo(14), daysAgo(5)),
  // The name is in every run of this one, so it only matches as it was sent.
  "draft-full-of-their-name": linkedin(NAMED_DRAFT, daysAgo(12), daysAgo(5)),
  "dec-12-pasted-draft": linkedin(DRAFT.replace("so far", "").replace("this month", "soon"), daysAgo(12), daysAgo(5)),
  undated: linkedin(said("the harbour"), daysAgo(5), daysAgo(5)),
  // Imported before the settings row was made: "before joining" by its date alone.
  "undated-first-import": linkedin(said("the orchard"), daysAgo(400), daysAgo(400)),
  // A second import moves the date and keeps the row.
  "undated-imported-again": linkedin(said("the lighthouse"), daysAgo(5), daysAgo(400)),
  incoming: linkedin(said("the theatre"), daysAgo(420), daysAgo(350), { direction: "in" }),
  "sender-unknown": linkedin(said("the bridge"), daysAgo(420), daysAgo(350), { direction: null }),
  "email-own": email(said("the garden"), daysAgo(8)),
  "email-unmarked": email(said("the library"), daysAgo(8), { ownWords: null }),
  "nov-2024": linkedin(said("the observatory"), daysAgo(755), daysAgo(350)),
  // Long enough in bytes to reach the word count.
  "ok-thanks": email("Congratulations, wonderfully deserved recognition!", daysAgo(8)),
  "no-text": email(null, daysAgo(8)),
  "only-links": email("https://example.com/a/long/path https://example.com/another/long/path", daysAgo(8)),
  "only-a-quote": email(`On Tue, Nov 11, 2026 at 3:02 PM Sam Lee wrote:\n> ${said("the quarry")}`, daysAgo(8)),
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
  await (await getDb()).insert(appSurfaceFlags).values({ surfaceKey: FLAG, hiddenBy: "smoke" }).onConflictDoNothing();
  invalidateHiddenSurfaceKeys();
}

/** The smoke runner shares one PGlite across scripts, so this leaves nothing behind. */
async function cleanup() {
  const db = await getDb();
  await purgeUserData(USER, { keepSettings: false }).catch(() => {});
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(draftFingerprints).where(eq(draftFingerprints.userId, USER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await db.delete(appSurfaceFlags).where(inArray(appSurfaceFlags.surfaceKey, [FLAG, VOICE_EXAMPLES_SURFACE_KEY]));
  invalidateHiddenSurfaceKeys();
}

const SAM = { fullName: "Sam Lee", preferredName: null };
/** What is left of a message to this person. The words after it are only there to reach eight. */
const said8 = "how did the big launch go last week";
const cleaned = (text: string, fullName: string, preferredName: string | null = null) =>
  cleanExample(`${text} ${said8}`, { fullName, preferredName })?.text.replace(` ${said8}`, "");

function cleaning() {
  console.log("cleaning");
  const c = cleanExample("Hey Priya, great seeing you. Call me on +1 919 555 0100 or a@b.co, notes at https://x.co\n\nThanks,\nJay\n\nOn Tue, Nov 11, 2026 at 3:02 PM Sam <s@x.co> wrote:\n> Priya said hi", { fullName: "Priya Raman", preferredName: null })!;
  check("name, contact details and the quoted reply are gone", c.text.startsWith("Hey {name},") && !/priya|919|@|https/i.test(c.text), JSON.stringify(c));
  check("words are counted before the cut", cleanExample("word ".repeat(200), SAM)!.words === 200 && cleanExample("word ".repeat(200), SAM)!.text.length <= 600);
  check("the cut never leaves half a word", /^(?:word )+word$/.test(cleanExample("word ".repeat(200), SAM)!.text));
  check("under eight words: nothing", cleanExample("Lunch on Friday works for me", SAM) === null);
  check("only links, or only a quoted reply: nothing", cleanExample(EVERY["only-links"]!.text!, SAM) === null && cleanExample(EVERY["only-a-quote"]!.text!, SAM) === null);
  const ja = "昨日の発表、すごくよかったよ！今度ゆっくり話を聞かせてほしいな。";
  check("eight words are counted in a script without spaces too", cleanExample(ja, SAM)?.words === plainWords(ja).length);

  console.log("\nthe recipient's name");
  const names: [label: string, got: string | undefined, want: string][] = [
    ["full name, once", cleaned("Hi Priya Raman,", "Priya Raman"), "Hi {name},"],
    ["last name, any case", cleaned("hi PRIYA, or ms raman,", "Priya Raman"), "hi {name}, or ms {name},"],
    ["preferred name", cleaned("Hi Pri,", "Priya Raman", "Pri"), "Hi {name},"],
    ["possessive", cleaned("loved Priya's talk and Priya’s slides,", "Priya Raman"), "loved {name}'s talk and {name}’s slides,"],
    ["whole words only", cleaned("same sample, Sam,", "Sam Lee"), "same sample, {name},"],
    ["one-letter and empty parts change nothing", cleaned("a plan b a", "A B", " "), "a plan b a"],
    ["an initial is skipped, the last name isn't", cleaned("Hi J, a Raman", "J. Raman"), "Hi J, a {name}"],
    ["a middle name goes too", cleaned("Hi Ann,", "Mary Ann Smith"), "Hi {name},"],
    ["a particle on its own stays", cleaned("la casa de Juan,", "Juan de la Cruz"), "la casa de {name},"],
    ["letters after a name", cleaned("Hi John Smith,", "John Smith, MBA"), "Hi {name},"],
    ["characters a pattern would read", cleaned("Hi Cee (C+) Lee,", "Cee (C+) Lee"), "Hi {name},"],
    ["an unclosed bracket", cleaned("Hi Cee,", "Cee (Lee"), "Hi {name},"],
    ["either apostrophe", cleaned("Hi O’Brien,", "Sean O'Brien"), "Hi {name},"],
    ["accents, typed or not", cleaned("Hola José, Jose, Núñez,", "José Nuñez"), "Hola {name}, {name}, {name},"],
    ["accents stored as two characters", cleaned("Hola José,", "José Núñez".normalize("NFD")), "Hola {name},"],
    ["an accent is part of the word", cleaned("Évariste, Éva,", "Éva Kiss"), "Évariste, {name},"],
    ["Cyrillic", cleaned("Привет, Иван, Иванов,", "Иван Петров"), "Привет, {name}, Иванов,"],
    ["Japanese, with nothing around the name", cleaned("山田太郎さん、山田さん、", "山田 太郎"), "{name}さん、{name}さん、"],
    ["Korean, with an ending on the name", cleaned("민수씨,", "김 민수"), "{name}씨,"],
    ["other accents are left as they were", cleaned("café, Sam,", "Sam Lee"), "café, {name},"],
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
    ["a short sentence is not one", "See you there", null],
    ["a line with a number or a link is not one", "Room 12", null],
    ["none", "and tell me how you pitched it to them", null],
  ];
  for (const [label, end, want] of signs) {
    const got = cleanExample(`${said("the ferry")}\n\n${end}`, SAM)!.signOff;
    check(label, got === want, got === want ? "" : JSON.stringify(got));
  }
}

async function main() {
  cleaning();
  await cleanup();
  const db = await getDb();
  try {
    console.log("\nwho counts");
    await seed({ "before-joining": EVERY["before-joining"]! });
    await release();
    check("no settings, so nobody knows when they joined: none", (await pick()).length === 0 && !(await settings()));
    await db.delete(appSurfaceFlags).where(eq(appSurfaceFlags.surfaceKey, FLAG));
    invalidateHiddenSurfaceKeys();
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
    check("older than two years: never", !(await has("nov-2024")));
    check("under 8 words: never", !(await has("ok-thanks")));
    check("no text, only links, only a quoted reply: never", !(await has("no-text")) && !(await has("only-links")) && !(await has("only-a-quote")));
    await seed({ "email-own": EVERY["email-own"]! });
    check("writing style turned off: none", (await withProfile("", pick)).length === 0);
    check("a style that was built: used", (await withProfile("Short and direct.", pick)).length === 1);
    check("somebody else's messages: never", (await pickExamples("smoke-draft-examples-other", {})).length === 0);

    console.log("\nwhich three");
    const crowd: Record<string, Message> = {
      "linkedin-inner-new": linkedin(said("the canal"), daysAgo(3), daysAgo(1), { tier: "inner" }),
      "linkedin-outer-newest": linkedin(said("the castle"), daysAgo(2), daysAgo(1), { tier: "outer" }),
      "email-inner-old": email(said("the market"), daysAgo(300), { tier: "inner" }),
      "email-outer-new": email(said("the stadium"), daysAgo(4), { tier: "outer" }),
      "note-mid": email(said("the vineyard"), daysAgo(6), { type: "note", tier: "mid" }),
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

    const many = Object.fromEntries(Array.from({ length: 31 }, (_, n) => [`priya-${n}`, email(said(`harbour number ${n}`), daysAgo(n + 1), { person: "priya" })]));
    await seed({ ...many, sam: email(said("the tram"), daysAgo(40)) });
    check("thirty messages to one person leave room for the others", ids(await pick()) === "priya-0,sam", ids(await pick()));
    const priya = people.get("priya")!;
    const others = await pick({ contactId: priya });
    check("the person being written to: never", others.length === 1 && others.every((e) => e.contactId !== priya));
    await seed({
      "their-draft": email(DRAFT, daysAgo(1), { person: "priya" }),
      "their-own": email(said("the summit"), daysAgo(2), { person: "priya" }),
    });
    check("a draft doesn't cost its person their place", ids(await pick()) === "their-own", ids(await pick()));
    const replies = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`reply-${n}`, email("sounds good, thanks", daysAgo(n), { person: "priya" })]));
    await seed({ ...replies, "old-long": email(said("the glacier"), daysAgo(200), { person: "priya" }) });
    check("very short replies don't use up a person's places", ids(await pick()) === "old-long", ids(await pick()));
    const crowdOfReplies = Object.fromEntries(Array.from({ length: 31 }, (_, n) => [`reply-${n}`, email("sounds good, thanks", daysAgo(1))]));
    await seed({ ...crowdOfReplies, "old-long": email(said("the glacier"), daysAgo(200)) });
    check("...nor everybody's", ids(await pick()) === "old-long", ids(await pick()));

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
  } finally {
    await cleanup();
  }
  done("Draft examples");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

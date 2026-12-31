/**
 * The writing style learned from sent mail (`src/lib/writing-style-profile.ts`):
 * what of a sent email is kept as a sample, what of the model's profile is stored, how it joins
 * the user's own notes for drafts (their notes first; nothing at all when both are empty), and
 * the column's three states: NULL builds lazily, "" (turned off) never does, and a mailbox-less
 * attempt is not retried for a week. Also the mark that says whether Orbit or the person wrote
 * the stored profile, and what `feature.voice-examples` adds: Orbit's own description is made
 * again after 60 days, mail Orbit wrote is no sample, and "Turn on" gives the examples back
 * whatever becomes of the description.
 *
 * Local PGlite, stubbed Gmail and Gemini. Run: npx tsx scripts/smoke-writing-style-profile.ts
 */
import "./smoke/_env";
process.env.ORBIT_AI_RESULT_CACHE = "off";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, draftFingerprints, emailSends, gmailConnections, interactions, rateLimitBuckets, userSettings } from "../src/db/schema";
import { encrypt } from "../src/lib/crypto";
import { pickExamples } from "../src/lib/draft-examples-store";
import { keepFingerprint, keepOwnSamples, orbitSentRuns } from "../src/lib/own-words-store";
import { invalidateHiddenSurfaceKeys } from "../src/lib/surface-visibility";
import { DEFAULT_COMING_SOON_KEYS, VOICE_EXAMPLES_SURFACE_KEY } from "../src/lib/surfaces";
import { purgeUserData } from "../src/lib/user-data";
import { STYLE_PROFILE_MAX, withStyleProfile } from "../src/lib/writing-instructions";
import { loadOwnWritingInstructions, loadWritingInstructions } from "../src/lib/writing-instructions-store";
import { buildStyleProfile, cleanProfile, cleanSentBody, maybeBuildStyleProfile } from "../src/lib/writing-style-profile";

const USER = "smoke-style-profile-user";
let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

/** The stubbed mailbox: what is in Sent, newest first. */
let mail: string[] = [];
/** The stubbed model: what it was sent, what happens while it answers, and whether it refuses. */
let asked: string[] = [];
let whileAsked: () => Promise<unknown> = async () => {};
let refusing = false;
/** How often the Sent folder was listed. */
let reads = 0;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (/gmail\/v1\/users\/me\/messages\?/.test(url)) return reads++, Response.json({ messages: mail.map((_, n) => ({ id: `m${n}`, threadId: `t${n}` })) });
  const one = /gmail\/v1\/users\/me\/messages\/m(\d+)/.exec(url);
  if (one) {
    return Response.json({ id: `m${one[1]}`, threadId: "t", internalDate: "1", payload: { mimeType: "text/plain", headers: [], body: { data: Buffer.from(mail[Number(one[1])]!).toString("base64url") } } });
  }
  if (!/generativelanguage/.test(url)) return realFetch(input, init);
  asked.push(typeof init?.body === "string" ? init.body : input instanceof Request ? await input.clone().text() : "");
  await whileAsked();
  if (refusing) return Response.json({ error: { code: 400, message: "Stubbed refusal", status: "INVALID_ARGUMENT" } }, { status: 400 });
  return Response.json({
    candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify({ profile: "- Opens with Hey" }) }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
  });
}) as typeof fetch;

const OWN =
  "Hey Sam,\n\nThanks for the intro to the infra team, that was really kind of you. I sent Priya a note this morning and we're meeting Thursday to walk through the payments roadmap and what an intern would own.\n\nWill let you know how it goes.\n\nJason";
/** What Orbit wrote, each about something else: one sent from Orbit, one pasted by hand, one from before recording. */
const SENT_DRAFT =
  "Hi Maya,\n\nCongratulations on the new role at Finch. I would love to hear how the first weeks have been and what the design team is focused on this spring. Would you have twenty minutes for a call next week?\n\nBest,\nJason";
const PASTED_DRAFT =
  "Hi Tom,\n\nIt was good to meet you at the climate meetup on Tuesday. You mentioned your team is looking for a data partner, and I know two people who may fit. Shall I introduce you to them this month?\n\nBest,\nJason";
const OLD_ORBIT_MAIL =
  "Hi Lena,\n\nFollowing up on our conversation about the museum project. I have gathered the visitor numbers you asked for and can walk you through them whenever suits you. Is Thursday afternoon still a good time?\n\nBest,\nJason";
const OLD = "- Opens with Dear";
const NEW = "- Opens with Hey";
const DEMO = "demo-user";
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The switch, for everybody. Off puts the feature back to coming soon: the operator's hide row
 * leaves it on for admins, and the demo user the actions run as is one.
 */
async function voice(on: boolean) {
  const soon = DEFAULT_COMING_SOON_KEYS as Set<string>;
  if (on) soon.delete(VOICE_EXAMPLES_SURFACE_KEY);
  else soon.add(VOICE_EXAMPLES_SURFACE_KEY);
  invalidateHiddenSurfaceKeys();
}

/** An email Orbit logged on somebody's timeline. */
async function logged(userId: string, text: string, days: number, more: { direction?: "in" | "out"; ownWords?: boolean } = {}) {
  const db = await getDb();
  const [contact] = await db.insert(contacts).values({ userId, fullName: "Lena Ortiz" }).returning();
  await db.insert(interactions).values({
    userId, contactId: contact!.id, interactionType: "email", source: "compose", direction: "out", rawNotes: text, interactionDate: daysAgo(days), ...more,
  });
}

/** An email in the outbox, its text not cleared yet. */
async function outbox(userId: string, text: string, ownWords: boolean | null = null) {
  await (await getDb()).insert(emailSends).values({
    userId, provider: "gmail", fromEmail: "me@example.test", to: ["maya@example.test"], subject: "Hello", bodyText: text, origin: "compose", status: "sent", sendAt: daysAgo(9), sentAt: daysAgo(9), rfcMessageId: `<${Math.random()}@example.test>`, ownWords,
  });
}

async function forget(userId: string) {
  const db = await getDb();
  for (const table of [gmailConnections, emailSends, contacts, draftFingerprints, userSettings]) await db.delete(table).where(eq(table.userId, userId));
  await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.bucket, `draft:${userId}`));
}

async function main() {
  console.log("cleaning a sent email");
  const reply = `${OWN}\n\nOn Tue, Nov 11, 2026 at 3:02 PM Sam Lee <sam@example.com> wrote:\n> Happy to help, here is Priya\n> priya@stripe.com`;
  check("a quoted reply is cut off", cleanSentBody(reply) === cleanSentBody(OWN));
  check("a wrapped 'On … wrote:' line is cut too", !/Happy/.test(cleanSentBody(`${OWN}\n\nOn Tue, Nov 11, 2026 at 3:02 PM Sam Lee <\nsam@example.com> wrote:\n> Happy`) ?? "Happy"));
  check("a signature after '-- ' is cut", !/CEO/.test(cleanSentBody(`${OWN}\n-- \nJason Pereira | CEO, Orbit\nOffice hours Tuesday`) ?? "CEO"));
  check("'Sent from my iPhone' is cut", !/iPhone/.test(cleanSentBody(`${OWN}\n\nSent from my iPhone`) ?? "iPhone"));
  check("a forward is cut", !/Fwd body/.test(cleanSentBody(`${OWN}\n\n---------- Forwarded Message ----------\nFwd body`) ?? "Fwd body"));
  const contact = cleanSentBody(`${OWN} Reach me at jason@orbit.app or +1 (919) 555-0100, deck at https://orbit.app/deck.`) ?? "";
  check("addresses, links and phone numbers are blanked", !/@|https?:|555/.test(contact), contact);
  check("a one-liner is too little to learn from", cleanSentBody("Sounds good, thanks!") === null);
  check("a long email is cut to 1,200 characters", Array.from(cleanSentBody(`${OWN} ${"word ".repeat(600)}`) ?? "").length <= 1200);

  console.log("\nthe stored profile");
  check("contact detail is stripped from the profile", !/@|http/.test(cleanProfile("- Signs off 'Jason' (jason@orbit.app), links https://x.co") ?? ""));
  const long = cleanProfile("- short sentences\n".repeat(80)) ?? "";
  check(`capped at ${STYLE_PROFILE_MAX} characters, ending on a whole word`, Array.from(long).length <= STYLE_PROFILE_MAX && long.endsWith("sentences"), long.slice(-20));
  check("empty stays empty", cleanProfile("   ") === null);
  check("a <name> placeholder survives as {name}", cleanProfile("- Opens with 'Hey <first name>,'") === "- Opens with 'Hey {first name},'");

  console.log("\njoined with the user's notes");
  check("neither: nothing (prompts stay byte-identical)", withStyleProfile(null, null) === null && withStyleProfile("", "") === null);
  check("notes only: the notes", withStyleProfile("Keep it short.", null) === "Keep it short.");
  check("a turned-off profile adds nothing", withStyleProfile("Keep it short.", "") === "Keep it short.");
  const both = withStyleProfile("Keep it short.", "- Opens with 'Hey {name},'") ?? "";
  check("both: notes first, then the learned style, labelled", both.startsWith("Keep it short.\n\nHow they write, learned from their own sent mail") && both.endsWith("- Opens with 'Hey {name},'"), both);

  console.log("\nthe column's states");
  const db = await getDb();
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await db.insert(userSettings).values({ userId: USER, writingInstructions: "Keep it short.", writingStyleProfile: "- Opens with 'Hey {name},'" });
  check("drafts read notes + profile", (await loadWritingInstructions(USER)) === both);
  check("the notes box reads only the notes", (await loadOwnWritingInstructions(USER)) === "Keep it short.");

  await db.update(userSettings).set({ writingStyleProfile: "", writingStyleProfileUpdatedAt: null }).where(eq(userSettings.userId, USER));
  await maybeBuildStyleProfile(USER);
  const off = await db.query.userSettings.findFirst({ where: eq(userSettings.userId, USER) });
  check("turned off: the lazy build never runs", off?.writingStyleProfile === "" && off?.writingStyleProfileUpdatedAt === null);

  const claimed = daysAgo(1);
  await db.update(userSettings).set({ writingStyleProfile: null, writingStyleProfileUpdatedAt: claimed }).where(eq(userSettings.userId, USER));
  const res = await buildStyleProfile(USER, claimed);
  const tried = await db.query.userSettings.findFirst({ where: eq(userSettings.userId, USER) });
  check("no mailbox: says so, stores nothing, stamps the attempt", res.status === "no_mailbox" && tried?.writingStyleProfile === null && +tried.writingStyleProfileUpdatedAt! > +claimed);
  const before = tried?.writingStyleProfileUpdatedAt?.getTime();
  await maybeBuildStyleProfile(USER);
  const again = await db.query.userSettings.findFirst({ where: eq(userSettings.userId, USER) });
  check("tried this week: the lazy build waits", again?.writingStyleProfileUpdatedAt?.getTime() === before);

  console.log("\nwho wrote it");
  check("an attempt that stored nothing doesn't mark it as Orbit's", again?.writingStyleProfileAuto === false);
  // The action runs as this user when Clerk is not configured.
  (process.env as Record<string, string>).NODE_ENV = "development";
  process.env.ORBIT_DEMO_DATA = "off";
  const { getWritingInstructions, refreshStyleProfile, saveStyleProfile, turnOnStyle } = await import("../src/actions/settings");
  const demo = () => db.query.userSettings.findFirst({ where: eq(userSettings.userId, DEMO) });
  const profile = async () => (await demo())?.writingStyleProfile;
  const mark = async () => (await demo())?.writingStyleProfileAuto;
  const withKey = { aiProvider: "gemini", geminiApiKeyEncrypted: encrypt("smoke-key") };
  const connect = () =>
    db.insert(gmailConnections).values({
      userId: DEMO,
      emailAddress: "me@example.test",
      accessTokenEncrypted: encrypt("token"),
      refreshTokenEncrypted: encrypt("refresh"),
      tokenExpiresAt: new Date(Date.now() + 3_600_000),
      scopes: "https://www.googleapis.com/auth/gmail.readonly",
    });
  const inbox = (n: number) => Array<string>(n).fill(OWN);
  mail = inbox(5);
  await forget(DEMO);
  try {
    await db.insert(userSettings).values({ userId: DEMO, ...withKey });
    await connect();
    const built = await refreshStyleProfile();
    check("a profile Orbit built is marked as Orbit's", built.status === "built" && (await mark()) === true, JSON.stringify(built));
    await saveStyleProfile("- Opens with Hello");
    check("an edit by hand makes it theirs", (await mark()) === false);
    await refreshStyleProfile();
    check("pressing Refresh makes it Orbit's again", (await mark()) === true);

    console.log("\nmade again after 60 days");
    type Aged = { auto: boolean; on?: boolean; profile?: string | null; mail?: number; drafts?: number; during?: () => Promise<unknown> };
    /** Somebody whose description is `days` old asks for a draft. */
    const age = async (days: number, o: Aged) => {
      await voice(o.on ?? true);
      await db.update(userSettings).set({ writingStyleProfile: o.profile === undefined ? OLD : o.profile, writingStyleProfileAuto: o.auto, writingStyleProfileUpdatedAt: daysAgo(days) }).where(eq(userSettings.userId, DEMO));
      mail = inbox(o.mail ?? 5);
      asked = [];
      whileAsked = o.during ?? (async () => {});
      await Promise.all(Array.from({ length: o.drafts ?? 1 }, () => maybeBuildStyleProfile(DEMO)));
      whileAsked = async () => {};
      const row = await demo();
      return { rebuilt: row?.writingStyleProfile === NEW, profile: row?.writingStyleProfile, auto: row?.writingStyleProfileAuto, fresh: +row!.writingStyleProfileUpdatedAt! > Date.now() - 60_000, calls: asked.length };
    };
    const aged = await age(61, { auto: true });
    check("61 days old, written by Orbit: rebuilt", aged.rebuilt);
    check("...and still Orbit's, dated today", aged.auto === true && aged.fresh, JSON.stringify(aged));
    check("59 days old: left", !(await age(59, { auto: true })).rebuilt);
    check("edited by hand, however old: left", !(await age(400, { auto: false })).rebuilt);
    check("turned off: left", !(await age(400, { auto: true, profile: "" })).rebuilt);
    const switchedOff = await age(61, { auto: true, on: false });
    check("switch off: left", !switchedOff.rebuilt && !switchedOff.fresh, JSON.stringify(switchedOff));
    check("edited while the rebuild runs: the edit stays", (await age(61, { auto: true, during: () => saveStyleProfile("- My words") })).profile === "- My words");
    check("turned off while the rebuild runs: it stays off", (await age(61, { auto: true, during: () => saveStyleProfile("") })).profile === "");
    const thin = await age(61, { auto: true, mail: 2 });
    check("too little mail now: the old one stays", thin.profile === OLD && thin.calls === 0, JSON.stringify(thin));
    check("...and it isn't tried again before the next 60 days", thin.fresh);
    refusing = true;
    const refused = await age(61, { auto: true });
    refusing = false;
    check("the model refuses: the old one stays, and isn't tried again either", refused.profile === OLD && refused.fresh && refused.calls > 0, JSON.stringify(refused));
    const twice = await age(61, { auto: true, drafts: 2 });
    check("two drafts at once: one rebuild is paid for", twice.rebuilt && twice.calls === 1, JSON.stringify(twice));
    check("turned off while the very first one is made: it stays off", (await age(400, { auto: false, profile: null, during: () => saveStyleProfile("") })).profile === "");

    const never = async () => {
      await db.update(userSettings).set({ writingStyleProfile: null, writingStyleProfileUpdatedAt: null }).where(eq(userSettings.userId, DEMO));
      mail = inbox(5);
      asked = [];
      reads = 0;
    };
    await never();
    refusing = true;
    await maybeBuildStyleProfile(DEMO);
    const tries = [asked.length, reads];
    asked = [];
    reads = 0;
    await maybeBuildStyleProfile(DEMO);
    refusing = false;
    check("never built and the model refuses: the next draft makes no call and reads no mail", tries[0]! > 0 && tries[1] === 1 && asked.length === 0 && reads === 0, JSON.stringify([tries, asked.length, reads]));
    await never();
    await Promise.all([maybeBuildStyleProfile(DEMO), maybeBuildStyleProfile(DEMO)]);
    check("never built, two drafts at once: one call", asked.length === 1 && reads === 1 && (await profile()) === NEW, JSON.stringify([asked.length, reads]));

    console.log("\nwhat is learned from");
    await voice(true);
    await forget(USER);
    await outbox(USER, SENT_DRAFT);
    await keepFingerprint(USER, PASTED_DRAFT);
    const pasted = PASTED_DRAFT.replace("on Tuesday", "last week").replace("this month", "soon");
    check("samples leave out Orbit's drafts, sent or pasted", same(await keepOwnSamples(USER, [OWN, SENT_DRAFT, pasted]), [OWN]));
    // Sent 200 days ago: `email_sends` text is cleared after 90 days, the logged message is not.
    await logged(USER, OLD_ORBIT_MAIL, 200);
    check("samples leave out Orbit mail from before recording", same(await keepOwnSamples(USER, [OWN, OLD_ORBIT_MAIL]), [OWN]));
    await logged(USER, OWN, 30, { ownWords: true });
    await outbox(USER, OWN, true);
    await logged(USER, OWN, 30, { direction: "in" });
    check("mail marked as theirs stays, and so does what they only received", same(await keepOwnSamples(USER, [OWN]), [OWN]));
    const count = (await orbitSentRuns(USER)).length;
    await outbox(USER, OLD_ORBIT_MAIL);
    await logged(USER, OWN, 400);
    check("one list of runs for each message of the last year, however often it is stored", count === 2 && (await orbitSentRuns(USER)).length === 2, String(count));
    // Every ten words of theirs, each in a message of Orbit's: together most of it, alone never a quarter.
    const theirs = OWN.split(/\s+/);
    for (let i = 0; i < theirs.length; i += 10) await logged(USER, `${theirs.slice(i, i + 10).join(" ")} said message number ${i} about something else entirely`, 20);
    check("many of Orbit's messages together never add up to a match", same(await keepOwnSamples(USER, [OWN]), [OWN]));
    await outbox(USER, OWN, false);
    check("mail that only a match speaks against is left out", (await keepOwnSamples(USER, [OWN])).length === 0);
    check("somebody else's mail from Orbit is never looked at", same(await keepOwnSamples(DEMO, [OWN, OLD_ORBIT_MAIL]), [OWN, OLD_ORBIT_MAIL]));

    await outbox(DEMO, SENT_DRAFT);
    /** The description made now, from five of their own emails and one of Orbit's. */
    const learn = async (on: boolean, sent: string[]) => {
      await voice(on);
      mail = sent;
      asked = [];
      const { status } = await refreshStyleProfile();
      return { status, sawOrbits: asked.some((body) => body.includes("the new role at Finch")), sawTheirs: asked.some((body) => body.includes("payments roadmap")) };
    };
    const mixed = await learn(true, [SENT_DRAFT, ...inbox(5)]);
    check("the model never sees Orbit's own mail", mixed.status === "built" && mixed.sawTheirs && !mixed.sawOrbits, JSON.stringify(mixed));
    check("switch off: every sent email is a sample, as today", (await learn(false, [SENT_DRAFT, ...inbox(5)])).sawOrbits);
    check("nothing but Orbit's mail: too little, not \"connect a mailbox\"", (await learn(true, Array<string>(6).fill(SENT_DRAFT))).status === "too_few");
    check("a mailbox with nothing to learn from: the same", (await learn(true, ["Thanks!"])).status === "too_few");
    check("...and as today with the switch off", (await learn(false, ["Thanks!"])).status === "no_mailbox");

    console.log("\nturned off, and on again");
    await voice(true);
    /** Their account from scratch, a year old, with one message to learn from. */
    const fresh = async (settings: Partial<typeof userSettings.$inferInsert> | null) => {
      await forget(DEMO);
      if (settings) await db.insert(userSettings).values({ userId: DEMO, createdAt: daysAgo(357), ...settings });
      const [contact] = await db.insert(contacts).values({ userId: DEMO, fullName: "Priya Raman" }).returning();
      await db.insert(interactions).values({
        userId: DEMO, contactId: contact!.id, interactionType: "linkedin_message", source: "linkedin_messages", direction: "out",
        rawNotes: "saw the bakery today, it looked great, maybe we could go again on Friday with everybody", interactionDate: daysAgo(420), createdAt: daysAgo(350),
      });
    };
    const examples = async () => (await pickExamples(DEMO, {})).length;
    await fresh(null);
    await saveStyleProfile("");
    check("turned off with no settings yet: off, and no examples", (await profile()) === "" && (await examples()) === 0);
    await fresh(withKey);
    const before = await getWritingInstructions();
    check("the settings say they have examples, with no description yet", before.hasExamples && before.examplesOn && before.styleProfile === null, JSON.stringify(before));
    await voice(false);
    const dark = await getWritingInstructions();
    check("...and not while the switch is off", !dark.hasExamples && !dark.examplesOn, JSON.stringify(dark));
    await voice(true);
    await saveStyleProfile("");
    check("turned off: no examples, and the settings know there are some to turn on", (await examples()) === 0 && (await getWritingInstructions()).hasExamples);
    check("turned back on with no mailbox: examples work again", (await turnOnStyle()).status === "no_mailbox" && (await profile()) === null && (await examples()) === 1);
    await fresh(null);
    check("...also with no settings yet", (await turnOnStyle()).status === "no_mailbox" && (await profile()) === null && (await examples()) === 1);

    mail = inbox(5);
    await fresh({ writingStyleProfile: "" });
    await connect();
    asked = [];
    const noKey = await turnOnStyle().catch((err) => ({ status: `threw ${err}` }));
    check("no AI access: says it couldn't, and examples work again", noKey.status === "failed" && asked.length === 0 && (await profile()) === null && (await examples()) === 1, JSON.stringify(noKey));
    await fresh({ writingStyleProfile: "", ...withKey });
    await connect();
    await db.insert(rateLimitBuckets).values({ bucket: `draft:${DEMO}`, windowStartedAt: new Date(), count: 1_000 });
    const limited = await turnOnStyle().catch((err) => ({ status: `threw ${err}` }));
    check("over the draft limit: the same, and no call is made", limited.status === "failed" && asked.length === 0 && (await profile()) === null && (await examples()) === 1, JSON.stringify(limited));
    await maybeBuildStyleProfile(DEMO);
    check("...and the next draft describes their style, not one a week later", (await profile()) === NEW);
    await fresh({ writingStyleProfile: "", ...withKey });
    await connect();
    refusing = true;
    whileAsked = () => saveStyleProfile("- My words");
    const crossed = await turnOnStyle();
    whileAsked = async () => {};
    refusing = false;
    const kept = await demo();
    check("refused after they wrote their own: theirs stays, with its date, and is handed back", same([crossed.status, "profile" in crossed ? String(crossed.profile) : ""], ["changed", "- My words"]) && kept?.writingStyleProfile === "- My words" && kept.writingStyleProfileUpdatedAt !== null, JSON.stringify([crossed, kept?.writingStyleProfile, kept?.writingStyleProfileUpdatedAt]));

    // A screen from before they turned it on, and edited it, somewhere else.
    await fresh({ writingStyleProfile: "- My words", writingStyleProfileUpdatedAt: daysAgo(3), ...withKey });
    await connect();
    asked = [];
    const stale = await turnOnStyle();
    const theirText = await demo();
    check("already on, with their own text: it is kept and handed back", theirText?.writingStyleProfile === "- My words" && theirText.writingStyleProfileAuto === false && same([stale.status, "profile" in stale ? String(stale.profile) : ""], ["already_on", "- My words"]), JSON.stringify([stale, theirText?.writingStyleProfile]));
    const unspent = await db.select().from(rateLimitBuckets).where(eq(rateLimitBuckets.bucket, `draft:${DEMO}`));
    check("...with no model call and no draft spent", asked.length === 0 && unspent.length === 0, JSON.stringify([asked.length, unspent.length]));

    await fresh({ writingStyleProfile: "", ...withKey });
    await connect();
    whileAsked = () => saveStyleProfile("");
    const undone = await turnOnStyle();
    whileAsked = async () => {};
    check("turned off again while it is learned: it stays off, and the screen is told", undone.status === "changed" && undone.profile === "" && (await profile()) === "", JSON.stringify(undone));
    check("with a mailbox: learned right away, and Orbit's", (await turnOnStyle()).status === "built" && (await profile()) === NEW && (await mark()) === true);
    const [spent] = await db.select().from(rateLimitBuckets).where(eq(rateLimitBuckets.bucket, `draft:${DEMO}`));
    check("...and each one counts as a draft", spent?.count === 2, String(spent?.count));

    console.log("\nrefreshed, and changed somewhere else meanwhile");
    /** Somebody whose description is three days old presses Refresh. */
    const press = async (during: () => Promise<unknown> = async () => {}, stored = OLD) => {
      const at = daysAgo(3);
      await fresh({ writingStyleProfile: stored, writingStyleProfileAuto: true, writingStyleProfileUpdatedAt: at, ...withKey });
      await connect();
      whileAsked = during;
      const answer = await refreshStyleProfile().catch(() => ({ status: "threw" }));
      whileAsked = async () => {};
      const row = await demo();
      return { said: [answer.status, "profile" in answer ? answer.profile : undefined], profile: row?.writingStyleProfile, auto: row?.writingStyleProfileAuto, dated: row?.writingStyleProfileUpdatedAt?.getTime() === at.getTime() };
    };
    const says = (r: { said: unknown[] }, status: string, text?: string | null) => r.said[0] === status && r.said[1] === text;
    const offMeanwhile = await press(() => saveStyleProfile(""));
    check("turned off: it stays off, and the screen is told", offMeanwhile.profile === "" && says(offMeanwhile, "changed", ""), JSON.stringify(offMeanwhile));
    const editedMeanwhile = await press(() => saveStyleProfile("- My words"));
    check("edited: the edit stays, still theirs", editedMeanwhile.profile === "- My words" && editedMeanwhile.auto === false && says(editedMeanwhile, "changed", "- My words"), JSON.stringify(editedMeanwhile));
    const deletedMeanwhile = await press(() => purgeUserData(DEMO, { only: ["preferences"] }));
    check("preferences deleted: it stays deleted", deletedMeanwhile.profile === null && says(deletedMeanwhile, "changed", null), JSON.stringify(deletedMeanwhile));
    refusing = true;
    const refusedRefresh = await press();
    const refusedAndOff = await press(() => saveStyleProfile(""));
    refusing = false;
    check("the model refuses: the old one stays, with its old date", refusedRefresh.profile === OLD && refusedRefresh.dated && says(refusedRefresh, "threw"), JSON.stringify(refusedRefresh));
    check("...and turned off before it did: it stays off, and the screen is told", refusedAndOff.profile === "" && !refusedAndOff.dated && says(refusedAndOff, "changed", ""), JSON.stringify(refusedAndOff));
    const alone = await press();
    check("nothing changed: replaced", alone.profile === NEW && says(alone, "built", NEW), JSON.stringify(alone));
    await voice(false);
    const cleared = await press(undefined, "");
    check("switch off: pressing it on a cleared one turns it back on", cleared.profile === NEW && says(cleared, "built", NEW), JSON.stringify(cleared));

    console.log("\nsaying no before the first reading");
    check("with nothing learned and no messages to follow, \"Turn off\" is there", /profile \|\| \(profile === null && examples\.on\) \?/.test(readFileSync("src/components/chat/writing-instructions-field.tsx", "utf8")));
  } finally {
    await voice(false);
    await forget(DEMO);
  }

  await forget(USER);
  if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll writing style profile checks passed");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

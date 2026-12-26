/**
 * Telling a person's own words from Orbit's drafts (`src/lib/own-words.ts`,
 * `src/lib/own-words-store.ts`): what counts as theirs, also in a script without spaces, that a
 * draft is recognised when it comes back lightly edited, that stock phrases from many drafts
 * don't add up to one, that only keyed hashes are kept, also while the key changes, when recording
 * starts and carries on, that a failure on a send path is reported, never thrown, and
 * what each way out (sent, copied, marked as sent) records on the message it logs, and that what
 * Radar and the extension suggest is remembered as Orbit's.
 *
 * Local PGlite, a fake Gmail, stubbed Gemini. Run: npx tsx scripts/smoke-own-words.ts
 */
import "./smoke/_env";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { appSurfaceFlags, contacts, draftEdits, draftFingerprints, emailSends, gmailConnections, interactions, userSettings } from "../src/db/schema";
import type { Written } from "../src/lib/compose-text";
import { encrypt } from "../src/lib/crypto";
import { recordDraftEdit } from "../src/lib/draft-edits";
import { retryFailedSend, sendComposed } from "../src/lib/email/compose";
import { cancelEmailSend, dispatchEmailSend } from "../src/lib/email/outbox";
import { setProviderOverride } from "../src/lib/email/providers";
import { completeTouchForUser } from "../src/lib/follow-up-touch";
import { GOOGLE_SCOPES } from "../src/lib/google-scopes";
import { URL as URL_PATTERN, fingerprint, isOwnWords, matchesRuns, messageRuns, ownText, plainWords, textRuns } from "../src/lib/own-words";
import { keepFingerprint, matchingFingerprints, noteMessageLeft, ownWordsSince, voiceOn, wroteThis } from "../src/lib/own-words-store";
import { RETENTION, runRetentionSweeps } from "../src/lib/retention";
import { invalidateHiddenSurfaceKeys } from "../src/lib/surface-visibility";
import { VOICE_EXAMPLES_SURFACE_KEY } from "../src/lib/surfaces";
import { purgeUserData } from "../src/lib/user-data";

// `after()` only works inside a request; its callbacks are kept, to run when a check wants them.
// The real module object (not an ESM namespace): the app reads the property at call time.
let afterwards: (() => unknown)[] = [];
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => void afterwards.push(fn);

const USER = "smoke-own-words-user";
/** Somebody else, with a long history of drafts. */
const OTHER = "smoke-own-words-other";
let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

const DRAFT = "Hi Priya,\n\nIt was good to catch up last week. How is the new role going so far, and is there anything I can help with this month?\n\nBest,\nJason Pereira";
const MINE = "hey, saw your talk got picked for the spring event. nice one. want to grab a coffee after and tell me how you pitched it";

/** Two of the model's own (gpt-4.1, in the voice test), written to invented people. */
const REAL_DRAFTS = [
  "yo Tobias\n\nif you still want a second set of eyes on the onboarding, just let me know when in january works for you. mornings or late afternoons are best for me.\n\nlater,\nJ",
  "yo grace, last time we met you offered to pass my resume to your design lead if I sent it over. just wanted to check in and see if your design team is still looking for someone, or if anything has changed on your end. if it’s easier to talk, I’m free for a quick call one morning or afternoon next week.\n\nThanks,\nJonah Pike",
];
/** Shares two runs with one of them and one with the other: a quarter of its own only when both are counted together. */
const STOCK = "are you free for a quick call next week? mornings are best for me";
/** Ordinary messages, and short drafts with a few words changed, that have to stay on their side. */
const ORDINARY = [
  "Hi Anna, thanks for the intro. I'll reach out to him this week.",
  "good talking last month. did you ever hear back from the landlord?",
  "last time we talked you were about to start the garden. how is it looking?",
  "I'm free most mornings next week if you want to go through the slides together",
];
const LIGHTLY_EDITED = [
  ["congrats on the launch, it looks great. want to get lunch next week?", "congrats on the launch! want to get lunch sometime next week?"],
  ["did you end up finding someone or still need a rec?", "did you end up finding anyone or do you still need a rec?"],
  ["thanks again for the intro to Sam", "thanks again for the intro"],
] as const;

const JA_DRAFT = "山田さん、お久しぶりです。先週はお時間をいただきありがとうございました。新しいお仕事にはもう慣れましたか。来月東京に行く予定があるので、よろしければ一緒にランチをしませんか。ご都合の良い日を教えてください。";
const JA_EDITED = JA_DRAFT.replace("ございました", "ございます").replace("慣れましたか", "慣れたでしょうか").replace("しませんか", "しましょう").replace("教えてください", "お知らせください");
const JA_MINE = "昨日の発表、すごくよかったよ！質疑応答のときの例え話が特に分かりやすくて、うちのチームでも話題になってた。資料もし公開できるなら送ってほしい。あと今度飲みに行こう。";

const stored = async () => (await getDb()).select().from(draftFingerprints).where(eq(draftFingerprints.userId, USER));
const rows = async () => (await stored()).length;
const rowsFor = async (text: string) => {
  const want = JSON.stringify(fingerprint(USER, text));
  return (await stored()).filter((r) => JSON.stringify(r.runs) === want).length;
};
/** The operator's kill switch. The feature is released in the code, so no row means on. */
async function hide() {
  await (await getDb()).insert(appSurfaceFlags).values({ surfaceKey: VOICE_EXAMPLES_SURFACE_KEY, hiddenBy: "smoke" }).onConflictDoNothing();
  invalidateHiddenSurfaceKeys();
}
async function release() {
  await (await getDb()).delete(appSurfaceFlags).where(eq(appSurfaceFlags.surfaceKey, VOICE_EXAMPLES_SURFACE_KEY));
  invalidateHiddenSurfaceKeys();
}

/** A call's answer and what it reported, two minutes after the last: a repeated warning is held back for one. */
let clock = Date.now();
async function reporting<T>(call: () => Promise<T>): Promise<{ answer: T; warned: string[] }> {
  const { warn } = console;
  const { now } = Date;
  const warned: string[] = [];
  clock += 120_000;
  console.warn = (...args: unknown[]) => void warned.push(String(args[0]));
  Date.now = () => clock;
  try {
    return { answer: await call(), warned };
  } finally {
    console.warn = warn;
    Date.now = now;
  }
}

/** Runs `call` with the queries that match, and nothing else, refused by the database. */
async function refusing<T>(refused: RegExp, call: () => Promise<T>): Promise<T> {
  const pg = (globalThis as { orbitPglite?: { query: (...a: unknown[]) => Promise<unknown> } }).orbitPglite;
  if (!pg) throw new Error("no local PGlite client; this smoke runs against PGlite only");
  const query = pg.query;
  pg.query = async (...args: unknown[]) => {
    if (refused.test(String(args[0]))) throw new Error("smoke: query refused");
    return query.apply(pg, args);
  };
  try {
    return await call();
  } finally {
    pg.query = query;
  }
}

/** Runs `call` with these secrets in place, as after a deploy that changed them. */
async function withSecrets<T>(current: string, previous: string | undefined, call: () => T | Promise<T>): Promise<T> {
  const was = [process.env.ENCRYPTION_SECRET, process.env.ENCRYPTION_SECRET_PREVIOUS];
  const set = (values: (string | undefined)[]) =>
    ["ENCRYPTION_SECRET", "ENCRYPTION_SECRET_PREVIOUS"].forEach((name, i) => {
      if (values[i] === undefined) delete process.env[name];
      else process.env[name] = values[i];
    });
  set([current, previous]);
  try {
    return await call();
  } finally {
    set(was);
  }
}
/** Fingerprints of exactly these texts, last seen leaving `days` ago. */
async function onlyKnown(texts: string[], days = 0) {
  const db = await getDb();
  await db.delete(draftFingerprints).where(eq(draftFingerprints.userId, USER));
  for (const text of texts) await keepFingerprint(USER, text);
  await db.update(draftFingerprints).set({ createdAt: new Date(Date.now() - days * 86_400_000) }).where(eq(draftFingerprints.userId, USER));
}

const LOOKUP = /select[^]*from "draft_fingerprints"/;

/** Days since a fingerprint was last needed: about to be swept. */
const OLD = RETENTION.draftFingerprintsDays + 1;
let maya = "";
/** Someone to write to, and a mailbox that sends nothing. */
async function connect() {
  const db = await getDb();
  setProviderOverride("gmail", {
    id: "gmail",
    identity: async () => ({ email: "me@acme-corp.io" }),
    send: async () => ({ providerMessageId: "pm", providerThreadId: "pt" }),
    findSent: async () => null,
  });
  await db.insert(gmailConnections).values({
    userId: USER,
    emailAddress: "me@acme-corp.io",
    accessTokenEncrypted: encrypt("t"),
    refreshTokenEncrypted: encrypt("r"),
    tokenExpiresAt: new Date(Date.now() + 86_400_000),
    scopes: GOOGLE_SCOPES.gmailSend,
    status: "active",
  });
  const [contact] = await db.insert(contacts).values({ userId: USER, fullName: "Maya Lin", email: "maya@work.io" }).returning();
  maya = contact!.id;
}

/** `known`: a draft that left long ago. */
type Leaving = { body: string; written?: Written; known?: string };
/** Every case starts with nothing sent and no fingerprints but that one. */
async function queue({ body, written, known }: Leaving): Promise<string> {
  const db = await getDb();
  await onlyKnown(known ? [known] : [], OLD);
  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.execute(sql`DELETE FROM rate_limit_buckets WHERE bucket = ${`emailSend:${USER}`}`);
  const res = await sendComposed(USER, { to: ["maya@work.io"], cc: [], bcc: [], subject: "Hi", body, contactId: maya, fromName: null, written });
  if (!res.ok) throw new Error(`send refused: ${JSON.stringify(res)}`);
  return res.sendId;
}
/** Lets a queued email go: how it ended, its row, and the message logged for it. */
async function settle(id: string) {
  const db = await getDb();
  await db.update(emailSends).set({ sendAt: new Date(Date.now() - 60_000) }).where(eq(emailSends.id, id));
  const outcome = await dispatchEmailSend(id);
  const row = (await db.query.emailSends.findFirst({ where: eq(emailSends.id, id) }))!;
  const logged = await db.query.interactions.findFirst({ where: eq(interactions.userId, USER) });
  return { outcome, status: row.status, onRow: row.ownWords, ownWords: logged && logged.ownWords };
}
const sendAndSettle = async (m: Leaving) => settle(await queue(m));
async function failThenRetry(m: Leaving) {
  const id = await queue(m);
  await (await getDb()).update(emailSends).set({ status: "failed", failureKind: "permanent" }).where(eq(emailSends.id, id));
  const again = await retryFailedSend(USER, id, null);
  if (!again.ok) throw new Error(`retry refused: ${JSON.stringify(again)}`);
  return settle(again.sendId);
}
async function sendAndUndo(m: Leaving) {
  const id = await queue(m);
  await cancelEmailSend(USER, id);
  return (await settle(id)).ownWords ?? null;
}
async function markSent({ notes, written }: { notes?: string; written?: Written }) {
  const db = await getDb();
  await db.delete(draftFingerprints).where(eq(draftFingerprints.userId, USER));
  const { snapshot } = await completeTouchForUser(USER, maya, { channel: "linkedin_message", notes, written });
  return (await db.query.interactions.findFirst({ where: eq(interactions.id, snapshot.interactionId) }))!;
}
/** A draft was used, as the composer and chat report it. */
async function outcome(used: { aiText: string | null; finalText: string }) {
  await (await getDb()).delete(draftFingerprints).where(eq(draftFingerprints.userId, USER));
  return recordDraftEdit(USER, { surface: "compose", kind: "linkedin", ...used });
}

/** The extension asks for things to say to somebody on LinkedIn, and the model writes these. */
async function suggest(texts: string[]) {
  const env = process.env as Record<string, string | undefined>;
  const names = ["NODE_ENV", "ORBIT_DEMO_DATA", "EXTENSION_DEV_SECRET", "EXTENSION_DEV_USER_ID"];
  const was = names.map((name) => env[name]);
  Object.assign(env, { NODE_ENV: "development", ORBIT_DEMO_DATA: "off", EXTENSION_DEV_SECRET: "smoke-extension-dev-secret", EXTENSION_DEV_USER_ID: USER });
  const { fetch } = globalThis;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!/generativelanguage/.test(input instanceof Request ? input.url : String(input))) return fetch(input, init);
    const starters = texts.map((text) => ({ text, kind: "opener", basis: "Works at Finch" }));
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify({ starters }) }] }, finishReason: "STOP" }], usageMetadata: {} });
  }) as typeof globalThis.fetch;
  const url = "https://www.linkedin.com/in/smoke-own-words";
  const nobody = Object.fromEntries(["headline", "title", "location", "school", "email", "handle", "profileUrl", "photoUrl"].map((key) => [key, null]));
  const seen = (value: string) => ({ value, source: "page", confidence: "high" });
  const page = {
    schemaVersion: 1, site: "linkedin", adapterVersion: "smoke", kind: "person", url, sourceUrl: url, capturedAt: new Date().toISOString(),
    identity: { ...nobody, name: seen("Sam Lee"), company: seen("Finch") }, text: { blob: "", truncated: false, charCount: 0, fromSelection: false }, warnings: [],
  };
  try {
    const { POST } = await import("../src/app/api/extension/starters/route");
    const headers = { "content-type": "application/json", "x-orbit-dev-secret": "smoke-extension-dev-secret" };
    const res = await POST(new Request("https://orbit.test/api/extension/starters", { method: "POST", headers, body: JSON.stringify({ page, limit: 3 }) }));
    return (await res.json()) as { ok: boolean; data?: { starters: { text: string; source: string }[] } };
  } finally {
    globalThis.fetch = fetch;
    names.forEach((name, i) => (was[i] === undefined ? delete env[name] : (env[name] = was[i])));
  }
}

/** The smoke runner shares one PGlite across scripts, so this leaves nothing behind. */
async function cleanup() {
  const db = await getDb();
  setProviderOverride("gmail", null);
  await purgeUserData(USER, { keepSettings: false }).catch(() => {});
  await db.delete(draftFingerprints).where(inArray(draftFingerprints.userId, [USER, OTHER]));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await db.delete(appSurfaceFlags).where(eq(appSurfaceFlags.surfaceKey, VOICE_EXAMPLES_SURFACE_KEY));
  invalidateHiddenSurfaceKeys();
}

async function main() {
  console.log("whose words");
  check("nothing drafted: theirs", isOwnWords(MINE, null));
  check("sent as drafted: not theirs", !isOwnWords(DRAFT, DRAFT));
  check("a word or two changed: not theirs", !isOwnWords(DRAFT.replace("last week", "on Friday"), DRAFT));
  check("rewritten: theirs", isOwnWords(MINE, DRAFT));
  check("exactly half new counts", isOwnWords("one two three four", "one two") && !isOwnWords("one two three", "one two"));
  check("a repeated word counts each time", isOwnWords("very very very good", "very good") && !isOwnWords("very very good", "very good"));
  check("case, punctuation and curly apostrophes are not new words", !isOwnWords("DON’T worry — it's fine!", "don't worry, it’s fine"));
  check("a pasted link or a quoted reply adds no words of theirs", !isOwnWords(`${DRAFT}\nhttps://example.com/a/b/c?d=e&f=g&h=i\n\nOn Tue, Nov 11, 2026 at 3:02 PM Sam Lee wrote:\n${MINE} ${MINE}`, DRAFT));
  check("no words at all: not theirs", !isOwnWords("  \n", null));
  check(
    "an English text splits at every full stop, spaced or not",
    plainWords("Rev grew 3.5x, e.g. in May. All good.Let me know").join(" ") === "rev grew 3 5x e g in may all good let me know",
    plainWords("Rev grew 3.5x, e.g. in May. All good.Let me know").join(" ")
  );
  check("a lightly edited Japanese draft: not theirs", !isOwnWords(JA_EDITED, JA_DRAFT));
  check("a Japanese message written from scratch: theirs", isOwnWords(JA_MINE, JA_DRAFT));

  console.log("\nlinks");
  const links = "linkedin.com/in/samlee and acme.io/plan and sub.acme.co.uk/a?b=1 here";
  check("a link without www goes", ownText(links) === "and and here", ownText(links));
  const stays = "see acme.io and/or e.g. this, 3.5/5, all good.Let me know";
  check("a bare host and ordinary punctuation stay", ownText(stays) === stays, ownText(stays));
  for (const unit of ["a-", "a."]) {
    const long = unit.repeat(10_000);
    const start = performance.now();
    long.replace(URL_PATTERN, " ");
    const ms = performance.now() - start;
    // The pattern alone: taking out email addresses is the slow part of `ownText` on these.
    check(`20,000 characters of ${unit}${unit}… are quick to search for links`, ms < 100, `${ms.toFixed(0)} ms`);
  }

  console.log("\nfingerprints");
  check("runs are every four words in a row", JSON.stringify(textRuns("One, two three. Four five", 4)) === JSON.stringify(["one two three four", "two three four five"]));
  check("fewer words than a run: none", textRuns("one two three", 4).length === 0);
  const known = new Set(fingerprint(USER, DRAFT));
  check("same text matches", matchesRuns(fingerprint(USER, DRAFT), known));
  check("three words changed after pasting still matches", matchesRuns(fingerprint(USER, DRAFT.replace("Hi Priya", "hey").replace("so far", "").replace("this month", "soon")), known));
  check("different text doesn't", !matchesRuns(fingerprint(USER, MINE), known));
  check("another person's fingerprint never matches", !matchesRuns(fingerprint("someone-else", DRAFT), known));
  check("no words are kept", !JSON.stringify([...known]).toLowerCase().includes("priya"));
  check("a quarter of the runs is a match, less is not", matchesRuns(["a", "b", "c", "d"], new Set(["a"])) && !matchesRuns(["a", "b", "c", "d", "e"], new Set(["a"])));
  check("no runs match nothing", !matchesRuns([], known));
  const prints = fingerprint(USER, DRAFT);
  check("kept in no order of the message's", JSON.stringify(prints) === JSON.stringify([...prints].sort()));
  const guessed = messageRuns(DRAFT).map((run) => createHash("sha256").update(`${USER}\0${run}`).digest("hex").slice(0, 16));
  check("nobody can guess a phrase from the table and the person's id", !guessed.some((hash) => known.has(hash)));
  const elsewhere = await withSecrets("smoke-own-words-other-0123456789abcdef", undefined, () => fingerprint(USER, DRAFT));
  check("...because the hashes need the app's secret", !elsewhere.some((hash) => known.has(hash)));
  const knownJa = new Set(fingerprint(USER, JA_DRAFT));
  check("a lightly edited Japanese draft still matches", matchesRuns(fingerprint(USER, JA_EDITED), knownJa));
  check("a different Japanese text doesn't", !matchesRuns(fingerprint(USER, JA_MINE), knownJa));
  check("a sent copy with a quoted reply under it is the same text", ownText(`${DRAFT}\n\nOn Tue, Nov 11, 2026 at 3:02 PM Sam Lee wrote:\n> hello`) === ownText(DRAFT));

  await cleanup();
  const db = await getDb();
  try {
    console.log("\nswitched off");
    await hide();
    check("hidden: the switch is off", !(await voiceOn(USER)));
    check("off: not theirs, nothing stored", !(await noteMessageLeft(USER, MINE, { aiBody: null })) && (await rows()) === 0 && (await ownWordsSince(USER)) === null);
    await keepFingerprint(USER, DRAFT);
    check("off: a fingerprint is not kept either", (await rows()) === 0 && !(await wroteThis(USER, MINE, { aiBody: null })));
    await connect();
    const offSent = await sendAndSettle({ body: MINE, written: { aiBody: null } });
    const offMarked = await markSent({ notes: DRAFT, written: { aiBody: DRAFT } });
    await outcome({ aiText: DRAFT, finalText: DRAFT });
    check(
      "off: a send, a mark and a copy go as before and record nothing",
      offSent.status === "sent" && offSent.ownWords === null && offSent.onRow === null && offMarked.rawNotes === DRAFT && offMarked.ownWords === null && (await rows()) === 0 && (await ownWordsSince(USER)) === null,
      JSON.stringify(offSent)
    );

    console.log("\nswitched on");
    await release();
    check("on: theirs, nothing stored, start stamped", (await noteMessageLeft(USER, MINE, { aiBody: null })) && (await rows()) === 0 && (await ownWordsSince(USER)) !== null);
    check("handed text is not theirs", !(await noteMessageLeft(USER, MINE + " again", { aiBody: null, handed: true })));
    check("no word from the caller: not theirs", !(await noteMessageLeft(USER, MINE + " and again")));
    await noteMessageLeft(USER, DRAFT, { aiBody: DRAFT });
    await noteMessageLeft(USER, DRAFT, { aiBody: DRAFT });
    check("the same draft is kept once", (await rowsFor(DRAFT)) === 1);
    check("Orbit's draft pasted in as your own is still caught", !(await wroteThis(USER, DRAFT, { aiBody: null })));
    const itself = (await stored()).find((r) => JSON.stringify(r.runs) === JSON.stringify(fingerprint(USER, DRAFT)))!.id;
    const found = await matchingFingerprints(USER, [messageRuns(JA_MINE), messageRuns(DRAFT.replace("so far", "")), []]);
    check("a lookup answers for each text with the fingerprints it matches", found.length === 3 && found[0]!.length === 0 && found[1]!.join() === itself && found[2]!.length === 0, JSON.stringify(found));
    check("nothing asked, nothing matched", (await matchingFingerprints(USER, [])).length === 0);
    await db.execute(sql`
      insert into draft_fingerprints (user_id, text_hash, runs)
      select ${OTHER}, md5(g::text), array(select substr(md5(g::text || '-' || i::text), 1, 16) from generate_series(1, 60) i)
      from generate_series(1, 1000) g`);
    // This person's own hashes, in somebody else's row.
    await db.insert(draftFingerprints).values({ userId: OTHER, textHash: "another", runs: fingerprint(USER, JA_MINE) });
    check("another person's fingerprints are never looked at", (await matchingFingerprints(USER, [messageRuns(JA_MINE)]))[0]!.length === 0);
    // Not how fast, which is the machine's business, but how it grows: comparing every run with
    // every other takes about 40 times as long for 40 times the runs, a hashed lookup barely longer.
    const fastest = async (count: number) => {
      const runs = Array.from({ length: count }, (_, n) => `run ${n}`);
      const took: number[] = [];
      for (let k = 0; k < 4; k++) {
        const start = performance.now();
        await matchingFingerprints(OTHER, [runs]);
        took.push(performance.now() - start);
      }
      return Math.min(...took);
    };
    const [few, many] = [await fastest(100), await fastest(4_000)];
    check("looking up 40 times the runs doesn't take 10 times as long", many < few * 10, `${few.toFixed(1)} ms, then ${many.toFixed(1)} ms`);
    const kept = JSON.stringify(await stored()).toLowerCase();
    check("no stored row holds a word of a message", !["priya", "catch up", "coffee", "pitched"].some((w) => kept.includes(w)));
    await noteMessageLeft(USER, "Thanks so much", { aiBody: "Thanks so much" });
    check("too short to have a run: nothing kept", (await rows()) === 3, String(await rows()));

    const since = await ownWordsSince(USER);
    await hide(); // the emergency off switch
    check("the off switch is off", !(await voiceOn(USER)));
    await noteMessageLeft(USER, DRAFT + " One more line to make it new here.", { aiBody: DRAFT });
    check("switched off later: still recording, same start", (await rows()) === 4 && +(await ownWordsSince(USER))! === +since!);

    console.log("\nthe same text leaving again");
    await db.delete(draftFingerprints).where(eq(draftFingerprints.userId, USER));
    await keepFingerprint(USER, DRAFT);
    const past = new Date(Date.now() - (RETENTION.draftFingerprintsDays + 1) * 86_400_000);
    await db.update(draftFingerprints).set({ createdAt: past }).where(eq(draftFingerprints.userId, USER));
    await noteMessageLeft(USER, DRAFT, { aiBody: DRAFT });
    await runRetentionSweeps();
    check("its fingerprint lasts as long as the newest copy, still in one row", (await rows()) === 1 && (await rowsFor(DRAFT)) === 1, `${await rows()} rows`);

    console.log("\nstock phrases, and a text that only matches");
    const byThem: Written = { aiBody: null };
    await onlyKnown(REAL_DRAFTS);
    const together = new Set((await stored()).flatMap((r) => r.runs));
    check("a quarter spread over two drafts is no match", matchesRuns(fingerprint(USER, STOCK), together) && (await wroteThis(USER, STOCK, byThem)) === true);
    for (const text of ORDINARY) check(`theirs: "${text}"`, (await wroteThis(USER, text, byThem)) === true);
    for (const [draft, edited] of LIGHTLY_EDITED) {
      await onlyKnown([...REAL_DRAFTS, draft]);
      check(`Orbit's, lightly edited: "${edited}"`, (await wroteThis(USER, edited, byThem)) === false);
    }
    const PASTED = DRAFT.replace("so far", "").replace("this month", "soon");
    await onlyKnown([DRAFT], OLD);
    check("a draft pasted back is not theirs", !(await noteMessageLeft(USER, PASTED, byThem)));
    check("...and gets no fingerprint of its own", (await rows()) === 1 && (await rowsFor(DRAFT)) === 1, `${await rows()} rows`);
    await runRetentionSweeps();
    check("...but the one it matched stays as long as it can come back", (await rowsFor(DRAFT)) === 1);
    await onlyKnown([DRAFT], OLD);
    await noteMessageLeft(USER, PASTED, { aiBody: PASTED });
    check("one Orbit wrote is always kept, matched or not", (await rowsFor(PASTED)) === 1 && (await rows()) === 2, `${await rows()} rows`);

    console.log("\nwhile the secret is changed");
    const [before, after] = ["smoke-own-words-old-0123456789abcdef", "smoke-own-words-new-fedcba9876543210"];
    await withSecrets(before, undefined, () => onlyKnown([DRAFT]));
    const caught = async (previous?: string) => (await withSecrets(after, previous, () => wroteThis(USER, PASTED, byThem))) === false;
    check("a draft from before still matches while the old one is set", await caught(before));
    await withSecrets(after, before, () => keepFingerprint(USER, REAL_DRAFTS[0]!));
    check("...and new ones are made with the new one", (await withSecrets(after, undefined, () => rowsFor(REAL_DRAFTS[0]!))) === 1);
    check("...and the old no longer match once it is gone", !(await caught()));

    console.log("\non a send path");
    // Postgres refuses a NUL in text, so this is a real driver error on the first read.
    const down = await reporting(() => noteMessageLeft("smoke-own-words\0", MINE, { aiBody: null }).catch(() => "threw"));
    check("a database error never throws, is reported, and is not theirs", down.answer === false && down.warned.length === 1, JSON.stringify(down));
    check("before the lookup fails, the text is theirs", (await wroteThis(USER, MINE, { aiBody: null })) === true);
    const lookup = await reporting(() => refusing(LOOKUP, () => noteMessageLeft(USER, MINE, { aiBody: null }).catch(() => "threw")));
    check("only the lookup failing: not theirs, and its fingerprint is kept", lookup.answer === false && (await rowsFor(MINE)) === 1, JSON.stringify(lookup));
    check("...and the failure is reported", lookup.warned.length === 1 && lookup.warned[0]!.includes("own-words.note"), JSON.stringify(lookup));

    console.log("\ncopied, or opened somewhere else");
    await db.update(userSettings).set({ writingEditLessons: "" }).where(eq(userSettings.userId, USER));
    check("unedited draft: fingerprint kept even with edit learning off", !(await outcome({ aiText: DRAFT, finalText: DRAFT })) && (await rowsFor(DRAFT)) === 1);
    await db.update(userSettings).set({ writingEditLessons: null }).where(eq(userSettings.userId, USER));
    const pairs = async () => (await db.select().from(draftEdits).where(eq(draftEdits.userId, USER))).length;
    check("handed text: fingerprint kept, nothing to learn", !(await outcome({ aiText: null, finalText: MINE })) && (await rowsFor(MINE)) === 1 && (await pairs()) === 0);
    await outcome({ aiText: DRAFT, finalText: MINE });
    check("a draft they rewrote is theirs, and is still learned from", (await rows()) === 0 && (await pairs()) === 1);
    const long = `${"word ".repeat(1_000)}${DRAFT}`;
    await outcome({ aiText: long, finalText: long });
    check("the whole text is remembered, past what learning keeps of it", (await rowsFor(long)) === 1);

    console.log("\nsent from Orbit");
    const mine = await sendAndSettle({ body: MINE, written: { aiBody: null } });
    check("a sent email in their words is marked on the message", mine.ownWords === true && mine.onRow === true && (await rows()) === 0, JSON.stringify(mine));
    const undrafted = await queue({ body: DRAFT, written: { aiBody: DRAFT } });
    check("a draft that is only queued has not left yet", (await rows()) === 0);
    check("a sent draft is not, and is fingerprinted once it goes out", (await settle(undrafted)).ownWords === null && (await rowsFor(DRAFT)) === 1);
    check("a caller that says nothing (chat, MCP, recruiter) never counts", (await sendAndSettle({ body: MINE })).ownWords === null && (await rowsFor(MINE)) === 1);
    check("text an opener brought never counts", (await sendAndSettle({ body: MINE, written: { aiBody: null, handed: true } })).ownWords === null);
    check("sending a failed email again keeps its mark", (await failThenRetry({ body: MINE, written: { aiBody: null } })).ownWords === true);
    check("...and a draft sent again gets none", (await failThenRetry({ body: DRAFT, written: { aiBody: DRAFT } })).ownWords === null);
    const pasted = { body: PASTED, written: byThem, known: DRAFT };
    const matched = await sendAndSettle(pasted);
    const [survivor, ...others] = await stored();
    check("a draft pasted into an email: not theirs, and the fingerprint it matched stays instead of a second", matched.ownWords === null && !others.length && (await rowsFor(DRAFT)) === 1 && +survivor!.createdAt > Date.now() - 600_000, JSON.stringify(matched));
    check("...also when it is sent again", (await failThenRetry(pasted)).ownWords === null && (await rows()) === 1 && (await rowsFor(DRAFT)) === 1, `${await rows()} rows`);
    const orphan = await queue(pasted);
    await onlyKnown([]);
    await settle(orphan);
    check("...and when that one is gone by then, it gets its own", (await rowsFor(PASTED)) === 1);
    check("an undone send is never logged or marked", (await sendAndUndo({ body: MINE, written: { aiBody: null } })) === null && !(await db.query.interactions.findFirst({ where: eq(interactions.userId, USER) })));

    console.log("\nmarked as sent");
    check("marked as sent, their words", (await markSent({ notes: MINE, written: { aiBody: null } })).ownWords === true);
    check("marked as sent, Orbit's draft", (await markSent({ notes: DRAFT, written: { aiBody: DRAFT } })).ownWords === null && (await rowsFor(DRAFT)) === 1);
    check("marked with no message: nothing to note", (await markSent({})).ownWords === null && (await rows()) === 0);

    console.log("\nsuggested by Radar, and in the extension");
    check("copying a Radar card's opener reports it as Orbit's", /writeText\(note\.opener\)\.then\(\s*\(\) => \{\s*noteDraftLeft\(note\.opener\);/.test(readFileSync("src/components/radar/recommendation-card.tsx", "utf8")));
    await db.update(userSettings).set({ aiProvider: "gemini", aiModel: "gemini-3.5-flash", geminiApiKeyEncrypted: encrypt("fake-gemini") }).where(eq(userSettings.userId, USER));
    await onlyKnown([]);
    const OPENERS = ["how is the spring hiring at Finch going so far, still looking for designers?", "saw that Finch opened a second studio, what made you pick that part of town?"];
    afterwards = [];
    const suggested = await suggest(OPENERS);
    const heuristic = suggested.data?.starters.filter((s) => s.source === "heuristic") ?? [];
    check("two written by the model, and one that isn't", suggested.data?.starters.length === 3 && heuristic.length === 1 && fingerprint(USER, heuristic[0]!.text).length > 0, JSON.stringify(suggested));
    check("the answer doesn't wait for the recording", (await rows()) === 0 && afterwards.length > 0, `${await rows()} rows`);
    await Promise.all(afterwards.map((run) => run()));
    check("the model's are remembered as Orbit's, the other isn't", (await rows()) === 2 && (await rowsFor(OPENERS[0]!)) === 1 && (await rowsFor(OPENERS[1]!)) === 1, `${await rows()} rows`);
    const unrecorded = await reporting(() => refusing(/"?draft_fingerprints"?/, () => Promise.all(afterwards.map((run) => run())).then(() => "done", () => "threw")));
    check("...and a failure is reported, not thrown", unrecorded.answer === "done" && unrecorded.warned.length === 1 && unrecorded.warned[0]!.includes("extension.starters"), JSON.stringify(unrecorded));

    console.log("\nrecording fails, the message still goes");
    const asked = await reporting(() => refusing(LOOKUP, () => queue({ body: MINE, written: { aiBody: null } })));
    const [waiting] = await db.select().from(emailSends).where(eq(emailSends.id, asked.answer));
    check("before the send: it is queued, not marked, and the failure reported", waiting?.status === "queued" && waiting.ownWords === null && asked.warned.length === 1 && asked.warned[0]!.includes("email.own-words"), JSON.stringify(asked));
    const gone = await reporting(() => refusing(/insert into "draft_fingerprints"/, () => settle(asked.answer)));
    check("after it: it stays sent and logged, and the failure reported", gone.answer.outcome === "sent" && gone.answer.status === "sent" && gone.answer.ownWords === null && gone.warned.length === 1 && gone.warned[0]!.includes("email.keep-fingerprint"), JSON.stringify(gone));
    const marked = await reporting(() => refusing(/"?draft_fingerprints"?/, () => completeTouchForUser(USER, maya, { channel: "linkedin_message", notes: MINE, written: { aiBody: null } })));
    check("on \"Mark as sent\": it is logged all the same", Boolean(marked.answer.snapshot.interactionId) && marked.warned.some((w) => w.includes("own-words.note")), JSON.stringify(marked.warned));
  } finally {
    await cleanup();
  }

  if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll own words checks passed");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

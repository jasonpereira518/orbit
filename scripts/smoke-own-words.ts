/**
 * Telling a person's own words from Orbit's drafts (`src/lib/own-words.ts`,
 * `src/lib/own-words-store.ts`): what counts as theirs, also in a script without spaces, that a
 * draft is recognised when it comes back lightly edited, that only hashes are kept, when
 * recording starts and carries on, that a failure on a send path is reported, never thrown, and
 * what each way out (sent, copied, marked as sent) records on the message it logs.
 *
 * Local PGlite, a fake Gmail. Run: npx tsx scripts/smoke-own-words.ts
 */
import "./smoke/_env";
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
import { fingerprint, isOwnWords, matchesRuns, ownText, plainWords, textRuns } from "../src/lib/own-words";
import { keepFingerprint, knownRuns, noteMessageLeft, ownWordsSince, voiceOn, wroteThis } from "../src/lib/own-words-store";
import { RETENTION, runRetentionSweeps } from "../src/lib/retention";
import { invalidateHiddenSurfaceKeys } from "../src/lib/surface-visibility";
import { VOICE_EXAMPLES_SURFACE_KEY } from "../src/lib/surfaces";
import { purgeUserData } from "../src/lib/user-data";

const USER = "smoke-own-words-user";
/** Somebody else, with a long history of drafts. */
const OTHER = "smoke-own-words-other";
const FLAGS = [VOICE_EXAMPLES_SURFACE_KEY, `live:${VOICE_EXAMPLES_SURFACE_KEY}`];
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

const JA_DRAFT = "山田さん、お久しぶりです。先週はお時間をいただきありがとうございました。新しいお仕事にはもう慣れましたか。来月東京に行く予定があるので、よろしければ一緒にランチをしませんか。ご都合の良い日を教えてください。";
const JA_EDITED = JA_DRAFT.replace("ございました", "ございます").replace("慣れましたか", "慣れたでしょうか").replace("しませんか", "しましょう").replace("教えてください", "お知らせください");
const JA_MINE = "昨日の発表、すごくよかったよ！質疑応答のときの例え話が特に分かりやすくて、うちのチームでも話題になってた。資料もし公開できるなら送ってほしい。あと今度飲みに行こう。";

const stored = async () => (await getDb()).select().from(draftFingerprints).where(eq(draftFingerprints.userId, USER));
const rows = async () => (await stored()).length;
const rowsFor = async (text: string) => {
  const want = JSON.stringify(fingerprint(USER, text));
  return (await stored()).filter((r) => JSON.stringify(r.runs) === want).length;
};
async function flag(surfaceKey: string) {
  await (await getDb()).insert(appSurfaceFlags).values({ surfaceKey, hiddenBy: "smoke" }).onConflictDoNothing();
  invalidateHiddenSurfaceKeys();
}
const release = () => flag(`live:${VOICE_EXAMPLES_SURFACE_KEY}`);
/** The operator's kill switch, which beats the release. */
const hide = () => flag(VOICE_EXAMPLES_SURFACE_KEY);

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

const LOOKUP = /select[^]*from "draft_fingerprints"/;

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

type Leaving = { body: string; written?: Written };
/** Every case starts with nothing sent and no fingerprints. */
async function queue({ body, written }: Leaving): Promise<string> {
  const db = await getDb();
  await db.delete(draftFingerprints).where(eq(draftFingerprints.userId, USER));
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

/** The smoke runner shares one PGlite across scripts, so this leaves nothing behind. */
async function cleanup() {
  const db = await getDb();
  setProviderOverride("gmail", null);
  await purgeUserData(USER, { keepSettings: false }).catch(() => {});
  await db.delete(draftFingerprints).where(inArray(draftFingerprints.userId, [USER, OTHER]));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await db.delete(appSurfaceFlags).where(inArray(appSurfaceFlags.surfaceKey, FLAGS));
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
  const knownJa = new Set(fingerprint(USER, JA_DRAFT));
  check("a lightly edited Japanese draft still matches", matchesRuns(fingerprint(USER, JA_EDITED), knownJa));
  check("a different Japanese text doesn't", !matchesRuns(fingerprint(USER, JA_MINE), knownJa));
  check("a sent copy with a quoted reply under it is the same text", ownText(`${DRAFT}\n\nOn Tue, Nov 11, 2026 at 3:02 PM Sam Lee wrote:\n> hello`) === ownText(DRAFT));

  await cleanup();
  const db = await getDb();
  try {
    console.log("\nswitched off");
    check("the switch starts off", !(await voiceOn(USER)));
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
    const all = fingerprint(USER, DRAFT);
    const some = [all[4]!, all[0]!, all[2]!];
    const found = await knownRuns(USER, [...some, ...some, "0000000000000000"]);
    check("a lookup answers with the runs it asked for that are known, and no others", found.size === 3 && some.every((run) => found.has(run)), `${found.size} of ${all.length}`);
    check("every run of a known draft is known, and nothing asked is nothing known", (await knownRuns(USER, all)).size === all.length && (await knownRuns(USER, [])).size === 0);
    await db.execute(sql`
      insert into draft_fingerprints (user_id, text_hash, runs)
      select ${OTHER}, md5(g::text), array(select substr(md5(g::text || '-' || i::text), 1, 16) from generate_series(1, 60) i)
      from generate_series(1, 1000) g`);
    const theirs = (await db.query.draftFingerprints.findFirst({ where: eq(draftFingerprints.userId, OTHER) }))!.runs;
    check("another person's runs are never known", (await knownRuns(USER, theirs)).size === 0 && (await knownRuns(OTHER, theirs)).size === theirs.length);
    // Not how fast, which is the machine's business, but how it grows: comparing every run with
    // every other takes about 40 times as long for 40 times the runs, a hashed lookup barely longer.
    const fastest = async (count: number) => {
      const runs = Array.from({ length: count }, (_, n) => n.toString(16).padStart(16, "0"));
      const took: number[] = [];
      for (let k = 0; k < 4; k++) {
        const start = performance.now();
        await knownRuns(OTHER, runs);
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

    console.log("\non a send path");
    // Postgres refuses a NUL in text, so this is a real driver error on the first read.
    const down = await reporting(() => noteMessageLeft("smoke-own-words\0", MINE, { aiBody: null }).catch(() => "threw"));
    check("a database error never throws, is reported, and is not theirs", down.answer === false && down.warned.length === 1, JSON.stringify(down));
    check("before the lookup fails, the text is theirs", await wroteThis(USER, MINE, { aiBody: null }));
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
    check("an undone send is never logged or marked", (await sendAndUndo({ body: MINE, written: { aiBody: null } })) === null && !(await db.query.interactions.findFirst({ where: eq(interactions.userId, USER) })));

    console.log("\nmarked as sent");
    check("marked as sent, their words", (await markSent({ notes: MINE, written: { aiBody: null } })).ownWords === true);
    check("marked as sent, Orbit's draft", (await markSent({ notes: DRAFT, written: { aiBody: DRAFT } })).ownWords === null && (await rowsFor(DRAFT)) === 1);
    check("marked with no message: nothing to note", (await markSent({})).ownWords === null && (await rows()) === 0);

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

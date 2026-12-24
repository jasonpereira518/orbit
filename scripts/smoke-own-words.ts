/**
 * Telling a person's own words from Orbit's drafts (`src/lib/own-words.ts`,
 * `src/lib/own-words-store.ts`): what counts as theirs, that a draft is recognised when it comes
 * back lightly edited, that only hashes are kept, and when recording starts and carries on.
 *
 * Local PGlite, no provider. Run: npx tsx scripts/smoke-own-words.ts
 */
import "./smoke/_env";
import { eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { appSurfaceFlags, draftFingerprints, userSettings } from "../src/db/schema";
import { fingerprint, isOwnWords, matchesRuns, ownText, textRuns } from "../src/lib/own-words";
import { keepFingerprint, knownRuns, noteMessageLeft, ownWordsSince, voiceOn, wroteThis } from "../src/lib/own-words-store";
import { RETENTION, runRetentionSweeps } from "../src/lib/retention";
import { invalidateHiddenSurfaceKeys } from "../src/lib/surface-visibility";
import { VOICE_EXAMPLES_SURFACE_KEY } from "../src/lib/surfaces";

const USER = "smoke-own-words-user";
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

/** The smoke runner shares one PGlite across scripts, so this leaves nothing behind. */
async function cleanup() {
  const db = await getDb();
  await db.delete(draftFingerprints).where(eq(draftFingerprints.userId, USER));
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
  check("a sent copy with a quoted reply under it is the same text", ownText(`${DRAFT}\n\nOn Tue, Nov 11, 2026 at 3:02 PM Sam Lee wrote:\n> hello`) === ownText(DRAFT));

  await cleanup();
  try {
    console.log("\nswitched off");
    check("the switch starts off", !(await voiceOn(USER)));
    check("off: not theirs, nothing stored", !(await noteMessageLeft(USER, MINE, { aiBody: null })) && (await rows()) === 0 && (await ownWordsSince(USER)) === null);
    await keepFingerprint(USER, DRAFT);
    check("off: a fingerprint is not kept either", (await rows()) === 0 && !(await wroteThis(USER, MINE, { aiBody: null })));

    console.log("\nswitched on");
    await release();
    check("on: theirs, nothing stored, start stamped", (await noteMessageLeft(USER, MINE, { aiBody: null })) && (await rows()) === 0 && (await ownWordsSince(USER)) !== null);
    check("handed text is not theirs", !(await noteMessageLeft(USER, MINE + " again", { aiBody: null, handed: true })));
    check("no word from the caller: not theirs", !(await noteMessageLeft(USER, MINE + " and again")));
    await noteMessageLeft(USER, DRAFT, { aiBody: DRAFT });
    await noteMessageLeft(USER, DRAFT, { aiBody: DRAFT });
    check("the same draft is kept once", (await rowsFor(DRAFT)) === 1);
    check("Orbit's draft pasted in as your own is still caught", !(await wroteThis(USER, DRAFT, { aiBody: null })));
    check("only rows that share a run are read", (await knownRuns(USER, fingerprint(USER, DRAFT))).size === fingerprint(USER, DRAFT).length && (await knownRuns(USER, ["0000000000000000"])).size === 0 && (await knownRuns(USER, [])).size === 0);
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
    const db = await getDb();
    await db.delete(draftFingerprints).where(eq(draftFingerprints.userId, USER));
    await keepFingerprint(USER, DRAFT);
    const past = new Date(Date.now() - (RETENTION.draftFingerprintsDays + 1) * 86_400_000);
    await db.update(draftFingerprints).set({ createdAt: past }).where(eq(draftFingerprints.userId, USER));
    await noteMessageLeft(USER, DRAFT, { aiBody: DRAFT });
    await runRetentionSweeps();
    check("its fingerprint lasts as long as the newest copy, still in one row", (await rows()) === 1 && (await rowsFor(DRAFT)) === 1, `${await rows()} rows`);

    console.log("\non a send path");
    // Postgres refuses a NUL in text, so this is a real driver error on the first read.
    const warn = console.warn;
    let warned = 0;
    console.warn = () => void warned++;
    const survived = await noteMessageLeft("smoke-own-words\0", MINE, { aiBody: null }).then((theirs) => theirs === false, () => false);
    console.warn = warn;
    check("a database error never throws, is reported, and is not theirs", survived && warned === 1, `warned ${warned}`);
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

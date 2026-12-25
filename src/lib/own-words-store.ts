/**
 * Recording, as a message leaves, whether it was in the person's own words, and keeping a
 * fingerprint of it when it wasn't: the same text can come back in a LinkedIn import or their
 * sent mail, and must not be taken for theirs then. Only one-way hashes are kept
 * (`draft_fingerprints`), never the text.
 *
 * `user_settings.own_words_since` is when recording started for them; NULL means nothing is
 * recorded. It is stamped by the first message to leave, or the first look for examples
 * (`@/lib/draft-examples-store`), with `feature.voice-examples` released, and recording then
 * carries on whatever the switch says: a gap would let Orbit's drafts from those days pass as
 * theirs once it is back on. Only a preferences purge clears it, along with the fingerprints.
 */
import { eq, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { draftFingerprints, userSettings } from "@/db/schema";
import type { Written } from "@/lib/compose-text";
import { fingerprint, hashRun, isOwnWords, matchesRuns, ownText, plainWords } from "@/lib/own-words";
import { reportError } from "@/lib/report-error";
import { isSurfaceReleased } from "@/lib/surface-visibility";
import { VOICE_EXAMPLES_SURFACE_KEY } from "@/lib/surfaces";

export async function voiceOn(userId: string): Promise<boolean> {
  return isSurfaceReleased(userId, VOICE_EXAMPLES_SURFACE_KEY).catch(() => false);
}

/** When recording started for this person, starting it now if the switch is on. Null: don't record. */
export async function ownWordsSince(userId: string): Promise<Date | null> {
  const db = await getDb();
  const settings = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: { ownWordsSince: true },
  });
  if (settings?.ownWordsSince) return settings.ownWordsSince;
  if (!(await voiceOn(userId))) return null;
  // Two messages can leave at once: the earlier start stays.
  const [stamped] = await db
    .insert(userSettings)
    .values({ userId, ownWordsSince: sql`now()` })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { ownWordsSince: sql`coalesce(${userSettings.ownWordsSince}, excluded.own_words_since)` },
    })
    .returning();
  return stamped?.ownWordsSince ?? null;
}

/**
 * Which of `runs` are in this person's fingerprints. Not by array overlap (`&&`), which compares
 * every run with every other: 8 seconds for a hundred messages against 3,000 drafts.
 */
export async function knownRuns(userId: string, runs: string[]): Promise<Set<string>> {
  if (!runs.length) return new Set();
  const db = await getDb();
  // One array parameter, encoded as the column is: thousands of single ones can pass a driver's limit.
  const rows = rowsOf<{ run: string }>(
    await db.execute(sql`
      select distinct run from ${draftFingerprints}, unnest(${draftFingerprints.runs}) as run
      where ${draftFingerprints.userId} = ${userId} and run = any(${sql.param(runs, draftFingerprints.runs)}::text[])
    `)
  );
  return new Set(rows.map((r) => r.run));
}

// The two halves with recording already known to be on, so a send reads the settings once.
async function isTheirs(userId: string, text: string, written?: Written): Promise<boolean> {
  if (!written || written.handed || !isOwnWords(text, written.aiBody)) return false;
  const runs = fingerprint(userId, text);
  return !matchesRuns(runs, await knownRuns(userId, runs));
}

async function store(userId: string, text: string): Promise<void> {
  const runs = fingerprint(userId, text);
  if (!runs.length) return;
  const db = await getDb();
  await db
    .insert(draftFingerprints)
    .values({ userId, textHash: hashRun(userId, plainWords(ownText(text)).join(" ")), runs })
    // The same text leaving again: its fingerprint has to outlast the newest copy, not the first.
    .onConflictDoUpdate({
      target: [draftFingerprints.userId, draftFingerprints.textHash],
      set: { createdAt: sql`now()` },
    });
}

/**
 * Whether a message is in the person's own words. False whenever nobody can say: recording is
 * off, the caller didn't say how it was written, or it came from somewhere else.
 */
export async function wroteThis(userId: string, text: string, written?: Written): Promise<boolean> {
  return (await ownWordsSince(userId)) !== null && (await isTheirs(userId, text, written));
}

/** Remember a text as not theirs. Does nothing while recording is off, or for a text too short to have a run. */
export async function keepFingerprint(userId: string, text: string): Promise<void> {
  if (await ownWordsSince(userId)) await store(userId, text);
}

/**
 * A message is leaving: whether it is in their own words, with its fingerprint kept when it
 * isn't. For send paths, so it never throws: a failure is reported and answers "not theirs".
 */
export async function noteMessageLeft(userId: string, text: string, written?: Written): Promise<boolean> {
  const failed = (err: unknown) => {
    reportError(err, { where: "own-words.note", userId, level: "warning" });
    return false;
  };
  try {
    if (!(await ownWordsSince(userId))) return false;
    // A lookup that failed can't say it is theirs, so its fingerprint is kept.
    if (await isTheirs(userId, text, written).catch(failed)) return true;
    await store(userId, text);
    return false;
  } catch (err) {
    return failed(err);
  }
}

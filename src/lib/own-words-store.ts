/**
 * Recording, as a message leaves, whether it was in the person's own words, and keeping a
 * fingerprint of it when it wasn't: the same text can come back in a LinkedIn import or their
 * sent mail, and must not be taken for theirs then. Only keyed one-way hashes are kept
 * (`draft_fingerprints`), never the text.
 *
 * `user_settings.own_words_since` is when recording started for them; NULL means nothing is
 * recorded. It is stamped by the first message to leave, or the first look for examples
 * (`@/lib/draft-examples-store`), with `feature.voice-examples` released, and recording then
 * carries on whatever the switch says: a gap would let Orbit's drafts from those days pass as
 * theirs once it is back on. Only a preferences purge clears it, along with the fingerprints.
 */
import { and, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { draftFingerprints, emailSends, interactions, userSettings } from "@/db/schema";
import type { Written } from "@/lib/compose-text";
import { fingerprint, hashesOf, hashRuns, isOwnWords, isSameMessage, matchesRuns, messageRuns, ownText, plainWords } from "@/lib/own-words";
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
 * For each text, given as its `messageRuns`, the ids of this person's fingerprints it matches.
 * Each fingerprint is counted by itself: a year of drafts together holds every stock phrase
 * there is. Not by array overlap (`&&`), which compares every run with every other: 8 seconds
 * for a hundred messages against 3,000 drafts.
 */
export async function matchingFingerprints(userId: string, texts: string[][]): Promise<string[][]> {
  const found: string[][] = texts.map(() => []);
  const textsWith = new Map<string, number[]>();
  for (const [i, runs] of texts.entries()) {
    for (const hash of hashesOf(userId, runs).flat()) {
      const those = textsWith.get(hash);
      if (those) those.push(i);
      else textsWith.set(hash, [i]);
    }
  }
  if (!textsWith.size) return found;
  const db = await getDb();
  // One array parameter, encoded as the column is: thousands of single ones can pass a driver's limit.
  const rows = rowsOf<{ id: string; shared: string[] }>(
    await db.execute(sql`
      select ${draftFingerprints.id} as id, array_agg(run) as shared
      from ${draftFingerprints}, unnest(${draftFingerprints.runs}) as run
      where ${draftFingerprints.userId} = ${userId}
        and run = any(${sql.param([...textsWith.keys()], draftFingerprints.runs)}::text[])
      group by ${draftFingerprints.id}
    `)
  );
  for (const { id, shared } of rows) {
    const counts = new Map<number, number>();
    for (const i of shared.flatMap((hash) => textsWith.get(hash) ?? [])) counts.set(i, (counts.get(i) ?? 0) + 1);
    for (const [i, count] of counts) if (isSameMessage(count, texts[i].length)) found[i].push(id);
  }
  return found;
}

/**
 * The runs of each email that left through Orbit in the last year and isn't marked as theirs, one
 * set per message. The logged ones reach back to before recording began, when nothing was
 * fingerprinted; the outbox adds those to people who aren't contacts, until its text is cleared.
 */
export async function orbitSentRuns(userId: string): Promise<Set<string>[]> {
  const db = await getDb();
  const [logged, sent] = await Promise.all([
    db
      .select({ text: interactions.rawNotes })
      .from(interactions)
      .where(
        and(
          eq(interactions.userId, userId),
          eq(interactions.interactionType, "email"),
          eq(interactions.direction, "out"),
          gte(interactions.interactionDate, sql`now() - interval '1 year'`),
          ne(interactions.rawNotes, ""),
          sql`${interactions.ownWords} is not true`
        )
      ),
    db
      .select({ text: emailSends.bodyText })
      .from(emailSends)
      .where(and(eq(emailSends.userId, userId), ne(emailSends.bodyText, ""), sql`${emailSends.ownWords} is not true`)),
  ]);
  // One email is in the outbox once, and logged for every contact it went to.
  const texts = new Set([...logged, ...sent].map((row) => row.text ?? ""));
  return [...texts].map((text) => new Set(messageRuns(text)));
}

/** The sent emails that aren't Orbit's: no email it sent, and no fingerprint, is the same message. */
export async function keepOwnSamples(userId: string, bodies: string[]): Promise<string[]> {
  const texts = bodies.map(messageRuns);
  const [sent, matches] = await Promise.all([orbitSentRuns(userId), matchingFingerprints(userId, texts)]);
  return bodies.filter((_, i) => !matches[i].length && !sent.some((runs) => matchesRuns(texts[i], runs)));
}

/**
 * With recording already known to be on, so a send reads the settings once. The fingerprints a
 * message matches: none, and it is theirs. Null when it isn't whatever they say, being Orbit's or
 * of unknown origin.
 */
async function judge(userId: string, text: string, written?: Written): Promise<string[] | null> {
  if (!written || written.handed || !isOwnWords(text, written.aiBody)) return null;
  return (await matchingFingerprints(userId, [messageRuns(text)]))[0];
}

/**
 * `matched`: what it matches, when that is all that speaks against it. It may be theirs after all,
 * so it gets no fingerprint, which their next messages would match in turn; the ones it matches
 * have to outlast it instead.
 */
async function store(userId: string, text: string, matched: string[] | null): Promise<void> {
  const runs = fingerprint(userId, text);
  if (!runs.length) return;
  const db = await getDb();
  if (matched?.length) {
    const kept = await db
      .update(draftFingerprints)
      .set({ createdAt: sql`now()` })
      .where(and(eq(draftFingerprints.userId, userId), inArray(draftFingerprints.id, matched)))
      .returning();
    if (kept.length) return;
  }
  await db
    .insert(draftFingerprints)
    .values({ userId, textHash: hashRuns(userId, [plainWords(ownText(text)).join(" ")])[0], runs })
    // The same text leaving again: its fingerprint has to outlast the newest copy, not the first.
    .onConflictDoUpdate({
      target: [draftFingerprints.userId, draftFingerprints.textHash],
      set: { createdAt: sql`now()` },
    });
}

/**
 * Whether a message is in the person's own words. False when only a fingerprint it matches says
 * it isn't. Null when it is Orbit's, or nobody can say: recording is off, the caller didn't say
 * how it was written, or it came from somewhere else.
 */
export async function wroteThis(userId: string, text: string, written?: Written): Promise<boolean | null> {
  const matched = (await ownWordsSince(userId)) && (await judge(userId, text, written));
  return matched && !matched.length;
}

/**
 * Remember a text as not theirs. Does nothing while recording is off, or for a text too short to
 * have a run. `onlyMatched`: `wroteThis` said false, not null.
 */
export async function keepFingerprint(userId: string, text: string, onlyMatched = false): Promise<void> {
  if (!(await ownWordsSince(userId))) return;
  // Looked up again: a scheduled email leaves long after it was judged.
  await store(userId, text, onlyMatched ? (await matchingFingerprints(userId, [messageRuns(text)]))[0] : null);
}

/**
 * A message is leaving: whether it is in their own words, and when it isn't, a fingerprint that
 * will say so is kept. For send paths, so it never throws: a failure is reported and answers "not theirs".
 */
export async function noteMessageLeft(userId: string, text: string, written?: Written): Promise<boolean> {
  const failed = (err: unknown) => {
    reportError(err, { where: "own-words.note", userId, level: "warning" });
    return null;
  };
  try {
    if (!(await ownWordsSince(userId))) return false;
    // A lookup that failed can't say it is theirs, so its fingerprint is kept.
    const matched = await judge(userId, text, written).catch(failed);
    if (matched && !matched.length) return true;
    await store(userId, text, matched);
  } catch (err) {
    failed(err);
  }
  return false;
}

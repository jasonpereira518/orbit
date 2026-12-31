/**
 * Which of the person's own past messages a draft is modelled on: up to three, each to somebody
 * else, that are known to be their words and not a draft of Orbit's.
 *
 * An imported LinkedIn message says nothing about who wrote it, so its date has to:
 *   - from before they joined: theirs, because Orbit had drafted nothing for them;
 *   - from between joining and the start of recording (`@/lib/own-words-store`): nobody can say,
 *     so never;
 *   - from after that: theirs unless it matches a fingerprint.
 * Everything else counts only when it was marked as theirs on its way out. One whose text was
 * changed in Orbit since never counts, imported or not.
 *
 * Only LinkedIn messages from after the start are held against the fingerprints. Orbit's drafts
 * are modelled on the others, and would take away the very ones they follow best.
 */
import { and, desc, eq, gte, inArray, lt, lte, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts, interactions, userSettings, type ClosenessTier } from "@/db/schema";
import { COMPOSE_CHANNELS, type ComposeChannel, type VoiceMessage } from "@/lib/compose-text";
import { formatMonth } from "@/lib/dates";
import { cleanExample, isClose, type VoiceExample } from "@/lib/draft-examples";
import { matchesRuns, messageRuns } from "@/lib/own-words";
import { matchingFingerprints, ownWordsSince, voiceOn } from "@/lib/own-words-store";
import { resolveTimeZone } from "@/lib/reminder-due-bucket";

const EXAMPLES = 3;
/**
 * Read per person and in all, since cleaning and the fingerprints still take some out: for
 * somebody who drafts with Orbit every day, most of their newest.
 */
const PER_PERSON = 3;
const CANDIDATES = 100;
const MAX_AGE_MS = 2 * 365 * 86_400_000;
/** Below this a message can't have the words an example needs. In bytes: Japanese says as much in fewer characters. */
const MIN_BYTES = 40;

const TYPE_OF: Partial<Record<ComposeChannel, string>> = { email: "email", linkedin: "linkedin_message" };
const channelOf = (type: string): ComposeChannel | null => COMPOSE_CHANNELS.find((c) => TYPE_OF[c] === type) ?? null;

/**
 * Same channel first, then the same ring, then newest; one per person, and no message twice. Empty
 * while the switch is off, or when they turned their writing style off. No imported LinkedIn
 * message while "Read imported messages" is off.
 *
 * Throws when a read fails, like the other loaders here: a draft must go on without examples,
 * so its caller catches, reports and passes none.
 *
 * `evenIfOff`: what they would get if they turned their style back on.
 */
export async function pickExamples(
  userId: string,
  to: { contactId?: string; channel?: ComposeChannel | null; tier?: ClosenessTier | null },
  { evenIfOff = false } = {}
): Promise<VoiceExample[]> {
  const db = await getDb();
  // Read before the switch: asking about that can make the row, and one made now says they
  // joined now, which would let every message they ever sent pass as from before joining.
  const settings = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: { createdAt: true, writingStyleProfile: true, relationshipEngineEnabled: true },
  });
  // "" is a style they turned off; NULL is one that was never built.
  if (!settings || (settings.writingStyleProfile === "" && !evenIfOff) || !(await voiceOn(userId))) return [];
  const since = await ownWordsSince(userId);
  // "Read imported messages" off: no imported message is a style example (search, the timeline
  // reader, the brief and drafts don't check it). What they sent from Orbit still counts.
  const imports = settings.relationshipEngineEnabled !== 0;

  const sameChannel = sql<boolean>`${interactions.interactionType} = ${(to.channel && TYPE_OF[to.channel]) ?? ""}`;
  const ranked = db
    .select({
      id: interactions.id,
      contactId: interactions.contactId,
      type: interactions.interactionType,
      date: interactions.interactionDate,
      raw: interactions.rawNotes,
      ownWords: interactions.ownWords,
      fullName: contacts.fullName,
      preferredName: contacts.preferredName,
      tier: contacts.closenessTier,
      sameChannel: sameChannel.as("same_channel"),
      sameRing: sql<boolean>`coalesce(${contacts.closenessTier} = ${to.tier ?? ""}, false)`.as("same_ring"),
      rn: sql<number>`row_number() over (partition by ${interactions.contactId} order by ${sameChannel} desc, ${interactions.interactionDate} desc, ${interactions.id})`.as("rn"),
    })
    .from(interactions)
    .innerJoin(contacts, and(eq(contacts.id, interactions.contactId), eq(contacts.userId, userId)))
    .where(
      and(
        eq(interactions.userId, userId),
        eq(interactions.direction, "out"),
        to.contactId ? ne(interactions.contactId, to.contactId) : undefined,
        gte(interactions.interactionDate, new Date(Date.now() - MAX_AGE_MS)),
        sql`octet_length(${interactions.rawNotes}) >= ${MIN_BYTES}`,
        or(
          eq(interactions.ownWords, true),
          imports
            ? and(
                eq(interactions.source, "linkedin_messages"),
                sql`${interactions.ownWords} is not false`,
                // A date that couldn't be read is stored as the time of the import, on either side of
                // joining: the settings row can be younger than their first import.
                lt(interactions.interactionDate, sql`${interactions.createdAt} - interval '1 hour'`),
                or(
                  lt(interactions.interactionDate, settings.createdAt),
                  since ? gte(interactions.interactionDate, since) : undefined
                )
              )
            : undefined
        )
      )
    )
    .as("ranked");
  const rows = await db
    .select()
    .from(ranked)
    .where(lte(ranked.rn, PER_PERSON))
    .orderBy(desc(ranked.sameChannel), desc(ranked.sameRing), desc(ranked.date), ranked.id)
    .limit(CANDIDATES);

  // Compared as it was sent: with the name taken out, a draft of Orbit's no longer matches.
  const candidates = rows.map((row) => ({ row, runs: messageRuns(row.raw ?? "") }));
  const inDoubt = candidates.filter(({ row }) => !row.ownWords && since && row.date >= since);
  const matches = await matchingFingerprints(userId, inDoubt.map((c) => c.runs));
  const drafted = new Set(inDoubt.filter((_, i) => matches[i].length).map((c) => c.row.id));
  const picked = new Map<string, VoiceExample>();
  // One message sent round to several people, lightly changed or not, shows one thing once.
  const shown = new Set<string>();
  for (const { row, runs } of candidates) {
    if (picked.size === EXAMPLES) break;
    if (picked.has(row.contactId) || drafted.has(row.id) || matchesRuns(runs, shown)) continue;
    // Cleaned only now: each name costs a new pattern, several milliseconds apiece.
    const example = cleanExample(row.raw ?? "", row);
    if (!example) continue;
    for (const run of runs) shown.add(run);
    picked.set(row.contactId, {
      id: row.id,
      contactId: row.contactId,
      channel: channelOf(row.type),
      close: isClose(row.tier),
      ...example,
    });
  }
  return [...picked.values()];
}

/**
 * What "See them" shows: messages a draft was modelled on, whole and as stored, in the order of
 * `ids`. Only ones this person wrote themselves; one that is gone is left out.
 */
export async function loadVoiceMessages(userId: string, ids: string[]): Promise<VoiceMessage[]> {
  const db = await getDb();
  const rows = await db
    .select({
      id: interactions.id,
      type: interactions.interactionType,
      date: interactions.interactionDate,
      text: interactions.rawNotes,
      fullName: contacts.fullName,
      preferredName: contacts.preferredName,
      timeZone: userSettings.radarDigestTz,
    })
    .from(interactions)
    .innerJoin(contacts, and(eq(contacts.id, interactions.contactId), eq(contacts.userId, userId)))
    .leftJoin(userSettings, eq(userSettings.userId, interactions.userId))
    .where(and(eq(interactions.userId, userId), eq(interactions.direction, "out"), inArray(interactions.id, ids)));
  return ids.flatMap((id) => {
    const row = rows.find((r) => r.id === id);
    if (!row?.text?.trim()) return [];
    return [{
      id,
      name: row.preferredName || row.fullName,
      channel: channelOf(row.type),
      // Seen from 1970, so that the year is always written.
      month: formatMonth(row.date, { now: new Date(0), timeZone: resolveTimeZone(row.timeZone) }),
      text: row.text,
    }];
  });
}

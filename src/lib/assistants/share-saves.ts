/**
 * Which of the person's opportunities Claude and ChatGPT may see. One can be saved from a Radar
 * card or a find, so it clears only if what it was saved from does.
 *
 * Apart from `share-data.ts` because `contact-brief.ts` reads it, and that file's imports lead back there.
 */
import { and, eq, inArray, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { getDb } from "@/db";
import { contactOpportunities, radarOpportunities, recommendations } from "@/db/schema";
import { conversationsOf, judgeCards, mayRepeat, nameableEvents, type CardQuestions } from "@/lib/assistants/share-cards";
import { cardTouchesMail, loggedEventId } from "@/lib/assistants/share-rules";
import { isUuid } from "@/lib/input/ids";
import { savedCardLabel, type RadarEvidence } from "@/lib/radar/types";

export const findIsShared = (find: { evidence: RadarEvidence[] }) => !cardTouchesMail({ reasons: [], evidence: find.evidence });

/** A card can be about an opportunity that was itself saved from a card. Past this many, held. */
const MAX_SAVES = 4;

/** What is asked about the account while judging the card one was saved from. */
export type SaveQuestions = Omit<CardQuestions, "heldOpportunities">;

/** `heldOpportunityIds`, given the answers that rest on other opportunities in turn. */
export async function heldSaves(userId: string, ids: string[], ask: SaveQuestions, savesLeft = MAX_SAVES): Promise<Set<string>> {
  const held = new Set(ids);
  const asked = [...held].filter(isUuid);
  if (!asked.length || savesLeft === 0) return held;
  const db = await getDb();
  const rows = await db
    .select({
      id: contactOpportunities.id,
      createdBy: contactOpportunities.createdBy,
      noteBatchId: contactOpportunities.noteBatchId,
      sourceInteractionId: contactOpportunities.sourceInteractionId,
      itemHash: contactOpportunities.itemHash,
    })
    .from(contactOpportunities)
    .where(and(eq(contactOpportunities.userId, userId), inArray(contactOpportunities.id, asked)));
  const conversations = await conversationsOf(userId, rows.map((r) => r.sourceInteractionId));
  const nameable = await nameableEvents(userId, conversations.map(loggedEventId));
  const repeatable = new Set(conversations.filter((c) => mayRepeat(c, nameable)).map((c) => c.id));
  const untraced = rows.filter((r) => !r.sourceInteractionId && !r.noteBatchId && r.itemHash);
  const sharedSaves = await sharedSaveHashes(userId, untraced.map((r) => r.itemHash!), ask, savesLeft);
  for (const row of rows) {
    const clears = row.sourceInteractionId
      ? repeatable.has(row.sourceInteractionId)
      : row.noteBatchId
        ? true // the person's own note
        : row.itemHash
          ? sharedSaves.has(row.itemHash)
          : row.createdBy === "user";
    if (clears) held.delete(row.id);
  }
  return held;
}

/** The cards and finds on file that `trackRadarOpportunityForUser` made any of these hashes from. */
async function savedFrom(userId: string, hashes: string[] | SQLWrapper) {
  const hashOf = (kind: "rec" | "opp", id: SQL) => sql<string>`left(encode(sha256(convert_to(${`radar:${kind}:`}::text || ${id}::text, 'UTF8')), 'hex'), 32)`;
  const [recHash, oppHash] = [hashOf("rec", sql`${recommendations.id}`), hashOf("opp", sql`${radarOpportunities.id}`)];
  const db = await getDb();
  const [cards, finds] = await Promise.all([
    db
      .select({
        hash: recHash,
        contactId: recommendations.contactId,
        kind: recommendations.kind,
        reasons: recommendations.reasons,
        evidence: recommendations.evidence,
        aiNote: recommendations.aiNote,
      })
      .from(recommendations)
      .where(and(eq(recommendations.userId, userId), inArray(recHash, hashes))),
    db
      .select({ hash: oppHash, evidence: radarOpportunities.evidence })
      .from(radarOpportunities)
      .where(and(eq(radarOpportunities.userId, userId), inArray(oppHash, hashes))),
  ]);
  return { cards, finds };
}

/**
 * Whether any of the person's opportunities was saved from a card or find made from mail. One that
 * can't be traced is held, but doesn't say there was mail: its source can simply have been deleted.
 */
export async function anySavedFromMail(userId: string): Promise<boolean> {
  const db = await getDb();
  const saved = db.select({ hash: contactOpportunities.itemHash }).from(contactOpportunities).where(eq(contactOpportunities.userId, userId));
  const { cards, finds } = await savedFrom(userId, saved);
  return cards.some(cardTouchesMail) || !finds.every(findIsShared);
}

/** Of these hashes, those made from a card or find that may be shared. */
async function sharedSaveHashes(userId: string, hashes: string[], ask: SaveQuestions, savesLeft: number): Promise<Set<string>> {
  if (!hashes.length) return new Set();
  const { cards, finds } = await savedFrom(userId, hashes);
  const judged = await judgeCards(userId, cards, { ...ask, heldOpportunities: (ids) => heldSaves(userId, ids, ask, savesLeft - 1) });
  // Saved in the card's stored words, so it clears only while those words are still on the card.
  const same = cards.filter((card, i) => judged[i] && savedCardLabel(judged[i]) === savedCardLabel(card));
  return new Set([...same, ...finds.filter(findIsShared)].map((row) => row.hash));
}

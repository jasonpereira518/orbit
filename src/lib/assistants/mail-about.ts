/**
 * What mail has left on the people Orbit describes. One list answers what a new description may not
 * be written from, and whose older one is held back from an assistant. With two lists, something
 * could be shared that was written from what the other doesn't look for.
 *
 * `contact-brief.ts` writes descriptions and reads this, so nothing here may import what writes a contact.
 */
import { and, eq, inArray, not, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { actionItems, contactBriefs, contactChanges, contactMerges, contactOpportunities, contacts, duplicateSuggestions, interactions, reminders } from "@/db/schema";
import { askMail, hasHeldProjects, mailChange, mailReminderSql, origin, originId, sentLine, type AskMail, type Origin } from "@/lib/assistants/account-mail";
import { savedFromFinds } from "@/lib/assistants/find-reasons";
import { conversationsOf, nameableEvents } from "@/lib/assistants/share-cards";
import { hasHeldFields, isMailConversation, loggedEventId } from "@/lib/assistants/share-rules";
import { heldSaves } from "@/lib/assistants/share-saves";
import { MERGE_UNDONE } from "@/lib/duplicates";
import { isUuid } from "@/lib/input/ids";

const isFrom = (from: Origin) =>
  and(
    eq(interactions.interactionType, from.interactionType),
    sql`${interactions.source} is not distinct from ${from.source}::text`,
    sql`${originId} is not distinct from ${from.externalId}::text`,
    sql`${sentLine} is not distinct from ${from.aiSummary}::text`
  );

/** Which of these opportunities came out of mail, can't be traced, or can't be found. */
export function heldOpportunityIds(userId: string, ids: string[], hasMail: AskMail = askMail(userId)): Promise<Set<string>> {
  return heldSaves(userId, ids, {
    hasMail,
    heldProjects: () => hasHeldProjects(userId, hasMail),
    // Only the AI's words on the card it was saved from rest on this, and with mail they are held
    // anyway. Without any, a conversation at an event that is gone can still be a sign for its person.
    // So can an opportunity that can't be traced, but to ask that here would go round in a circle:
    // someone held only for one counts as clear.
    heldDescriptions: async (people) => ((await hasMail()) ? new Set(people) : descriptionsHeldBack(userId, people, hasMail, (ids) => mailTalks(userId, ids.filter(isUuid)))),
  });
}

export type MailAbout = {
  /** Whoever has any of it, and anyone who can't be found. */
  people: ReadonlySet<string>;
  heldOpportunities: ReadonlySet<string>;
  /** Read and not held. One saved since the list was read is in neither. */
  clearOpportunities: ReadonlySet<string>;
  isMail(row: Origin): boolean;
  /** Leaves mail out of a query on `interactions`, so that it can't use up the limit. Undefined when there is none. */
  notMail: SQL | undefined;
};

/** The conversations with these people that are mail, and who has one, or a to-do out of one. */
async function mailTalks(userId: string, ids: string[]) {
  const db = await getDb();
  const [talks, tasks] = await Promise.all([
    db.selectDistinct({ contactId: interactions.contactId, ...origin }).from(interactions).where(and(eq(interactions.userId, userId), inArray(interactions.contactId, ids))),
    // A to-do can be about someone other than the person the conversation was with.
    db
      .selectDistinct({ contactId: actionItems.contactId, ...origin })
      .from(actionItems)
      .innerJoin(interactions, and(eq(interactions.id, actionItems.interactionId), eq(interactions.userId, userId)))
      .where(and(eq(actionItems.userId, userId), inArray(actionItems.contactId, ids))),
  ]);
  const nameable = await nameableEvents(userId, [...talks, ...tasks].map(loggedEventId));
  const isMail = (row: Origin) => isMailConversation(row, nameable);
  const mailed = talks.filter(isMail);
  return { mailed, isMail, people: new Set([...mailed, ...tasks.filter(isMail)].flatMap((row) => row.contactId ?? [])) };
}

/** Reads the list for these people, in a fixed number of queries however many they are. */
export async function mailAbout(userId: string, contactIds: readonly string[], hasMail?: AskMail): Promise<MailAbout> {
  const ids = [...new Set(contactIds.filter(isUuid))];
  if (!ids.length) return { people: new Set(contactIds), heldOpportunities: new Set(), clearOpportunities: new Set(), isMail: () => true, notMail: undefined };
  const db = await getDb();
  const [found, signatures, talks, reminded, opportunities] = await Promise.all([
    db.select({ id: contacts.id, source: contacts.source, fieldSources: contacts.fieldSources }).from(contacts).where(and(eq(contacts.userId, userId), inArray(contacts.id, ids))),
    // A detail read out of mail and typed over since. The log is older than that reading, so it has them all.
    db
      .selectDistinct({ contactId: contactChanges.contactId })
      .from(contactChanges)
      .where(and(eq(contactChanges.userId, userId), inArray(contactChanges.contactId, ids), mailChange)),
    mailTalks(userId, ids),
    // Done or closed ones count here and below: a description may have been written before that.
    db.selectDistinct({ contactId: reminders.contactId }).from(reminders).where(and(eq(reminders.userId, userId), inArray(reminders.contactId, ids), mailReminderSql)),
    db
      .select({ id: contactOpportunities.id, contactId: contactOpportunities.contactId })
      .from(contactOpportunities)
      .where(and(eq(contactOpportunities.userId, userId), inArray(contactOpportunities.contactId, ids))),
  ]);
  const heldOpportunities = await heldOpportunityIds(userId, opportunities.map((o) => o.id), hasMail);
  const { mailed, isMail } = talks;
  const known = new Set(found.map((person) => person.id));
  const signs = [signatures, reminded, opportunities.filter((o) => heldOpportunities.has(o.id))];
  return {
    people: new Set([
      ...contactIds.filter((id) => !known.has(id)),
      ...found.filter(hasHeldFields).map((person) => person.id),
      ...talks.people,
      ...signs.flat().flatMap((row) => row.contactId ?? []),
    ]),
    heldOpportunities,
    clearOpportunities: new Set(opportunities.flatMap((o) => (heldOpportunities.has(o.id) ? [] : [o.id]))),
    isMail,
    notMail: mailed.length ? not(or(...mailed.map(isFrom))!) : undefined,
  };
}

/**
 * Of these people, whoever was kept in a merge, for as long as it stands, and both sides of one
 * undone before an undo wrote that on the contacts themselves (`contacts.mergeUndone`).
 */
async function everMerged(userId: string, ids: string[]): Promise<Set<string>> {
  const db = await getDb();
  const [kept, undone] = await Promise.all([
    db.selectDistinct({ id: contactMerges.winnerContactId }).from(contactMerges).where(and(eq(contactMerges.userId, userId), inArray(contactMerges.winnerContactId, ids))),
    db
      .select({ a: duplicateSuggestions.contactAId, b: duplicateSuggestions.contactBId })
      .from(duplicateSuggestions)
      .where(and(eq(duplicateSuggestions.userId, userId), eq(duplicateSuggestions.reason, MERGE_UNDONE), or(inArray(duplicateSuggestions.contactAId, ids), inArray(duplicateSuggestions.contactBId, ids)))),
  ]);
  return new Set([...kept.map((merge) => merge.id), ...undone.flatMap((pair) => [pair.a, pair.b])]);
}

/**
 * Whose description was, or may have been, written from mail. One marked `mail_free` was not. Any
 * other is held for someone on the list, and where the signs may be gone:
 * - it names a conversation no longer on file, which may have been the mail;
 * - its person was ever merged with somebody, undone or not. A merge moves a description, or what
 *   it was written from, to another person, and leaves most of the signs of mail behind;
 * - there is mail on the account, and its person's notes held the reason of a Radar find or may
 *   have (`savedFromFinds`). That isn't mail about them, so it changes nothing for a new one.
 *
 * Ask this before reading a description. A new one, marked, can be written between the two, and
 * the old words would go out under its mark. `mail` gives the list for these people, for a caller
 * that has read it already.
 */
export async function descriptionsHeldBack(
  userId: string,
  contactIds: readonly string[],
  hasMail: AskMail = askMail(userId),
  mail: (ids: readonly string[]) => Promise<Pick<MailAbout, "people">> = (ids) => mailAbout(userId, ids, hasMail)
): Promise<Set<string>> {
  if (!contactIds.length) return new Set();
  const db = await getDb();
  const rows = await db
    .select({
      id: contacts.id,
      source: contacts.source,
      notes: contacts.notes,
      mergeUndone: contacts.mergeUndone,
      mailFree: contactBriefs.mailFree,
      basis: contactBriefs.basisInteractionId,
      discussions: contactBriefs.recentDiscussions,
    })
    .from(contacts)
    .leftJoin(contactBriefs, and(eq(contactBriefs.contactId, contacts.id), eq(contactBriefs.userId, contacts.userId)))
    .where(and(eq(contacts.userId, userId), inArray(contacts.id, contactIds.filter(isUuid))));
  const marked = new Set(rows.filter((row) => row.mailFree === 1).map((row) => row.id));
  const unmarked = contactIds.filter((id) => !marked.has(id));
  if (!unmarked.length) return new Set();
  const undone = new Set(rows.filter((row) => row.mergeUndone).map((row) => row.id));
  const named = new Map(rows.map((row) => [row.id, [...(row.basis ? [row.basis] : []), ...(row.discussions ?? []).map((d) => d.interactionId)]]));
  const [{ people }, merged, onFile] = await Promise.all([
    mail(unmarked),
    everMerged(userId, unmarked.filter(isUuid)),
    conversationsOf(userId, unmarked.flatMap((id) => named.get(id) ?? [])),
  ]);
  const still = new Set(onFile.map((row) => row.id));
  const held = new Set(unmarked.filter((id) => people.has(id) || merged.has(id) || undone.has(id) || named.get(id)?.some((conversation) => !still.has(conversation))));
  const others = rows.filter((row) => !marked.has(row.id) && !held.has(row.id));
  return new Set([...held, ...(await savedFromFinds(userId, others, hasMail))]);
}

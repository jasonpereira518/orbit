/**
 * What mail has left on the people Orbit describes. One list answers two questions: what a new
 * description may not be written from, and whose older one is held back from an assistant. With
 * two lists, one could be shared that was written from something the other doesn't look for.
 *
 * `contact-brief.ts` writes descriptions and reads this, so nothing here may import what writes a contact.
 */
import { and, eq, inArray, not, notInArray, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { actionItems, contactBriefs, contactChanges, contactOpportunities, contacts, interactions, reminders } from "@/db/schema";
import { conversationsOf, nameableEvents } from "@/lib/assistants/share-cards";
import { hasHeldFields, isMailConversation, loggedEventId, OWN_SEND_ID_PREFIX, SHARED_STAMPS, type ConversationRow } from "@/lib/assistants/share-rules";
import { heldOpportunityIds } from "@/lib/assistants/share-saves";
import { isUuid } from "@/lib/input/ids";

/** `isMailReminder` in a query, so a search never matches words the answer leaves out. */
export const mailReminderSql: SQL<boolean> = sql<boolean>`coalesce(
  ${reminders.createdBy} = 'ai' and ${reminders.reminderType} = 'ai_suggested' and ${reminders.origin} = 'implied'
  and ${reminders.itemHash} <> '' and ${reminders.noteBatchId} is null and ${reminders.sourceInteractionId} is null and ${reminders.importId} is null,
  false)`;

type Origin = Omit<ConversationRow, "aiSummary" | "rawNotes">;

/** All the rules read of `external_id`: that Orbit sent it, or the event it was logged from. */
const originId = sql<string | null>`case when starts_with(${interactions.externalId}, ${OWN_SEND_ID_PREFIX}) then ${OWN_SEND_ID_PREFIX}::text else substring(${interactions.externalId} from '^evt:[^:]+') end`;
/** Where a conversation came from. The rules answer alike for every row that has these the same. */
const origin = { interactionType: interactions.interactionType, source: interactions.source, direction: sql<null>`null`, externalId: originId };
const isFrom = (from: Origin) =>
  and(eq(interactions.interactionType, from.interactionType), sql`${interactions.source} is not distinct from ${from.source}::text`, sql`${originId} is not distinct from ${from.externalId}::text`);

export type MailAbout = {
  /** Whoever has any of it, and anyone who can't be found. */
  people: ReadonlySet<string>;
  heldOpportunities: ReadonlySet<string>;
  isMail(row: Origin): boolean;
  /** Leaves mail out of a query on `interactions`, so that it can't use up the limit. Undefined when there is none. */
  notMail: SQL | undefined;
};

/** Reads the list for these people, in a fixed number of queries however many they are. */
export async function mailAbout(userId: string, contactIds: readonly string[]): Promise<MailAbout> {
  const ids = [...new Set(contactIds.filter(isUuid))];
  if (!ids.length) return { people: new Set(contactIds), heldOpportunities: new Set(), isMail: () => true, notMail: undefined };
  const db = await getDb();
  const [found, signatures, talks, tasks, reminded, opportunities] = await Promise.all([
    db.select({ id: contacts.id, source: contacts.source, fieldSources: contacts.fieldSources }).from(contacts).where(and(eq(contacts.userId, userId), inArray(contacts.id, ids))),
    // A detail read out of mail and typed over since. The log is older than that reading, so it has them all.
    db
      .selectDistinct({ contactId: contactChanges.contactId })
      .from(contactChanges)
      .where(and(eq(contactChanges.userId, userId), inArray(contactChanges.contactId, ids), notInArray(contactChanges.source, SHARED_STAMPS))),
    db.selectDistinct({ contactId: interactions.contactId, ...origin }).from(interactions).where(and(eq(interactions.userId, userId), inArray(interactions.contactId, ids))),
    // A to-do can be about someone other than the person the conversation was with.
    db
      .selectDistinct({ contactId: actionItems.contactId, ...origin })
      .from(actionItems)
      .innerJoin(interactions, and(eq(interactions.id, actionItems.interactionId), eq(interactions.userId, userId)))
      .where(and(eq(actionItems.userId, userId), inArray(actionItems.contactId, ids))),
    // Done or closed ones count here and below: a description may have been written before that.
    db.selectDistinct({ contactId: reminders.contactId }).from(reminders).where(and(eq(reminders.userId, userId), inArray(reminders.contactId, ids), mailReminderSql)),
    db
      .select({ id: contactOpportunities.id, contactId: contactOpportunities.contactId })
      .from(contactOpportunities)
      .where(and(eq(contactOpportunities.userId, userId), inArray(contactOpportunities.contactId, ids))),
  ]);
  const [nameable, heldOpportunities] = await Promise.all([
    nameableEvents(userId, [...talks, ...tasks].map(loggedEventId)),
    heldOpportunityIds(userId, opportunities.map((o) => o.id)),
  ]);
  const isMail = (row: Origin) => isMailConversation(row, nameable);
  const mailed = talks.filter(isMail);
  const known = new Set(found.map((person) => person.id));
  const signs = [signatures, mailed, tasks.filter(isMail), reminded, opportunities.filter((o) => heldOpportunities.has(o.id))];
  return {
    people: new Set([
      ...contactIds.filter((id) => !known.has(id)),
      ...found.filter(hasHeldFields).map((person) => person.id),
      ...signs.flat().flatMap((row) => row.contactId ?? []),
    ]),
    heldOpportunities,
    isMail,
    notMail: mailed.length ? not(or(...mailed.map(isFrom))!) : undefined,
  };
}

/**
 * Whose description was, or may have been, written from mail. One marked `mail_free` was not. Any
 * other is held for someone on the list, and where it names a conversation no longer on file, which
 * may have been the mail. `mail` is the list for these people, when it has been read already.
 */
export async function descriptionsHeldBack(userId: string, contactIds: readonly string[], mail?: MailAbout): Promise<Set<string>> {
  if (!contactIds.length) return new Set();
  const db = await getDb();
  const briefs = await db
    .select({ contactId: contactBriefs.contactId, mailFree: contactBriefs.mailFree, basis: contactBriefs.basisInteractionId, discussions: contactBriefs.recentDiscussions })
    .from(contactBriefs)
    .where(and(eq(contactBriefs.userId, userId), inArray(contactBriefs.contactId, contactIds.filter(isUuid))));
  const marked = new Set(briefs.filter((b) => b.mailFree === 1).map((b) => b.contactId));
  const unmarked = contactIds.filter((id) => !marked.has(id));
  if (!unmarked.length) return new Set();
  const named = new Map(briefs.map((b) => [b.contactId, [...(b.basis ? [b.basis] : []), ...b.discussions.map((d) => d.interactionId)]]));
  const [{ people }, onFile] = await Promise.all([mail ?? mailAbout(userId, unmarked), conversationsOf(userId, unmarked.flatMap((id) => named.get(id) ?? []))]);
  const still = new Set(onFile.map((row) => row.id));
  return new Set(unmarked.filter((id) => people.has(id) || named.get(id)?.some((conversation) => !still.has(conversation))));
}

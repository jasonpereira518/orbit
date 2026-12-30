/**
 * What mail has left on an account and on the people Orbit describes. One list answers what a new
 * description may not be written from, whose older one is held back from an assistant, and whether
 * there is any mail here at all. With two lists, something could be shared that was written from
 * what the other doesn't look for. What is held only while there is mail is asked here too.
 *
 * `contact-brief.ts` writes descriptions and reads this, so nothing here may import what writes a contact.
 */
import { and, eq, inArray, isNotNull, isNull, not, notInArray, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { actionItems, contactBriefs, contactChanges, contactMerges, contactOpportunities, contacts, duplicateSuggestions, emailEvents, events, interactions, radarOpportunities, reminders, userProjects } from "@/db/schema";
import { conversationsOf, mailReportedEvents, nameableEvents } from "@/lib/assistants/share-cards";
import { hasHeldFields, isMailConversation, loggedEventId, MAILBOX_CONTACT_SOURCES, mayNameEvent, OWN_SEND_ID_PREFIX, SHARED_STAMPS, type ConversationRow } from "@/lib/assistants/share-rules";
import { heldSaves } from "@/lib/assistants/share-saves";
import { FIELD_KEYS } from "@/lib/contact-fields";
import { MERGE_UNDONE } from "@/lib/duplicates";
import { isUuid } from "@/lib/input/ids";
import { cleanText } from "@/lib/input/text";
import { reportError } from "@/lib/report-error";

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

/** Whether any of these conversations is mail. */
export async function anyMail(userId: string, rows: readonly Origin[]): Promise<boolean> {
  const nameable = await nameableEvents(userId, rows.map(loggedEventId));
  return rows.some((row) => isMailConversation(row, nameable));
}

/** A change to someone's details that came out of mail, or doesn't say where from. */
const mailChange = or(isNull(contactChanges.source), notInArray(contactChanges.source, SHARED_STAMPS));

/** Whether there is any mail on the account, asked when something rests on it. */
export type AskMail = () => Promise<boolean>;

/** `AskMail` for one answer: read at most once, however often it is asked. A read that fails is a yes. */
export function askMail(userId: string): AskMail {
  let answer: Promise<boolean> | undefined;
  return () =>
    (answer ??= accountHasMail(userId).catch((err) => {
      reportError(err, { where: "accountHasMail", userId });
      return true;
    }));
}

/**
 * Whether there is any sign of mail on the account, in a fixed number of queries. A mailbox that was
 * never read leaves none. For an assistant's answer use `askMail`: a read that fails throws here.
 */
export async function accountHasMail(userId: string): Promise<boolean> {
  const db = await getDb();
  const stamp = (key: string) => sql`nullif(${contacts.fieldSources} -> ${key}::text ->> 's', '')`;
  const [read, written, changed, reminded, people, talks, found, opportunities] = await Promise.all([
    db.select({ id: emailEvents.id }).from(emailEvents).where(eq(emailEvents.userId, userId)).limit(1),
    // It outlives the mail it was written from.
    db.select({ id: userProjects.id }).from(userProjects).where(and(eq(userProjects.userId, userId), eq(userProjects.mailInInput, 1))).limit(1),
    db.select({ id: contactChanges.id }).from(contactChanges).where(and(eq(contactChanges.userId, userId), mailChange)).limit(1),
    db.select({ id: reminders.id }).from(reminders).where(and(eq(reminders.userId, userId), mailReminderSql)).limit(1),
    db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.userId, userId), or(inArray(contacts.source, [...MAILBOX_CONTACT_SOURCES]), ...FIELD_KEYS.map((key) => notInArray(stamp(key), SHARED_STAMPS)))))
      .limit(1),
    db.selectDistinct(origin).from(interactions).where(eq(interactions.userId, userId)),
    db.select({ id: events.id, discoveredVia: events.discoveredVia }).from(events).where(eq(events.userId, userId)),
    db.select({ id: contactOpportunities.id }).from(contactOpportunities).where(eq(contactOpportunities.userId, userId)),
  ]);
  if ([read, written, changed, reminded, people].some((rows) => rows.length) || found.some((event) => !mayNameEvent(event.discoveredVia))) return true;
  if ((await mailReportedEvents(userId, found.map((event) => event.id))).size || (await anyMail(userId, talks))) return true;
  // One can have been saved in the AI's words, or under a project's name, and both rest on this
  // answer. They are mail's only if there is mail besides them, so here there is taken to be none.
  return (await heldOpportunityIds(userId, opportunities.map((o) => o.id), async () => false)).size > 0;
}

/**
 * Whether any of these projects, given by their marks, was or may have been written from mail. One
 * with no mark, from before there were marks, may only where there is mail on the account.
 */
export async function anyHoldsMail(marks: readonly (number | null)[], hasMail: AskMail): Promise<boolean> {
  return marks.some((mark) => mark !== null && mark !== 0) || (marks.includes(null) && (await hasMail()));
}

/** `anyHoldsMail` for all the person's projects. One that isn't active counts: a card can still name it. */
export async function hasHeldProjects(userId: string, hasMail: AskMail = askMail(userId)): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .selectDistinct({ mark: userProjects.mailInInput })
    .from(userProjects)
    .where(and(eq(userProjects.userId, userId), sql`${userProjects.mailInInput} is distinct from 0`));
  return anyHoldsMail(rows.map((row) => row.mark), hasMail);
}

/**
 * These texts without the reasons of the person's Radar finds, where there is mail on the account. A
 * reason is the AI's, and saving a find copies it into a contact's notes or a reminder. The words
 * around it stay. Only an exact copy is known again, whatever became of the find.
 */
export async function withoutFindReasons(userId: string, texts: readonly (string | null)[], hasMail: AskMail = askMail(userId)): Promise<Array<string | null>> {
  if (!texts.some((text) => text?.trim())) return [...texts];
  const db = await getDb();
  const finds = await db.selectDistinct({ why: radarOpportunities.why }).from(radarOpportunities).where(and(eq(radarOpportunities.userId, userId), isNotNull(radarOpportunities.why)));
  // Cleaned as notes and reminders are when they are written. Longest first, since one can begin like another.
  const reasons = finds.map(({ why }) => cleanText(why ?? "", Infinity).trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  const hasOne = (text: string | null): text is string => text !== null && reasons.some((why) => text.includes(why));
  if (!texts.some(hasOne) || !(await hasMail())) return [...texts];
  return texts.map((text) => {
    if (!hasOne(text)) return text;
    const left = reasons.reduce((rest, why) => rest.replaceAll(why, ""), text);
    return left.replace(/\n{3,}/g, "\n\n").trim() || null;
  });
}

/** Which of these opportunities came out of mail, can't be traced, or can't be found. */
export function heldOpportunityIds(userId: string, ids: string[], hasMail: AskMail = askMail(userId)): Promise<Set<string>> {
  return heldSaves(userId, ids, {
    hasMail,
    heldProjects: () => hasHeldProjects(userId, hasMail),
    // Only the AI's words on the card it was saved from rest on this, and with mail they are held anyway.
    heldDescriptions: async (people) => ((await hasMail()) ? new Set(people) : descriptionsHeldBack(userId, people, async () => ({ people: new Set() }))),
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

/** Reads the list for these people, in a fixed number of queries however many they are. */
export async function mailAbout(userId: string, contactIds: readonly string[], hasMail?: AskMail): Promise<MailAbout> {
  const ids = [...new Set(contactIds.filter(isUuid))];
  if (!ids.length) return { people: new Set(contactIds), heldOpportunities: new Set(), clearOpportunities: new Set(), isMail: () => true, notMail: undefined };
  const db = await getDb();
  const [found, signatures, talks, tasks, reminded, opportunities] = await Promise.all([
    db.select({ id: contacts.id, source: contacts.source, fieldSources: contacts.fieldSources }).from(contacts).where(and(eq(contacts.userId, userId), inArray(contacts.id, ids))),
    // A detail read out of mail and typed over since. The log is older than that reading, so it has them all.
    db
      .selectDistinct({ contactId: contactChanges.contactId })
      .from(contactChanges)
      .where(and(eq(contactChanges.userId, userId), inArray(contactChanges.contactId, ids), mailChange)),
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
    heldOpportunityIds(userId, opportunities.map((o) => o.id), hasMail),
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
 *   it was written from, to another person, and leaves most of the signs of mail behind.
 *
 * Ask this before reading a description. A new one, marked, can be written between the two, and
 * the old words would go out under its mark. `mail` gives the list for these people, for a caller
 * that has read it already.
 */
export async function descriptionsHeldBack(
  userId: string,
  contactIds: readonly string[],
  mail: (ids: readonly string[]) => Promise<Pick<MailAbout, "people">> = (ids) => mailAbout(userId, ids)
): Promise<Set<string>> {
  if (!contactIds.length) return new Set();
  const db = await getDb();
  const rows = await db
    .select({
      id: contacts.id,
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
  return new Set(unmarked.filter((id) => people.has(id) || merged.has(id) || undone.has(id) || named.get(id)?.some((conversation) => !still.has(conversation))));
}

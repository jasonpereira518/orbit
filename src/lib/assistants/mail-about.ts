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
import { hasHeldFields, isEmail, isMailConversation, loggedEventId, MAILBOX_CONTACT_SOURCES, mayNameEvent, OWN_SEND_ID_PREFIX, SHARED_STAMPS, type ConversationRow } from "@/lib/assistants/share-rules";
import { anySavedFromMail, heldSaves } from "@/lib/assistants/share-saves";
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
 * Whether any of these conversations is mail. One logged from an event no longer on file may be, and
 * counts only where there is mail on the account. An event on file that may not be named is a sign
 * of that by itself.
 */
export async function anyMail(userId: string, rows: readonly Origin[], hasMail: AskMail): Promise<boolean> {
  if (rows.some((row) => isEmail(row))) return true;
  const from = rows.map(loggedEventId);
  const nameable = await nameableEvents(userId, from);
  return from.some((event) => event !== null && !nameable.has(event)) && (await hasMail());
}

/**
 * Whether there is any sign of mail on the account, in a fixed number of queries. A mailbox that was
 * never read leaves none. A conversation logged from an event since deleted isn't one either, though
 * it stays held: the event can have been the owner's own. For an assistant's answer use `askMail`: a
 * read that fails throws here.
 */
export async function accountHasMail(userId: string): Promise<boolean> {
  const db = await getDb();
  const stamp = (key: string) => sql`nullif(${contacts.fieldSources} -> ${key}::text ->> 's', '')`;
  const [read, written, changed, reminded, people, talks, found, saved] = await Promise.all([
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
    anySavedFromMail(userId),
  ]);
  if (saved || [read, written, changed, reminded, people].some((rows) => rows.length)) return true;
  if (talks.some((row) => isEmail(row)) || found.some((event) => !mayNameEvent(event.discoveredVia))) return true;
  return (await mailReportedEvents(userId, found.map((event) => event.id))).size > 0;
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

/** A letter, with its accents, or a digit. An apostrophe or a hyphen between two of them is part of the word. */
const IN_WORD = "[\\p{L}\\p{M}\\p{N}]";
/** Finds a reason wherever it stands by itself, and not as part of a longer word: "Founder" isn't in "Founders". */
function wholeWords(reason: string): RegExp {
  const at = (edge: string) => new RegExp(edge, "u").test(reason);
  const [before, after] = [at(`^${IN_WORD}`) ? `(?<!${IN_WORD}['’-]?)` : "", at(`${IN_WORD}$`) ? `(?!['’-]?${IN_WORD})` : ""];
  return new RegExp(`${before}${reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${after}`, "gu");
}

/** Takes the reasons of the person's Radar finds out of a text. One that holds none comes back as it was. */
async function reasonCutter(userId: string): Promise<(text: string) => string> {
  const db = await getDb();
  const finds = await db.selectDistinct({ why: radarOpportunities.why }).from(radarOpportunities).where(and(eq(radarOpportunities.userId, userId), isNotNull(radarOpportunities.why)));
  // Cleaned as notes and reminders are when they are written. Longest first, since one can begin like another.
  const reasons = finds.map(({ why }) => cleanText(why ?? "", Infinity).trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  return (text) => reasons.reduce((rest, why) => (rest.includes(why) ? rest.replace(wholeWords(why), "") : rest), text);
}

/**
 * These texts without the reasons of the person's Radar finds, where there is mail on the account. A
 * reason is the AI's, and saving a find copies it into a contact's notes or a reminder. The words
 * around it stay. Only an exact copy is known again, whatever became of the find.
 */
export async function withoutFindReasons(userId: string, texts: readonly (string | null)[], hasMail: AskMail = askMail(userId)): Promise<Array<string | null>> {
  if (!texts.some((text) => text?.trim())) return [...texts];
  const cut = await reasonCutter(userId);
  const left = texts.map((text) => text && cut(text));
  if (left.every((text, i) => text === texts[i]) || !(await hasMail())) return [...texts];
  return left.map((text, i) => (text === null || text === texts[i] ? text : text.replace(/\n{3,}/g, "\n\n").trim() || null));
}

/**
 * Of these people, whoever was saved from a Radar find, or has a find's reason in their notes, where
 * there is mail on the account. Notes used to go into a description's prompt with the reason in them.
 */
async function savedFromFinds(userId: string, people: ReadonlyArray<{ id: string; source: string | null; notes: string | null }>, hasMail: AskMail): Promise<Set<string>> {
  const cut = people.some((person) => person.source !== "radar" && person.notes?.trim()) ? await reasonCutter(userId) : null;
  const found = people.filter(({ source, notes }) => source === "radar" || (notes && cut && cut(notes) !== notes));
  return new Set(found.length && (await hasMail()) ? found.map((person) => person.id) : []);
}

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

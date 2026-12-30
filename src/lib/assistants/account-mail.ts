/**
 * Whether there is any mail on an account, and which of its projects may have been written from
 * some. What counts as mail here is what `mail-about.ts` looks for on one person: a new sign goes
 * into both.
 *
 * `contact-brief.ts` writes descriptions and reads this, so nothing here may import what writes a contact.
 */
import { and, eq, inArray, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { contactChanges, contacts, emailEvents, events, interactions, reminders, userProjects } from "@/db/schema";
import { mailReportedEvents, nameableEvents } from "@/lib/assistants/share-cards";
import { APPROVED_SEND_ID_PREFIX, isEmail, loggedEventId, MAILBOX_CONTACT_SOURCES, mayNameEvent, OWN_SEND_ID_PREFIX, SENT_LINE, SHARED_STAMPS, TAKEN_SUBJECT, type ConversationRow } from "@/lib/assistants/share-rules";
import { anySavedFromMail } from "@/lib/assistants/share-saves";
import { FIELD_KEYS } from "@/lib/contact-fields";
import { reportError } from "@/lib/report-error";

/** `isMailReminder` in a query, so a search never matches words the answer leaves out. */
export const mailReminderSql: SQL<boolean> = sql<boolean>`coalesce(
  ${reminders.createdBy} = 'ai' and ${reminders.reminderType} = 'ai_suggested' and ${reminders.origin} = 'implied'
  and ${reminders.itemHash} <> '' and ${reminders.noteBatchId} is null and ${reminders.sourceInteractionId} is null and ${reminders.importId} is null,
  false)`;

export type Origin = Omit<ConversationRow, "rawNotes">;

/** All the rules read of `external_id`: that Orbit sent it, or the event it was logged from. */
export const originId = sql<string | null>`case when starts_with(${interactions.externalId}, ${OWN_SEND_ID_PREFIX}) or (starts_with(${interactions.externalId}, ${APPROVED_SEND_ID_PREFIX}) and ${interactions.aiSummary} <> '') then ${OWN_SEND_ID_PREFIX}::text else substring(${interactions.externalId} from '^evt:[^:]+') end`;
/** All they read of `ai_summary`: that it is Orbit's line about a new message. `smoke-assistant-cards` holds this and `textClassOf` equal. */
export const sentLine = sql<string | null>`case when starts_with(${interactions.aiSummary}, ${SENT_LINE}) and substr(${interactions.aiSummary}, ${SENT_LINE.length + 1}::int) !~* ${TAKEN_SUBJECT} then ${SENT_LINE}::text end`;
/** Where a conversation came from. The rules answer alike for every row that has these the same. */
export const origin = { interactionType: interactions.interactionType, source: interactions.source, direction: sql<null>`null`, externalId: originId, aiSummary: sentLine };

/** A change to someone's details that came out of mail, or doesn't say where from. */
export const mailChange = or(isNull(contactChanges.source), notInArray(contactChanges.source, SHARED_STAMPS));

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

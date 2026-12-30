/**
 * What Claude and ChatGPT may see, where deciding it takes a read. What a value's origin means
 * is decided in `share-rules.ts`, and a Radar card's lines in `share-cards.ts`; this looks the
 * origin up, one query per table for a whole answer.
 *
 * The rules hold for a connected assistant. Orbit's own chat and `/api/v1` see everything, so a
 * tool picks through `peopleFor` and `fieldsFor`, which hold back for any surface but chat.
 */
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { contactOpportunities, contacts, events, radarOpportunities, recommendations, reminders } from "@/db/schema";
import { conversationsOf, judgeCards, mailReportedEvents, mayRepeat, nameableEvents, type RadarCard } from "@/lib/assistants/share-cards";
import {
  cardTouchesMail,
  HELD_EVENT_TITLE,
  isMailRecruiter,
  isMailReminder,
  loggedEventId,
  MAIL_REMINDER_WORDS,
  MAILBOX_CONTACT_SOURCES,
  mayNameEvent,
  sharedFields,
  sharedJobSignal,
  sharedSummary,
  SHARED_STAMPS,
  unstampedIsHeld,
  type ConversationRow,
  type PersonRow,
} from "@/lib/assistants/share-rules";
import { asStored, FIELD_KEYS, type FieldColumn } from "@/lib/contact-fields";
import { JOB_CHANGE_SUGGESTION_TYPE } from "@/lib/job-changes";
import { JOB_SIGNAL_SUGGESTION_TYPE } from "@/lib/jobs/matcher";
import { isUuid } from "@/lib/input/ids";
import { followUpDetail } from "@/lib/notification-panel";
import { savedCardLabel, type RadarEvidence } from "@/lib/radar/types";
import { HELD_BACK_WHY, type HeldBack, type ToolSurface } from "@/lib/tools/registry";

/** What may be shown, and how many of the rows that answered the question may not. */
export type Shared<T> = { shown: T[]; heldBack: number };

function split<T>(rows: readonly T[], mayShow: (row: T) => boolean): Shared<T> {
  const shown = rows.filter(mayShow);
  return { shown, heldBack: rows.length - shown.length };
}

/** A list with one last item saying how many rows were left out, when any were. */
export function withHeldBack<T>(rows: readonly T[], heldBack: number, why: HeldBack["why"] = HELD_BACK_WHY): Array<T | HeldBack> {
  return heldBack > 0 ? [...rows, { heldBack, why }] : [...rows];
}

/* ------------------------------------------------------------------ people ----- */

/** Someone who can't be found: nothing says where their details came from, so all are held. */
const UNKNOWN_PERSON = { source: MAILBOX_CONTACT_SOURCES[0], fieldSources: null };

/**
 * The same rows with the fields read out of mail blank (`sharedFields`). `idOf` names the
 * contact a row is about, for rows with an id of their own.
 */
export async function sharedPeople<T extends object>(
  userId: string,
  people: readonly T[],
  idOf: (person: T) => string | null = (person: { id?: string }) => person.id ?? null
): Promise<T[]> {
  const ids = [...new Set(people.map(idOf).filter((id): id is string => Boolean(id)))];
  const db = await getDb();
  const rows = ids.length
    ? await db.query.contacts.findMany({
        where: and(eq(contacts.userId, userId), inArray(contacts.id, ids)),
        columns: { id: true, source: true, fieldSources: true },
      })
    : [];
  const origins = new Map(rows.map((r) => [r.id, r]));
  return people.map((person) => {
    const { source, fieldSources } = origins.get(idOf(person) ?? "") ?? UNKNOWN_PERSON;
    // Only the fields go through the rule: the row may have a `source` of its own.
    const fields = Object.fromEntries(FIELD_KEYS.filter((k) => k in person).map((k) => [k, person[k as keyof T]]));
    const shown: Partial<PersonRow> = sharedFields({ ...fields, source, fieldSources });
    delete shown.source;
    delete shown.fieldSources;
    return { ...person, ...shown };
  });
}

const listOf = (values: readonly string[]) => sql.join(values.map((v) => sql`${v}`), sql`, `);

/**
 * `sharedFields` inside a query, so a filter, a group or a limit never rests on a held value.
 * `smoke-assistant-people` holds the two equal.
 */
export const sharedColumn: FieldColumn = (key, value, person = "contacts") => {
  const table = sql.identifier(person);
  const stamp = sql`nullif(${table}.field_sources -> ${key}::text ->> 's', '')`;
  const heldFrom = MAILBOX_CONTACT_SOURCES.filter((source) => unstampedIsHeld(source, key));
  const unstamped = heldFrom.length ? sql`case when ${table}.source in (${listOf(heldFrom)}) then null else ${value} end` : value;
  return sql`(case when ${stamp} is null then ${unstamped} when ${stamp} in (${listOf(SHARED_STAMPS)}) then ${value} end)`;
};

/** People as this surface may see them. */
export async function peopleFor<T extends object>(
  surface: ToolSurface,
  userId: string,
  people: readonly T[],
  idOf?: (person: T) => string | null
): Promise<T[]> {
  return surface === "chat" ? [...people] : sharedPeople(userId, people, idOf);
}

/** The same choice for a reader that takes a `FieldColumn`. */
export const fieldsFor = (surface: ToolSurface): FieldColumn => (surface === "chat" ? asStored : sharedColumn);

/* ---------------------------------------------------------------- the bell ----- */

type BellItem = {
  kind: string;
  reminderId?: string;
  title: string;
  body: string | null;
  contactId?: string | null;
  suggestionType?: string;
  contactTitle?: string | null;
  company?: string | null;
};

/** Notification rows about a reminder or a person's details, in words that may be shared. */
export async function sharedBellItems<T extends BellItem>(userId: string, listed: readonly T[]): Promise<T[]> {
  const due = listed.filter((item) => item.kind === "reminder");
  const words = await sharedReminders(userId, due.map((item) => ({ item, title: item.title, description: item.body })), (r) => r.item.reminderId ?? null);
  const said = new Map(words.map((r) => [r.item, { title: r.title, body: r.description }]));
  const items = listed.map((item) => ({ ...item, ...said.get(item) }));
  const ids = [...new Set(items.flatMap((item) => item.contactId ?? []))];
  const db = await getDb();
  const rows = ids.length
    ? await db.query.contacts.findMany({
        where: and(eq(contacts.userId, userId), inArray(contacts.id, ids)),
        columns: { id: true, fullName: true, preferredName: true, title: true, company: true, source: true, fieldSources: true },
      })
    : [];
  const people = new Map(rows.map((r) => [r.id, sharedFields(r)]));
  return items.map((item) => {
    const person = people.get(item.contactId ?? "");
    const [title, company] = [person?.title ?? null, person?.company ?? null];
    if (item.kind === "follow_up") return { ...item, contactTitle: title, company, body: followUpDetail(title, company) };
    if (item.suggestionType === JOB_CHANGE_SUGGESTION_TYPE) return { ...item, body: "A good moment to congratulate them." };
    if (item.suggestionType !== JOB_SIGNAL_SUGGESTION_TYPE) return item;
    return { ...item, ...sharedJobSignal(item, { name: person?.preferredName?.trim() || person?.fullName || "someone you know", company }) };
  });
}

/* --------------------------------------------------------------- reminders ----- */

/** `isMailReminder` in a query, so a search never matches words the answer leaves out. */
export const mailReminderSql: SQL<boolean> = sql<boolean>`coalesce(
  ${reminders.createdBy} = 'ai' and ${reminders.reminderType} = 'ai_suggested' and ${reminders.origin} = 'implied'
  and ${reminders.itemHash} <> '' and ${reminders.noteBatchId} is null and ${reminders.sourceInteractionId} is null and ${reminders.importId} is null,
  false)`;

/** Reminders with the words of one made from an email replaced. One that can't be found is held too. */
export async function sharedReminders<T extends { title: string; description: string | null }>(
  userId: string,
  rows: readonly T[],
  idOf: (row: T) => string | null
): Promise<T[]> {
  const ids = [...new Set(rows.map(idOf).filter(isUuid))];
  const db = await getDb();
  const stored = ids.length
    ? await db.query.reminders.findMany({
        where: and(eq(reminders.userId, userId), inArray(reminders.id, ids)),
        columns: {
          id: true, title: true, description: true, createdBy: true, reminderType: true, origin: true,
          itemHash: true, noteBatchId: true, sourceInteractionId: true, importId: true,
        },
      })
    : [];
  const own = new Set(stored.filter((r) => !isMailReminder(r)).map((r) => r.id));
  return rows.map((row) => (own.has(idOf(row) ?? "") ? row : { ...row, ...MAIL_REMINDER_WORDS }));
}

/* ------------------------------------------------------- events, recruiters ----- */

export const splitEvents = <T extends { discoveredVia: string | null }>(rows: readonly T[]): Shared<T> => split(rows, (e) => mayNameEvent(e.discoveredVia));

/** An event asked for by id: its date and its roster stay, its title may not. */
export const eventTitleFor = (surface: ToolSurface, event: { title: string; discoveredVia: string | null }): string =>
  surface === "chat" || mayNameEvent(event.discoveredVia) ? event.title : HELD_EVENT_TITLE;

/** Events without their venue, city and link where an email has reported them. Their title and date stay. */
export async function placesFor<T extends { id: string; venue: string | null; city: string | null; url: string | null }>(
  surface: ToolSurface,
  userId: string,
  rows: readonly T[]
): Promise<T[]> {
  if (surface === "chat") return [...rows];
  const reported = await mailReportedEvents(userId, rows.map((e) => e.id));
  return rows.map((e) => (reported.has(e.id) ? { ...e, venue: null, city: null, url: null } : e));
}

/**
 * `sharedSummary` for this account's conversations. One logged from an event has the event's
 * title as its words, so it is told only when that event may be named.
 */
export async function summariesFor(userId: string): Promise<(row: ConversationRow) => string | null> {
  const db = await getDb();
  const rows = await db.select({ id: events.id, discoveredVia: events.discoveredVia }).from(events).where(eq(events.userId, userId));
  const nameable = new Set(splitEvents(rows).shown.map((e) => e.id));
  return (row) => {
    const event = loggedEventId(row);
    return event === null || nameable.has(event) ? sharedSummary(row) : null;
  };
}

/** Recruiters found in the mailbox are left out, unless the person has them as a contact. */
export function splitRecruiters<T extends { source: string; contactId: string | null }>(rows: readonly T[]): Shared<T> {
  return split(rows, (r) => Boolean(r.contactId) || !isMailRecruiter(r.source));
}

/* --------------------------------------------------- Radar, opportunities ----- */

/** Radar cards that may be shown, without the lines and the AI's words that may not. */
export async function sharedCards<T extends RadarCard>(userId: string, cards: readonly T[]): Promise<Shared<T>> {
  const shown = (await judgeCards(userId, cards, heldOpportunityIds)).filter((card) => card !== null);
  return { shown, heldBack: cards.length - shown.length };
}

const findIsShared = (find: { evidence: RadarEvidence[] }) => !cardTouchesMail({ reasons: [], evidence: find.evidence });
export const splitFinds = <T extends { evidence: RadarEvidence[] }>(finds: readonly T[]): Shared<T> => split(finds, findIsShared);

/** A card can be about an opportunity that was itself saved from a card. Past this many, held. */
const MAX_SAVES = 4;

/** Which of these opportunities came out of mail, can't be traced, or can't be found. */
export async function heldOpportunityIds(userId: string, ids: string[]): Promise<Set<string>> {
  return heldSaves(userId, ids, MAX_SAVES);
}

async function heldSaves(userId: string, ids: string[], savesLeft: number): Promise<Set<string>> {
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
  const sharedSaves = await sharedSaveHashes(userId, untraced.map((r) => r.itemHash!), savesLeft);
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

/** Of these hashes, those `trackRadarOpportunityForUser` made from a card or find that may be shared. */
async function sharedSaveHashes(userId: string, hashes: string[], savesLeft: number): Promise<Set<string>> {
  if (!hashes.length) return new Set();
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
  const judged = await judgeCards(userId, cards, (user, ids) => heldSaves(user, ids, savesLeft - 1));
  // Saved in the card's stored words, so it clears only while those words are still on the card.
  const same = cards.filter((card, i) => judged[i] && savedCardLabel(judged[i]) === savedCardLabel(card));
  return new Set([...same, ...splitFinds(finds).shown].map((row) => row.hash));
}

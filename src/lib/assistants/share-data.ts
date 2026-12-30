/**
 * What Claude and ChatGPT may see, where deciding it takes a read. What a value's origin means
 * is decided in `share-rules.ts`; this looks the origin up, one query per answer.
 *
 * The rules hold for a connected assistant. Orbit's own chat and `/api/v1` see everything, so a
 * tool picks through `peopleFor` and `fieldsFor`, which hold back for any surface but chat.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts } from "@/db/schema";
import { MAILBOX_CONTACT_SOURCES, sharedFields, sharedJobSignal, SHARED_STAMPS, unstampedIsHeld, type PersonRow } from "@/lib/assistants/share-rules";
import { asStored, FIELD_KEYS, type FieldColumn } from "@/lib/contact-fields";
import { JOB_CHANGE_SUGGESTION_TYPE } from "@/lib/job-changes";
import { JOB_SIGNAL_SUGGESTION_TYPE } from "@/lib/jobs/matcher";
import { followUpDetail } from "@/lib/notification-panel";
import type { ToolSurface } from "@/lib/tools/registry";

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
  title: string;
  body: string | null;
  contactId?: string | null;
  suggestionType?: string;
  contactTitle?: string | null;
  company?: string | null;
};

/** Notification rows whose words were written from a person's details, in words that may be shared. */
export async function sharedBellItems<T extends BellItem>(userId: string, items: readonly T[]): Promise<T[]> {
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

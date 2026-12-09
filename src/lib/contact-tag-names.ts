import { asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts, contactTags, tags as tagsTable } from "@/db/schema";

/**
 * Every tag name on every one of a user's contacts, as ONE grouped read.
 *
 * The alternative — Drizzle's `with: { contactTags: { with: { tag: true } } }` on a whole-
 * network scan — compiles to a correlated aggregate per contact: 100,000 subplan loops and
 * 2.6 s of a 2.7 s statement at 100k contacts. Whole-network readers (the constellation and
 * the closeness build) take this map and merge it in JS instead.
 *
 * Within a contact, names come in the order the tags were added: contact_tags rows are
 * inserted and deleted, never updated, so physical order is insertion order — the order the
 * per-contact lookup returned on small networks.
 */
export async function loadTagNamesByContact(userId: string): Promise<Map<string, string[]>> {
  const db = await getDb();
  const rows = await db
    .select({ contactId: contactTags.contactId, name: tagsTable.name })
    .from(contactTags)
    .innerJoin(contacts, eq(contacts.id, contactTags.contactId))
    .innerJoin(tagsTable, eq(tagsTable.id, contactTags.tagId))
    .where(eq(contacts.userId, userId))
    .orderBy(asc(contactTags.contactId), sql`contact_tags.ctid`);
  const byContact = new Map<string, string[]>();
  for (const r of rows) {
    const list = byContact.get(r.contactId);
    if (list) list.push(r.name);
    else byContact.set(r.contactId, [r.name]);
  }
  return byContact;
}

/** The `{ tag: { name } }[]` shape the closeness cohort rows carry. */
export function asContactTags(names: string[] | undefined): Array<{ tag: { name: string } }> {
  return (names ?? []).map((name) => ({ tag: { name } }));
}

import { and, eq, inArray } from "drizzle-orm";

import { getDb } from "@/db";
import { contacts, type ChatRecommendation } from "@/db/schema";
import type { StoredProposedAction } from "@/lib/chat-proposed-actions";
import { draftContactIdsIn } from "@/lib/chat-draft-block";
import type { CardPerson } from "@/lib/chat-card-data";
import { peopleIdsIn } from "@/lib/chat-directives";
import { clientAvatarUrlSql } from "@/lib/contact-avatar-sql";
import { isUuid } from "@/lib/input/ids";

/**
 * Who a saved chat's cards are about, as they are today. A live answer streams each person's
 * title, company and photo; none of that is stored, so a reopened chat reads it again here, in
 * one query for the whole thread. The user's own contacts only: an id that is not theirs (or
 * was deleted) is simply absent.
 */
export async function loadCardPeople(
  userId: string,
  messages: ReadonlyArray<{
    role: string;
    content: string;
    recommendations?: ChatRecommendation[] | null;
    proposedActions?: StoredProposedAction[] | null;
  }>
): Promise<Record<string, CardPerson>> {
  const ids = new Set<string>();
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const id of [...peopleIdsIn(m.content), ...draftContactIdsIn(m.content)]) ids.add(id);
    for (const r of m.recommendations ?? []) if (r.contact_id) ids.add(r.contact_id);
    for (const a of m.proposedActions ?? []) if (a.contactId) ids.add(a.contactId);
  }
  // Directive ids are the model's text: one that is not a uuid would fail the whole query.
  const wanted = [...ids].filter(isUuid);
  if (!wanted.length) return {};
  const db = await getDb();
  const rows = await db
    .select({
      id: contacts.id,
      fullName: contacts.fullName,
      preferredName: contacts.preferredName,
      title: contacts.title,
      company: contacts.company,
      photoUrl: clientAvatarUrlSql.as("photo_url"),
    })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), inArray(contacts.id, wanted)));
  return Object.fromEntries(
    rows.map((r) => [r.id, { name: r.preferredName || r.fullName, title: r.title, company: r.company, photoUrl: r.photoUrl }])
  );
}

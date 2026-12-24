/**
 * The snippet behind a `[eN]` citation that points at an email event, read live and scoped to
 * the user. `getEvidenceSnippet` (the server action in `src/actions/chat.ts`) calls this for
 * that kind and handles the others itself. It is separate so the smoke can drive it without a
 * session.
 *
 * The ledger stores references and revision metadata. Recheck access and
 * staleness on every read before returning any source text.
 *
 * ## An email event is only shown while the feature is on
 *
 * Switching Email insights off removes the mail from chat search, and a citation in an older
 * answer must not keep showing it. The read joins the account's opt-in, and a dismissed event
 * or one of kind `other` reads as removed, exactly as search treats them.
 */
import { and, eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { getDb, rowsOf } from "@/db";
import { contacts, memoryChunks, contactOpportunities } from "@/db/schema";
import { memorySourceHashSql } from "./memory-chunks";
import type { HistoricalSource, PassageLocation } from "./chat-evidence";
import type { EvidenceSource } from "@/lib/chat-evidence";

const SNIPPET_CHARS = 600;

export function profileRevision(c: {
  fullName: string; company: string | null; title: string | null; school: string | null;
  location: string | null; notes: string | null; aiSummary: string | null; keyFacts: string[] | null;
}) {
  return createHash("sha256").update(JSON.stringify([
    c.fullName,c.company,c.title,c.school,c.location,c.notes,c.aiSummary,c.keyFacts ?? [],
  ])).digest("hex");
}

/** No cached excerpts. Recheck ownership, edits and both ends of a comparison. */
export async function loadHistoricalSnippet(userId: string, source: HistoricalSource) {
  const missing = { found: false as const };
  const db = await getDb();
  const rows = rowsOf<{
    id: string; contact_id: string | null; full_name: string | null; source_key: string; source_kind: string;
    facts: Record<string,unknown>; origin: string; effective_at: string; observed_at: string;
  }>(await db.execute(sql`
    select h.*, c.full_name from knowledge_history h
    left join contacts c on c.user_id=h.user_id and c.id=h.contact_id
    where h.user_id=${userId} and h.id in (${source.sourceId}::uuid,${source.previousId ?? null}::uuid)
      and h.contact_id is not distinct from ${source.contactId}::uuid
      and (h.contact_id is null or c.id is not null)
      and not exists (select from strategy_decisions d where d.user_id=h.user_id and d.subject=h.source_key
        and (d.decision='forgotten' or (h.source_kind='user_projects' and d.decision in ('edited','ended','rejected'))))
      and (h.evidence_id is null or exists (select from interactions i where i.user_id=h.user_id
        and i.id=h.evidence_id and i.contact_id=h.contact_id and h.evidence_revision=${memorySourceHashSql("i")}))
  `));
  const now = rows.find(r => r.id === source.sourceId);
  const then = rows.find(r => r.id === source.previousId);
  if (!now || (source.previousId && (!then || then.source_key !== now.source_key || then.source_kind !== now.source_kind))) return missing;
  const date = (v: string) => new Date(v).toISOString().slice(0,10);
  const describe = (r: typeof now) => {
    const fields = Object.entries(r.facts).filter(([k,v]) => v != null && (!source.field || source.field === k));
    const facts = fields.map(([k,v]) => k.replaceAll("_"," ") + " — " + (typeof v === "object" ? JSON.stringify(v) : String(v)));
    return date(r.effective_at) + " · " + facts.join(", ");
  };
  return {
    found: true as const, kind: "history" as const, contactId: now.contact_id, contactName: now.full_name ?? "Your history",
    date: date(now.observed_at), origin: now.origin, record: now.source_kind.replaceAll("_"," "),
    snippet: (then ? describe(then) + " → " + describe(now) : describe(now)).slice(0,SNIPPET_CHARS),
  };
}

export async function resolvePassage(userId: string, sourceId: string, contactId: string,
  revision: string, body: string, location: PassageLocation) {
  if (location.revision !== revision) return null;
  const db = await getDb();
  if (location.chunkHash) {
    // Rechunking can move an unchanged passage. Resolve by content rather
    // than trusting an old ordinal to still contain the cited passage.
    const [chunk] = await db.select({content: memoryChunks.content}).from(memoryChunks).where(and(
      eq(memoryChunks.userId,userId),eq(memoryChunks.sourceId,sourceId),
      eq(memoryChunks.sourceKind,"interaction"),eq(memoryChunks.contactId,contactId),
      eq(memoryChunks.sourceHash,revision),eq(memoryChunks.contentHash,location.chunkHash)
    )).limit(1);
    if (!chunk) return null;
    body = chunk.content;
  }
  const text = body.slice(location.start,location.start + Math.min(SNIPPET_CHARS,location.length));
  if (!text) return null;
  if (location.path) {
    const path = location.path;
    const [current] = rowsOf<{full_name:string;company:string}>(await db.execute(sql`
      select c.full_name,c.company from interaction_mentions m
      join contacts c on c.user_id=m.user_id and c.id=m.contact_id
      join interactions i on i.user_id=m.user_id and i.contact_id=c.id
      join contact_opportunities o on o.user_id=m.user_id and o.source_interaction_id=m.interaction_id
      where m.user_id=${userId} and m.id=${path.mentionId}::uuid and m.contact_id=${path.destinationId}::uuid
        and m.interaction_id=${sourceId}::uuid and m.matched_by in ('exact_name','name_company','user_pick','decision')
        and position(lower(m.mention_text) in lower(o.source_excerpt))>0
        and md5(lower(trim(c.company)))=${path.employerRevision}
        and i.id=${path.proofId}::uuid and ${memorySourceHashSql("i")}=${path.proofRevision}
        and o.id=${location.opportunityId ?? null}::uuid and o.contact_id=${contactId}::uuid
        and o.direction='they_offer' and o.status in ('open','in_progress')
        and (o.due_date is null or o.due_date > now())
    `));
    if (!current) return null;
    return "Introduction to " + current.full_name + " · " + current.company + "\n" + text;
  }
  if (location.opportunityId) {
    const [o] = await db.select({status:contactOpportunities.status,due:contactOpportunities.dueDate,
      direction:contactOpportunities.direction}).from(contactOpportunities).where(and(
        eq(contactOpportunities.id,location.opportunityId),eq(contactOpportunities.userId,userId),
        eq(contactOpportunities.contactId,contactId),eq(contactOpportunities.sourceInteractionId,sourceId)));
    if (!o) return null;
    const status = o.due && o.due < new Date() ? "expired" : o.status;
    return "Current status — " + status + (o.direction ? " · "+o.direction.replaceAll("_"," ") : "") + "\n" + text;
  }
  return text;
}

export type EmailEventSnippet =
  | { found: false }
  | {
      found: true;
      kind: "email_event";
      contactId: string | null;
      contactName: string | null;
      date: string;
      /** The model's one-line summary of the email. */
      snippet: string;
      /** The short quote copied from the mail as evidence, or null. */
      quote: string | null;
    };

type EmailEventRow = { summary: string; evidence_quote: string; occurred_at: string | Date; contact_id: string | null };

export async function loadEmailEventSnippet(
  userId: string,
  source: Extract<EvidenceSource, { kind: "email_event" }>
): Promise<EmailEventSnippet> {
  const db = await getDb();
  let row: EmailEventRow | undefined;
  try {
    [row] = rowsOf<EmailEventRow>(
      await db.execute(sql`
        select e.summary, e.evidence_quote, e.occurred_at,
               (select m.contact_id
                  from memory_chunks m
                 where m.user_id = ${userId} and m.source_kind = 'email_event' and m.source_id = e.id
                 order by m.chunk_index
                 limit 1) as contact_id
          from email_events e
          join user_settings s on s.user_id = e.user_id and s.email_intel_enabled = 1
         where e.id = ${source.sourceId}::uuid
           and e.user_id = ${userId}
           ${source.revision ? sql`and (floor(extract(epoch from e.updated_at)*1000000))::bigint::text = ${source.revision}` : sql``}
           and e.dismissed_at is null
           and e.kind <> 'other'
      `)
    );
  } catch {
    // A stored id that is not a uuid cannot be a live event.
    return { found: false };
  }
  if (!row) return { found: false };
  const contact = row.contact_id
    ? await db.query.contacts.findFirst({
        where: and(eq(contacts.id, row.contact_id), eq(contacts.userId, userId)),
        columns: { id: true, fullName: true, preferredName: true },
      })
    : undefined;
  return {
    found: true,
    kind: "email_event",
    contactId: contact?.id ?? null,
    contactName: contact ? contact.preferredName || contact.fullName : null,
    date: new Date(row.occurred_at).toISOString().slice(0, 10),
    snippet: row.summary.trim().slice(0, SNIPPET_CHARS),
    quote: row.evidence_quote.trim() ? row.evidence_quote.trim().slice(0, 240) : null,
  };
}

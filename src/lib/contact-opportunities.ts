/**
 * Reading and writing typed opportunities, and keeping the legacy mirror in step.
 *
 * Auth-free, like `note-batch-save.ts` next door, so `scripts/smoke-opportunities.ts` can
 * drive it against PGlite; `src/actions/opportunities.ts` is the thin `"use server"` wrapper
 * that adds `requireUserId()`.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { sha256Hex } from "@/lib/crypto";
import { getDb } from "@/db";
import { contactOpportunities, contacts, interactions, noteBatches, type ContactOpportunity } from "@/db/schema";
import { UserFacingError } from "@/lib/errors";
import { isUuid } from "@/lib/input/ids";
import {
  OPEN_OPPORTUNITY_STATUSES,
  looksLikeReferral,
  normalizeOpportunityDirection,
  normalizeOpportunityKind,
  normalizeOpportunityLabel,
  normalizeOpportunityStatus,
  opportunityMirrorLabels,
  type OpportunityKind,
} from "@/lib/opportunity-kinds";
import { markProjectsBeforeMailGoes } from "@/lib/projects/store";
import { isoDayToLocalNoon } from "@/lib/suggested-reminder-utils";

/**
 * Idempotency for opportunities written by a note paste.
 *
 * Mirrors `buildSuggestionItemHash`, but keyed on the CONTACT and KIND rather than a due
 * date: an opportunity has no date to key on and often no date at all, whereas the same
 * note re-pasted for the same person naming the same thing is unambiguously the same row.
 * Re-pasting a note to fix a typo must not duplicate somebody's pipeline.
 */
export function buildOpportunityItemHash(
  sourceHash: string,
  contactId: string,
  kind: string,
  label: string
): string {
  return sha256Hex(`${sourceHash}|${contactId}|${kind}|${label.trim().toLowerCase()}`);
}

/**
 * Rewrite `contacts.opportunities` from the live rows.
 *
 * **This is the ONLY writer of that column** (with its set-based form,
 * `syncContactOpportunityMirrors`). Every path that touches an opportunity calls one of them
 * afterwards — the capture save, undo, and each of the CRUD actions.
 *
 * The column is kept because four readers predate this table and none of them should have to
 * join to stay working: `conversation-starters.ts` (which already turns an opportunity into
 * "you flagged X — still on the table?"), the contact embedding in `search.ts`, the browser
 * extension's contact panel, and the admin read-only view.
 *
 * DERIVED, never appended. It used to be written directly by the capture save, which passed
 * the whole array to `updateContactForUser` — an outright overwrite — so a second note about
 * the same person deleted the first note's opportunities without a trace. Deriving makes that
 * class of bug unreachable: there is one statement, and it always reflects the rows.
 *
 * Also stamps `embeddingStaleAt`, because `buildContactEmbeddingContent` reads this column
 * and a stale embedding would keep answering searches with opportunities that are closed.
 */
export async function syncContactOpportunityMirror(
  userId: string,
  contactId: string
): Promise<string[]> {
  const db = await getDb();
  const rows = await db
    .select({
      kind: contactOpportunities.kind,
      label: contactOpportunities.label,
      status: contactOpportunities.status,
    })
    .from(contactOpportunities)
    .where(
      and(
        eq(contactOpportunities.userId, userId),
        eq(contactOpportunities.contactId, contactId),
        inArray(contactOpportunities.status, [...OPEN_OPPORTUNITY_STATUSES])
      )
    )
    .orderBy(asc(contactOpportunities.createdAt));

  const labels = opportunityMirrorLabels(rows);
  await db
    .update(contacts)
    .set({ opportunities: labels, embeddingStaleAt: new Date() })
    .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)));
  return labels;
}

/**
 * Re-derive the mirror for several contacts. Used after a batch save touches many people.
 *
 * The set-based form of `syncContactOpportunityMirror` — same rows, same order, same label
 * function, same stamp — as one read and one write instead of two statements per contact.
 * Every contact passed in gets a VALUES row, so one whose last open opportunity just closed
 * is rewritten to `[]` exactly as the single-contact form would.
 */
export async function syncContactOpportunityMirrors(
  userId: string,
  contactIds: readonly string[]
): Promise<void> {
  const ids = [...new Set(contactIds)];
  if (!ids.length) return;
  const db = await getDb();
  const rows = await db
    .select({
      contactId: contactOpportunities.contactId,
      kind: contactOpportunities.kind,
      label: contactOpportunities.label,
      status: contactOpportunities.status,
    })
    .from(contactOpportunities)
    .where(
      and(
        eq(contactOpportunities.userId, userId),
        inArray(contactOpportunities.contactId, ids),
        inArray(contactOpportunities.status, [...OPEN_OPPORTUNITY_STATUSES])
      )
    )
    .orderBy(asc(contactOpportunities.createdAt));

  const rowsByContact = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = rowsByContact.get(row.contactId) ?? [];
    list.push(row);
    rowsByContact.set(row.contactId, list);
  }

  const values = ids.map(
    (id) =>
      sql`(${id}::uuid, ${JSON.stringify(opportunityMirrorLabels(rowsByContact.get(id) ?? []))}::jsonb)`
  );
  await db.execute(sql`
    UPDATE contacts AS c
       SET opportunities = v.opportunities,
           embedding_stale_at = ${new Date()}
      FROM (VALUES ${sql.join(values, sql`, `)}) AS v(id, opportunities)
     WHERE c.id = v.id AND c.user_id = ${userId}
  `);
}

export async function listOpportunitiesForContact(
  userId: string,
  contactId: string
): Promise<ContactOpportunity[]> {
  const db = await getDb();
  return db
    .select()
    .from(contactOpportunities)
    .where(
      and(eq(contactOpportunities.userId, userId), eq(contactOpportunities.contactId, contactId))
    )
    .orderBy(
      // Open work first, then newest. The profile section renders in exactly this order, so
      // sorting here rather than in the component keeps the two from drifting.
      sql`case when ${contactOpportunities.status} in ('open','in_progress') then 0 else 1 end`,
      desc(contactOpportunities.createdAt)
    );
}

export type NewOpportunity = {
  contactId: string;
  kind: OpportunityKind;
  label: string;
  status?: ContactOpportunity["status"];
  direction?: ContactOpportunity["direction"];
  sourceInteractionId?: string | null;
  noteBatchId?: string | null;
  sourceExcerpt?: string | null;
  dueDate?: Date | null;
  rawDatePhrase?: string | null;
  confidenceScore?: number | null;
  createdBy?: "ai" | "user";
  itemHash?: string | null;
};

/**
 * Insert opportunities, skipping any whose `itemHash` this user already has.
 *
 * Returns only the rows actually written, so a caller can report "3 opportunities" and mean
 * it after a re-paste that created none. The mirror is NOT synced here — a batch save writes
 * for many contacts and syncs once per contact at the end, and syncing per row would rewrite
 * the same column N times.
 */
export async function insertOpportunities(
  userId: string,
  rows: readonly NewOpportunity[]
): Promise<ContactOpportunity[]> {
  if (!rows.length) return [];
  const db = await getDb();
  // Every contactId must be the caller's: they arrive from actions as client input, and a
  // foreign one would tie this account's opportunity to someone else's contact.
  const contactIds = [...new Set(rows.map((r) => r.contactId))];
  const owned = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), inArray(contacts.id, contactIds)));
  if (owned.length !== contactIds.length) throw new UserFacingError("Contact not found");
  return db
    .insert(contactOpportunities)
    .values(
      rows.map((r) => ({
        userId,
        contactId: r.contactId,
        kind: r.kind,
        label: r.label,
        status: r.status ?? ("open" as const),
        direction: r.direction ?? null,
        sourceInteractionId: r.sourceInteractionId ?? null,
        noteBatchId: r.noteBatchId ?? null,
        sourceExcerpt: r.sourceExcerpt ?? null,
        dueDate: r.dueDate ?? null,
        rawDatePhrase: r.rawDatePhrase ?? null,
        confidenceScore: r.confidenceScore ?? null,
        createdBy: r.createdBy ?? ("user" as const),
        itemHash: r.itemHash ?? null,
      }))
    )
    .onConflictDoNothing({
      target: [contactOpportunities.userId, contactOpportunities.itemHash],
    })
    .returning();
}

/**
 * Turn the legacy free-text `contacts.opportunities` strings into typed drafts.
 *
 * Lives here rather than in `scripts/backfill-opportunities.ts` so the conversion is testable
 * without driving the whole backfill — and because getting the kind wrong here is silent: the
 * text survives either way, so nothing fails loudly if everything lands as `other`.
 *
 * `looksLikeReferral` runs FIRST, before the kind vocabulary, for the same reason it does in
 * the extractor: a legacy line saying "can refer me to the infra team" is a referral whatever
 * else it resembles, and referral is the label people search for.
 *
 * The hash is derived from a fixed synthetic source (`legacy-backfill`) plus the contact and
 * the text, so re-running the backfill produces identical hashes and writes nothing.
 */
export function legacyOpportunityDrafts(
  contactId: string,
  labels: readonly string[]
): NewOpportunity[] {
  const out: NewOpportunity[] = [];
  const seen = new Set<string>();
  for (const raw of labels) {
    const label = normalizeOpportunityLabel(raw);
    if (!label) continue;
    const kind = legacyOpportunityKind(label);
    const key = `${kind}|${label.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      contactId,
      kind,
      label,
      createdBy: "ai",
      itemHash: buildOpportunityItemHash(LEGACY_SOURCE_HASH, contactId, kind, label),
    });
  }
  return out;
}

export const LEGACY_SOURCE_HASH = "legacy-backfill";

/**
 * A kind read back out of prose that never had one.
 *
 * Some revisions of the old capture save wrote a "Kind — label" shape, so a leading segment
 * before a dash is tried as a kind first; otherwise the whole string is scanned. Anything
 * unrecognisable becomes `other`, which is honest — the text is preserved and re-filing it is
 * one click.
 */
export function legacyOpportunityKind(text: string): OpportunityKind {
  if (looksLikeReferral(text)) return "referral";
  const parts = text.split(/\s+[—–-]\s+/);
  if (parts.length > 1) {
    const fromHead = normalizeOpportunityKind(parts[0]);
    if (fromHead !== "other") return fromHead;
  }
  return normalizeOpportunityKind(text);
}

/**
 * Undo for a note paste: close what that batch opened, without deleting it.
 *
 * Marked `dismissed` rather than removed, for the same reason `undoNoteBatchForUser` dismisses
 * reminders instead of deleting them — the `item_hash` has to keep blocking, or re-pasting the
 * same note would recreate everything the person just undid.
 *
 * Only rows still open, or closed by Orbit itself, are touched: an opportunity the person has
 * since marked `landed` is a decision they made after the save, and undo does not own it.
 */
export async function dismissOpportunitiesForBatch(
  userId: string,
  noteBatchId: string
): Promise<ContactOpportunity[]> {
  const db = await getDb();
  return db
    .update(contactOpportunities)
    .set({ status: "dismissed", closedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(contactOpportunities.userId, userId),
        eq(contactOpportunities.noteBatchId, noteBatchId),
        inArray(contactOpportunities.status, [...OPEN_OPPORTUNITY_STATUSES, "withdrawn", "expired"])
      )
    )
    .returning();
}

/* --------------------------------------------------- hand writes, by the user or chat ----- */
//
// The bodies of `createOpportunity` / `updateOpportunity` / `deleteOpportunity` /
// `restoreOpportunity` (src/actions/opportunities.ts), user-scoped so chat's writes
// (@/lib/tools/chat-writes-features) can call them. Each keeps the contact's mirror in step;
// revalidation and the brief refresh stay with the callers that have a request.

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseOpportunityDueDate(iso: string | null | undefined): Date | null {
  if (!iso || !ISO_DAY_RE.test(iso)) return null;
  const d = isoDayToLocalNoon(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

export type OpportunityPatch = {
  kind?: string;
  label?: string;
  direction?: string | null;
  dueDateIso?: string | null;
  status?: string;
};

export async function createOpportunityForUser(
  userId: string,
  input: OpportunityPatch & { contactId: string; kind: string; label: string }
): Promise<ContactOpportunity> {
  const contactId = typeof input.contactId === "string" ? input.contactId.trim() : "";
  if (!contactId) throw new UserFacingError("Pick a contact first");
  const label = normalizeOpportunityLabel(input.label);
  if (!label) throw new UserFacingError("Give the opportunity a short label");
  const [row] = await insertOpportunities(userId, [
    {
      contactId,
      kind: normalizeOpportunityKind(input.kind),
      label,
      status: normalizeOpportunityStatus(input.status),
      direction: normalizeOpportunityDirection(input.direction),
      dueDate: parseOpportunityDueDate(input.dueDateIso),
      createdBy: "user",
      // Hand-added rows carry no hash: there is no source note to dedupe against, and a
      // null hash can never collide under the partial unique index.
      itemHash: null,
    },
  ]);
  if (!row) throw new UserFacingError("Couldn’t add that opportunity — try again?");
  await syncContactOpportunityMirror(userId, contactId);
  return row;
}

/** Patch one of the user's opportunities; returns it before and after, or null when it is gone. */
export async function updateOpportunityForUser(
  userId: string,
  id: string,
  patch: OpportunityPatch
): Promise<{ before: ContactOpportunity; after: ContactOpportunity } | null> {
  if (typeof id !== "string" || !id.trim()) return null;
  const db = await getDb();
  const where = and(eq(contactOpportunities.id, id.trim()), eq(contactOpportunities.userId, userId));
  const before = await db.query.contactOpportunities.findFirst({ where });
  if (!before) return null;
  const set: Partial<typeof contactOpportunities.$inferInsert> = { updatedAt: new Date() };
  if (patch.kind !== undefined) set.kind = normalizeOpportunityKind(patch.kind);
  if (patch.label !== undefined) {
    const label = normalizeOpportunityLabel(patch.label);
    if (!label) throw new UserFacingError("Give the opportunity a short label");
    set.label = label;
  }
  if (patch.direction !== undefined) set.direction = normalizeOpportunityDirection(patch.direction);
  if (patch.dueDateIso !== undefined) set.dueDate = parseOpportunityDueDate(patch.dueDateIso);
  if (patch.status !== undefined) {
    const status = normalizeOpportunityStatus(patch.status);
    set.status = status;
    // Closing stamps the time; reopening clears it, so "closed on" never outlives the close.
    set.closedAt = status === "open" || status === "in_progress" ? null : new Date();
  }
  const [after] = await db.update(contactOpportunities).set(set).where(where).returning();
  if (!after) return null;
  await syncContactOpportunityMirror(userId, after.contactId);
  return { before, after };
}

/** Delete one of the user's opportunities, returning the row for Undo, or null when it is gone. */
export async function deleteOpportunityForUser(userId: string, id: string): Promise<ContactOpportunity | null> {
  if (typeof id !== "string" || !id.trim()) return null;
  const db = await getDb();
  await markProjectsBeforeMailGoes(userId);
  const [row] = await db
    .delete(contactOpportunities)
    .where(and(eq(contactOpportunities.id, id.trim()), eq(contactOpportunities.userId, userId)))
    .returning();
  if (row) await syncContactOpportunityMirror(userId, row.contactId);
  return row ?? null;
}

/**
 * Undo for the delete: re-inserted under a NEW id, without the original `itemHash` — keeping
 * it would let a restored row block a legitimate re-paste of the note it came from. A row that
 * names no note or conversation keeps it: it was saved from Radar, and nothing else says so.
 */
export async function restoreOpportunityForUser(
  userId: string,
  // The kind, status and direction are normalised below, so any string is accepted here.
  row: Pick<
    ContactOpportunity,
    "contactId" | "label" | "sourceInteractionId" | "noteBatchId" | "sourceExcerpt" | "rawDatePhrase"
    | "confidenceScore" | "createdBy"
  > & Partial<Pick<ContactOpportunity, "itemHash">> & { kind: string; status: string; direction: string | null; dueDate: Date | string | null }
): Promise<ContactOpportunity> {
  if (!row || typeof row.contactId !== "string") throw new UserFacingError("Nothing to restore");
  // The row comes back from the client (the Undo snapshot, or chat's undo record), so its links
  // are claims, not facts: keep a source interaction or note batch only when it is this
  // user's own. Anything else would tie their opportunity to a row in another account.
  const db = await getDb();
  const [ownInteraction, ownBatch] = await Promise.all([
    typeof row.sourceInteractionId === "string" && isUuid(row.sourceInteractionId)
      ? db
          .select({ id: interactions.id })
          .from(interactions)
          .where(and(eq(interactions.id, row.sourceInteractionId), eq(interactions.userId, userId)))
          .limit(1)
      : Promise.resolve([]),
    typeof row.noteBatchId === "string" && isUuid(row.noteBatchId)
      ? db
          .select({ id: noteBatches.id })
          .from(noteBatches)
          .where(and(eq(noteBatches.id, row.noteBatchId), eq(noteBatches.userId, userId)))
          .limit(1)
      : Promise.resolve([]),
  ]);
  const [restored] = await insertOpportunities(userId, [
    {
      contactId: row.contactId,
      kind: normalizeOpportunityKind(row.kind),
      label: normalizeOpportunityLabel(row.label),
      status: normalizeOpportunityStatus(row.status),
      direction: normalizeOpportunityDirection(row.direction),
      sourceInteractionId: ownInteraction.length ? row.sourceInteractionId : null,
      noteBatchId: ownBatch.length ? row.noteBatchId : null,
      sourceExcerpt: row.sourceExcerpt,
      dueDate: row.dueDate ? new Date(row.dueDate) : null,
      rawDatePhrase: row.rawDatePhrase,
      confidenceScore: row.confidenceScore,
      createdBy: row.createdBy,
      itemHash: row.sourceInteractionId || row.noteBatchId ? null : (row.itemHash ?? null),
    },
  ]);
  if (!restored) throw new UserFacingError("Couldn’t restore that opportunity");
  await syncContactOpportunityMirror(userId, row.contactId);
  return restored;
}

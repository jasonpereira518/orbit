"use server";

/**
 * The duplicate review surface's server actions.
 *
 * Every export here must be `async` — one non-async export in a "use server" file kills
 * every export in it, and tsc cannot see the problem.
 */

import { and, desc, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getDb } from "@/db";
import { contactMerges, contacts } from "@/db/schema";
import { MERGE_EXPIRED_STATUS, MERGE_UNDO_DAYS } from "@/lib/merge-archive";
import { requireUserId } from "@/lib/auth";
import { openEngines } from "@/lib/decisions/engine";
import {
  dismissDuplicatePair as dismissPair,
  mergeContacts,
  unmergeContacts,
} from "@/lib/contact-merge";
import { listContactChangesForUser, resolveContactChangeForUser } from "@/lib/contact-changes";
import {
  countDuplicatesAwaitingReview,
  getDuplicateReview,
  type DuplicateReview,
} from "@/lib/duplicate-review";

function revalidateContactSurfaces() {
  revalidatePath("/");
  revalidatePath("/contacts");
  revalidatePath("/contacts/duplicates");
  revalidatePath("/graph");
  revalidatePath("/dashboard");
}

export async function listDuplicates(): Promise<DuplicateReview> {
  const userId = await requireUserId();
  // Jev when the account has a TypeSafe key, else the person's own model — only to order the
  // queue and hint at each pair (cached per pair, so a revisit is free).
  return getDuplicateReview(userId, { engines: await openEngines(userId, { llm: true }) });
}

export async function countDuplicates(): Promise<number> {
  return countDuplicatesAwaitingReview(await requireUserId());
}

/**
 * Merge one pair. `keepId` survives; `mergeId` is archived and disappears from every view.
 *
 * Passes NO `confidence`, and that is load-bearing: a merge row with a null confidence is how
 * the admin engagement report (`engagementDepth`) tells a person-confirmed merge from the
 * automatic sweep and import-time resolution, which always record one.
 */
export async function mergeDuplicatePair(keepId: string, mergeId: string, reason?: string) {
  const userId = await requireUserId();
  const result = await mergeContacts(userId, keepId, mergeId, { reason });
  revalidateContactSurfaces();
  revalidatePath(`/contacts/${keepId}`);
  return result;
}

/** Reject a proposed pair. Persisted, so it is never proposed again. */
export async function dismissDuplicatePair(contactIdA: string, contactIdB: string) {
  await dismissPair(await requireUserId(), contactIdA, contactIdB);
  revalidatePath("/contacts");
  revalidatePath("/contacts/duplicates");
}

export type RecentMerge = {
  id: string;
  reason: string | null;
  mergedAt: Date;
  winnerId: string;
  winnerName: string | null;
  loserName: string | null;
};

/** The undo list. */
export async function listRecentMerges(limit = 20): Promise<RecentMerge[]> {
  const userId = await requireUserId();
  const db = await getDb();
  // Only what the list shows. `select()` pulled every merge's whole archive — the loser's
  // full row snapshot (inline avatar included) plus every deleted child row — to read one
  // name out of it. The name is extracted in SQL with the same rule the JS applied: the
  // snapshot's `full_name` when it is a JSON string, otherwise null.
  const rows = await db
    .select({
      id: contactMerges.id,
      reason: contactMerges.reason,
      mergedAt: contactMerges.mergedAt,
      winnerContactId: contactMerges.winnerContactId,
      loserName: sql<string | null>`case when jsonb_typeof(${contactMerges.loserSnapshot} -> 'full_name') = 'string' then ${contactMerges.loserSnapshot} ->> 'full_name' end`,
    })
    .from(contactMerges)
    // Only merges that can still be undone: past `MERGE_UNDO_DAYS` the archive's copy of the
    // merged-away person is cleared (`expireMergeArchives`) and the row is only an alias.
    .where(
      and(
        eq(contactMerges.userId, userId),
        ne(contactMerges.status, MERGE_EXPIRED_STATUS),
        gt(contactMerges.mergedAt, new Date(Date.now() - MERGE_UNDO_DAYS * 86_400_000))
      )
    )
    .orderBy(desc(contactMerges.mergedAt))
    // Bounded: a server action's arguments come from any client.
    .limit(Math.min(Math.max(Math.trunc(Number(limit) || 20), 1), 100));
  if (!rows.length) return [];

  const winners = await db
    .select({ id: contacts.id, fullName: contacts.fullName })
    .from(contacts)
    .where(
      and(
        eq(contacts.userId, userId),
        inArray(contacts.id, [...new Set(rows.map((r) => r.winnerContactId))])
      )
    );
  const nameById = new Map(winners.map((w) => [w.id, w.fullName]));

  return rows.map((row) => ({
    id: row.id,
    reason: row.reason,
    mergedAt: row.mergedAt,
    winnerId: row.winnerContactId,
    winnerName: nameById.get(row.winnerContactId) ?? null,
    // The archived row is the only place this name still exists.
    loserName: row.loserName ?? null,
  }));
}

/** Undo a merge. The archived contact comes back with its original id and its own rows. */
export async function undoMerge(mergeId: string) {
  const userId = await requireUserId();
  const result = await unmergeContacts(userId, mergeId);
  revalidateContactSurfaces();
  revalidatePath(`/contacts/${result.winnerId}`);
  revalidatePath(`/contacts/${result.loserId}`);
  return result;
}

/** Field suggestions waiting for an answer, and what Orbit changed in the last 30 days. */
export async function listContactChanges() {
  return listContactChangesForUser(await requireUserId());
}

/** Undo a change Orbit made, or accept / dismiss one it offered. */
export async function resolveContactChange(changeId: string, action: "undo" | "accept" | "dismiss") {
  if (typeof changeId !== "string" || !["undo", "accept", "dismiss"].includes(action)) {
    throw new Error("Invalid request");
  }
  const userId = await requireUserId();
  const { contactId } = await resolveContactChangeForUser(userId, changeId, action);
  revalidateContactSurfaces();
  revalidatePath(`/contacts/${contactId}`);
}

/**
 * Taking people back out of a capture, one card at a time.
 *
 * A capture saves each person as they are checked, so Back on a card and Undo on the saved
 * page both have to unsave exactly one of them. What a save changed is on its entry in the
 * batch (`participants[].undo`); this puts that back and nothing else:
 *
 *   somebody this capture added     removed, unless anybody has touched them since
 *   somebody who was already here   keeps everything written since; only values that still
 *                                   read as this capture left them go back
 *
 * A conversation, reminder or opportunity somebody has edited or acted on since is theirs: it
 * is let go of by the batch instead of deleted, and whoever it is about stays with it.
 *
 * Deleted, not dismissed as undoing a whole batch does: the same card can be saved again a
 * moment later, and a row left behind would block it by its hash.
 *
 * Every step is safe to repeat and the batch's own record goes last, so a run that died
 * half-way is finished by the next one.
 */
import { and, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { actionItems, companies, contactChanges, contactOpportunities, contacts, contactTags, eventAttendees, interactions, noteBatches, reminders, tags, type NoteBatchResult } from "@/db/schema";
import { deleteContactForUser } from "@/lib/contact-delete";
import { claimIdentities, releaseIdentities } from "@/lib/contact-identity";
import { syncContactOpportunityMirrors } from "@/lib/contact-opportunities";
import { deleteInteractionForUser } from "@/lib/contact-writes";
import { identityKeysFor, type IdentityKey } from "@/lib/duplicates";
import { noteFingerprint, OWNED_COLUMNS, reminderFingerprint } from "@/lib/note-batch-save";
import { markRadarDirty } from "@/lib/radar/triggers";

type Participant = NoteBatchResult["participants"][number];
type ContactRow = typeof contacts.$inferSelect;
type BatchRow = typeof noteBatches.$inferSelect;

const QUIET = { skipRevalidate: true, skipEmbedding: true, skipSummary: true } as const;
const DATE_COLUMNS = new Set(["cadenceSetAt", "nextFollowUpAt"]);

/** Equal once stored: dates and jsonb both read back the same way they were written. */
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export type UndoPeopleOutput = {
  /** The batch as it now stands; null when it is not this user's. */
  batch: BatchRow | null;
  taken: Participant[];
  /** Contacts this capture had added, now gone. */
  removed: string[];
  /** Contacts with something left standing, because somebody has touched it since. */
  kept: string[];
};

export async function undoBatchPeople(userId: string, batchId: string, which: (p: Participant) => boolean): Promise<UndoPeopleOutput> {
  const db = await getDb();
  const mine = and(eq(noteBatches.id, batchId), eq(noteBatches.userId, userId));
  const batch = (await db.query.noteBatches.findFirst({ where: mine })) ?? null;
  const taken = batch?.result.participants.filter(which) ?? [];
  const out: UndoPeopleOutput = { batch, taken, removed: [], kept: [] };
  if (!batch || !taken.length) return out;

  const left = batch.result.participants.filter((p) => !which(p)).map((p) => ({ ...p }));
  const gone = new Set<string>();
  const goneInteractions = new Set<string>();
  // Newest first: a contact two cards were saved into unwinds in the order it was written.
  for (const p of [...taken].reverse()) {
    // Another card saved into the same contact, which is still wanted: they stay, and that
    // card answers for them from here. ponytail: their reminders stay with it too, since a
    // reminder says whose it is and not which card asked for it.
    const other = left.find((q) => q.contactId === p.contactId);
    const contact = await db.query.contacts.findFirst({ where: and(eq(contacts.id, p.contactId), eq(contacts.userId, userId)) });

    let edited = false;
    if (contact && p.undo?.before) await putBack(userId, contact, p.undo, batch);
    if (!other) {
      gone.add(p.contactId);
      const theirs = and(eq(reminders.userId, userId), eq(reminders.noteBatchId, batchId), eq(reminders.contactId, p.contactId));
      const saved = new Map(batch.result.reminders.map((r) => [r.id, r.saved]));
      // Done or dismissed is an answer, and one that reads differently has been edited.
      const asSaved = (await db.select().from(reminders).where(theirs))
        .filter((r) => r.status === "pending" && (!saved.get(r.id) || saved.get(r.id) === reminderFingerprint(r)))
        .map((r) => r.id);
      if (asSaved.length) await db.delete(reminders).where(and(theirs, inArray(reminders.id, asSaved)));
      const leftReminders = await db.update(reminders).set({ noteBatchId: null }).where(theirs).returning();

      const chances = and(eq(contactOpportunities.userId, userId), eq(contactOpportunities.noteBatchId, batchId), eq(contactOpportunities.contactId, p.contactId));
      await db.delete(contactOpportunities).where(and(chances, eq(contactOpportunities.status, "open"), sql`${contactOpportunities.updatedAt} <= ${contactOpportunities.createdAt}`));
      const leftChances = await db.update(contactOpportunities).set({ noteBatchId: null }).where(chances).returning();
      edited = [...leftReminders, ...leftChances].some((r) => r.status !== "dismissed");
      if (contact) await syncContactOpportunityMirrors(userId, [p.contactId]);
    } else if (p.created) {
      other.created = true;
      other.undo = { before: null, after: { ...p.undo?.after, ...other.undo?.after }, tags: [...(p.undo?.tags ?? []), ...(other.undo?.tags ?? [])], identities: [], note: other.undo?.note };
    }

    // A conversation that was here before this capture is not this capture's to delete.
    if (p.interactionId && !p.duplicate && !left.some((q) => q.interactionId === p.interactionId)) {
      goneInteractions.add(p.interactionId);
      if (await noteEdited(userId, p.interactionId, p.undo?.note)) {
        edited = true;
        await db.update(interactions).set({ noteBatchId: null }).where(and(eq(interactions.id, p.interactionId), eq(interactions.userId, userId)));
      } else {
        await deleteInteractionForUser(userId, p.interactionId, QUIET).catch((err: unknown) => {
          if (!(err instanceof Error && err.message === "Interaction not found")) throw err;
        });
      }
      // That recounts from the conversations left, and somebody added by hand has none: they
      // go back to the day they had.
      const lastBefore = p.undo?.before?.lastInteractionAt;
      if (lastBefore) {
        await db
          .update(contacts)
          .set({ lastInteractionAt: sql`GREATEST(${contacts.lastInteractionAt}, ${lastBefore as string}::timestamptz)` })
          .where(and(eq(contacts.id, p.contactId), eq(contacts.userId, userId)));
      }
    }

    if (!contact) continue;
    if (edited || (p.created && !other && (await touched(userId, contact, p, batchId)))) out.kept.push(contact.id);
    else if (p.created && !other) {
      // An event's list had them before this capture linked them: the row is the event's, and
      // deleting a contact takes the rows linked to it along.
      await db
        .update(eventAttendees)
        .set({ contactId: null, convertedAt: null, spokeTo: 0, updatedAt: new Date() })
        .where(and(eq(eventAttendees.userId, userId), eq(eventAttendees.contactId, contact.id), lt(eventAttendees.createdAt, batch.createdAt)));
      await deleteContactForUser(userId, contact.id);
      out.removed.push(contact.id);
    }
  }

  const stays = (contactId: string | null) => !contactId || !gone.has(contactId);
  const was = batch.result;
  const result: NoteBatchResult = {
    ...was,
    participants: left,
    reminders: was.reminders.filter((r) => stays(r.contactId)),
    actionItems: was.actionItems.filter((a) => stays(a.contactId)),
    mentions: was.mentions.filter((m) => stays(m.contactId) && !goneInteractions.has(m.interactionId)),
    ...(was.opportunities ? { opportunities: was.opportunities.filter((o) => stays(o.contactId)) } : {}),
  };
  const empty = batch.status === "saved" && !left.length && !result.reminders.length && !result.meeting;
  // ponytail: read, then write. Two people taken back in the same instant from two tabs could
  // put one name back on the record (never the contact). A jsonb patch if that ever shows.
  const [now] = await db
    .update(noteBatches)
    .set({ result, ...(empty ? { status: "undone" as const, undoneAt: new Date() } : {}) })
    .where(mine)
    .returning();
  out.batch = now ?? null;
  await markRadarDirty(userId, { contactIds: [...gone].filter((id) => !out.removed.includes(id)) });
  return out;
}

/** Undo one save's changes to somebody who was already in Orbit. */
async function putBack(userId: string, contact: ContactRow, undo: NonNullable<Participant["undo"]>, batch: BatchRow) {
  const db = await getDb();
  const [newer] = rowsOf<{ newer: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM interactions
         WHERE contact_id = ${contact.id}::uuid AND user_id = ${userId}
           AND note_batch_id IS DISTINCT FROM ${batch.id}::uuid
           AND created_at > (SELECT created_at FROM note_batches WHERE id = ${batch.id}::uuid)
      ) AS newer
    `)
  );
  const before = undo.before ?? {};
  const now = contact as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const [column, wrote] of Object.entries(undo.after)) {
    if (column === "fieldSources") continue;
    const was = before[column] ?? null;
    // The summary is generated: one that reads differently was rewritten from the note being
    // taken back, unless there has been another conversation since for it to come from.
    if (same(now[column], wrote) || (column === "aiSummary" && newer?.newer === false)) {
      patch[column] = was && DATE_COLUMNS.has(column) ? new Date(was as string) : was;
    } else if (Array.isArray(wrote) && Array.isArray(now[column])) {
      // Added to since: only this save's own lines come out.
      const added = wrote.filter((x) => !(Array.isArray(was) ? was : []).includes(x));
      patch[column] = now[column].filter((x) => !added.includes(x));
    }
  }
  // The company may have been merged or removed in the meantime.
  if (patch.companyId) {
    const known = await db.query.companies.findFirst({ where: and(eq(companies.id, patch.companyId as string), eq(companies.userId, userId)), columns: { id: true } });
    if (!known) patch.companyId = null;
  }
  // Stamps one field at a time: the person may have set one of them since.
  const stamps: Record<string, unknown> = { ...contact.fieldSources };
  const wroteStamps = (undo.after.fieldSources ?? {}) as Record<string, unknown>;
  const priorStamps = (before.fieldSources ?? {}) as Record<string, unknown>;
  for (const [field, stamp] of Object.entries(wroteStamps)) {
    if (same(stamp, priorStamps[field]) || !same(stamps[field], stamp)) continue;
    if (priorStamps[field]) stamps[field] = priorStamps[field];
    else delete stamps[field];
  }

  const [row] = await db
    .update(contacts)
    .set({
      ...(patch as Partial<typeof contacts.$inferInsert>),
      fieldSources: Object.keys(stamps).length ? stamps : null,
      embeddingStaleAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(contacts.id, contact.id), eq(contacts.userId, userId)))
    .returning();
  if (!row) return;

  // An address the card brought is given up, or the same card saved as somebody new would
  // find its way straight back here. Then whatever the restored columns say is claimed again.
  await releaseIdentities(userId, contact.id, undo.identities as IdentityKey[]);
  await claimIdentities(userId, contact.id, identityKeysFor(row));

  if (undo.tags.length) {
    await db.delete(contactTags).where(
      and(
        eq(contactTags.contactId, contact.id),
        inArray(
          contactTags.tagId,
          db.select({ id: tags.id }).from(tags).where(and(eq(tags.userId, userId), inArray(sql`lower(${tags.name})`, undo.tags.map((t) => t.toLowerCase()))))
        )
      )
    );
  }
  // "Changed by Orbit" would still offer to undo what is undone here.
  for (const field of Object.keys(patch)) {
    await db
      .update(contactChanges)
      .set({ status: "undone", resolvedAt: new Date() })
      .where(
        and(
          eq(contactChanges.userId, userId),
          eq(contactChanges.contactId, contact.id),
          eq(contactChanges.field, field),
          eq(contactChanges.source, "capture"),
          eq(contactChanges.status, "applied"),
          sql`${contactChanges.after} = ${JSON.stringify(undo.after[field] ?? null)}::jsonb`
        )
      );
  }
}

/** Whether a conversation has been edited, or an action item on it ticked off, since it was logged. */
async function noteEdited(userId: string, interactionId: string, saved: string | undefined): Promise<boolean> {
  const db = await getDb();
  const [row] = await db.select().from(interactions).where(and(eq(interactions.id, interactionId), eq(interactions.userId, userId)));
  if (!row) return false;
  if (noteFingerprint(row) !== saved) return true;
  const [ticked] = await db
    .select({ id: actionItems.id })
    .from(actionItems)
    .where(and(eq(actionItems.userId, userId), eq(actionItems.interactionId, interactionId), ne(actionItems.status, "open")))
    .limit(1);
  return Boolean(ticked);
}

/**
 * Whether somebody this capture added has had anything done to them since. The same rule the
 * import undo uses, and never `updated_at`: the photo and brief writers move that by
 * themselves. In doubt, touched: keeping a contact too many is the safe mistake.
 */
async function touched(userId: string, contact: ContactRow, p: Participant, batchId: string): Promise<boolean> {
  const saved = p.undo?.after;
  if (!saved) return true;
  if (OWNED_COLUMNS.some((c) => !same(contact[c], saved[c]))) return true;
  if (contact.profileImageSource === "upload" || contact.nameGuess?.source === "user" || contact.cadenceSource === "user") return true;
  if (Object.values(contact.fieldSources ?? {}).some((stamp) => stamp?.s === "user")) return true;
  const ours = JSON.stringify((p.undo?.tags ?? []).map((t) => t.trim().toLowerCase()));
  const db = await getDb();
  const [row] = rowsOf<{ touched: boolean }>(
    await db.execute(sql`
      SELECT (
        EXISTS (SELECT 1 FROM interactions WHERE contact_id = ${contact.id}::uuid AND user_id = ${userId})
        OR EXISTS (SELECT 1 FROM reminders WHERE contact_id = ${contact.id}::uuid AND user_id = ${userId} AND status <> 'dismissed')
        OR EXISTS (SELECT 1 FROM contact_opportunities WHERE contact_id = ${contact.id}::uuid AND user_id = ${userId} AND status <> 'dismissed')
        OR EXISTS (
          SELECT 1 FROM interaction_mentions m JOIN interactions i ON i.id = m.interaction_id
           WHERE m.contact_id = ${contact.id}::uuid AND m.user_id = ${userId} AND i.note_batch_id IS DISTINCT FROM ${batchId}::uuid
        )
        OR EXISTS (SELECT 1 FROM contact_merges WHERE winner_contact_id = ${contact.id}::uuid AND user_id = ${userId})
        OR EXISTS (
          SELECT 1 FROM contact_tags ct JOIN tags t ON t.id = ct.tag_id
           WHERE ct.contact_id = ${contact.id}::uuid AND NOT jsonb_exists(${ours}::jsonb, lower(t.name))
        )
      ) AS touched
    `)
  );
  return row?.touched !== false;
}

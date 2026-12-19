"use server";

import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import {
  contacts,
  reminders,
  suggestedReminders,
  type ReminderActionKind,
  type ReminderPriority,
  type ReminderCategory,
} from "@/db/schema";
import { requireUserId } from "@/lib/auth";
import {
  EXTRACTED_DATE_REMINDER_TYPE,
  isoDayToLocalNoon,
} from "@/lib/suggested-reminder-utils";
import { revalidateReminderPaths } from "@/lib/reminder-paths";
import { getInboxListId, findReminderListForUser } from "@/lib/reminder-lists";
import { assertReminderContactOwned, trackFollowUpSet } from "@/lib/reminder-writes";
import { track } from "@/lib/product-events";
import { eventId } from "@/lib/product-event-ids";
import {
  inferReminderActionKind,
  isReminderActionKind,
} from "@/lib/reminder-action-kind";
import { parseInput } from "@/lib/action";
import { UserFacingError } from "@/lib/errors";
import { suggestedReminderListOptionsSchema, suggestedReminderPatchSchema } from "@/lib/reminder-input";

export type SuggestedReminderRow = {
  id: string;
  title: string;
  description: string | null;
  rawDatePhrase: string;
  dueDate: Date;
  yearInferred: boolean;
  sourceExcerpt: string;
  actionKind: ReminderActionKind;
  confidenceScore: number | null;
  priority: ReminderPriority;
  category: ReminderCategory;
  timingRationale: string | null;
  importanceReason: string | null;
  contactId: string | null;
  contactName: string | null;
  createdAt: Date;
};

export async function listSuggestedReminders(rawOptions?: {
  status?: "pending" | "all";
  limit?: number;
}): Promise<SuggestedReminderRow[]> {
  const parsed = parseInput(suggestedReminderListOptionsSchema, rawOptions, "suggested-reminders.listSuggestedReminders");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const options = parsed.value;
  const userId = await requireUserId();
  const db = await getDb();
  const status = options?.status ?? "pending";

  const rows = await db.query.suggestedReminders.findMany({
    where:
      status === "all"
        ? eq(suggestedReminders.userId, userId)
        : and(
            eq(suggestedReminders.userId, userId),
            eq(suggestedReminders.status, "pending")
          ),
    orderBy: [asc(suggestedReminders.dueDate)],
    // Bounded: a server action's arguments come from any client.
    limit: Math.min(Math.max(Math.trunc(Number(options?.limit) || 50), 1), 200),
  });

  if (!rows.length) return [];

  // Resolve contact names with one query and a map, matching listRemindersPage.
  const contactIds = [...new Set(rows.map((r) => r.contactId).filter(Boolean))];
  const nameById = new Map<string, string>();
  if (contactIds.length) {
    const people = await db.query.contacts.findMany({
      where: and(
        eq(contacts.userId, userId),
        inArray(contacts.id, contactIds as string[])
      ),
      columns: { id: true, fullName: true, preferredName: true },
    });
    for (const p of people) {
      nameById.set(p.id, p.preferredName || p.fullName);
    }
  }

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    description: r.description,
    rawDatePhrase: r.rawDatePhrase,
    dueDate: r.dueDate,
    yearInferred: r.yearInferred === 1,
    sourceExcerpt: r.sourceExcerpt,
    actionKind: r.actionKind,
    confidenceScore: r.confidenceScore,
    priority: r.priority,
    category: r.category,
    timingRationale: r.timingRationale,
    importanceReason: r.importanceReason,
    contactId: r.contactId,
    contactName: r.contactId ? nameById.get(r.contactId) ?? null : null,
    createdAt: r.createdAt,
  }));
}

async function loadPendingSuggestion(userId: string, id: string) {
  const db = await getDb();
  const row = await db.query.suggestedReminders.findFirst({
    where: and(
      eq(suggestedReminders.id, id),
      eq(suggestedReminders.userId, userId)
    ),
  });
  if (!row) throw new Error("Suggestion not found");
  // Throwing on an already-resolved row makes a double-submit from a stale client
  // a no-op error rather than a duplicate reminder.
  if (row.status !== "pending") throw new Error("Suggestion already resolved");
  return row;
}

export async function confirmSuggestedReminder(
  id: string,
  rawPatch?: {
    title?: string;
    description?: string | null;
    /** YYYY-MM-DD */
    dueDate?: string;
    contactId?: string | null;
    listId?: string | null;
    actionKind?: ReminderActionKind;
  }
) {
  const parsed = parseInput(suggestedReminderPatchSchema, rawPatch, "suggested-reminders.confirmSuggestedReminder");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const patch = parsed.value;
  const userId = await requireUserId();
  const db = await getDb();
  const row = await loadPendingSuggestion(userId, id);

  const title = patch?.title?.trim() || row.title;
  const description =
    patch?.description !== undefined ? patch.description : row.description;
  const dueDate = patch?.dueDate
    ? isoDayToLocalNoon(patch.dueDate)
    : row.dueDate;
  const contactId =
    patch?.contactId !== undefined ? patch.contactId : row.contactId;
  if (patch?.contactId !== undefined) await assertReminderContactOwned(userId, patch.contactId);

  let listId = patch?.listId || (await getInboxListId(userId));
  if (patch?.listId) {
    const list = await findReminderListForUser(userId, patch.listId);
    if (!list) throw new Error("List not found");
    listId = list.id;
  }

  const actionKind =
    patch?.actionKind && isReminderActionKind(patch.actionKind)
      ? patch.actionKind
      : isReminderActionKind(row.actionKind)
        ? row.actionKind
        : inferReminderActionKind({
            title,
            description,
            reminderType: EXTRACTED_DATE_REMINDER_TYPE,
            contactId,
          });

  // Inserted directly rather than via createReminder, which hardcodes
  // createdBy: "user". These are AI-originated and must record that.
  const [reminder] = await db
    .insert(reminders)
    .values({
      userId,
      contactId,
      listId,
      title,
      description,
      dueDate,
      status: "pending",
      reminderType: EXTRACTED_DATE_REMINDER_TYPE,
      actionKind,
      createdBy: "ai",
      priority: row.priority,
      category: row.category,
      timingRationale: row.timingRationale,
      importanceReason: row.importanceReason,
    })
    .returning();

  await db
    .update(suggestedReminders)
    .set({
      status: "confirmed",
      reminderId: reminder.id,
      resolvedAt: new Date(),
      contactId,
    })
    .where(
      and(
        eq(suggestedReminders.id, id),
        eq(suggestedReminders.userId, userId)
      )
    );

  // The person confirmed what Orbit extracted from their notes: a follow-up they set, by suggestion.
  trackFollowUpSet(userId, reminder, "suggestion");

  revalidateReminderPaths(contactId);
  return { reminderId: reminder.id, contactId };
}

export async function discardSuggestedReminder(id: string) {
  const userId = await requireUserId();
  const db = await getDb();
  const row = await loadPendingSuggestion(userId, id);

  // Marked, never deleted — the row is what stops a re-paste from re-suggesting it.
  await db
    .update(suggestedReminders)
    .set({ status: "discarded", resolvedAt: new Date() })
    .where(
      and(
        eq(suggestedReminders.id, id),
        eq(suggestedReminders.userId, userId)
      )
    );

  // `loadPendingSuggestion` refused a resolved row, so this is the one discard. `reminder_id`
  // holds the suggestion's id (no reminder exists).
  track("followup_dismissed", { reminder_id: id }, { userId, id: eventId("followup_dismissed", id) });

  revalidateReminderPaths(row.contactId);
}

/**
 * Undo for `discardSuggestedReminder`. The discard deliberately keeps the row (it is what
 * stops a re-paste re-suggesting it), so the inverse is one UPDATE back to pending. It
 * can only have been pending before: `loadPendingSuggestion` refuses anything else.
 * Only touches a row that is still discarded — not one confirmed in the meantime.
 */
export async function restoreSuggestedReminder(id: string) {
  const userId = await requireUserId();
  const db = await getDb();
  const restored = await db
    .update(suggestedReminders)
    .set({ status: "pending", resolvedAt: null })
    .where(
      and(
        eq(suggestedReminders.id, id),
        eq(suggestedReminders.userId, userId),
        eq(suggestedReminders.status, "discarded")
      )
    )
    .returning();
  if (restored[0]) revalidateReminderPaths(restored[0].contactId);
  return { restored: restored.length > 0 };
}

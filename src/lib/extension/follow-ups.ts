/**
 * Follow-up scheduling for the extension.
 *
 * A follow-up has to exist in two places to be real: `contacts.nextFollowUpAt`
 * drives the dashboard's "due follow-ups" list, while a `reminders` row is what
 * shows up on /reminders and in the notification panel. Writing only the
 * contact column produces a follow-up that is invisible in half the app, so
 * both are kept in step here.
 *
 * A follow-up that already has a reminder is moved, not doubled: the one named,
 * else the one the app itself would reschedule.
 */

import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts, reminders } from "@/db/schema";
import { snoozeReminderTo } from "@/lib/reminders";
import { ContactNotFoundError } from "@/lib/contact-writes";
import { reminderToReschedule, trackFollowUpSet } from "@/lib/reminder-writes";
import type { FollowUpInput } from "./contract";
import { ExtensionRouteError } from "./http";

export type ScheduleResult = {
  contactId: string;
  nextFollowUpAt: Date | null;
  reminderId: string | null;
};

/** Resolve `{ at }` / `{ inDays }` into a concrete timestamp, or null to clear. */
export function resolveFollowUpDate(input: FollowUpInput): Date | null {
  if ("inDays" in input) {
    const due = new Date();
    due.setDate(due.getDate() + input.inDays);
    return due;
  }
  if (!input.at) return null;
  const parsed = new Date(
    input.at.length <= 10 ? `${input.at}T12:00:00` : input.at
  );
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export async function scheduleContactFollowUp(
  userId: string,
  params: {
    contactId: string;
    followUp: FollowUpInput;
    /** Move this reminder. Must be this user's, for this contact. */
    reminderId?: string;
    title?: string;
  }
): Promise<ScheduleResult> {
  const db = await getDb();
  const due = resolveFollowUpDate(params.followUp);

  const contact = await db.query.contacts.findFirst({
    where: and(
      eq(contacts.id, params.contactId),
      eq(contacts.userId, userId)
    ),
    columns: { id: true, fullName: true },
  });
  if (!contact) throw new ContactNotFoundError();

  if (params.reminderId) {
    const named = await db.query.reminders.findFirst({
      where: and(
        eq(reminders.id, params.reminderId),
        eq(reminders.userId, userId),
        eq(reminders.contactId, contact.id)
      ),
      columns: { id: true },
    });
    // The same words for someone else's and for another contact's, so neither is confirmed.
    if (!named) throw new ExtensionRouteError("not_found", "Reminder not found.");
  }

  // Moving keeps the title. It takes the contact's date along only when the reminder is the
  // follow-up itself ("Send the deck" has a day of its own), so that date is always set below.
  const moving = due
    ? (params.reminderId ?? (await reminderToReschedule(userId, contact.id))?.id)
    : undefined;
  if (due && moving) await snoozeReminderTo(userId, moving, due);

  await db
    .update(contacts)
    .set({
      nextFollowUpAt: due,
      followUpStatus: due ? "pending" : "none",
      updatedAt: new Date(),
    })
    .where(and(eq(contacts.id, contact.id), eq(contacts.userId, userId)));

  if (moving) return { contactId: contact.id, nextFollowUpAt: due, reminderId: moving };

  // Clearing: drop the generated reminders we own so the two views agree.
  if (!due) {
    await db
      .delete(reminders)
      .where(
        and(
          eq(reminders.userId, userId),
          eq(reminders.contactId, contact.id),
          eq(reminders.createdBy, "extension"),
          eq(reminders.status, "pending")
        )
      );
    return { contactId: contact.id, nextFollowUpAt: null, reminderId: null };
  }

  const [reminder] = await db
    .insert(reminders)
    .values({
      userId,
      contactId: contact.id,
      title: params.title?.trim() || `Follow up with ${contact.fullName}`,
      dueDate: due,
      status: "pending",
      reminderType: "manual",
      actionKind: "follow_up",
      createdBy: "extension",
    })
    .returning();

  if (reminder) trackFollowUpSet(userId, reminder, "extension", { surface: "extension" });

  return {
    contactId: contact.id,
    nextFollowUpAt: due,
    reminderId: reminder?.id ?? null,
  };
}

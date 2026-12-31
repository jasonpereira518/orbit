/**
 * Guards every Undo the toasts offer.
 *
 * An Undo that quietly under-restores is worse than no Undo: the toast says "Undone",
 * the person believes it, and the state is subtly different from before. So each case
 * here performs an action, undoes it, and asserts the rows are back EXACTLY — including
 * the dependent rows an inverse is easy to forget.
 *
 * The two cases most worth keeping:
 *
 *   1. Completing a reminder closes its open action items. It used to close ALL of them,
 *      re-stamping `completedAt` on items finished days earlier. So a reopen that set
 *      every linked item back to open would have reopened work the person had already
 *      done. Asserted: only the items this completion closed come back, and an item that
 *      was already done keeps both its status and its original `completedAt`.
 *   2. Snooze writes `contacts.nextFollowUpAt`, which the dashboard's day presets also
 *      write. An Undo arriving after a newer reschedule must leave the newer value alone
 *      rather than clobber it.
 *
 * Run: npx tsx scripts/smoke-toast-undo.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  actionItems,
  aiSuggestions,
  contacts,
  interactions,
  recommendationFeedback,
  recommendations,
  reminderLists,
  reminders,
  suggestedReminders,
  userGoals,
  userSettings,
} from "../src/db/schema";
import { ensureUserSettings } from "../src/lib/user-settings";
import {
  completeReminder,
  reopenReminder,
  snoozeReminder,
  unsnoozeReminder,
} from "../src/lib/reminders";
import {
  dismissSuggestion,
  restoreSuggestion,
  scheduleContactFollowUp,
  unsnoozeReminderAction,
  reopenReminderAction,
  bulkReminderAction,
  createReminderList,
  deleteReminderAction,
  rescheduleReminderAction,
  restoreReminderAction,
  undoBulkReminderAction,
  clearContactFollowUp,
  undoClearContactFollowUpAction,
} from "../src/actions/reminders";
import { deleteInteractionForUser, logInteractionForUser } from "../src/lib/contact-writes";
import {
  discardSuggestedReminder,
  restoreSuggestedReminder,
} from "../src/actions/suggested-reminders";
import { deleteGoal, restoreGoal } from "../src/actions/goals";
import { recalibrateCloseness } from "../src/lib/closeness-cohort";
import { rescoreContact } from "../src/lib/closeness-materialize";
import { completeTouchForUser, undoTouchForUser, type TouchSnapshot } from "../src/lib/follow-up-touch";

const USER = "demo-user";
const OTHER = "smoke-toast-undo-other";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

const ms = (d: Date | null | undefined) => (d ? new Date(d).getTime() : null);

async function cleanup() {
  const db = await getDb();
  await db.delete(actionItems).where(eq(actionItems.userId, USER));
  await db.delete(reminders).where(eq(reminders.userId, USER));
  await db.delete(reminderLists).where(eq(reminderLists.userId, USER));
  await db.delete(suggestedReminders).where(eq(suggestedReminders.userId, USER));
  await db.delete(aiSuggestions).where(eq(aiSuggestions.userId, USER));
  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.delete(userGoals).where(eq(userGoals.userId, USER));
  await db.delete(contacts).where(inArray(contacts.userId, [USER, OTHER]));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
}

async function seedReminder(fullName: string) {
  const db = await getDb();
  const originalDue = new Date();
  originalDue.setDate(originalDue.getDate() - 4);
  const [contact] = await db
    .insert(contacts)
    .values({
      userId: USER,
      fullName,
      nextFollowUpAt: originalDue,
      followUpStatus: "pending",
    })
    .returning();
  const [reminder] = await db
    .insert(reminders)
    .values({
      userId: USER,
      contactId: contact.id,
      title: `Follow up with ${fullName}`,
      dueDate: originalDue,
      status: "pending",
    })
    .returning();
  return { contact, reminder, originalDue };
}

const LAST_TALKED = new Date("2026-06-01T12:00:00.000Z");

/** Someone "Mark as sent" has everything to do for: two reminders, a due date, a card, a nudge. */
async function seedTouchable(fullName: string) {
  const db = await getDb();
  const { contact, reminder, originalDue } = await seedReminder(fullName);
  await db.update(contacts).set({ lastInteractionAt: LAST_TALKED }).where(eq(contacts.id, contact.id));
  const [second] = await db
    .insert(reminders)
    .values({ userId: USER, contactId: contact.id, title: "Send the deck", dueDate: null, status: "pending" })
    .returning();
  const [older] = await db
    .insert(interactions)
    .values({ userId: USER, contactId: contact.id, interactionType: "meeting", rawNotes: "Coffee", interactionDate: LAST_TALKED })
    .returning();
  // What noticing a job move leaves on the timeline beside the nudge. Newer than the coffee,
  // but nobody talked to anybody, so it must not become the last touch.
  await db.insert(interactions).values({
    userId: USER,
    contactId: contact.id,
    interactionType: "job_change",
    source: "ai_derived",
    aiSummary: "Joined Stripe",
    interactionDate: new Date("2026-08-01T12:00:00.000Z"),
  });
  const [card] = await db.insert(recommendations).values(cardFor(contact.id, "heads_up")).returning();
  const [nudge] = await db
    .insert(aiSuggestions)
    .values({ userId: USER, suggestionType: "job_change_congrats", title: `${fullName} joined Stripe`, relatedContactIds: [contact.id], status: "pending" })
    .returning();
  return { contact, reminderIds: [reminder.id, second.id], originalDue, older, card, nudge };
}

function cardFor(contactId: string, kind: "heads_up" | "reconnect") {
  return { userId: USER, contactId, kind, score: 40, bucket: "today" as const, expiresAt: new Date(Date.now() + 86_400_000), inputsHash: "h" };
}

/** Run `fn` while the database refuses one kind of write, with an error no constraint raised. */
async function whileRefusing(event: "update" | "delete", table: string, fn: () => Promise<unknown>) {
  const db = await getDb();
  await db.execute(sql`create or replace function refuse_write() returns trigger as $$ begin raise exception 'refused'; end $$ language plpgsql`);
  await db.execute(sql.raw(`create trigger refuse_write_t before ${event} on ${table} for each row execute function refuse_write()`));
  try {
    return await fn();
  } finally {
    await db.execute(sql.raw(`drop trigger if exists refuse_write_t on ${table}`));
    await db.execute(sql`drop function if exists refuse_write()`);
  }
}

/** Everything "Mark as sent" and its Undo can change for one contact. */
async function touchState(contactId: string) {
  const db = await getDb();
  const [c, r, i, cards, feedback, nudges] = await Promise.all([
    db.query.contacts.findFirst({ where: eq(contacts.id, contactId) }),
    db.query.reminders.findMany({ where: eq(reminders.contactId, contactId) }),
    db.query.interactions.findMany({ where: eq(interactions.contactId, contactId) }),
    db.query.recommendations.findMany({ where: eq(recommendations.contactId, contactId) }),
    db.query.recommendationFeedback.findMany({ where: eq(recommendationFeedback.contactId, contactId) }),
    db.query.aiSuggestions.findMany({ where: eq(aiSuggestions.userId, USER) }),
  ]);
  const byId = (rows: { id: string; status: string }[]) => rows.map((x) => `${x.id}:${x.status}`).sort();
  return {
    due: ms(c?.nextFollowUpAt),
    followUpStatus: c?.followUpStatus,
    lastTouch: ms(c?.lastInteractionAt),
    reminders: byId(r),
    interactions: i.map((x) => x.id).sort(),
    cards: cards.map((x) => `${x.id}:${x.status}:${ms(x.actedAt)}:${ms(x.resolvedAt)}`).sort(),
    feedback: feedback.map((x) => `${x.recommendationId}:${x.action}`).sort(),
    nudges: byId(nudges.filter((x) => x.relatedContactIds?.[0] === contactId)),
  };
}

async function main() {
  console.log("Toast Undo round-trips");
  // The action-level inverses go through `requireUserId()`, which resolves to demo
  // mode's `demo-user` with no Clerk keys and NODE_ENV=development.
  delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  delete process.env.CLERK_SECRET_KEY;
  (process.env as Record<string, string>).NODE_ENV = "development";

  await cleanup();
  const db = await getDb();
  await ensureUserSettings(USER);

  /* ------------------------------------------------------------ snooze → unsnooze */

  {
    const { contact, reminder, originalDue } = await seedReminder("Sam Rivera");
    const snap = await snoozeReminder(USER, reminder.id, 7);
    check("snooze returns what it overwrote", !!snap && snap.previousDueDate !== null);

    const snoozed = await db.query.reminders.findFirst({ where: eq(reminders.id, reminder.id) });
    check("snooze moved the due date", ms(snoozed?.dueDate) !== ms(originalDue));

    const result = await unsnoozeReminder(USER, snap!);
    check("unsnooze reports it restored", result.restored);

    const after = await db.query.reminders.findFirst({ where: eq(reminders.id, reminder.id) });
    check("reminder due date is back exactly", ms(after?.dueDate) === ms(originalDue),
      `${after?.dueDate?.toISOString()} vs ${originalDue.toISOString()}`);
    check("reminder status is back", after?.status === "pending");

    const c = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("contact's follow-up clock is back too", ms(c?.nextFollowUpAt) === ms(originalDue));
    check("contact's follow-up status is back", c?.followUpStatus === "pending");
  }

  /* -------------------------------------- an Undo never clobbers a newer reschedule */

  {
    const { contact, reminder } = await seedReminder("Jordan Lee");
    const snap = await snoozeReminder(USER, reminder.id, 7);
    // Something else reschedules the contact in the seconds before Undo is pressed.
    await scheduleContactFollowUp(contact.id, 3);
    const rescheduled = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });

    await unsnoozeReminder(USER, snap!);
    const c = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("the newer reschedule survives the Undo", ms(c?.nextFollowUpAt) === ms(rescheduled?.nextFollowUpAt),
      `${c?.nextFollowUpAt?.toISOString()} vs ${rescheduled?.nextFollowUpAt?.toISOString()}`);
  }

  /* ------------------------------------------------------------ complete → reopen */

  {
    const { contact, reminder, originalDue } = await seedReminder("Priya Nair");
    const [interaction] = await db
      .insert(interactions)
      .values({ userId: USER, contactId: contact.id })
      .returning();
    const finishedEarlier = new Date("2026-08-01T12:00:00.000Z");
    const [alreadyDone] = await db
      .insert(actionItems)
      .values({
        userId: USER,
        contactId: contact.id,
        interactionId: interaction.id,
        reminderId: reminder.id,
        text: "Send the deck",
        itemHash: "hash-already-done",
        status: "done",
        completedAt: finishedEarlier,
      })
      .returning();
    const [stillOpen] = await db
      .insert(actionItems)
      .values({
        userId: USER,
        contactId: contact.id,
        interactionId: interaction.id,
        reminderId: reminder.id,
        text: "Intro her to Marcus",
        itemHash: "hash-still-open",
        status: "open",
      })
      .returning();

    const snap = await completeReminder(USER, reminder.id);
    check("completion reports only the item it closed",
      snap?.closedActionItemIds.length === 1 && snap.closedActionItemIds[0] === stillOpen.id,
      JSON.stringify(snap?.closedActionItemIds));

    const doneAfterComplete = await db.query.actionItems.findFirst({ where: eq(actionItems.id, alreadyDone.id) });
    check("completing no longer re-stamps an item finished earlier",
      ms(doneAfterComplete?.completedAt) === ms(finishedEarlier),
      `${doneAfterComplete?.completedAt?.toISOString()}`);

    const clearedNow = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("completing the contact's follow-up reminder clears their follow-up clock",
      clearedNow?.nextFollowUpAt === null && clearedNow?.followUpStatus === "none",
      `${clearedNow?.nextFollowUpAt?.toISOString()} ${clearedNow?.followUpStatus}`);
    check("…and the snapshot remembers what it cleared",
      snap?.clearedFollowUp?.contactId === contact.id &&
        snap.clearedFollowUp.previousNextFollowUpAt === originalDue.toISOString(),
      JSON.stringify(snap?.clearedFollowUp));

    const result = await reopenReminder(USER, snap!);
    check("reopen reports it restored", result.restored);

    const r = await db.query.reminders.findFirst({ where: eq(reminders.id, reminder.id) });
    check("reminder is pending again", r?.status === "pending");

    const reopened = await db.query.actionItems.findFirst({ where: eq(actionItems.id, stillOpen.id) });
    check("the item it closed is open again", reopened?.status === "open" && reopened.completedAt === null);

    const untouched = await db.query.actionItems.findFirst({ where: eq(actionItems.id, alreadyDone.id) });
    check("the item done beforehand stays done", untouched?.status === "done");
    check("…with its original completedAt", ms(untouched?.completedAt) === ms(finishedEarlier));

    const clockBack = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("reopen puts the follow-up clock back exactly",
      ms(clockBack?.nextFollowUpAt) === ms(originalDue) && clockBack?.followUpStatus === "pending");

    const again = await reopenReminder(USER, snap!);
    check("reopening a reminder that is no longer done does nothing", again.restored === false);
  }

  /* ------------------------- a reminder at another instant is not the follow-up */
  {
    const { contact, reminder, originalDue } = await seedReminder("Alex Moreno");
    await db.update(reminders).set({ dueDate: new Date(originalDue.getTime() + 86_400_000) })
      .where(eq(reminders.id, reminder.id));
    const snap = await completeReminder(USER, reminder.id);
    const c = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("a reminder due at a different instant leaves the clock alone",
      ms(c?.nextFollowUpAt) === ms(originalDue) && snap?.clearedFollowUp === undefined);
  }

  /* --------------------- Undo of a completion never clobbers a newer booking */
  {
    const { contact, reminder } = await seedReminder("Taylor Brooks");
    const snap = await completeReminder(USER, reminder.id);
    await scheduleContactFollowUp(contact.id, 3);
    const rebooked = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    await reopenReminder(USER, snap!);
    const c = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("a follow-up booked after the completion survives its Undo",
      ms(c?.nextFollowUpAt) === ms(rebooked?.nextFollowUpAt));
  }

  /* ------------------------------------------------ dismiss suggestion → restore */

  {
    const [s] = await db
      .insert(aiSuggestions)
      .values({ userId: USER, suggestionType: "dormant_high_value", title: "Reconnect with Ana", status: "pending" })
      .returning();
    await dismissSuggestion(s.id);
    const dismissed = await db.query.aiSuggestions.findFirst({ where: eq(aiSuggestions.id, s.id) });
    check("dismiss marks it dismissed", dismissed?.status === "dismissed");

    const result = await restoreSuggestion(s.id);
    const back = await db.query.aiSuggestions.findFirst({ where: eq(aiSuggestions.id, s.id) });
    check("restore puts it back to pending", result.restored && back?.status === "pending");

    const noop = await restoreSuggestion(s.id);
    check("restoring one that is not dismissed does nothing", noop.restored === false);
  }

  /* ---------------------------------- discard suggested reminder → restore */

  {
    const [sr] = await db
      .insert(suggestedReminders)
      .values({
        userId: USER,
        captureBatchId: randomUUID(),
        title: "Send Ana the recording",
        rawDatePhrase: "Friday",
        dueDate: new Date(),
        sourceExcerpt: "I'll send Ana the recording Friday",
        sourceHash: "src-hash",
        itemHash: "item-hash-sr",
        status: "pending",
      })
      .returning();
    await discardSuggestedReminder(sr.id);
    const discarded = await db.query.suggestedReminders.findFirst({ where: eq(suggestedReminders.id, sr.id) });
    check("discard keeps the row, marked discarded", discarded?.status === "discarded" && discarded.resolvedAt !== null);

    const result = await restoreSuggestedReminder(sr.id);
    const back = await db.query.suggestedReminders.findFirst({ where: eq(suggestedReminders.id, sr.id) });
    check("restore returns it to pending", result.restored && back?.status === "pending");
    check("…and clears resolvedAt", back?.resolvedAt === null);
  }

  /* ------------------------------------------------------ delete goal → restore */

  {
    const createdAt = new Date("2026-07-15T09:30:00.000Z");
    const [goal] = await db
      .insert(userGoals)
      .values({ userId: USER, text: "Land a PM role at a climate company", createdAt })
      .returning();

    const snap = await deleteGoal(goal.id);
    const gone = await db.query.userGoals.findFirst({ where: eq(userGoals.id, goal.id) });
    check("delete removes the goal", !gone && !!snap);

    const result = await restoreGoal(snap!);
    const back = await db.query.userGoals.findFirst({ where: eq(userGoals.id, goal.id) });
    check("restore brings back the SAME id", result.restored && back?.id === goal.id);
    check("…with the same text", back?.text === goal.text);
    check("…and the same createdAt, so it keeps its place in the list", ms(back?.createdAt) === ms(createdAt));

    const twice = await restoreGoal(snap!);
    check("restoring twice does not duplicate or overwrite", twice.restored === false);
    const count = await db.query.userGoals.findMany({ where: and(eq(userGoals.userId, USER), eq(userGoals.id, goal.id)) });
    check("…exactly one row", count.length === 1);

    const forged = await restoreGoal({ ...snap!, id: randomUUID(), text: "" });
    check("a snapshot with no text is refused", forged.restored === false);
  }

  /* ------------------------------------------------ delete → restore (soft delete) */

  {
    const { reminder } = await seedReminder("Morgan Ellis");
    const snap = await deleteReminderAction(reminder.id);
    check("delete returns a snapshot", snap?.previousStatus === "pending");
    const gone = await db.query.reminders.findFirst({ where: eq(reminders.id, reminder.id) });
    check("delete is soft: the row is dismissed, not removed", gone?.status === "dismissed");

    const again = await deleteReminderAction(reminder.id);
    check("deleting an already-deleted reminder is a no-op", again === null);

    const result = await restoreReminderAction(snap!);
    check("restore reports it restored", result.restored);
    const back = await db.query.reminders.findFirst({ where: eq(reminders.id, reminder.id) });
    check("status is back exactly", back?.status === "pending");

    const twice = await restoreReminderAction(snap!);
    check("a second restore finds nothing to undo", twice.restored === false);

    const forged = await restoreReminderAction({ ...snap!, previousStatus: "exploded" });
    check("an unknown status in a delete snapshot is refused", forged.restored === false);
  }

  /* ---------------------------------------- reschedule to a day → unsnooze */

  {
    const { contact, reminder, originalDue } = await seedReminder("Robin Okafor");
    const target = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const snap = await rescheduleReminderAction(reminder.id, target);
    const moved = await db.query.reminders.findFirst({ where: eq(reminders.id, reminder.id) });
    check("reschedule stores the day at noon UTC (date-only)",
      moved?.dueDate?.toISOString() === `${target}T12:00:00.000Z`, moved?.dueDate?.toISOString());
    const c1 = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("reschedule mirrors the contact's follow-up clock", ms(c1?.nextFollowUpAt) === ms(moved?.dueDate));

    await unsnoozeReminderAction(snap!);
    const back = await db.query.reminders.findFirst({ where: eq(reminders.id, reminder.id) });
    check("its Undo is the snooze Undo", ms(back?.dueDate) === ms(originalDue));

    let refused = false;
    try {
      await rescheduleReminderAction(reminder.id, "2026-02-30");
    } catch {
      refused = true;
    }
    check("an impossible date is refused, not rolled into March", refused);
  }

  /* ----------------------- snoozing a to-do that is not the follow-up leaves it */

  {
    const { contact, reminder, originalDue } = await seedReminder("Alexis Moreno");
    const separate = new Date(originalDue.getTime() + 86_400_000);
    await db.update(reminders).set({ title: "Send Alexis the deck", dueDate: separate }).where(eq(reminders.id, reminder.id));
    const clock = async () => (await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) }))!;
    const snap = await snoozeReminder(USER, reminder.id, 7);
    check("snoozing a separate to-do leaves the follow-up date alone", ms((await clock()).nextFollowUpAt) === ms(originalDue), String((await clock()).nextFollowUpAt));
    await unsnoozeReminder(USER, snap!);
    check("…and so does its Undo", ms((await clock()).nextFollowUpAt) === ms(originalDue));
    for (const title of ["Follow up after Design sync", "Follow up with Alexis Moreno about the intro"]) {
      await db.update(reminders).set({ title, dueDate: separate }).where(eq(reminders.id, reminder.id));
      await snoozeReminder(USER, reminder.id, 7);
      check(`…and so does "${title}"`, ms((await clock()).nextFollowUpAt) === ms(originalDue), String((await clock()).nextFollowUpAt));
    }

    // Completing the follow-up cleared the date, so reopening it puts one back, whatever it is called.
    await db.update(reminders).set({ title: "Ask Alexis about the role", dueDate: originalDue }).where(eq(reminders.id, reminder.id));
    await completeReminder(USER, reminder.id);
    check("completing the follow-up clears the date", (await clock()).nextFollowUpAt === null);
    const reopened = await snoozeReminder(USER, reminder.id, 7);
    check("…and snoozing it after that books it again", ms((await clock()).nextFollowUpAt) === Date.parse(reopened!.snoozedTo), String((await clock()).nextFollowUpAt));

    await db.update(reminders).set({ title: "Send Alexis the deck" }).where(eq(reminders.id, reminder.id));
    await db.update(contacts).set({ nextFollowUpAt: null, followUpStatus: "none" }).where(eq(contacts.id, contact.id));
    await snoozeReminder(USER, reminder.id, 7);
    const none = await clock();
    check("snoozing one never books a follow-up", none.nextFollowUpAt === null && none.followUpStatus === "none", JSON.stringify([none.nextFollowUpAt, none.followUpStatus]));
  }

  /* ------------------------------------------ bulk: one Undo reverses the lot */

  {
    const a = await seedReminder("Bulk A");
    const b = await seedReminder("Bulk B");
    const c = await seedReminder("Bulk C");
    const ids = [a.reminder.id, b.reminder.id, c.reminder.id];

    const done = await bulkReminderAction(ids, { op: "done" });
    check("bulk done succeeds", done.ok && done.value.count === 3);
    const doneRows = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
    check("all three are done", ids.every((id) => doneRows.find((r) => r.id === id)?.status === "done"));
    const undoneDone = await undoBulkReminderAction(done.ok ? done.value.snapshot : ({} as never));
    check("one Undo reopens all three", undoneDone.restored);
    const reopened = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
    check("…every one is pending again", ids.every((id) => reopened.find((r) => r.id === id)?.status === "pending"));

    const del = await bulkReminderAction(ids, { op: "delete" });
    check("bulk delete succeeds", del.ok && del.value.count === 3);
    await undoBulkReminderAction(del.ok ? del.value.snapshot : ({} as never));
    const restoredRows = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
    check("one Undo restores every deleted row",
      ids.every((id) => restoredRows.find((r) => r.id === id)?.status === "pending"));

    const target = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const snoozed = await bulkReminderAction(ids, { op: "snooze", ymd: target });
    check("bulk snooze succeeds", snoozed.ok && snoozed.value.count === 3);
    await undoBulkReminderAction(snoozed.ok ? snoozed.value.snapshot : ({} as never));
    const unsnoozed = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
    check("one Undo puts every due date back",
      [a, b, c].every((s) => ms(unsnoozed.find((r) => r.id === s.reminder.id)?.dueDate) === ms(s.originalDue)));

    const list = await createReminderList("Bulk target");
    check("list created", list.ok);
    const listId = list.ok ? list.value.id : "";
    const moved = await bulkReminderAction(ids, { op: "move", listId });
    check("bulk move succeeds", moved.ok && moved.value.count === 3);
    const movedRows = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
    check("all three are in the new list", ids.every((id) => movedRows.find((r) => r.id === id)?.listId === listId));
    await undoBulkReminderAction(moved.ok ? moved.value.snapshot : ({} as never));
    const movedBack = await db.query.reminders.findMany({ where: eq(reminders.userId, USER) });
    check("one Undo puts every row back in its old list (unfiled stays unfiled)",
      ids.every((id) => movedBack.find((r) => r.id === id)?.listId === null));

    const foreign = await bulkReminderAction([randomUUID()], { op: "done" });
    check("ids that aren't yours touch nothing", foreign.ok && foreign.value.count === 0);
    const empty = await bulkReminderAction([], { op: "done" });
    check("an empty selection is refused with a readable message", !empty.ok);
  }

  /* --------------------------------- clear follow-up → one Undo puts it all back */

  {
    const { contact, reminder, originalDue } = await seedReminder("Quinn Avery");
    const cleared = await clearContactFollowUp(contact.id);
    check("clearing hands back a snapshot naming what it closed",
      cleared.snapshot?.completions.length === 1 && cleared.snapshot.completions[0].reminderId === reminder.id,
      JSON.stringify(cleared.snapshot));

    // Forged BEFORE the real Undo: afterwards the guards would refuse it anyway (nothing left
    // to restore), so only here does the check prove the snapshot itself is validated.
    const forged = await undoClearContactFollowUpAction({ ...cleared.snapshot, previousFollowUpStatus: "exploded" });
    check("a forged clear snapshot is refused", forged.restored === false);
    const rForged = await db.query.reminders.findFirst({ where: eq(reminders.id, reminder.id) });
    const cForged = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("a refused forged snapshot changes nothing",
      rForged?.status === "done" && cForged?.nextFollowUpAt == null, JSON.stringify({ r: rForged?.status, c: cForged?.nextFollowUpAt }));

    const result = await undoClearContactFollowUpAction(cleared.snapshot);
    check("Undo reports it restored", result.restored);
    const r = await db.query.reminders.findFirst({ where: eq(reminders.id, reminder.id) });
    check("the reminder it closed is pending again", r?.status === "pending");
    const c = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("the follow-up clock is back exactly",
      ms(c?.nextFollowUpAt) === ms(originalDue) && c?.followUpStatus === "pending");

    const again = await undoClearContactFollowUpAction(cleared.snapshot);
    check("a second Undo finds nothing to restore", again.restored === false);
  }

  /* ------------------------------------- mark as sent → one Undo puts it all back */

  {
    const { contact, reminderIds, card, nudge } = await seedTouchable("Nadia Osei");
    const before = await touchState(contact.id);

    const marked = await completeTouchForUser(USER, contact.id, { channel: "linkedin_message", notes: "Hi" });
    check("marking sent closes both reminders", marked.remindersClosed === 2, String(marked.remindersClosed));
    const logged = await db.query.interactions.findFirst({ where: eq(interactions.id, marked.snapshot.interactionId) });
    check("…logs the message as sent by the person",
      logged?.rawNotes === "Hi" && logged.direction === "out" && logged.source === "follow_up" &&
        logged.interactionType === "linkedin_message" && logged.aiSummary === "Sent LinkedIn follow-up",
      JSON.stringify(logged));
    const after = await touchState(contact.id);
    check("…clears the due date and closes the reminders",
      after.due === null && after.followUpStatus === "none" && reminderIds.every((id) => after.reminders.includes(`${id}:done`)),
      JSON.stringify(after));
    const answered = await db.query.recommendations.findFirst({ where: eq(recommendations.id, card.id) });
    check("…answers their Radar card, dated no later than the message",
      answered?.status === "accepted" && answered.actedAt! <= logged!.interactionDate, answered?.status);
    check("…and retires the congratulations nudge", after.nudges.join() === `${nudge.id}:dismissed`, after.nudges.join());

    const undone = await undoTouchForUser(USER, marked.snapshot);
    check("Undo reports it restored", undone.restored);
    const restored = await touchState(contact.id);
    check("one Undo puts back the reminders, due date, message, last touch, card, feedback and nudge",
      JSON.stringify(restored) === JSON.stringify(before), `${JSON.stringify(restored)} vs ${JSON.stringify(before)}`);

    // Something else closes the reminders again: a late second press must not reopen them.
    await clearContactFollowUp(contact.id);
    const moved = await touchState(contact.id);
    const again = await undoTouchForUser(USER, marked.snapshot);
    check("a second Undo restores nothing", again.restored === false);
    check("…and changes nothing", JSON.stringify(await touchState(contact.id)) === JSON.stringify(moved));
  }

  /* ------------ "last talked" with no interaction behind it (date met, an import) */

  {
    const [contact] = await db
      .insert(contacts)
      .values({ userId: USER, fullName: "Ines Duarte", lastInteractionAt: LAST_TALKED })
      .returning();
    const lastTouch = async () => (await touchState(contact.id)).lastTouch;

    const first = await completeTouchForUser(USER, contact.id, { channel: "linkedin_message", notes: "Hi" });
    await undoTouchForUser(USER, first.snapshot);
    check("Undo brings back a last-talked date no interaction accounts for",
      (await lastTouch()) === ms(LAST_TALKED), String(await lastTouch()));

    const second = await completeTouchForUser(USER, contact.id, { channel: "linkedin_message", notes: "Hi" });
    const future = new Date(Date.now() + 86_400_000).toISOString();
    await undoTouchForUser(USER, { ...second.snapshot, previousLastInteractionAt: future });
    check("a date in the future is ignored", (await lastTouch()) === null, String(await lastTouch()));

    await db.update(contacts).set({ lastInteractionAt: LAST_TALKED }).where(eq(contacts.id, contact.id));
    const third = await completeTouchForUser(USER, contact.id, { channel: "linkedin_message", notes: "Hi" });
    const call = await logInteractionForUser(
      USER,
      { contactId: contact.id, interactionType: "call", rawNotes: "They rang back" },
      { skipRevalidate: true }
    );
    await undoTouchForUser(USER, third.snapshot);
    check("a touch logged since the mark stays the last one",
      (await lastTouch()) === ms(call.interactionDate), String(await lastTouch()));
  }

  /* -------------------------------- closeness is scored from the date Undo restored */

  {
    const { contact } = await seedTouchable("Tomas Vega");
    // Newer than the coffee, and with no interaction behind it.
    const imported = new Date(Date.now() - 3 * 86_400_000);
    await db.update(contacts).set({ lastInteractionAt: imported }).where(eq(contacts.id, contact.id));
    await recalibrateCloseness(USER);
    check("closeness can be scored here", await rescoreContact(USER, contact.id));
    const raw = async () => (await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) }))!.closenessRaw!;
    const before = await raw();
    const { snapshot } = await completeTouchForUser(USER, contact.id, { channel: "note" });
    await undoTouchForUser(USER, snapshot);
    check("Undo leaves the closeness score where it was", Math.abs((await raw()) - before) < 0.01, `${await raw()} vs ${before}`);
  }

  /* ----------------------- a newer Radar card keeps its place; the rest is undone */

  {
    const { contact, card } = await seedTouchable("Omar Haddad");
    const [other] = await db.insert(recommendations).values(cardFor(contact.id, "reconnect")).returning();
    const before = await touchState(contact.id);
    const marked = await completeTouchForUser(USER, contact.id, { channel: "note" });
    const [newer] = await db.insert(recommendations).values(cardFor(contact.id, "heads_up")).returning();

    const undone = await undoTouchForUser(USER, marked.snapshot);
    check("Undo still works when a newer card took the old one's place", undone.restored);
    const cards = await db.query.recommendations.findMany({ where: eq(recommendations.contactId, contact.id) });
    const status = (id: string) => cards.find((c) => c.id === id)?.status;
    check("…the replaced card stays answered, the newer one and the other kind are live",
      status(card.id) === "accepted" && status(newer.id) === "pending" && status(other.id) === "pending",
      JSON.stringify(cards.map((c) => [c.kind, c.status])));
    const after = await touchState(contact.id);
    check("…only the replaced card keeps its feedback", after.feedback.join() === `${card.id}:accepted`, after.feedback.join());
    check("…and everything else is back",
      JSON.stringify({ ...after, cards: 0, feedback: 0 }) === JSON.stringify({ ...before, cards: 0, feedback: 0 }), JSON.stringify(after));
  }

  /* ------------------- an Undo that fails halfway says so, and a second one finishes */

  for (const [label, event, table] of [
    ["the Radar card can't be put back", "update", "recommendations"],
    ["its feedback can't be removed", "delete", "recommendation_feedback"],
  ] as const) {
    const { contact } = await seedTouchable(`Halfway ${event}`);
    const before = await touchState(contact.id);
    const { snapshot } = await completeTouchForUser(USER, contact.id, { channel: "linkedin_message", notes: "Hi" });
    const threw = await whileRefusing(event, table, () => undoTouchForUser(USER, snapshot)).then(() => false, () => true);
    check(`Undo fails when ${label}`, threw);
    check("…and keeps the logged message", (await touchState(contact.id)).interactions.includes(snapshot.interactionId));
    const retried = await undoTouchForUser(USER, snapshot).catch(() => ({ restored: false }));
    check("…so pressing it again reports it restored", retried.restored);
    const restored = await touchState(contact.id);
    check("…and puts everything back", JSON.stringify(restored) === JSON.stringify(before),
      `${JSON.stringify(restored)} vs ${JSON.stringify(before)}`);
  }

  /* ----------------------------- a mark-as-sent snapshot only reaches its own rows */

  {
    const mine = await seedTouchable("Priyanka Rao");
    const bystander = await seedTouchable("Bea Lindqvist");
    const [stranger] = await db.insert(contacts).values({ userId: OTHER, fullName: "Not Yours" }).returning();
    const [theirs] = await db
      .insert(interactions)
      .values({ userId: OTHER, contactId: stranger.id, source: "follow_up", rawNotes: "Theirs" })
      .returning();
    const [theirCard] = await db
      .insert(recommendations)
      .values({ ...cardFor(stranger.id, "heads_up"), userId: OTHER, status: "accepted" })
      .returning();

    const [beasItem] = await db
      .insert(actionItems)
      .values({
        userId: USER,
        contactId: bystander.contact.id,
        interactionId: bystander.older.id,
        reminderId: bystander.reminderIds[0],
        text: "Send Bea the notes",
        itemHash: "hash-bea",
        status: "done",
      })
      .returning();

    const { snapshot } = await completeTouchForUser(USER, mine.contact.id, { channel: "email", notes: "Mine" });
    const { snapshot: elsewhere } = await completeTouchForUser(USER, bystander.contact.id, { channel: "email", notes: "Bea" });
    // Live again, with accepted feedback: what a half-finished Undo for Bea would leave.
    const [beasCard] = await db.insert(recommendations).values(cardFor(bystander.contact.id, "reconnect")).returning();
    await db
      .insert(recommendationFeedback)
      .values({ userId: USER, contactId: bystander.contact.id, recommendationId: beasCard.id, kind: "reconnect", action: "accepted" });
    const marked = await touchState(mine.contact.id);
    const beaMarked = await touchState(bystander.contact.id);

    const forgeries: Array<[string, TouchSnapshot]> = [
      ["another account's interaction", { ...snapshot, interactionId: theirs.id }],
      ["an interaction that isn't a follow-up", { ...snapshot, interactionId: mine.older.id }],
      ["a follow-up logged for someone else", { ...snapshot, interactionId: elsewhere.interactionId }],
    ];
    for (const [label, forged] of forgeries) {
      const result = await undoTouchForUser(USER, forged);
      check(`a snapshot naming ${label} is refused`, result.restored === false);
      check("…and changes nothing", JSON.stringify(await touchState(mine.contact.id)) === JSON.stringify(marked));
    }
    check("another account's interaction is still there",
      Boolean(await db.query.interactions.findFirst({ where: eq(interactions.id, theirs.id) })));
    const notMine = await undoTouchForUser(OTHER, snapshot);
    check("someone else can't undo it", notMine.restored === false && JSON.stringify(await touchState(mine.contact.id)) === JSON.stringify(marked));

    // A real mark, padded with rows it never touched.
    const [first, ...rest] = snapshot.cleared.completions;
    await undoTouchForUser(USER, {
      ...snapshot,
      reachedOut: {
        recommendationIds: [...snapshot.reachedOut.recommendationIds, ...elsewhere.reachedOut.recommendationIds, beasCard.id, theirCard.id],
        suggestionIds: [...snapshot.reachedOut.suggestionIds, ...elsewhere.reachedOut.suggestionIds],
      },
      cleared: {
        ...snapshot.cleared,
        completions: [{ ...first, closedActionItemIds: [beasItem.id] }, ...rest, ...elsewhere.cleared.completions],
      },
    });
    check("a padded snapshot leaves another contact's rows alone",
      JSON.stringify(await touchState(bystander.contact.id)) === JSON.stringify(beaMarked), JSON.stringify(await touchState(bystander.contact.id)));
    const beasItemAfter = await db.query.actionItems.findFirst({ where: eq(actionItems.id, beasItem.id) });
    check("…including their finished action item", beasItemAfter?.status === "done", beasItemAfter?.status);
    check("…while its own rows come back", (await touchState(mine.contact.id)).reminders.every((r) => r.endsWith(":pending")));
    const foreignCard = await db.query.recommendations.findFirst({ where: eq(recommendations.id, theirCard.id) });
    check("…and another account's card", foreignCard?.status === "accepted", foreignCard?.status);
  }

  /* ------------------- chat card: Log touch and Note → Undo leaves no trace behind */

  {
    const { contact, reminder, originalDue } = await seedReminder("Rowan Ellis");
    // What the card's action and its Undo call, without the request they need to revalidate.
    const { snapshot } = await completeTouchForUser(USER, contact.id, { channel: "note" });
    const afterTouch = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("the touch moved the contact's last touch", afterTouch?.lastInteractionAt != null);

    await undoTouchForUser(USER, snapshot);
    const gone = await db.query.interactions.findFirst({ where: eq(interactions.id, snapshot.interactionId) });
    check("Undo deletes the touch", gone === undefined);
    const r = await db.query.reminders.findFirst({ where: eq(reminders.id, reminder.id) });
    check("the reminder the touch closed is pending again", r?.status === "pending");
    const c = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("the follow-up clock is back and the contact has no last touch",
      ms(c?.nextFollowUpAt) === ms(originalDue) && c?.followUpStatus === "pending" && c?.lastInteractionAt == null,
      JSON.stringify({ next: c?.nextFollowUpAt, status: c?.followUpStatus, last: c?.lastInteractionAt }));

    const quiet = { skipRevalidate: true, skipEmbedding: true, skipSummary: true };
    const note = await logInteractionForUser(USER, { contactId: contact.id, rawNotes: "Moving to Lisbon in March", interactionType: "note" }, quiet);
    await deleteInteractionForUser(USER, note.id, quiet);
    const noteGone = await db.query.interactions.findFirst({ where: eq(interactions.id, note.id) });
    const c2 = await db.query.contacts.findFirst({ where: eq(contacts.id, contact.id) });
    check("a chat note's Undo deletes it and leaves no last touch", noteGone === undefined && c2?.lastInteractionAt == null);
  }

  /* ------------------------------------------------ forged snapshots are refused */

  {
    const { reminder } = await seedReminder("Casey Tran");
    const snap = await snoozeReminder(USER, reminder.id, 7);
    const forged = await unsnoozeReminderAction({ ...snap!, previousStatus: "exploded" });
    check("an unknown status in a snooze snapshot is refused", forged.restored === false);

    const completion = await completeReminder(USER, reminder.id);
    const forgedReopen = await reopenReminderAction({ ...completion!, previousStatus: "done" });
    check("a completion snapshot claiming it was already done is refused", forgedReopen.restored === false);
    const forgedClock = await reopenReminderAction({
      ...completion!, previousStatus: "pending",
      clearedFollowUp: { contactId: reminder.contactId!, previousNextFollowUpAt: "not a date", previousFollowUpStatus: "pending" },
    });
    check("a completion snapshot with a malformed clock is refused", forgedClock.restored === false);
  }

  await cleanup();
  console.log("\nAll toast Undo round-trips passed");
}

run(main);

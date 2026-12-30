/**
 * Guards the follow-up write paths the dashboard's Due follow-ups row drives.
 *
 * Three defects motivated this file, all of them silent:
 *
 *   1. A day preset overwrote the reminder's TITLE. Pressing "7d" on a reminder
 *      you had written yourself ("Send Priya the deck") renamed it to the
 *      generated "Follow up with Priya" and reset its type to "manual".
 *   2. Clearing a follow-up also marks every pending reminder for the contact
 *      done — and said only "Follow-up cleared", so the count was invisible.
 *   3. The two paths that write `contacts.nextFollowUpAt` (the row's day presets
 *      and the reminder's snooze) clamped their day counts differently.
 *
 * Presets deliberately schedule from TODAY, not from the existing due date: on a
 * row reading "Overdue 31 days", a relative snooze would land three days ago and
 * still be overdue. That is asserted here so it cannot be "fixed" into a bug.
 *
 * Run: npx tsx scripts/smoke-follow-up-actions.ts
 */
import "./smoke/_env";

import { and, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { aiSuggestions, contacts, recommendations, reminders, userSettings } from "../src/db/schema";
import { ensureUserSettings } from "../src/lib/user-settings";
import { loadDashboardReminders, snoozeReminder } from "../src/lib/reminders";
import { loadNotificationPanel } from "../src/lib/notification-panel";
import {
  clearContactFollowUp,
  scheduleContactFollowUp,
  scheduleContactFollowUpAt,
} from "../src/actions/reminders";
import { markContactReachedOutForUser } from "../src/lib/radar/actions-core";
import { draftContactFollowUp } from "../src/actions/contacts";
import { encrypt } from "../src/lib/crypto";

const USER = "demo-user";
const HANDWRITTEN = "Send Priya the deck";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

/** Whole days between two dates, rounded — avoids DST/second-boundary flake. */
function daysFromToday(d: Date | null | undefined) {
  if (!d) return null;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const target = new Date(d);
  target.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - start.getTime()) / 86_400_000);
}

async function cleanup() {
  const db = await getDb();
  await db.delete(reminders).where(eq(reminders.userId, USER));
  await db.delete(aiSuggestions).where(eq(aiSuggestions.userId, USER));
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
}

async function seedContact(fullName: string, overdueDays: number) {
  const db = await getDb();
  const due = new Date();
  due.setDate(due.getDate() - overdueDays);
  const [contact] = await db
    .insert(contacts)
    .values({
      userId: USER,
      fullName,
      nextFollowUpAt: due,
      followUpStatus: "pending",
    })
    .returning();
  return contact;
}

async function main() {
  console.log("Follow-up actions");
  // These actions go through `requireUserId()`. With no Clerk keys AND
  // NODE_ENV=development, that resolves to demo mode's `demo-user` — the identity
  // seeded below. `.claude/preview-demo.sh` sets the same two for the same reason.
  delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  delete process.env.CLERK_SECRET_KEY;
  (process.env as Record<string, string>).NODE_ENV = "development";

  await cleanup();
  const db = await getDb();
  await ensureUserSettings(USER);

  /* ---------------------------------- presets schedule from TODAY, not from the due date */

  const overdue = await seedContact("Olivia Brooks", 31);
  await scheduleContactFollowUp(overdue.id, 3);

  const afterPreset = await db.query.contacts.findFirst({
    where: eq(contacts.id, overdue.id),
  });
  check(
    "a 3d preset on a 31-day-overdue contact lands 3 days from today",
    daysFromToday(afterPreset?.nextFollowUpAt) === 3,
    `got ${daysFromToday(afterPreset?.nextFollowUpAt)}`
  );
  check(
    "…and is therefore no longer overdue",
    (afterPreset?.nextFollowUpAt as Date) > new Date()
  );

  /* --------------------------------------------- rescheduling changes WHEN, not WHAT */

  const named = await seedContact("Priya Nair", 5);
  const [handwritten] = await db
    .insert(reminders)
    .values({
      userId: USER,
      contactId: named.id,
      title: HANDWRITTEN,
      dueDate: new Date(),
      reminderType: "note_action",
      status: "pending",
      createdBy: "user",
    })
    .returning();

  await scheduleContactFollowUp(named.id, 7);

  const afterReschedule = await db.query.reminders.findFirst({
    where: eq(reminders.id, handwritten.id),
  });
  check(
    "a preset preserves a hand-written reminder title",
    afterReschedule?.title === HANDWRITTEN,
    `got ${JSON.stringify(afterReschedule?.title)}`
  );
  check(
    "a preset preserves the reminder's own type",
    afterReschedule?.reminderType === "note_action",
    `got ${afterReschedule?.reminderType}`
  );
  check(
    "…while still moving its due date to 7 days out",
    daysFromToday(afterReschedule?.dueDate) === 7,
    `got ${daysFromToday(afterReschedule?.dueDate)}`
  );

  /* -------------------------- a follow-up is never booked by moving some other reminder */

  const remind = async (contactId: string, title: string, reminderType: string, days: number) =>
    (
      await db
        .insert(reminders)
        .values({ userId: USER, contactId, title, reminderType, dueDate: new Date(Date.now() + days * 86_400_000), status: "pending", createdBy: "user" })
        .returning()
    )[0]!;
  for (const [how, schedule] of [
    ["a preset", (id: string) => scheduleContactFollowUp(id, 14)],
    ["a picked date", (id: string) => scheduleContactFollowUpAt(id, new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10))],
  ] as const) {
    const dueIn = async (id: string) => daysFromToday((await db.query.reminders.findFirst({ where: eq(reminders.id, id) }))?.dueDate);
    const pendingFor = (contactId: string) => db.query.reminders.findMany({ where: and(eq(reminders.contactId, contactId), eq(reminders.status, "pending")) });

    const meeting = await seedContact(`Prep ${how}`, 1);
    const prep = await remind(meeting.id, "Prep for Board call", "pre_meeting", 1);
    await schedule(meeting.id);
    check(`${how} leaves meeting prep where it is`, (await dueIn(prep.id)) === 1, `due in ${await dueIn(prep.id)} days`);
    check("  and books a follow-up of its own", (await pendingFor(meeting.id)).some((r) => r.id !== prep.id && daysFromToday(r.dueDate) === 14));

    const coffee = await seedContact(`Coffee ${how}`, 1);
    const [met] = await db.update(reminders).set({ actionKind: "meet" }).where(eq(reminders.id, (await remind(coffee.id, "Coffee together", "manual", 2)).id)).returning();
    await schedule(coffee.id);
    check(`${how} leaves a coffee you booked where it is`, (await dueIn(met!.id)) === 2, `due in ${await dueIn(met!.id)} days`);

    const both = await seedContact(`Both ${how}`, 1);
    const written = await remind(both.id, HANDWRITTEN, "note_action", 2);
    const followUp = await remind(both.id, `Follow up with ${both.fullName}`, "manual", 3);
    await schedule(both.id);
    check(`${how} moves the follow-up, not the reminder you wrote`, (await dueIn(written.id)) === 2 && (await dueIn(followUp.id)) === 14, `${await dueIn(written.id)} / ${await dueIn(followUp.id)}`);
    check("  and adds nothing", (await pendingFor(both.id)).length === 2);

    const several = await seedContact(`Several ${how}`, 1);
    const one = await remind(several.id, "Send the deck", "note_action", 2);
    const two = await remind(several.id, "Intro them to Sam", "note_action", 4);
    await schedule(several.id);
    check(`${how} guesses at neither of two reminders you wrote`, (await dueIn(one.id)) === 2 && (await dueIn(two.id)) === 4 && (await pendingFor(several.id)).length === 3, `${await dueIn(one.id)} / ${await dueIn(two.id)}`);
  }

  /* ------------------------------------- preset and snooze agree on what "7 days" means */

  const viaSnooze = await seedContact("David Kim", 2);
  const [snoozeTarget] = await db
    .insert(reminders)
    .values({
      userId: USER,
      contactId: viaSnooze.id,
      title: "Follow up with David Kim",
      dueDate: new Date(),
      reminderType: "manual",
      status: "pending",
      createdBy: "user",
    })
    .returning();
  await snoozeReminder(USER, snoozeTarget.id, 7);

  const snoozed = await db.query.contacts.findFirst({
    where: eq(contacts.id, viaSnooze.id),
  });
  check(
    "the snooze clock and the 7d preset produce the same contact due date",
    daysFromToday(snoozed?.nextFollowUpAt) ===
      daysFromToday(afterPreset && (await db.query.contacts.findFirst({
        where: eq(contacts.id, named.id),
      }))?.nextFollowUpAt),
    `snooze=${daysFromToday(snoozed?.nextFollowUpAt)}`
  );

  /* --------------- a booked follow-up is ONE item once due, not a reminder AND a row */

  const booked = await seedContact("Hannah Lowe", 0);
  await scheduleContactFollowUp(booked.id, 2);
  // Let it come due: move both halves of the pair back by the same instant, as time would.
  const past = new Date(Date.now() - 3_600_000);
  await db.update(reminders).set({ dueDate: past })
    .where(and(eq(reminders.contactId, booked.id), eq(reminders.status, "pending")));
  await db.update(contacts).set({ nextFollowUpAt: past }).where(eq(contacts.id, booked.id));

  const panel = await loadNotificationPanel(USER, new Date(), { withAlerts: false });
  const bookedDue = panel.items.filter((i) => i.contactId === booked.id && i.urgency === "due");
  check("a booked follow-up shows once in the bell once due", bookedDue.length === 1,
    JSON.stringify(bookedDue.map((i) => i.kind)));
  const dash = await loadDashboardReminders(USER, new Date());
  check("…and not again on the dashboard's Reminders card",
    !dash.rows.some((r) => r.contactId === booked.id));

  await db.insert(reminders).values({
    userId: USER, contactId: booked.id, title: HANDWRITTEN, dueDate: past,
    reminderType: "manual", status: "pending", createdBy: "user",
  });
  const panel2 = await loadNotificationPanel(USER, new Date(), { withAlerts: false });
  check("a hand-written reminder at the same instant is still listed",
    panel2.items.some((i) => i.contactId === booked.id && i.title === HANDWRITTEN));
  const dash2 = await loadDashboardReminders(USER, new Date());
  check("…on the dashboard too", dash2.rows.some((r) => r.title === HANDWRITTEN && r.contactId === booked.id));

  /* --------------- the date picker moves a hand-written reminder without renaming it */

  const pickerContact = await seedContact("Rowan Ellis", 0);
  const [pickerHandwritten] = await db.insert(reminders).values({
    userId: USER, contactId: pickerContact.id, title: HANDWRITTEN, dueDate: new Date(),
    reminderType: "note_action", status: "pending", createdBy: "user",
  }).returning();
  const inTen = new Date(); inTen.setDate(inTen.getDate() + 10);
  const ymd = `${inTen.getFullYear()}-${String(inTen.getMonth() + 1).padStart(2, "0")}-${String(inTen.getDate()).padStart(2, "0")}`;
  await scheduleContactFollowUpAt(pickerContact.id, ymd);
  const afterPicker = await db.query.reminders.findFirst({ where: eq(reminders.id, pickerHandwritten.id) });
  check("the date picker preserves a hand-written reminder title",
    afterPicker?.title === HANDWRITTEN, `got ${JSON.stringify(afterPicker?.title)}`);
  check("…and its type", afterPicker?.reminderType === "note_action", `got ${afterPicker?.reminderType}`);
  check("…while moving it to the picked day", daysFromToday(afterPicker?.dueDate) === 10,
    `got ${daysFromToday(afterPicker?.dueDate)}`);

  /* ------------------------------------------ clearing reports what it actually closed */

  const toClear = await seedContact("Ben Carter", 4);
  await db.insert(reminders).values([
    {
      userId: USER,
      contactId: toClear.id,
      title: "One",
      dueDate: new Date(),
      reminderType: "manual",
      status: "pending" as const,
      createdBy: "user" as const,
    },
    {
      userId: USER,
      contactId: toClear.id,
      title: "Two",
      dueDate: new Date(),
      reminderType: "manual",
      status: "pending" as const,
      createdBy: "user" as const,
    },
  ]);

  const cleared = await clearContactFollowUp(toClear.id);
  check(
    "clearing reports the number of reminders it closed",
    cleared.remindersClosed === 2,
    `got ${cleared.remindersClosed}`
  );

  const stillPending = await db.query.reminders.findMany({
    where: and(eq(reminders.contactId, toClear.id), eq(reminders.status, "pending")),
  });
  check("…and actually closed them", stillPending.length === 0);

  const clearedContact = await db.query.contacts.findFirst({
    where: eq(contacts.id, toClear.id),
  });
  check(
    "…and cleared the contact's follow-up clock",
    clearedContact?.nextFollowUpAt === null &&
      clearedContact?.followUpStatus === "none"
  );

  const noReminders = await seedContact("Grace Whitfield", 1);
  const clearedEmpty = await clearContactFollowUp(noReminders.id);
  check(
    "clearing a contact with no reminders reports zero, not undefined",
    clearedEmpty.remindersClosed === 0,
    `got ${clearedEmpty.remindersClosed}`
  );

  // LinkedIn has no send API: "Mark sent on LinkedIn" (`completeFollowUpWithTouch`) is how
  // that message is recorded, and it must close the Radar card and the congratulations nudge
  // just as a sent email does. The action itself logs through `logInteraction`, whose
  // revalidatePath needs a request, so the shared step it ends with is what runs here.
  const onLinkedIn = await seedContact("Priya LinkedIn", 1);
  const [card] = await db
    .insert(recommendations)
    .values({ userId: USER, contactId: onLinkedIn.id, kind: "heads_up", score: 40, bucket: "today", expiresAt: new Date(Date.now() + 86_400_000), inputsHash: "h" })
    .returning();
  const [nudge] = await db
    .insert(aiSuggestions)
    .values({ userId: USER, suggestionType: "job_change_congrats", title: "Priya joined Stripe", relatedContactIds: [onLinkedIn.id], status: "pending" })
    .returning();
  await markContactReachedOutForUser(USER, onLinkedIn.id, new Date());
  const answered = await db.query.recommendations.findFirst({ where: eq(recommendations.id, card!.id) });
  check("marking a LinkedIn message sent closes their Radar card", answered?.status === "accepted" && answered.actedAt !== null, answered?.status);
  const retired = await db.query.aiSuggestions.findFirst({ where: eq(aiSuggestions.id, nudge!.id) });
  check("…and retires the congratulations nudge", retired?.status === "dismissed", retired?.status);

  // The draft action returns the purpose: Orbit's pick, or the person's edit verbatim.
  process.env.ORBIT_AI_RESULT_CACHE = "off";
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/generativelanguage/.test(url)) return realFetch(input, init);
    const reply = JSON.stringify({ purpose: "Ask about the seed round", body: "Hi Ada, how did the round go?" });
    return Response.json({
      candidates: [{ content: { role: "model", parts: [{ text: reply }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    });
  }) as typeof fetch;
  await db.update(userSettings).set({
    aiProvider: "gemini",
    aiModel: "gemini-3.5-flash",
    geminiApiKeyEncrypted: encrypt("fake-gemini"),
  }).where(eq(userSettings.userId, USER));
  const drafted = await seedContact("Ada Lovelace", 0);
  const picked = await draftContactFollowUp(drafted.id, { channel: "email" });
  check("a draft without a purpose returns the one Orbit picked",
    picked.ok && picked.purpose === "Ask about the seed round", JSON.stringify(picked));
  const edited = await draftContactFollowUp(drafted.id, { channel: "email", purpose: "Ask for intro" });
  check("an edited purpose comes back verbatim",
    edited.ok && edited.purpose === "Ask for intro", JSON.stringify(edited));
  globalThis.fetch = realFetch;

  await cleanup();
  console.log("Follow-up actions: all checks passed");
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);

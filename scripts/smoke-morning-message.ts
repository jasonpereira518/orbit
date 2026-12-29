/**
 * What the morning message may mention (`src/lib/morning-message/load.ts`): which due items come
 * back, under which id and day, what counts as said already, and which rows Today should lead with.
 * Then sending it (`send.ts`): to whom, once a day, and what happens to the day when it goes wrong.
 * Every push goes to a transport in this file; nothing reaches the network.
 *
 * The clock is Monday 2026-12-14, 8:00 in New York. It has to be in the past: `hasHappened()` and
 * the met-contact rule read the database's own clock. Each part has an account of its own, so
 * nothing one part seeds can push another's items out of the top three.
 *
 * Run: npx tsx scripts/smoke-morning-message.ts
 */
import "./smoke/_env";

import { randomUUID } from "node:crypto";
import { eq, like, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  actionItems,
  appSurfaceFlags,
  contacts,
  cronRuns,
  interactions,
  pushSubscriptions,
  reminderMentions,
  reminders,
  suggestedReminders,
  userSettings,
} from "../src/db/schema";
import { markReminderDone, updateReminder } from "../src/actions/reminders";
import { POST as morningRoute } from "../src/app/api/reminders/morning/route";
import { loadTodayDue } from "../src/lib/due-counts";
import { mayUseMorningMessage, morningAudience } from "../src/lib/morning-message/audience";
import { loadMentionedToday, loadMorningItems, recordMentions } from "../src/lib/morning-message/load";
import { MORNING_URL, type MorningItem } from "../src/lib/morning-message/rules";
import { hasMorningWork, sendMorningMessages, type MorningStats } from "../src/lib/morning-message/send";
import { sendPushToUser, type PushTransport } from "../src/lib/push";
import { startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { getDashboardData } from "../src/lib/reminders";
import { addDaysYmd } from "../src/lib/reminder-due-bucket";
import { invalidateHiddenSurfaceKeys } from "../src/lib/surface-visibility";
import { checker } from "./smoke/check";

const PREFIX = "smoke-morning-";
const TZ = "America/New_York";
const TODAY = "2026-12-14";
const t = checker();

/** A wall-clock hour in New York, which is five hours behind UTC all December. */
const ny = (day: string, hour: number) => new Date(Date.parse(`${day}T00:00:00Z`) + (hour + 5) * 3_600_000);
const daysAgo = (n: number) => addDaysYmd(TODAY, -n);
const NOW = ny(TODAY, 8);

function same(label: string, got: unknown, want: unknown) {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  t.check(label, g === w, g === w ? "" : `got ${g}, want ${w}`);
}

async function main() {
  const db = await getDb();
  await db.delete(reminderMentions).where(like(reminderMentions.userId, `${PREFIX}%`));
  await db.delete(reminders).where(like(reminders.userId, `${PREFIX}%`));
  await db.delete(suggestedReminders).where(like(suggestedReminders.userId, `${PREFIX}%`));
  await db.delete(contacts).where(like(contacts.userId, `${PREFIX}%`));
  await db.delete(pushSubscriptions).where(like(pushSubscriptions.userId, `${PREFIX}%`));
  await db.delete(userSettings).where(like(userSettings.userId, `${PREFIX}%`));
  /** Every name and title seeded below. No push may contain one. */
  const seeded = new Set<string>();

  /** Someone met two months ago: they may alert, and that meeting is too old to be "in touch". */
  const person = async (userId: string, fullName: string, over: Partial<typeof contacts.$inferInsert> = {}) => {
    const [c] = await db.insert(contacts).values({ userId, fullName, ...over }).returning();
    for (const name of [fullName, ...fullName.split(" "), over.preferredName]) if (name) seeded.add(name);
    await touch(userId, c.id, { interactionType: "meeting", interactionDate: ny(daysAgo(60), 12) });
    return c.id;
  };
  // Not in the Drizzle schema, on purpose.
  const makeInner = (id: string) => db.execute(sql`update contacts set closeness_breakdown = '{"tier":"inner"}'::jsonb where id = ${id}`);
  const touch = async (userId: string, contactId: string, over: Partial<typeof interactions.$inferInsert>) => {
    const [i] = await db.insert(interactions).values({ userId, contactId, interactionDate: NOW, ...over }).returning();
    return i.id;
  };
  const remind = async (userId: string, title: string, dueDate: Date, over: Partial<typeof reminders.$inferInsert> = {}) => {
    const [r] = await db.insert(reminders).values({ userId, title, dueDate, ...over }).returning();
    seeded.add(title);
    return r.id;
  };
  const setReminder = (id: string, set: Partial<typeof reminders.$inferInsert>) => db.update(reminders).set(set).where(eq(reminders.id, id));
  const load = (userId: string, now = NOW, tz = TZ) => loadMorningItems(userId, tz, now);
  const ids = (items: MorningItem[]) => items.map((i) => i.itemId);

  // Which reminders.
  {
    const U = `${PREFIX}reminders`;
    const own = await remind(U, "Send the deck", ny(TODAY, 15));
    await remind(U, "Made by Orbit", ny(TODAY, 9), { createdBy: "system" });
    await remind(U, "Tomorrow", ny(addDaysYmd(TODAY, 1), 0.5));
    await remind(U, "Done", ny(TODAY, 9), { status: "done" });
    await db.insert(suggestedReminders).values({
      userId: U, captureBatchId: randomUUID(), title: "Suggested", rawDatePhrase: "today", dueDate: ny(TODAY, 9),
      sourceExcerpt: "today", sourceHash: "h", itemHash: randomUUID(),
    });
    same("only the one they wrote for today: not Orbit's, a suggestion, a done one or tomorrow's", await load(U), [
      { itemId: own, contactId: null, tier: 1, at: ny(TODAY, 15), dueDay: TODAY, promisedDay: null },
    ]);
    const critical = await remind(U, "Critical", ny(daysAgo(14), 9), { priority: "critical" });
    await remind(U, "Too old", ny(daysAgo(15), 9), { priority: "critical" });
    same("fourteen days late is in, first by importance; fifteen is out", ids(await load(U)), [critical, own]);
    const dateOnly = await remind(U, "Date only", new Date(`${TODAY}T00:00:00Z`));
    same("a date with no time is due on its own day", (await load(U)).find((i) => i.itemId === dateOnly)?.dueDay, TODAY);
  }

  // A follow-up keeps its reminder's id and day, before and after its hour.
  {
    const U = `${PREFIX}follow-up`;
    const three = ny(TODAY, 15);
    const priya = await person(U, "Priya Shah", { nextFollowUpAt: three });
    const booked = await remind(U, "Follow up with Priya Shah", three, { contactId: priya });
    const want = [{ itemId: booked, contactId: priya, tier: 1, at: three, dueDay: TODAY, promisedDay: null }];
    same("a follow-up booked for 3pm is in at 8:00, as its reminder", await load(U), want);
    same("and is the same item at 4pm", await load(U, ny(TODAY, 16)), want);
    same("and the next morning, a day late", await load(U, ny(addDaysYmd(TODAY, 1), 8)), want);

    await setReminder(booked, { title: "Send Priya the deck" });
    same("in the person's own words it is still one item, at 8:00", await load(U), want);
    same("and at 4pm", await load(U, ny(TODAY, 16)), want);

    // Several at that instant: Orbit's wording first, then the lowest id. All made by Orbit here, so
    // only the follow-up (inner circle) can put one of them in the message.
    const V = `${PREFIX}several`;
    const sam = await person(V, "Samuel Ortiz", { preferredName: "Sam", nextFollowUpAt: three });
    await makeInner(sam);
    const at = { contactId: sam, createdBy: "system" };
    const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
    await remind(V, "Call Sam", three, { ...at, id: id(3) });
    await remind(V, "Email Sam", three, { ...at, id: id(2) });
    same("two at that instant: the lowest id", ids(await load(V)), [id(2)]);
    await remind(V, "Follow up with Sam", three, { ...at, id: id(5) });
    same("unless one is titled as the follow-up", ids(await load(V)), [id(5)]);
    await setReminder(id(5), { status: "done" });
    same("a done one does not stand for it", ids(await load(V)), [id(2)]);
    await db.delete(reminders).where(eq(reminders.userId, V));
    await remind(V, "Call Sam", ny(TODAY, 14), at);
    same("nor does one at another time", ids(await load(V)), [sam]);
    // A reminder Orbit generated beside a due follow-up is folded into it at any hour.
    await remind(V, "Send Sam the notes", ny(TODAY, 9), { ...at, priority: "high", reminderType: "generated" });
    same("a generated reminder leaves the follow-up to speak for both, at 8:00", ids(await load(V)), [sam]);
    same("and at 4pm", ids(await load(V, ny(TODAY, 16))), [sam]);
  }

  // A reminder's own priority counts, also when the follow-up at its instant stands for it. Orbit made
  // these, about someone in the outer circle, so nothing else makes them important.
  {
    const three = ny(TODAY, 15);
    const cases: [string, "high" | "critical", Date | null, number][] = [
      ["Follow up with Lena Moss", "high", null, 1],
      ["Follow up with Lena Moss", "high", three, 1],
      ["Follow up with Lena Moss", "critical", three, 0],
      ["Send Lena the intro", "high", three, 1],
    ];
    for (const [n, [title, priority, nextFollowUpAt, tier]] of cases.entries()) {
      const U = `${PREFIX}priority-${n}`;
      const lena = await person(U, "Lena Moss", { nextFollowUpAt });
      const id = await remind(U, title, three, { contactId: lena, createdBy: "ai", priority });
      same(
        `"${title}", ${priority}, ${nextFollowUpAt ? "at the follow-up's instant" : "with no follow-up date"}: in, at tier ${tier}`,
        (await load(U)).map((i) => [i.itemId, i.tier]),
        [[id, tier]]
      );
    }
  }

  // A date on the person, with no reminder behind it.
  {
    const U = `${PREFIX}date-only`;
    const due = ny(daysAgo(1), 9);
    const ada = await person(U, "Ada Close", { nextFollowUpAt: due });
    await makeInner(ada);
    await person(U, "Otto Outer", { nextFollowUpAt: due });
    await makeInner(await person(U, "Late Close", { nextFollowUpAt: ny(daysAgo(15), 12) }));
    const want = [{ itemId: ada, contactId: ada, tier: 1, at: due, dueDay: daysAgo(1), promisedDay: null }];
    same("an inner-circle follow-up is in, as the person; an outer one and an old one are not", await load(U), want);

    const cases: [string, Partial<typeof interactions.$inferInsert>, boolean][] = [
      ["an email sent to them two days before it was due", { interactionType: "email", direction: "out", interactionDate: ny(daysAgo(3), 9) }, false],
      ["a call since it was due", { interactionType: "call", interactionDate: ny(TODAY, 7) }, false],
      ["an event early on the third day before (days, not hours)", { interactionType: "event", interactionDate: ny(daysAgo(4), 1) }, false],
      ["a call late on the fourth day before", { interactionType: "call", interactionDate: ny(daysAgo(5), 23) }, true],
      ["a plain note", { interactionType: "note", interactionDate: ny(daysAgo(1), 10) }, true],
      ["an email from them", { interactionType: "email", direction: "in", interactionDate: ny(daysAgo(1), 10) }, true],
      ["a meeting a model read into a message", { interactionType: "meeting", source: "ai_derived", interactionDate: ny(daysAgo(1), 10) }, true],
      ["a call later today", { interactionType: "call", interactionDate: ny(TODAY, 11) }, true],
    ];
    for (const [what, row, staysIn] of cases) {
      const touchId = await touch(U, ada, row);
      same(`after ${what} it ${staysIn ? "stays in" : "is out"}`, await load(U), staysIn ? want : []);
      await db.delete(interactions).where(eq(interactions.id, touchId));
    }
    // A reminder is ticked off, not guessed at: being in touch hides only a bare date.
    await touch(U, ada, { interactionType: "email", direction: "out", interactionDate: ny(daysAgo(1), 10) });
    const booked = await remind(U, "Follow up with Ada Close", due, { contactId: ada });
    same("with a reminder behind it, being in touch changes nothing", ids(await load(U)), [booked]);
  }

  // Something they said they would do.
  {
    const U = `${PREFIX}promises`;
    const lena = await person(U, "Lena Moss");
    // 9pm on the 8th in New York, already the 9th in UTC.
    const said = await touch(U, lena, { interactionType: "meeting_note", interactionDate: ny("2026-12-08", 21) });
    const notes = { contactId: lena, createdBy: "ai", priority: "high" as const, noteBatchId: randomUUID(), sourceInteractionId: said, category: "action_item" as const };
    const promise = await remind(U, "Send Lena the intro", ny(TODAY, 15), notes);
    const promised = async () => (await load(U)).map((i) => [i.itemId, i.promisedDay]);
    same("a promise carries the day it was made, on their calendar", await promised(), [[promise, "2026-12-08"]]);
    const change = async (label: string, set: Partial<typeof reminders.$inferInsert>, want: string | null) => {
      await setReminder(promise, set);
      same(label, await promised(), [[promise, want]]);
      await setReminder(promise, { ...notes, actionItemId: null, actionKind: "task", dueDate: ny(TODAY, 15) });
    };
    /** The line in the notes the reminder was made from, and who it says owes it. */
    const line = async (owedBy: "me" | "them", userId = U) => {
      const [item] = await db
        .insert(actionItems)
        .values({ userId, contactId: lena, interactionId: said, text: "Send the intro", itemHash: randomUUID(), owedBy })
        .returning();
      return item.id;
    };
    const theirs = await line("them");
    await change("something they are waiting on is not a promise", { category: "waiting_on" }, null);
    await change("nor is something the other person owes", { actionItemId: theirs }, null);
    await change("what the account’s owner owes is", { actionItemId: await line("me") }, "2026-12-08");
    await change("another account's line does not say who owes it", { actionItemId: await line("them", `${PREFIX}promises-other`) }, "2026-12-08");
    await change("a meeting is not", { actionKind: "meet", dueDate: ny(daysAgo(1), 15) }, null);
    await change("nor one that did not come from notes", { noteBatchId: null }, null);
    await change("nor one with no source", { sourceInteractionId: null }, null);
    await db.update(interactions).set({ interactionDate: ny(addDaysYmd(TODAY, 1), 9) }).where(eq(interactions.id, said));
    same("nor one dated after today", await promised(), [[promise, null]]);
    await db.update(interactions).set({ interactionDate: ny("2026-12-08", 21) }).where(eq(interactions.id, said));

    await db.update(contacts).set({ nextFollowUpAt: ny(TODAY, 15) }).where(eq(contacts.id, lena));
    await makeInner(lena);
    await setReminder(promise, { priority: "normal" });
    same("a follow-up reads it from the reminder behind it", await promised(), [[promise, "2026-12-08"]]);
    await setReminder(promise, { actionItemId: theirs });
    same("and who owes it", await promised(), [[promise, null]]);
  }

  // A bare date is stored at UTC noon, which in Auckland is already the next day.
  {
    const U = `${PREFIX}auckland`;
    const noon = (day: string) => new Date(`${day}T12:00:00Z`);
    const at8 = () => load(U, new Date("2026-12-13T19:00:00Z"), "Pacific/Auckland");
    const mia = await person(U, "Mia Tane", { nextFollowUpAt: noon(TODAY) });
    await makeInner(mia);
    const want = [{ itemId: mia, contactId: mia, tier: 1, at: noon(TODAY), dueDay: TODAY, promisedDay: null }];
    same("Auckland: a bare follow-up date is mentioned on its day", await at8(), want);
    for (const [days, inTouch] of [[4, false], [3, true]] as const) {
      const id = await touch(U, mia, { interactionType: "call", interactionDate: noon(daysAgo(days)) });
      same(`Auckland: a call dated ${days} days before it was due ${inTouch ? "counts" : "does not count"} as in touch`, await at8(), inTouch ? [] : want);
      await db.delete(interactions).where(eq(interactions.id, id));
    }
    const promisedFrom = async (V: string, interactionDate: Date, now: Date, tz: string) => {
      const lena = await person(V, "Lena Moss");
      const said = await touch(V, lena, { interactionType: "meeting", interactionDate });
      await remind(V, "Send Lena the intro", now, { contactId: lena, createdBy: "ai", priority: "high", noteBatchId: randomUUID(), sourceInteractionId: said });
      return (await load(V, now, tz)).map((i) => i.promisedDay);
    };
    same("Auckland: a promise from a note dated the 8th was made on the 8th",
      await promisedFrom(`${PREFIX}auckland-promise`, noon("2026-12-08"), new Date("2026-12-13T19:00:00Z"), "Pacific/Auckland"), ["2026-12-08"]);
    // Midnight UTC is a real time for a meeting, unlike for a due date.
    same("Los Angeles: a promise from a 4pm meeting was made that day, not the next",
      await promisedFrom(`${PREFIX}la-promise`, new Date("2026-12-09T00:00:00Z"), new Date("2026-12-14T16:00:00Z"), "America/Los_Angeles"), ["2026-12-08"]);
  }

  // A meeting Orbit keeps is on Today as a meeting.
  {
    const U = `${PREFIX}meetings`;
    const three = ny(TODAY, 15);
    const grace = await person(U, "Grace Lin");
    await makeInner(grace);
    const meeting = await remind(U, "Coffee with Grace", three, { contactId: grace, actionKind: "meet" });
    same("a meeting kept for 3pm is out", ids(await load(U)), []);
    // Snoozing a reminder writes its time to the person's follow-up date too.
    await db.update(contacts).set({ nextFollowUpAt: three }).where(eq(contacts.id, grace));
    same("also when the follow-up date is that meeting's", ids(await load(U)), []);
    same("the next morning, never ticked off, it is in", ids(await load(U, ny(addDaysYmd(TODAY, 1), 8))), [meeting]);
  }

  // Once more after three days, then never again.
  {
    const U = `${PREFIX}mentions`;
    const five: string[] = [];
    for (const n of [1, 2, 3, 4, 5]) five.push(await remind(U, `Item ${n}`, ny(TODAY, 9 + n)));
    const [first, rest] = [five.slice(0, 3), five.slice(3)];
    const morning = (offset: number) => addDaysYmd(TODAY, offset);
    const at = (offset: number) => load(U, ny(morning(offset), 8));
    const day0 = await at(0);
    same("five important things: the first three", ids(day0), first);
    await recordMentions(U, day0, morning(0));
    const day1 = await at(1);
    same("the next morning, the other two and not the first three", ids(day1), rest);
    await recordMentions(U, day1, morning(1));
    same("the morning after, nothing", ids(await at(2)), []);
    const day3 = await at(3);
    same("three days later, the first three again", ids(day3), first);
    await recordMentions(U, day3, morning(3));
    same("then the other two again", ids(await at(4)), rest);
    for (const offset of [6, 10, 14]) {
      same(`the first three never again (day ${offset})`, ids(await at(offset)).filter((i) => first.includes(i)), []);
    }
    const kept = await db.select().from(reminderMentions).where(eq(reminderMentions.itemId, first[0]));
    same("one row for each due day, counted", kept, [{ userId: U, itemId: first[0], dueDay: TODAY, times: 2, lastDay: morning(3) }]);

    await setReminder(first[0], { dueDate: ny(morning(8), 15) });
    same("moved to a new day, not before it", ids(await at(7)).includes(first[0]), false);
    const moved = (await at(8)).find((i) => i.itemId === first[0]);
    same("and in again on that day", moved?.dueDay, morning(8));

    await recordMentions(U, [], morning(4));
    await recordMentions(U, [moved!], morning(33));
    const left = async () => (await db.select().from(reminderMentions).where(eq(reminderMentions.userId, U))).map((m) => m.lastDay).sort();
    same("what was last said 30 days ago is kept", await left(), [morning(3), morning(3), morning(3), morning(33)]);
    const other = `${PREFIX}mentions-other`;
    await recordMentions(other, [day0[0]], morning(0));
    await recordMentions(U, [moved!], morning(34));
    same("and dropped after that", await left(), [morning(34)]);
    same("for that account only", (await db.select().from(reminderMentions).where(eq(reminderMentions.userId, other))).length, 1);
  }

  // Edited in the reminder form, which sends a day and no time. The follow-up stays one item.
  {
    const env = process.env as Record<string, string | undefined>;
    const NODE_ENV = env.NODE_ENV;
    env.NODE_ENV = "development"; // so the real action runs, as `demo-user`
    const U = "demo-user";
    await db.insert(userSettings).values({ userId: U, radarDigestTz: TZ }).onConflictDoUpdate({ target: userSettings.userId, set: { radarDigestTz: TZ } });
    const nine = ny(TODAY, 21); // already tomorrow in UTC
    const moveTo = addDaysYmd(TODAY, 4);
    const midnight = (day: string) => new Date(`${day}T00:00:00Z`);
    /** Someone close with a follow-up at 9pm, and the reminder that is that follow-up. */
    const booked = async (name: string) => {
      const who = await person(U, name, { nextFollowUpAt: nine, followUpStatus: "pending" });
      await makeInner(who);
      const id = await remind(U, `Follow up with ${name}`, nine, { contactId: who });
      return { who, id, form: { title: `Follow up with ${name}`, description: null, dueDate: TODAY as string | null, contactId: who as string | null, actionKind: "task" as const } };
    };
    /** When the reminder is due, and the person's follow-up date and status. */
    const dates = async ({ who, id }: { who: string; id: string }) => {
      const [r] = await db.select().from(reminders).where(eq(reminders.id, id));
      const [c] = await db.select().from(contacts).where(eq(contacts.id, who));
      return [r.dueDate, c.nextFollowUpAt, c.followUpStatus];
    };
    const reset = () => Promise.all([db.delete(reminders).where(eq(reminders.userId, U)), db.delete(contacts).where(eq(contacts.userId, U))]);
    const itemsOn = async (day: string) => ids(await load(U, ny(day, 8)));
    try {
      const priya = await booked("Priya Shah");
      await updateReminder(priya.id, { ...priya.form, title: "Send Priya the deck" });
      same("a new title keeps the time, and the follow-up date with it", await dates(priya), [nine, nine, "pending"]);
      await updateReminder(priya.id, { dueDate: TODAY });
      same("so does saving the day it already shows", await dates(priya), [nine, nine, "pending"]);
      same("it is one item, the reminder", await itemsOn(TODAY), [priya.id]);

      await updateReminder(priya.id, { ...priya.form, dueDate: moveTo });
      same("a new day moves both", await dates(priya), [midnight(moveTo), midnight(moveTo), "pending"]);
      same("nothing is said before that day", [await itemsOn(TODAY), await itemsOn(addDaysYmd(moveTo, -1))], [[], []]);
      same("and one thing on it", await itemsOn(moveTo), [priya.id]);
      await markReminderDone(priya.id);
      same("moved and then ticked off, nothing is", [await itemsOn(moveTo), await itemsOn(addDaysYmd(moveTo, 1))], [[], []]);
      await reset();

      const sam = await booked("Sam Ortiz");
      await updateReminder(sam.id, { ...sam.form, title: "Call Sam" });
      await markReminderDone(sam.id);
      same("renamed and then ticked off, nothing is said either", await itemsOn(addDaysYmd(TODAY, 1)), []);
      await reset();

      const ada = await booked("Ada Close");
      await updateReminder(ada.id, { ...ada.form, dueDate: null });
      same("taking the date off takes both off", await dates(ada), [null, null, "none"]);
      await reset();

      const grace = await booked("Grace Lin");
      const lena = await person(U, "Lena Moss", { nextFollowUpAt: nine, followUpStatus: "pending" });
      await updateReminder(grace.id, { ...grace.form, contactId: lena, dueDate: moveTo });
      same("given to someone else and moved, it leaves her date alone", await dates(grace), [midnight(moveTo), nine, "pending"]);
      same("and the other person's", (await dates({ who: lena, id: grace.id }))[1], nine);
      await reset();

      const mia = await booked("Mia Tane");
      const other = await remind(U, "Send Mia the photos", ny(TODAY, 10), { contactId: mia.who });
      await updateReminder(other, { dueDate: moveTo });
      same("a reminder of another time is not the follow-up", await dates(mia), [nine, nine, "pending"]);
      await setReminder(mia.id, { status: "done" });
      await updateReminder(mia.id, { dueDate: moveTo });
      same("nor is one that is done", (await dates(mia))[1], nine);

      // A row that names someone else's contact must not reach them.
      const theirs = await person(`${PREFIX}edited-other`, "Otto Outer", { nextFollowUpAt: nine, followUpStatus: "pending" });
      const stray = await remind(U, "Stray", nine, { contactId: theirs });
      await updateReminder(stray, { dueDate: moveTo });
      same("nor another account's person", await dates({ who: theirs, id: stray }), [midnight(moveTo), nine, "pending"]);
      await reset();
    } finally {
      env.NODE_ENV = NODE_ENV;
    }
  }

  // The rows Today leads with, named as its list names them.
  {
    const U = `${PREFIX}today`;
    const three = ny(TODAY, 15);
    const priya = await person(U, "Priya Shah", { nextFollowUpAt: three });
    const lena = await person(U, "Lena Moss", { nextFollowUpAt: ny(TODAY, 18) });
    const ada = await person(U, "Ada Close", { nextFollowUpAt: ny(TODAY, 9) });
    await makeInner(ada);
    const paired = await remind(U, "Follow up with Priya Shah", three, { contactId: priya });
    const plain = await remind(U, "Send Lena the photos", ny(TODAY, 10), { contactId: lena });
    const said = await load(U);
    same("three are mentioned", ids(said).sort(), [paired, plain, ada].sort());
    same("nothing before they are recorded", await loadMentionedToday(U, TODAY), []);
    await recordMentions(U, said, TODAY);
    const lead = async (userId = U, day = TODAY) => (await loadMentionedToday(userId, day)).sort();
    same("each item, and the person only for a reminder that is their follow-up", await lead(), [paired, priya, plain, ada].sort());
    await setReminder(paired, { status: "done" });
    same("once it is done, no longer the person", await lead(), [paired, plain, ada].sort());
    await setReminder(paired, { status: "pending" });
    same("not the next day", await lead(U, addDaysYmd(TODAY, 1)), []);
    same("never another account's", await lead(`${PREFIX}stranger`), []);

    // The same item ids recorded under someone else say nothing about this account.
    const V = `${PREFIX}today-other`;
    await recordMentions(V, said, TODAY);
    same("nor this one's people for them", await lead(V), [paired, plain, ada].sort());
    await db.delete(reminderMentions).where(eq(reminderMentions.userId, U));
    same("and another account's mentions keep nothing out here", ids(await load(U)).sort(), [paired, plain, ada].sort());
  }

  // Today, opened from the message: what it named is listed first.
  {
    const U = `${PREFIX}opened`;
    const at805 = ny(TODAY, 8 + 5 / 60);
    const older: string[] = [];
    for (const n of [9, 8, 7, 6, 5, 4]) older.push(await remind(U, `Older ${n}`, ny(daysAgo(n), 9)));
    const priya = await person(U, "Priya Shah");
    const other = await remind(U, "Send Priya the notes", ny(daysAgo(3), 9), { contactId: priya });
    const call = await remind(U, "Call Priya", ny(TODAY, 8), { contactId: priya });
    const forms = await remind(U, "Send the forms", ny(TODAY, 14));
    const ada = await person(U, "Ada Close", { nextFollowUpAt: ny(TODAY, 15) });
    await makeInner(ada);
    const read = (first?: string[]) => loadTodayDue(U, TZ, at805, first && { first });
    const listed = async (first?: string[]) => (await read(first)).items.map((i) => i.id);

    // Seven fit: the six older, then Priya's older one.
    const plain = await read();
    same("with no ids, the list is as before: longest overdue first, a 3pm follow-up not yet due",
      [plain.items.map((i) => i.id), plain.followUps, plain.total, plain.first], [[...older, other], 0, 9, []]);
    same("an empty list of ids changes nothing", await read([]), plain);

    const named = [call, forms, ada];
    const opened = await read(named);
    same("with them, the three named lead, the 3pm follow-up among them at 8:05", opened.items.map((i) => i.id), [...named, ...older.slice(0, 4)]);
    same("and are reported in list order", opened.first, named);
    same("the counts take in the whole day", [opened.followUps, opened.total], [1, 10]);

    // A bare date is UTC midnight, which in New York is 7pm the evening before.
    const tomorrow = new Date(`${addDaysYmd(TODAY, 1)}T00:00:00Z`);
    const eve = await person(U, "Eve Dale", { nextFollowUpAt: tomorrow });
    await makeInner(eve);
    const after = await read(named);
    same("a follow-up dated tomorrow is neither listed nor counted", [after.items.map((i) => i.id), after.followUps, after.total, after.important],
      [opened.items.map((i) => i.id), opened.followUps, opened.total, opened.important]);
    const nudge = await remind(U, "Say hello to Eve", ny(TODAY, 9), { contactId: eve, reminderType: "generated", priority: "high" });
    const nudged = await read([nudge]);
    same("so it does not speak for what Orbit made about them for today", [nudged.first, nudged.total], [[nudge], opened.total + 1]);
    await db.update(contacts).set({ nextFollowUpAt: ny(TODAY, 18) }).where(eq(contacts.id, eve));
    const tonight = await read([nudge]);
    same("one for 6pm today does", [tonight.first, tonight.followUps, tonight.total], [[], opened.followUps + 1, opened.total + 1]);
    await db.delete(contacts).where(eq(contacts.id, eve));
    await db.delete(reminders).where(eq(reminders.id, nudge));

    await setReminder(call, { status: "done" });
    same("once one is ticked off, the other two lead and it is gone", await listed(named), [forms, ada, ...older.slice(0, 5)]);
    same("and the person's other item is in its ordinary place, though their id is asked for",
      await listed([...named, priya]), [forms, ada, ...older.slice(0, 5)]);
    for (const id of older.slice(0, 2)) await db.delete(reminders).where(eq(reminders.id, id));
    same("where it shows: behind the older ones", (await listed(named)).slice(2), [...older.slice(2), other]);
    await setReminder(call, { status: "pending" });

    await db.insert(reminderMentions).values(named.map((itemId) => ({ userId: U, itemId, dueDay: TODAY, lastDay: TODAY })));
    const dashboard = async (fromMorning?: boolean) => (await getDashboardData(U, { tz: TZ, now: at805, fromMorning })).today.first;
    same("the dashboard reads the ids only when opened from the message", [await dashboard(true), await dashboard()], [named, []]);
  }

  // Sending it. Every push tried is kept; a device answers 201 unless `answers` says otherwise.
  const pushes: { to: string; device: string; raw: string }[] = [];
  const answers = new Map<string, number>();
  const push = (async ({ endpoint }, raw) => {
    const [to, device] = new URL(endpoint).pathname.slice(1).split("/");
    pushes.push({ to, device, raw });
    return { statusCode: answers.get(`${to}/${device}`) ?? 201 };
  }) satisfies PushTransport;
  const addDevice = (userId: string, device: string, answer = 201) => {
    answers.set(`${userId}/${device}`, answer);
    return db.insert(pushSubscriptions).values({ userId, endpoint: `https://push.test/${userId}/${device}`, p256dh: "p", auth: "a" });
  };
  /** Someone who can get the message: a saved zone, seen yesterday, one phone. */
  const account = async (name: string, over: Partial<typeof userSettings.$inferInsert> = {}, devices = ["phone"]) => {
    const userId = `${PREFIX}${name}`;
    await db.insert(userSettings).values({ userId, radarDigestTz: TZ, lastActiveAt: ny(daysAgo(1), 12), ...over });
    for (const device of devices) await addDevice(userId, device);
    return userId;
  };
  const setSettings = (userId: string, set: Partial<typeof userSettings.$inferInsert>) => db.update(userSettings).set(set).where(eq(userSettings.userId, userId));
  const send = (audience: readonly string[] | "everyone", now: Date, opts: { push?: PushTransport; budgetMs?: number } = {}) =>
    sendMorningMessages(now, { push, audience, ...opts });
  const pushesTo = (userId: string) => pushes.filter((p) => p.to === userId).map((p) => p.device);
  const lastDay = async (userId: string) => (await db.select().from(userSettings).where(eq(userSettings.userId, userId)))[0]?.morningMessageLastDay;
  const mentioned = async (userId: string) => (await db.select().from(reminderMentions).where(eq(reminderMentions.userId, userId))).map((m) => m.itemId);
  const stats = (over: Partial<MorningStats> = {}): MorningStats => ({ people: 0, sent: 0, quiet: 0, failed: 0, budgetExhausted: false, ...over });
  const TOMORROW = addDaysYmd(TODAY, 1);
  const YESTERDAY = daysAgo(1);

  // Once a day, to every device.
  {
    const U = await account("daily", {}, ["phone", "laptop"]);
    const priya = await person(U, "Priya Shah");
    const deck = await remind(U, "Send Priya the deck", ny(TODAY, 15), { contactId: priya });
    await remind(U, "Call the bank", ny(TOMORROW, 15));
    same("7:59: nothing", await send([U], ny(TODAY, 7 + 59 / 60)), stats());
    same("11:00: nothing", await send([U], ny(TODAY, 11)), stats());
    same("and no push either time", pushesTo(U), []);
    same("8:00: sent", await send([U], NOW), stats({ people: 1, sent: 1 }));
    same("one push to each device", pushesTo(U).sort(), ["laptop", "phone"]);
    same("it says how many things, and opens Today", JSON.parse(pushes[0].raw), { title: "1 thing for today", body: "Tap to see it.", url: MORNING_URL, kind: "morning" });
    same("what it was about is remembered", await mentioned(U), [deck]);
    same("9:00: nothing more", await send([U], ny(TODAY, 9)), stats());
    same("still one push to each device", pushesTo(U).length, 2);
    same("the next morning may send again", await send([U], ny(TOMORROW, 8)), stats({ people: 1, sent: 1 }));
    same("one more to each device", pushesTo(U).length, 4);
  }

  // Two runs at once. The push takes a while, so both are past reading who is due before either ends.
  {
    const U = await account("overlap");
    await remind(U, "Renew the lease", ny(TODAY, 15));
    const slow: PushTransport = async (target, raw) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return push(target, raw);
    };
    const [a, b] = await Promise.all([send([U], NOW, { push: slow }), send([U], NOW, { push: slow })]);
    same("two runs at once push once", pushesTo(U), ["phone"]);
    same("and only one of them counts the person", [a.people + b.people, a.sent + b.sent], [1, 1]);
  }

  // Nothing important due.
  {
    const U = await account("quiet");
    same("nothing due: quiet", await send([U], NOW), stats({ people: 1, quiet: 1 }));
    same("the day is decided", await lastDay(U), TODAY);
    await remind(U, "Written at 8:30", ny(TODAY, 15));
    same("so a reminder written at 8:30 does not buzz at 9:00", await send([U], ny(TODAY, 9)), stats());
    same("nobody was pushed", pushesTo(U), []);
  }

  // Who does not get one. Everyone here has something due.
  {
    const out: [string, Partial<typeof userSettings.$inferInsert>, string[]?][] = [
      ["switched-off", { morningMessageEnabled: 0 }],
      ["suspended", { suspendedAt: ny(YESTERDAY, 9) }],
      ["away-31-days", { lastActiveAt: ny(daysAgo(31), 8) }],
      ["never-seen", { lastActiveAt: null }],
      ["no-zone", { radarDigestTz: null }],
      ["unknown-zone", { radarDigestTz: "Mars/Olympus" }],
      ["no-device", {}, []],
    ];
    const kept: string[] = [];
    for (const [name, over, devices] of out) kept.push(await account(name, over, devices));
    const outsider = await account("not-in-the-audience");
    // Last in the order they are read, and seen just inside the limit.
    const last = await account("zz-away-29-days", { lastActiveAt: ny(daysAgo(29), 8) });
    for (const U of [...kept, outsider, last]) await remind(U, "Pay the deposit", ny(TODAY, 15));
    same("only the last person is due one", await send([...kept, last], NOW), stats({ people: 1, sent: 1 }));
    for (const U of [...kept, outsider]) same(`no push: ${U.slice(PREFIX.length)}`, [pushesTo(U), await lastDay(U)], [[], null]);
    same("a push for someone seen 29 days ago", pushesTo(last), ["phone"]);
    same("an empty audience is nobody", await send([], NOW), stats());
    await send("everyone", NOW);
    same("everyone is everyone who can get one", [pushesTo(outsider).length, ...kept.map((U) => pushesTo(U).length)], [1, ...kept.map(() => 0)]);
  }

  // Nobody reached: the day is given back.
  {
    const U = await account("all-fail", { morningMessageLastDay: YESTERDAY }, []);
    const devices = ["phone", "laptop"];
    for (const device of devices) await addDevice(U, device, 500);
    const id = await remind(U, "Book the flights", ny(TODAY, 15));
    same("every device fails: a failure", await send([U], NOW), stats({ people: 1, failed: 1 }));
    same("the day goes back to what it was, and nothing counts as mentioned", [await lastDay(U), await mentioned(U)], [YESTERDAY, []]);
    for (const device of devices) answers.set(`${U}/${device}`, 201);
    same("9:00 tries again", await send([U], ny(TODAY, 9)), stats({ people: 1, sent: 1 }));
    same("and then it counts", [await lastDay(U), await mentioned(U)], [TODAY, [id]]);

    const X = await account("fail-then-later", {}, []);
    await remind(X, "Book the hotel", ny(TODAY, 15));
    await addDevice(X, "phone", 500);
    const overtaken: PushTransport = async (target, raw) => {
      await setSettings(X, { morningMessageLastDay: TOMORROW });
      return push(target, raw);
    };
    same("a later day claimed meanwhile is not undone", [await send([X], NOW, { push: overtaken }), await lastDay(X)], [stats({ people: 1, failed: 1 }), TOMORROW]);

    const V = await account("all-gone", {}, []);
    await addDevice(V, "old-phone", 410);
    await remind(V, "Sign the offer", ny(TODAY, 15));
    same("every device is gone for good: a failure too", await send([V], NOW), stats({ people: 1, failed: 1 }));
    same("the day is given back", await lastDay(V), null);
    same("with no device left, 9:00 passes them by", await send([V], ny(TODAY, 9)), stats());
    await addDevice(V, "new-phone");
    same("push turned on again at 9:30: the message comes at 10:00", await send([V], ny(TODAY, 10)), stats({ people: 1, sent: 1 }));

    const W = await account("one-fails");
    await addDevice(W, "laptop", 500);
    const kept = await remind(W, "Order the cake", ny(TODAY, 15));
    same("one device of two works: sent", await send([W], NOW), stats({ people: 1, sent: 1 }));
    same("it counts as mentioned", await mentioned(W), [kept]);
    same("and is not tried again", [await send([W], ny(TODAY, 9)), pushesTo(W).length], [stats(), 2]);
  }

  // Flying west: 8:00 on the 15th in Auckland, then 9:00 on the 14th in Honolulu.
  {
    const U = await account("west", { radarDigestTz: "Pacific/Auckland" });
    await remind(U, "Water the plants", new Date("2026-12-14T20:00:00Z"));
    same("Auckland, the 15th: sent", await send([U], new Date("2026-12-14T19:00:00Z")), stats({ people: 1, sent: 1 }));
    await setSettings(U, { radarDigestTz: "Pacific/Honolulu" });
    await remind(U, "Return the car", new Date("2026-12-14T21:00:00Z"));
    same("Honolulu, back on the 14th: nothing", await send([U], new Date("2026-12-14T19:30:00Z")), stats());
    same("the later day stands", await lastDay(U), "2026-12-15");
  }

  // One person's error: reported with their id, and the next person still gets theirs.
  const reports: string[] = [];
  const quietly = async <T>(fn: () => Promise<T>): Promise<T> => {
    const real = console.error;
    console.error = (...args: unknown[]) => void reports.push(args.map((a) => (a instanceof Error ? `${a.message} ${String(a.cause ?? "")}` : String(a))).join(" "));
    try {
      return await fn();
    } finally {
      console.error = real;
    }
  };
  const reportedFor = (userId: string, where = "job.reminders.morning") => reports.filter((r) => r.startsWith(`[orbit:${where}]`) && r.includes(`user=${userId}`)).length;
  {
    const U = await account("a-load-fails");
    const next = await account("b-is-fine");
    const lena = await person(U, "Lena Moss");
    const said = await touch(U, lena, { interactionType: "meeting" });
    // Postgres allows this date; a JavaScript Date does not, so loading their items throws.
    await db.execute(sql`update interactions set interaction_date = 'infinity' where id = ${said}`);
    await remind(U, "Send Lena the intro", ny(TODAY, 15), { contactId: lena, noteBatchId: randomUUID(), sourceInteractionId: said });
    await remind(next, "Fix the bike", ny(TODAY, 15));
    same("loading fails for one: the next is still sent", await quietly(() => send([U, next], NOW)), stats({ people: 2, sent: 1, failed: 1 }));
    same("the error is reported for the one it happened to", [reportedFor(U), reportedFor(next)], [1, 0]);
    same("nothing went to them, and the day is given back", [pushesTo(U), await lastDay(U)], [[], null]);
    await db.update(interactions).set({ interactionDate: ny(YESTERDAY, 9) }).where(eq(interactions.id, said));
    same("so 9:00 sends it", await send([U, next], ny(TODAY, 9)), stats({ people: 1, sent: 1 }));
  }

  // Loading fails, and then the day cannot be given back: both are told, each as what it is.
  {
    const U = await account("day-stuck");
    const lena = await person(U, "Lena Moss");
    const said = await touch(U, lena, { interactionType: "meeting" });
    await db.execute(sql`update interactions set interaction_date = 'infinity' where id = ${said}`);
    await remind(U, "Send Lena the intro", ny(TODAY, 15), { contactId: lena, noteBatchId: randomUUID(), sourceInteractionId: said });
    await db.execute(sql`alter table user_settings add constraint smoke_day_stuck check (user_id <> 'smoke-morning-day-stuck' or morning_message_last_day is not null) not valid`);
    try {
      same("the day cannot be given back: still one failure", await quietly(() => send([U], NOW)), stats({ people: 1, failed: 1 }));
    } finally {
      await db.execute(sql`alter table user_settings drop constraint smoke_day_stuck`);
    }
    same("the first error is the person's, the other has its own name", [reportedFor(U), reportedFor(U, "job.reminders.morning.give-back")], [1, 1]);
    t.check("and the first is the one that stopped the message", reports.some((r) => r.startsWith("[orbit:job.reminders.morning] ") && r.includes(U) && !r.includes("smoke_day_stuck")));
  }

  // The database failing part of the way through. A column is missing from when `hide` is called until
  // `fn` ends, so every statement in between that names it fails.
  const withoutColumn = async <T>(table: string, column: string, fn: (hide: () => Promise<void>) => Promise<T>): Promise<T> => {
    const rename = (from: string, to: string) =>
      db.execute(sql`alter table ${sql.identifier(table)} rename column ${sql.identifier(from)} to ${sql.identifier(to)}`);
    let hidden = false;
    const hide = async () => {
      if (!hidden) await rename(column, `${column}_gone`);
      hidden = true;
    };
    try {
      return await quietly(() => fn(hide));
    } finally {
      if (hidden) await rename(`${column}_gone`, column);
    }
  };
  /** The push goes out, and then the column is missing. */
  const pushThen = (hide: () => Promise<void>): PushTransport => async (target, raw) => {
    const answer = await push(target, raw);
    await hide();
    return answer;
  };

  // Before anything went out: reading their devices fails.
  {
    const U = await account("devices-unread");
    const id = await remind(U, "Feed the cat", ny(TODAY, 15));
    const run = await withoutColumn("push_subscriptions", "auth", async (hide) => {
      await hide();
      return send([U], NOW);
    });
    same("their devices cannot be read: a failure, reported", [run, reportedFor(U)], [stats({ people: 1, failed: 1 }), 1]);
    same("nothing went out or counts as mentioned, and the day is given back", [pushesTo(U), await mentioned(U), await lastDay(U)], [[], [], null]);
    same("so 9:00 sends it", [await send([U], ny(TODAY, 9)), pushesTo(U), await mentioned(U)], [stats({ people: 1, sent: 1 }), ["phone"], [id]]);
  }

  // Once a push is out, an error keeps the day, or the next hour would send a second one.
  {
    const U = await account("mentions-unsaved");
    await remind(U, "Clean the oven", ny(TODAY, 15));
    const run = await withoutColumn("reminder_mentions", "times", (hide) => send([U], NOW, { push: pushThen(hide) }));
    same("what was mentioned cannot be saved: sent, and reported", [run, reportedFor(U)], [stats({ people: 1, sent: 1, failed: 1 }), 1]);
    same("the day is kept", await lastDay(U), TODAY);
    same("and nothing is pushed again at 9:00", [await send([U], ny(TODAY, 9)), pushesTo(U)], [stats(), ["phone"]]);

    const V = await account("device-unstamped", {}, ["phone", "laptop"]);
    const id = await remind(V, "Fold the laundry", ny(TODAY, 15));
    const second = await withoutColumn("push_subscriptions", "last_success_at", (hide) => send([V], NOW, { push: pushThen(hide) }));
    same("a device's success cannot be saved: the other still gets its push", pushesTo(V).sort(), ["laptop", "phone"]);
    same("the message is sent, remembered and the day kept", [second, await mentioned(V), await lastDay(V)], [stats({ people: 1, sent: 1 }), [id], TODAY]);
    same("each unsaved success is reported, and not as the person's failure", [reportedFor(V, "push.bookkeeping"), reportedFor(V)], [2, 0]);
    same("and nothing goes out at 9:00", [await send([V], ny(TODAY, 9)), pushesTo(V).length], [stats(), 2]);

    // Every kind of note at once: two that worked, one refused, one gone for good.
    const W = await account("device-notes", {}, ["one", "two"]);
    await addDevice(W, "refused", 500);
    await addDevice(W, "gone", 410);
    const message = { title: "1 thing for today", body: "Tap to see it.", url: MORNING_URL, kind: "morning" };
    const counted = await withoutColumn("push_subscriptions", "id", (hide) => sendPushToUser(W, message, pushThen(hide)));
    same("the counts are what the push service answered, saved or not", counted, { sent: 2, failed: 1, removed: 1 });
    same("every device was tried, and every unsaved note reported", [pushesTo(W).sort(), reportedFor(W, "push.bookkeeping")], [["gone", "one", "refused", "two"], 4]);
  }
  const secrets = [...seeded, "push.test", "for today", "Tap to see"];
  same("no report holds a name, a title, a device's address or the message", [reports.length, secrets.filter((text) => reports.some((r) => r.includes(text)))], [11, []]);

  // Changed after this run read who is due, before it reached them.
  {
    const first = await account("changed-a");
    const off = await account("changed-b");
    const later = await account("changed-c");
    for (const U of [first, off, later]) await remind(U, "Post the letter", ny(TODAY, 15));
    const changing: PushTransport = async (target, raw) => {
      await setSettings(off, { morningMessageEnabled: 0 });
      await setSettings(later, { morningMessageLastDay: TOMORROW });
      return push(target, raw);
    };
    same("only the first is sent to", await send([first, off, later], NOW, { push: changing }), stats({ people: 1, sent: 1 }));
    same("not one who switched it off a moment ago", pushesTo(off), []);
    same("nor one already sent to for a later day", [pushesTo(later), await lastDay(later)], [[], TOMORROW]);
  }

  // Out of time, and more people than one read returns.
  {
    const U = await account("budget");
    await remind(U, "Pack the bags", ny(TODAY, 15));
    same("out of time: stops before claiming anyone", [await send([U], NOW, { budgetMs: 0 }), await lastDay(U)], [stats({ budgetExhausted: true }), null]);
    same("the next run sends it", await send([U], ny(TODAY, 9)), stats({ people: 1, sent: 1 }));

    // It is 13:00 for these 200, who fill the first read.
    const crowd = Array.from({ length: 200 }, (_, n) => `${PREFIX}page-${String(n).padStart(3, "0")}`);
    await db.insert(userSettings).values(crowd.map((userId) => ({ userId, radarDigestTz: "UTC", lastActiveAt: NOW })));
    await db.insert(pushSubscriptions).values(crowd.map((userId) => ({ userId, endpoint: `https://push.test/${userId}/phone`, p256dh: "p", auth: "a" })));
    const after = await account("page-200");
    await remind(after, "Lock the shed", ny(TODAY, 15));
    same("the 201st person is reached", [await send([...crowd, after], NOW), pushesTo(after)], [stats({ people: 1, sent: 1 }), ["phone"]]);
  }

  // Operators only, and an idle hour costs nothing.
  {
    const env = process.env as Record<string, string | undefined>;
    const KEYS = ["NODE_ENV", "ADMIN_USER_IDS", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT", "CRON_SECRET"];
    const saved = KEYS.map((key) => [key, env[key]] as const);
    for (const key of KEYS) delete env[key];
    // Placeholders: they only make push count as set up. Nothing here sends with them.
    const setUpPush = () => Object.assign(env, { NEXT_PUBLIC_VAPID_PUBLIC_KEY: "smoke", VAPID_PRIVATE_KEY: "smoke", VAPID_SUBJECT: "mailto:smoke@example.com" });
    /** The answer, and how many statements it took. */
    const asked = async (now: Date) => {
      startQueryCount();
      const work = await hasMorningWork(now);
      return [work, stopQueryCount()];
    };
    try {
      env.NODE_ENV = "test";
      const op = await account("operator");
      const other = await account("operator-not");
      for (const U of [op, other]) await remind(U, "Sweep the hall", ny(TODAY, 15));

      same("no operators set: the audience is nobody", morningAudience(), []);
      setUpPush();
      same("so there is no work, without a query", await asked(NOW), [false, 0]);
      env.ADMIN_USER_IDS = op;
      env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_smoke";
      same("the audience is the operators", morningAudience(), [op]);
      same("and only they may use it", [mayUseMorningMessage(op), mayUseMorningMessage(other)], [true, false]);
      delete env.VAPID_PRIVATE_KEY;
      same("push not set up: no work, without a query", await asked(NOW), [false, 0]);
      setUpPush();
      same("7:59: no work", await asked(ny(TODAY, 7 + 59 / 60)), [false, 1]);
      same("8:00: work", await asked(NOW), [true, 1]);
      same("asking claims nothing", await lastDay(op), null);
      same("left to itself, the sender goes to the operators", [await sendMorningMessages(NOW, { push }), pushesTo(op), pushesTo(other)], [stats({ people: 1, sent: 1 }), ["phone"], []]);
      same("9:00, done for the day: no work", await asked(ny(TODAY, 9)), [false, 1]);
      env.NODE_ENV = "development";
      same("on a local dev server it is everyone", [morningAudience(), mayUseMorningMessage(other)], ["everyone", true]);

      // The route, with push not set up, so whatever the real hour is there is nothing to send.
      env.NODE_ENV = "test";
      delete env.VAPID_PRIVATE_KEY;
      env.CRON_SECRET = "smoke-not-a-secret";
      const call = async (authorization: string) => {
        const res = await morningRoute(new Request("http://localhost/api/reminders/morning", { method: "POST", headers: { authorization } }));
        return [res.status, await res.json()];
      };
      const runs = async () => (await db.select().from(cronRuns).where(eq(cronRuns.job, "reminders.morning"))).length;
      same("the route refuses a wrong secret", await call("Bearer no"), [401, { error: "unauthorized" }]);
      same("an idle hour says so, with no ledger row", [await call("Bearer smoke-not-a-secret"), await runs()], [[200, { ok: true, idle: true }], 0]);
      await db.insert(appSurfaceFlags).values({ surfaceKey: "page.reminders", hiddenBy: "smoke" }).onConflictDoNothing();
      invalidateHiddenSurfaceKeys();
      same("with Reminders hidden it stands down", [await call("Bearer smoke-not-a-secret"), await runs()], [[200, { ok: true, standDown: true }], 0]);
      await db.delete(appSurfaceFlags).where(eq(appSurfaceFlags.surfaceKey, "page.reminders"));
      invalidateHiddenSurfaceKeys();
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete env[key];
        else env[key] = value;
      }
    }
  }

  const leaked = [...seeded].filter((text) => pushes.some((p) => p.raw.includes(text)));
  t.check("no push, in its text or its address, holds a name or a title", pushes.length > 20 && leaked.length === 0, `${pushes.length} pushes, ${seeded.size} names and titles${leaked.length ? `, found: ${leaked.join(", ")}` : ""}`);

  t.done("morning-message smoke tests");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

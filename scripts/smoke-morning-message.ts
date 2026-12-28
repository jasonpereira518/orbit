/**
 * What the morning message may mention (`src/lib/morning-message/load.ts`): which due items come
 * back, under which id and day, what counts as said already, and which rows Today should lead with.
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
import { contacts, interactions, reminderMentions, reminders, suggestedReminders } from "../src/db/schema";
import { loadMentionedToday, loadMorningItems, recordMentions } from "../src/lib/morning-message/load";
import type { MorningItem } from "../src/lib/morning-message/rules";
import { addDaysYmd } from "../src/lib/reminder-due-bucket";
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

  /** Someone met two months ago: they may alert, and that meeting is too old to be "in touch". */
  const person = async (userId: string, fullName: string, over: Partial<typeof contacts.$inferInsert> = {}) => {
    const [c] = await db.insert(contacts).values({ userId, fullName, ...over }).returning();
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
      await setReminder(promise, { ...notes, actionKind: "task", dueDate: ny(TODAY, 15) });
    };
    await change("something they are waiting on is not a promise", { category: "waiting_on" }, null);
    await change("nor is a meeting", { actionKind: "meet", dueDate: ny(daysAgo(1), 15) }, null);
    await change("nor one that did not come from notes", { noteBatchId: null }, null);
    await change("nor one with no source", { sourceInteractionId: null }, null);
    await db.update(interactions).set({ interactionDate: ny(addDaysYmd(TODAY, 1), 9) }).where(eq(interactions.id, said));
    same("nor one dated after today", await promised(), [[promise, null]]);
    await db.update(interactions).set({ interactionDate: ny("2026-12-08", 21) }).where(eq(interactions.id, said));

    await db.update(contacts).set({ nextFollowUpAt: ny(TODAY, 15) }).where(eq(contacts.id, lena));
    await makeInner(lena);
    await setReminder(promise, { priority: "normal" });
    same("a follow-up reads it from the reminder behind it", await promised(), [[promise, "2026-12-08"]]);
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

  t.done("morning-message smoke tests");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

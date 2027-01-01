/**
 * A new note or reminder whose answer was lost is sent again with the same key, and makes one.
 * What holds here: the repeat gets the row the first try made, unchanged, and nothing that follows
 * a save (last touch, summary, follow-up event, the day's reminder limit) happens again; of two
 * tries at the same moment one wins and both get its row; a key is one account's own; without one
 * every save makes a row, as before; a reminder deleted in between is made anew. Then the same
 * through the actions, for a meeting's guests, and for notes saved through the review, where a repeat
 * finds its batch: it waits for one still being written, and carries on with one whose writer died.
 * There, words that are already logged for that person, and aren't a repeat, write nothing and say so.
 *
 * The actions run as `demo-user` (no Clerk keys). Writes to local PGlite.
 * Run: npx tsx scripts/smoke-save-key.ts
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { and, eq, sql } from "drizzle-orm";
import { confirmBulkCapture } from "../src/actions/capture";
import { logChatMeetingNotes, undoChatMeetingNotes } from "../src/actions/chat-cards";
import { logInteraction } from "../src/actions/contacts";
import { createReminder } from "../src/actions/reminders";
import { getDb, rowsOf } from "../src/db";
import { actionItems, calendarEvents, calendarSources, capturePhotos, contactOpportunities, contacts, interactionMentions, interactions, meetingSessions, noteBatches, productEvents, reminders } from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { intentionalActionsSince } from "../src/lib/activity";
import { depthTrend } from "../src/lib/admin-trends";
import { noteParseSchema } from "../src/lib/ai";
import { sleep } from "../src/lib/async";
import { logInteractionForUser, logNoteInteractionForUser, moveLastTouch } from "../src/lib/contact-writes";
import { isoDay } from "../src/lib/dates";
import { emptyNoteBatchResult, noteInteractionExternalId } from "../src/lib/note-batches";
import { STILL_SAVING_LOOK_MS, undoNoteBatchForUser } from "../src/lib/note-batch-save";
import { RATE_LIMITS, bucketCount, consumeBucket, releaseBucket } from "../src/lib/rate-limit";
import { createReminderForUser } from "../src/lib/reminder-writes";
import { dismissReminder, restoreDismissedReminder } from "../src/lib/reminders";
import { hashSourceNote } from "../src/lib/suggested-reminder-utils";
import { ensureUserSettings } from "../src/lib/user-settings";
import { checker } from "./smoke/check";
import { fakeUserId, insertContact, insertInteraction, insertReminder, purgeUsers } from "./smoke/factories";

/** What was put off until after the answer (a note's summary, an event), and which pages were drawn again. */
let later: (() => unknown)[] = [];
let redrawn: string[] = [];
const nodeRequire = createRequire(__filename);
(nodeRequire("next/server") as { after: (task: () => unknown) => void }).after = (task) => void later.push(task);
(nodeRequire("next/cache") as { revalidatePath: (path: string) => void }).revalidatePath = (path) => void redrawn.push(path);

const t = checker();
const A = fakeUserId("save-key-a");
const B = fakeUserId("save-key-b");
const DEMO = "demo-user";
const MINUTE = 60_000;

type Db = Awaited<ReturnType<typeof getDb>>;

const notesOf = (db: Db, userId: string) => db.select().from(interactions).where(eq(interactions.userId, userId));
const remindersOf = (db: Db, userId: string) => db.select().from(reminders).where(eq(reminders.userId, userId));
const contactNow = async (db: Db, id: string) => (await db.select().from(contacts).where(eq(contacts.id, id)))[0];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const refusal = (got: unknown) => (got instanceof Error ? got.message : "");
const usedToday = (userId: string) => bucketCount("reminderDaily", userId, RATE_LIMITS.reminderDaily);

/** Does what was put off. An event is written then. */
async function finishLater() {
  for (const task of later.splice(0)) await task();
}

async function startOver(db: Db, userId: string) {
  await purgeUsers(db, [userId]);
  await ensureUserSettings(userId);
}

/**
 * `save` looks for its key and finds nothing; then, before it can insert, `winner` is saved. With
 * `theLook`, it happens after the first look that found such a row.
 */
async function beatenTo<T>(
  db: Db,
  winner: () => Promise<{ id: string }>,
  save: () => Promise<T>,
  theLook: (found: unknown) => boolean = () => true
): Promise<{ winnerId: string | null; got: T }> {
  // `getDb()` builds a new wrapper for every call here, so the look is caught on what they share.
  const shared = Object.getPrototypeOf(db.query.interactions) as { findFirst: (...args: unknown[]) => unknown };
  const look = shared.findFirst;
  let winnerId: string | null = null;
  shared.findFirst = async function (this: unknown, ...args) {
    const found = await look.apply(this, args);
    if (!theLook(found)) return found;
    shared.findFirst = look;
    winnerId = (await winner()).id;
    return found;
  };
  try {
    const got = await save();
    return { winnerId, got };
  } finally {
    shared.findFirst = look;
  }
}

async function notes(db: Db) {
  console.log("\nThe same note twice");
  const ada = await insertContact(db, A, 0);
  const saveKey = randomUUID();
  const note = { contactId: ada.id, rawNotes: "Talked about the spring launch.", interactionType: "note", actionItems: ["Send the deck"], saveKey };
  // Everybody's, so another smoke's may be in it.
  const adminCount = async () => (await depthTrend("week", 2)).at(-1)?.notes ?? NaN;
  const countBefore = await adminCount();
  const first = await logInteractionForUser(A, note);
  // Since then the person set a follow-up and corrected the note: neither may move back.
  await db.update(contacts).set({ nextFollowUpAt: new Date("2030-02-01T12:00:00Z") }).where(eq(contacts.id, ada.id));
  await db.update(interactions).set({ rawNotes: "Talked about the autumn launch." }).where(eq(interactions.id, first.id));
  const before = await contactNow(db, ada.id);
  later = [];
  redrawn = [];
  await sleep(5);
  const again = await logInteractionForUser(A, { ...note, rawNotes: "Talked about something else.", actionItems: ["Something else"] });
  const rows = await notesOf(db, A);
  t.check("makes one, and the same id comes back", rows.length === 1 && again.id === first.id, `${rows.length} rows`);
  t.check("what it says by now stays as it is", rows[0].rawNotes === "Talked about the autumn launch." && again.rawNotes === rows[0].rawNotes, rows[0].rawNotes ?? "");
  t.check("nothing about the person moves: last touch, follow-up, or that they changed", same(before, await contactNow(db, ada.id)));
  t.check("no second summary is asked for", later.length === 0, String(later.length));
  const items = await db.execute(sql`select text from action_items where user_id = ${A}`);
  t.check("nor are its action items read again", same(rowsOf(items), [{ text: "Send the deck" }]), JSON.stringify(rowsOf(items)));
  t.check("but the page is drawn again, as the lost answer would have", redrawn.includes(`/contacts/${ada.id}`), redrawn.join());

  console.log("\nIt counts as written by hand");
  const since = sql`now() - interval '1 hour'`;
  const acted = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from (${intentionalActionsSince(since)}) acts where user_id = ${A}`));
  // The note and the person, who has no source and so was added by hand.
  t.check("once in what the person did", Number(acted[0].n) === 2, String(acted[0].n));
  const counted = (await adminCount()) - countBefore;
  t.check("once in the admin's count of notes", counted === 1, String(counted));

  console.log("\nTwo tries at the same moment");
  const grace = await insertContact(db, A, 1);
  const twin = { contactId: grace.id, rawNotes: "Met at the meetup.", saveKey: randomUUID() };
  const [one, two] = await Promise.all([logInteractionForUser(A, twin), logInteractionForUser(A, twin)]);
  const made = (await notesOf(db, A)).filter((n) => n.contactId === grace.id);
  t.check("make one, and both get it", made.length === 1 && one.id === made[0].id && two.id === made[0].id, `${made.length} rows`);

  const alan = await insertContact(db, A, 2, { createdAt: new Date("2026-01-05T12:00:00Z") });
  const key = randomUUID();
  const winnersDate = new Date(Date.now() - 2000);
  later = [];
  const { winnerId, got } = await beatenTo(
    db,
    () => insertInteraction(db, A, alan.id, { saveKey: key, interactionDate: winnersDate }),
    () => logInteractionForUser(A, { contactId: alan.id, rawNotes: "Says something else.", actionItems: ["Call back"], saveKey: key })
  );
  const his = (await notesOf(db, A)).filter((n) => n.contactId === alan.id);
  t.check("the one that loses after looking gets the winner's row", winnerId !== null && got.id === winnerId && his.length === 1, `${his.length} rows`);
  const late = await db.execute(sql`select 1 from action_items where contact_id = ${alan.id}`);
  t.check("and adds nothing of its own", later.length === 0 && rowsOf(late).length === 0, `${later.length} put off, ${rowsOf(late).length} action items`);
  const touched = (await contactNow(db, alan.id)).lastInteractionAt;
  t.check("the last touch is the note's own date, not the loser's later now", touched?.getTime() === winnersDate.getTime(), String(touched?.toISOString()));
  const corrected = new Date("2026-03-01T12:00:00Z");
  await db.update(interactions).set({ interactionDate: corrected }).where(eq(interactions.id, got.id));
  await moveLastTouch(A, alan.id, winnersDate);
  const moved = (await contactNow(db, alan.id)).lastInteractionAt;
  t.check("so correcting the note's date still moves it", moved?.getTime() === corrected.getTime(), String(moved?.toISOString()));

  console.log("\nA key is one account's own");
  const barbara = await insertContact(db, B, 7);
  const theirs = await logInteractionForUser(B, { ...note, contactId: barbara.id });
  const bs = await notesOf(db, B);
  t.check("the same key for two people gives each their own", theirs.id !== first.id && bs.length === 1 && bs[0].contactId === barbara.id, `${bs.length} rows`);
  await t.rejects("someone else's contact is still refused, key or not", () => logInteractionForUser(B, { ...note, saveKey: randomUUID() }), (e) => (e as Error).name === "ContactNotFoundError");

  console.log("\nWithout a key");
  const plain = { contactId: barbara.id, rawNotes: "Said twice on purpose." };
  const [p, q] = [await logInteractionForUser(B, plain), await logInteractionForUser(B, plain)];
  t.check("every save makes a note", p.id !== q.id && (await notesOf(db, B)).length === 3);
  const external = { ...plain, externalId: "notes:smoke" };
  const pasted = await logNoteInteractionForUser(B, external);
  for (const [label, input] of [["without a key", external], ["or with one", { ...external, saveKey: randomUUID() }]] as const) {
    await t.rejects(`another note's external id still clashes, ${label}`, () => logInteractionForUser(B, input), (e) => String((e as Error).cause).includes("interactions_user_external_uidx"));
  }
  const repasted = await logNoteInteractionForUser(B, external);
  t.check("so a note pasted twice is still one", pasted.created && !repasted.created && repasted.row.id === pasted.row.id);
  const raced = { ...plain, externalId: "notes:smoke-race" };
  const { winnerId: pastedFirst, got: pastedSecond } = await beatenTo(
    db,
    () => logInteractionForUser(B, raced),
    () => logNoteInteractionForUser(B, raced).catch((e: Error) => e)
  );
  t.check(
    "also when the other paste is saved between the look and the insert",
    pastedFirst !== null && "row" in pastedSecond && !pastedSecond.created && pastedSecond.row.id === pastedFirst,
    refusal(pastedSecond).slice(0, 60)
  );
}

async function todo(db: Db) {
  console.log("\nThe same reminder twice");
  later = [];
  const saveKey = randomUUID();
  const input = { title: "Send the deck", dueDate: "2030-01-04", saveKey };
  const first = await createReminderForUser(A, input);
  const spent = await usedToday(A);
  const again = await createReminderForUser(A, { ...input, title: "Send something else", dueDate: "2031-01-04" });
  let rows = await remindersOf(db, A);
  t.check("makes one, and the same id comes back", rows.length === 1 && again.id === first.id, `${rows.length} rows`);
  t.check("what it says stays as it is", same(rows[0], first) && same(again, first));
  t.check("nothing is taken from the day's limit", spent === 1 && (await usedToday(A)) === 1, String(await usedToday(A)));
  await consumeBucket("reminderDaily", A, RATE_LIMITS.reminderDaily, RATE_LIMITS.reminderDaily.limit - 1);
  const atLimit = await createReminderForUser(A, input).catch((e: Error) => e);
  t.check("and it answers when that limit is reached", "id" in atLimit && atLimit.id === first.id, atLimit instanceof Error ? atLimit.message : "");
  await t.rejects("where a new one is refused", () => createReminderForUser(A, { ...input, saveKey: randomUUID() }), (e) => (e as { code?: string }).code === "cap_reached");
  await releaseBucket("reminderDaily", A);

  console.log("\nTwo tries at the same moment");
  const twin = { title: "Call back", saveKey: randomUUID() };
  const [one, two] = await Promise.all([createReminderForUser(A, twin), createReminderForUser(A, twin)]);
  rows = (await remindersOf(db, A)).filter((r) => r.title === twin.title);
  t.check("make one, and both get it", rows.length === 1 && one.id === rows[0].id && two.id === rows[0].id, `${rows.length} rows`);

  const key = randomUUID();
  const { winnerId, got } = await beatenTo(
    db,
    () => insertReminder(db, A, null, { saveKey: key, title: "The winner" }),
    () => createReminderForUser(A, { title: "The loser", saveKey: key })
  );
  rows = (await remindersOf(db, A)).filter((r) => r.saveKey === key);
  t.check("the one that loses after looking gets the winner's row", winnerId !== null && got.id === winnerId && same(rows.map((r) => r.title), ["The winner"]), rows.map((r) => r.title).join());
  await finishLater();
  const set = await db.select().from(productEvents).where(and(eq(productEvents.userId, A), eq(productEvents.name, "followup_set")));
  const ids = set.map((e) => (e.properties as { reminder_id: string }).reminder_id).sort();
  t.check("a follow-up is counted once for each one made, and never by the loser", same(ids, [first.id, one.id].sort()), `${ids.length} events`);

  console.log("\nA key is one account's own, and optional");
  const theirs = await createReminderForUser(B, input);
  t.check("the same key for two people gives each their own", theirs.id !== first.id && (await remindersOf(db, B)).length === 1);
  const [p, q] = [await createReminderForUser(B, { title: "Twice" }), await createReminderForUser(B, { title: "Twice" })];
  t.check("without one every save makes a reminder, and counts", p.id !== q.id && (await remindersOf(db, B)).length === 3 && (await usedToday(B)) === 3, String(await usedToday(B)));

  console.log("\nDeleted before it is sent again");
  const rowOf = async (id: string) => (await db.select().from(reminders).where(eq(reminders.id, id)))[0];
  await dismissReminder(B, theirs.id);
  const deleted = await rowOf(theirs.id);
  const anew = await createReminderForUser(B, input);
  t.check("it is made anew", anew.id !== theirs.id && anew.status === "pending" && anew.saveKey === saveKey, anew.status);
  t.check("the deleted one stays deleted, and only gives up its key", deleted.status === "dismissed" && same(await rowOf(theirs.id), { ...deleted, saveKey: null }));
  t.check("the new one counts like any other", (await usedToday(B)) === 4, String(await usedToday(B)));
  t.check("and is the one a further repeat gets", (await createReminderForUser(B, input)).id === anew.id && (await remindersOf(db, B)).length === 4);

  const snapshot = await dismissReminder(B, anew.id);
  const { winnerId: back, got: restored } = await beatenTo(
    db,
    async () => {
      await restoreDismissedReminder(B, snapshot!);
      return anew;
    },
    () => createReminderForUser(B, input)
  );
  t.check("unless the delete is undone just then", back === anew.id && restored.id === anew.id && restored.status === "pending" && (await remindersOf(db, B)).length === 4, restored.status);

  console.log("\nTwo tries at the day's last reminder");
  const last = { title: "The day's last", saveKey: randomUUID() };
  const { winnerId: tookIt, got: refused } = await beatenTo(
    db,
    async () => {
      await consumeBucket("reminderDaily", B, RATE_LIMITS.reminderDaily, RATE_LIMITS.reminderDaily.limit - (await usedToday(B)));
      return insertReminder(db, B, null, last);
    },
    () => createReminderForUser(B, last).catch((e: Error) => e)
  );
  t.check("the one the limit refuses gets the reminder the other made", tookIt !== null && "id" in refused && refused.id === tookIt, refusal(refused));
}

async function actions(db: Db) {
  console.log("\nThrough the actions");
  await startOver(db, DEMO);
  const ada = await insertContact(db, DEMO, 0);
  const saveKey = randomUUID();
  const note = { contactId: ada.id, rawNotes: "Coffee.", interactionType: "note" };
  const first = await logInteraction({ ...note, saveKey });
  const again = await logInteraction({ ...note, saveKey });
  t.check("a note sent again is one", first.id === again.id && (await notesOf(db, DEMO)).length === 1);
  const todo1 = await createReminder({ title: "Write to Ada", contactId: ada.id, saveKey });
  redrawn = [];
  const todo2 = await createReminder({ title: "Write to Ada", contactId: ada.id, saveKey });
  t.check("so is a reminder", todo1.id === todo2.id && (await remindersOf(db, DEMO)).length === 1);
  t.check("and its pages are drawn again", redrawn.includes("/reminders"), redrawn.join());
  const wrong = (e: unknown) => (e as Error).message === INVALID_INPUT_MESSAGE;
  for (const bad of ["", "save-1", `${saveKey}:${ada.id}`, 7, null]) {
    await t.rejects(`a note's key can't be ${JSON.stringify(bad)}`, () => logInteraction({ ...note, saveKey: bad } as never), wrong);
    await t.rejects(`nor a reminder's`, () => createReminder({ title: "Write to Ada", saveKey: bad } as never), wrong);
  }
  t.check("and nothing was made", (await notesOf(db, DEMO)).length === 1 && (await remindersOf(db, DEMO)).length === 1);
}

async function meetingNotes(db: Db) {
  console.log("\nA meeting's notes for three guests");
  await startOver(db, DEMO);
  const guests = [await insertContact(db, DEMO, 0), await insertContact(db, DEMO, 1), await insertContact(db, DEMO, 2)];
  const startAt = new Date(Date.now() - 2 * 3_600_000);
  const [source] = await db.insert(calendarSources).values({ userId: DEMO, provider: "google", connectionId: randomUUID(), calendarId: "primary" }).returning();
  const [event] = await db
    .insert(calendarEvents)
    .values({
      userId: DEMO,
      sourceId: source.id,
      providerEventId: "smoke-save-key",
      title: "Planning",
      startAt,
      attendees: guests.map((g) => ({ name: g.fullName, email: g.email!, contactId: g.id })),
      attendeeCount: 3,
    })
    .returning();
  const saveKey = randomUUID();
  const ids = async () => (await notesOf(db, DEMO)).map((n) => n.id).sort();

  // The first try saves one guest and then meets a fault.
  await db.execute(sql.raw(`create function smoke_second_guest() returns trigger as $$ begin
    if exists (select 1 from interactions where save_key like '${saveKey}:%') then raise exception 'smoke: the second guest'; end if;
    return new; end $$ language plpgsql`));
  await db.execute(sql.raw("create trigger smoke_second_guest before insert on interactions for each row execute function smoke_second_guest()"));
  await t.rejects("the second guest's note can't be saved", () => logChatMeetingNotes(event.id, "We ship in June.", saveKey));
  await db.execute(sql.raw("drop trigger smoke_second_guest on interactions"));
  await db.execute(sql.raw("drop function smoke_second_guest()"));
  const partly = await ids();
  const second = await logChatMeetingNotes(event.id, "We ship in June.", saveKey);
  const whole = await ids();
  t.check("sent again it writes the other two, and answers with all three", partly.length === 1 && whole.length === 3 && whole.includes(partly[0]) && same([...second.interactionIds].sort(), whole), `${partly.length} then ${whole.length}`);
  const third = await logChatMeetingNotes(event.id, "We ship in June.", saveKey);
  t.check("sent once more it is still three, the same three", same([...third.interactionIds].sort(), whole) && same(await ids(), whole));
  const keys = (await notesOf(db, DEMO)).map((n) => n.saveKey).sort();
  t.check("each guest's has a key of its own", same(keys, guests.map((g) => `${saveKey}:${g.id}`).sort()), keys.join());

  await undoChatMeetingNotes(third.interactionIds);
  const gone = (await ids()).length;
  const after = await logChatMeetingNotes(event.id, "We ship in June.", saveKey);
  t.check("after an Undo the same key writes them again", gone === 0 && after.interactionIds.length === 3 && (await ids()).length === 3, `${gone} then ${(await ids()).length}`);

  for (const none of [undefined, "save-1", 7 as never]) await logChatMeetingNotes(event.id, "We ship in June.", none);
  const keyless = (await notesOf(db, DEMO)).filter((n) => n.saveKey === null).length;
  t.check("without a key, or with one that isn't a UUID, every save writes three", keyless === 9, String(keyless));
}

/** What the log sheet sends for one person. `card` is what the review read from the note, or changed; `chosen`, the type and the day. */
const sheetFor = (contactId: string) => (text: string, over: Record<string, unknown> = {}, card: Record<string, unknown> = {}, chosen: Record<string, unknown> = {}) =>
  confirmBulkCapture(
    [
      {
        notes: text,
        parsed: noteParseSchema.parse({ name: "Ada Lovelace", presence: "participant", summary: text, confidence: 0.9, ...card }),
        mergeContactId: contactId,
        createReminder: Boolean(card.follow_up_recommendation),
        relationshipScore: 3,
        tagNames: [],
        interactionType: "meeting",
        ...chosen,
      },
    ] as never,
    {
      sourceHash: hashSourceNote(text),
      sourceText: text,
      anchorIso: new Date().toISOString(),
      anchorBasis: "upload",
      entryPoint: "profile",
      seedContactId: contactId,
      commitments: [
        {
          title: `Write about: ${text}`,
          description: null,
          rawDatePhrase: "on January 4, 2030",
          dueDateIso: "2030-01-04",
          yearInferred: false,
          personName: null,
          actionKind: "task",
          confidenceScore: 90,
          sourceExcerpt: text,
          dateBasis: "absolute",
          anchorIso: new Date().toISOString(),
          contactId,
        },
      ],
      skipped: { relative: 0, unverifiable: 0, past: 0 },
      ...over,
    } as never
  );

/** Runs `save` with its waits for a batch still being written over at once, and `meanwhile` done before the third look. */
async function withoutWaiting<T>(save: () => Promise<T>, meanwhile: () => Promise<unknown> = async () => {}): Promise<{ waited: number; got: T }> {
  const real = globalThis.setTimeout;
  let waits = 0;
  const quick = (fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== STILL_SAVING_LOOK_MS) return real(fn, ms, ...rest);
    waits += 1;
    return real(async () => {
      if (waits === 2) await meanwhile();
      fn();
    }, 0);
  };
  globalThis.setTimeout = quick as never;
  try {
    const got = await save();
    return { waited: waits * STILL_SAVING_LOOK_MS, got };
  } finally {
    globalThis.setTimeout = real;
  }
}

async function reviewedNotes(db: Db) {
  console.log("\nReviewed notes, sent again");
  await startOver(db, DEMO);
  const ada = await insertContact(db, DEMO, 0);
  const grace = await insertContact(db, DEMO, 1);

  const send = sheetFor(ada.id);
  const batchesFor = (text: string) => db.select().from(noteBatches).where(and(eq(noteBatches.userId, DEMO), eq(noteBatches.sourceText, text)));
  /** A batch that is already there, `minutesAgo` old. */
  const left = async (text: string, over: Partial<typeof noteBatches.$inferInsert> = {}, minutesAgo = 1) => {
    const [row] = await db
      .insert(noteBatches)
      .values({
        userId: DEMO,
        sourceHash: hashSourceNote(text),
        sourceText: text,
        entryPoint: "profile",
        seedContactId: ada.id,
        anchorDate: new Date(),
        result: emptyNoteBatchResult(),
        createdAt: new Date(Date.now() - minutesAgo * MINUTE),
        ...over,
      })
      .returning();
    return row.id;
  };

  let text = "Ada is hiring in May.";
  later = [];
  const first = await send(text);
  // The first try was cut off before it claimed its photo.
  const [photo] = await db.insert(capturePhotos).values({ userId: DEMO, storage: "inline", inlineData: "aGk=", contentType: "image/jpeg", byteSize: 2 }).returning();
  await later.shift()!(); // its event; the summary needs a key
  const before = await contactNow(db, ada.id);
  later = [];
  redrawn = [];
  const again = await send(text, { again: true, photoIds: [photo.id] });
  t.check("the batch it made comes back, and there is no other", again.batchId === first.batchId && (await batchesFor(text)).length === 1, `${(await batchesFor(text)).length} batches`);
  const counts = (o: typeof first) => ({ created: o.created, updated: o.updated, contactIds: o.contactIds, remindersCreated: o.remindersCreated });
  t.check("with who and what it saved", same(counts(again), counts(first)) && same(counts(first), { created: 0, updated: 1, contactIds: [ada.id], remindersCreated: 1 }), JSON.stringify(counts(again)));
  t.check("nothing about the person moves", same(before, await contactNow(db, ada.id)));
  t.check("no second summary is asked for: all that is left for later is the event", later.length === 1, String(later.length));
  await finishLater();
  const saved = await db.select().from(productEvents).where(and(eq(productEvents.userId, DEMO), eq(productEvents.name, "capture_saved")));
  t.check("which is the first try's own", saved.length === 1, String(saved.length));
  t.check("their page is drawn again", redrawn.includes(`/contacts/${ada.id}`), redrawn.join());
  const claimed = async () => (await db.select().from(capturePhotos).where(eq(capturePhotos.id, photo.id)))[0].noteBatchId;
  t.check("a photo the first try hadn't claimed is claimed", (await claimed()) === first.batchId);
  await send(text, { again: true, photoIds: [photo.id] });
  t.check("once more is the same", (await claimed()) === first.batchId && (await batchesFor(text)).length === 1);

  const plain = await send(text, { entryPoint: "capture" });
  t.check("from the capture page, without `again`, it is a batch of its own", plain.batchId !== first.batchId && (await batchesFor(text)).length === 2);
  await undoNoteBatchForUser(DEMO, plain.batchId);
  t.check("one that was undone is passed over for the one before it", (await send(text, { again: true })).batchId === first.batchId);
  await undoNoteBatchForUser(DEMO, first.batchId);
  const anew = await send(text, { again: true });
  t.check("and with none left it is saved anew", ![plain.batchId, first.batchId].includes(anew.batchId) && (await batchesFor(text)).length === 3);

  for (const [label, over, minutes] of [
    ["for another person", { seedContactId: grace.id }, 1],
    ["for nobody in particular", { seedContactId: null }, 1],
    ["in another account", { userId: B }, 1],
    ["more than an hour ago", {}, 61],
  ] as const) {
    text = `Saved ${label}.`;
    const other = await left(text, { status: "saved", ...over }, minutes);
    t.check(`one saved ${label} isn't taken for it`, (await send(text, { again: true })).batchId !== other);
  }
  text = "Dates only.";
  const nobody = await left(text, { status: "saved", seedContactId: null });
  t.check("nobody in particular is found by nobody in particular", (await send(text, { again: true, seedContactId: null })).batchId === nobody);

  text = "The first try stopped part-way.";
  await left(text, { status: "saved" }, 30);
  const stopped = await left(text, { status: "failed" });
  const resumed = await send(text, { again: true });
  const statusOf = async (id: string) => (await db.select().from(noteBatches).where(eq(noteBatches.id, id)))[0].status;
  t.check("the newest counts, and one that stopped part-way is carried on with", resumed.batchId === stopped && (await statusOf(stopped)) === "saved" && same(resumed.contactIds, [ada.id]));

  const notesNow = async () => (await notesOf(db, DEMO)).length;
  const remindersNow = async () => (await remindersOf(db, DEMO)).length;
  const setTo = (id: string, over: Partial<typeof noteBatches.$inferInsert>) => db.update(noteBatches).set(over).where(eq(noteBatches.id, id));
  text = "Still being written.";
  const writing = await left(text, { status: "saving" });
  let had = await notesNow();
  const person = { contactId: ada.id, interactionId: null, name: "Ada Lovelace", created: false, duplicate: false };
  const finished = await withoutWaiting(
    () => send(text, { again: true }).catch((e: Error) => e),
    () => setTo(writing, { status: "saved", result: { ...emptyNoteBatchResult(), participants: [person] } })
  );
  t.check("one still being written is waited for, and is the answer once it is saved", "batchId" in finished.got && finished.got.batchId === writing && same(finished.got.contactIds, [ada.id]), refusal(finished.got));
  t.check("with nothing written beside it", (await batchesFor(text)).length === 1 && (await notesNow()) === had, `${await notesNow()} notes, not ${had}`);
  text = "Stops while it is waited for.";
  const stops = await left(text, { status: "saving" });
  const carriedOn = await withoutWaiting(() => send(text, { again: true }).catch((e: Error) => e), () => setTo(stops, { status: "failed" }));
  t.check("one that stops in the meantime is carried on with", "batchId" in carriedOn.got && carriedOn.got.batchId === stops && (await statusOf(stops)) === "saved", refusal(carriedOn.got));
  for (const [what, gone] of [
    ["undone", (id: string) => setTo(id, { status: "undone" })],
    ["gone", (id: string) => db.delete(noteBatches).where(eq(noteBatches.id, id))],
  ] as const) {
    text = `Is ${what} while it is waited for.`;
    const id = await left(text, { status: "saving" });
    const { got } = await withoutWaiting(() => send(text, { again: true }).catch((e: Error) => e), () => gone(id));
    t.check(`one that is ${what} by then is saved anew`, "batchId" in got && got.batchId !== id && (await statusOf(got.batchId)) === "saved", refusal(got));
  }
  text = "Still being written after that.";
  const stuck = await left(text, { status: "saving" });
  had = await notesNow();
  const { waited, got: refused } = await withoutWaiting(() => send(text, { again: true }).catch((e: Error) => e));
  t.check("one that stays so is left alone after about 20 seconds, and says so", refused instanceof Error && refused.name === "UserFacingError" && /still being saved/.test(refused.message) && waited >= 15_000 && waited <= 25_000, `${waited} ms: ${refusal(refused)}`);
  t.check("with nothing written beside it", (await statusOf(stuck)) === "saving" && (await batchesFor(text)).length === 1 && (await notesNow()) === had);
  text = "Its writer is gone.";
  const dead = await left(text, { status: "saving" }, 6);
  const taken = await withoutWaiting(() => send(text, { again: true }));
  t.check("past the time a save can take, its writer is gone and it is carried on with at once", taken.got.batchId === dead && taken.waited === 0 && (await statusOf(dead)) === "saved" && (await notesNow()) === had + 1);
  text = "Its writer wasn't gone.";
  const slow = await left(text, { status: "saving" }, 6);
  had = await remindersNow();
  const { winnerId, got: late } = await beatenTo(
    db,
    async () => {
      await setTo(slow, { status: "saved", result: { ...emptyNoteBatchResult(), participants: [person] } });
      return { id: slow };
    },
    () => send(text, { again: true }).catch((e: Error) => e),
    (found) => (found as { status?: string } | undefined)?.status === "saving"
  );
  t.check("unless it finishes just then: that is the save", winnerId === slow && "batchId" in late && late.batchId === slow && (await statusOf(slow)) === "saved", refusal(late));
  t.check("with nothing added to it", (await remindersNow()) === had, `${await remindersNow()} reminders, not ${had}`);

  console.log("\nA recorded meeting, sent again");
  text = "Ada walked us through the plan.";
  const [meeting] = await db
    .insert(meetingSessions)
    .values({
      userId: DEMO,
      status: "analyzed",
      digest: { title: "Planning", summary: text, keyPoints: [], decisions: [], actionItems: [], blockers: [], openQuestions: [], participants: [], datedQuotes: [], notes: text },
    })
    .returning();
  const meetingNow = async () => (await db.select().from(meetingSessions).where(eq(meetingSessions.id, meeting.id)))[0];
  const recorded = { meeting: { sessionId: meeting.id, extraReminders: [] } };
  const held = await send(text, recorded);
  // The first try was cut off before it told the meeting.
  await db.update(meetingSessions).set({ status: "analyzed", noteBatchId: null }).where(eq(meetingSessions.id, meeting.id));
  const heldAgain = await send(text, { ...recorded, again: true });
  t.check("finds its batch too", heldAgain.batchId === held.batchId && (await batchesFor(text)).length === 1);
  t.check("and the meeting is told", (await meetingNow()).status === "saved" && (await meetingNow()).noteBatchId === held.batchId, (await meetingNow()).status);
}

async function wordsAlreadyLogged(db: Db) {
  console.log("\nReviewed words that are already logged");
  await startOver(db, DEMO);
  await releaseBucket("capture", DEMO);
  const ada = await insertContact(db, DEMO, 0);
  const grace = await insertContact(db, DEMO, 1);
  const send = sheetFor(ada.id);
  const day = (ago: number) => isoDay(new Date(Date.now() - ago * 24 * 60 * MINUTE));
  const followUp = { follow_up_recommendation: "Check in about the boat", action_items: ["Send the photos"] };
  /** Everything a save writes, and the person. */
  const everything = async () => {
    const rows: unknown[] = [await contactNow(db, ada.id)];
    for (const table of [interactions, noteBatches, reminders, actionItems, contactOpportunities, interactionMentions]) {
      rows.push(await db.select().from(table).where(eq(table.userId, DEMO)));
    }
    return JSON.stringify(rows);
  };
  /** Sends it, and says whether the answer was that the words are logged, with nothing written. */
  const refused = async (save: () => ReturnType<typeof send>) => {
    const before = await everything();
    later = [];
    redrawn = [];
    const got = await save();
    return { said: got.alreadyLogged === true, nothing: (await everything()) === before && later.length === 0, drawn: redrawn.includes(`/contacts/${ada.id}`) };
  };
  const all = { said: true, nothing: true, drawn: true };

  const text = "Ada showed me the boat.";
  const first = await send(text, {}, followUp, { interactionDate: day(0) });
  t.check("the first time they are logged", !first.alreadyLogged && first.remindersCreated > 0 && (await notesOf(db, DEMO)).length === 1, JSON.stringify(first));
  for (const [what, save] of [
    ["another type", () => send(text, {}, followUp, { interactionDate: day(0), interactionType: "phone_call" })],
    ["another day", () => send(text, {}, followUp, { interactionDate: day(1) })],
    ["a capital and a line break", () => send("Ada showed me\nthe BOAT.", {}, followUp, { interactionDate: day(0) })],
    ["nothing changed, but not as a second try", () => send(text, {}, followUp, { interactionDate: day(0) })],
  ] as const) {
    const got = await refused(save);
    t.check(`with ${what}: it says so, writes nothing, and draws the page that has the note`, same(got, all), JSON.stringify(got));
  }
  const late = await refused(() => send(text, { again: true }, followUp, { interactionDate: day(0), interactionType: "phone_call" }));
  t.check("a second try of the changed one isn't taken for the first save", same(late, all), JSON.stringify(late));
  const lateDay = await refused(() => send(text, { again: true }, followUp, { interactionDate: day(1) }));
  t.check("nor one of another day", same(lateDay, all), JSON.stringify(lateDay));
  const before = await everything();
  const repeat = await send(text, { again: true }, followUp, { interactionDate: day(0) });
  t.check("a second try of the first save still is that save", repeat.batchId === first.batchId && !repeat.alreadyLogged && repeat.remindersCreated === first.remindersCreated && (await everything()) === before, JSON.stringify(repeat));

  const weeksAgo = new Date(Date.now() - 21 * 24 * 60 * MINUTE);
  await db.update(interactions).set({ interactionDate: weeksAgo, createdAt: weeksAgo }).where(eq(interactions.userId, DEMO));
  await db.update(noteBatches).set({ createdAt: weeksAgo }).where(eq(noteBatches.userId, DEMO));
  for (const over of [{}, { again: true }]) {
    const old = await refused(() => send(text, over, followUp, { interactionDate: day(0) }));
    t.check(`the same words ${"again" in over ? "tried twice" : "written"} weeks later are not dropped without a word`, same(old, all), JSON.stringify(old));
  }

  const slow = "The first try is slow.";
  const [writing] = await db
    .insert(noteBatches)
    .values({ userId: DEMO, sourceHash: hashSourceNote(slow), sourceText: slow, entryPoint: "profile", seedContactId: ada.id, anchorDate: new Date(), status: "saving", result: emptyNoteBatchResult() })
    .returning();
  const { got: changed } = await withoutWaiting(
    () => send(slow, { again: true }, {}, { interactionDate: day(0), interactionType: "phone_call" }),
    async () => {
      const note = { contactId: ada.id, rawNotes: slow, interactionType: "meeting", interactionDate: day(0), externalId: noteInteractionExternalId(hashSourceNote(slow), ada.id), noteBatchId: writing.id };
      await logNoteInteractionForUser(DEMO, note, { skipRevalidate: true, skipEmbedding: true, skipSummary: true });
      await db.update(noteBatches).set({ status: "saved" }).where(eq(noteBatches.id, writing.id));
    }
  );
  t.check("a changed one that had to wait for the first save isn't taken for it either", changed.alreadyLogged === true, JSON.stringify(changed));
  await db.delete(interactions).where(eq(interactions.noteBatchId, writing.id));

  const elsewhere = await send(text, { entryPoint: "capture" }, {}, { interactionDate: day(0) });
  t.check("from the capture page they are saved as before", !elsewhere.alreadyLogged && elsewhere.batchId !== first.batchId);
  const other = await sheetFor(grace.id)(text, {}, {}, { interactionDate: day(0) });
  t.check("and about somebody else they are a note", !other.alreadyLogged && (await notesOf(db, DEMO)).length === 2);

  // The server's clock is UTC; here it is whatever the computer's is.
  const zone = process.env.TZ;
  await releaseBucket("capture", DEMO);
  for (const [i, tz] of ["UTC", "Pacific/Kiritimati", "America/Los_Angeles"].entries()) {
    process.env.TZ = tz;
    const words = `The boat, on a server in ${tz}.`;
    const about = await insertContact(db, DEMO, i + 2);
    const on = (chosen: string, over = {}) => sheetFor(about.id)(words, over, {}, { interactionDate: chosen });
    const saved = await on(day(0));
    const again = await on(day(0), { again: true });
    // Logged before noon, today is stored as the time it was.
    const [note] = await db.select().from(interactions).where(and(eq(interactions.userId, DEMO), eq(interactions.contactId, about.id)));
    const ends = [];
    for (const time of ["00:00:01", "23:59:59"]) {
      await db.update(interactions).set({ interactionDate: new Date(`${day(0)}T${time}`) }).where(eq(interactions.id, note.id));
      ends.push((await on(day(0), { again: true })).batchId, (await on(day(1), { again: true })).alreadyLogged);
    }
    // The day left empty, the sheet sends the moment the notes were read.
    const moment = await on("", { again: true, anchorIso: new Date(`${day(0)}T12:00:00`).toISOString() });
    t.check(`the day is the one it is stored as, on a server in ${tz}`, again.batchId === saved.batchId && same(ends, [saved.batchId, true, saved.batchId, true]) && moment.batchId === saved.batchId, JSON.stringify([saved.batchId, again.batchId, ends, moment.batchId]));
  }
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
}

/**
 * `save`, cut off when it comes to these writes, as by a function that is killed: what it wrote
 * stays, and its batch never hears that it stopped.
 */
async function cutOff(db: Db, at: string[], save: () => Promise<unknown>) {
  await db.execute(sql.raw("create function smoke_cut_off() returns trigger as $$ begin raise exception 'smoke: cut off'; end $$ language plpgsql"));
  for (const [i, write] of at.entries()) {
    await db.execute(sql.raw(`create trigger smoke_cut_off_${i} before ${write} for each row execute function smoke_cut_off()`));
  }
  const ended = await save().then(
    () => "saved",
    () => "cut off"
  );
  await db.execute(sql.raw("drop function smoke_cut_off() cascade"));
  return ended;
}

async function writerGone(db: Db) {
  console.log("\nReviewed notes whose writer died, sent again");
  await startOver(db, DEMO);
  await releaseBucket("capture", DEMO);
  const card = { action_items: ["Send the deck", "Book the room"], follow_up_recommendation: "Check in about the launch" };
  const whole = ["Book the room", "Send the deck"];
  const titles = async (contactId: string) => (await remindersOf(db, DEMO)).filter((r) => r.contactId === contactId).map((r) => r.title).sort();
  const batchOf = async (text: string) => (await db.select().from(noteBatches).where(and(eq(noteBatches.userId, DEMO), eq(noteBatches.sourceText, text))))[0];
  const aged = (id: string) => db.update(noteBatches).set({ createdAt: new Date(Date.now() - 6 * MINUTE) }).where(eq(noteBatches.id, id));
  const NEVER_SAID = "update on note_batches";

  const ada = await insertContact(db, DEMO, 0);
  const clean = await sheetFor(ada.id)("Nothing goes wrong.", { commitments: [] }, card);
  t.check("a save that isn't cut off sets a reminder for each thing to do", same(await titles(ada.id), whole) && clean.remindersCreated === 2, (await titles(ada.id)).join());

  const cases: [label: string, at: string[], written: { notes: number; items: number; reminders: number }][] = [
    ["after the note, before its things to do", ["insert on action_items", NEVER_SAID], { notes: 1, items: 0, reminders: 0 }],
    ["after the note, before its reminders", ["insert on reminders", NEVER_SAID], { notes: 1, items: 2, reminders: 0 }],
    ["after everything but its own last word", [NEVER_SAID], { notes: 1, items: 2, reminders: 2 }],
  ];
  for (const [i, [label, at, written]] of cases.entries()) {
    const who = await insertContact(db, DEMO, i + 1);
    const text = `Cut off ${label}.`;
    const send = (over: Record<string, unknown> = {}) => sheetFor(who.id)(text, { commitments: [], ...over }, { ...card, name: who.fullName });
    const ended = await cutOff(db, at, () => send());
    const before = await batchOf(text);
    const found = {
      notes: (await notesOf(db, DEMO)).filter((n) => n.contactId === who.id && n.noteBatchId === before.id).length,
      items: (await db.select().from(actionItems).where(eq(actionItems.contactId, who.id))).length,
      reminders: (await titles(who.id)).length,
    };
    t.check(`cut off ${label}: as a dead writer leaves it`, ended === "cut off" && before.status === "saving" && before.result.participants.length === 0 && same(found, written), JSON.stringify(found));
    await aged(before.id);
    const got = await send({ again: true });
    const after = await batchOf(text);
    t.check("  it is carried on with, and has the reminders of a save that isn't cut off", got.batchId === before.id && after.status === "saved" && same(await titles(who.id), whole), (await titles(who.id)).join());
    t.check("  which are the ones it says it set", got.remindersCreated === 2 && after.result.reminders.length === 2, `${got.remindersCreated}, ${after.result.reminders.length} kept`);
    const kept = after.result.participants.map((p) => ({ contactId: p.contactId, duplicate: p.duplicate }));
    t.check("  and the note is its own, not one that was there", same(kept, [{ contactId: who.id, duplicate: false }]) && after.result.skipped.duplicate === 0, JSON.stringify(kept));
    const items = await db.select().from(actionItems).where(eq(actionItems.contactId, who.id));
    t.check("  with each thing to do tied to its reminder", items.length === 2 && items.every((item) => item.reminderId) && same(after.result.actionItems.map((a) => a.reminderId).sort(), items.map((item) => item.reminderId).sort()), JSON.stringify(after.result.actionItems));
  }

  const linus = await insertContact(db, DEMO, 4);
  const text = "Cut off twice.";
  const send = (over: Record<string, unknown> = {}) => sheetFor(linus.id)(text, { commitments: [], ...over }, { ...card, name: linus.fullName });
  await cutOff(db, [NEVER_SAID], () => send());
  await aged((await batchOf(text)).id);
  await cutOff(db, ["insert on reminders"], () => send({ again: true }));
  const stopped = await batchOf(text);
  const got = await send({ again: true });
  t.check(
    "one that stops again, and says so this time, adds none either",
    stopped.status === "failed" && stopped.result.participants.length === 1 && got.batchId === stopped.id && same(await titles(linus.id), whole) && got.remindersCreated === 2,
    `${stopped.status}: ${(await titles(linus.id)).join()}`
  );

  const margaret = await insertContact(db, DEMO, 5);
  const [offer] = await db.insert(contactOpportunities).values({ userId: DEMO, contactId: margaret.id, kind: "introduction", label: "Intro to Priya", itemHash: randomUUID() }).returning();
  const takesBack = "Call with Margaret. She can no longer introduce me to Priya.";
  const call = (over: Record<string, unknown> = {}) => sheetFor(margaret.id)(takesBack, over, { ...card, name: margaret.fullName });
  await sleep(5);
  await cutOff(db, ["insert on action_items", NEVER_SAID], () => call());
  const offerNow = async () => (await db.select().from(contactOpportunities).where(eq(contactOpportunities.id, offer.id)))[0].status;
  const open = await offerNow();
  await aged((await batchOf(takesBack)).id);
  await call({ again: true });
  t.check("an offer its note takes back is closed by the second try", open === "open" && (await offerNow()) === "withdrawn", `${open}, ${await offerNow()}`);
}

run(async () => {
  const db = await getDb();
  try {
    for (const userId of [A, B]) await ensureUserSettings(userId);
    for (const part of [notes, todo, actions, meetingNotes, reviewedNotes, wordsAlreadyLogged, writerGone]) {
      await part(db).catch((e: unknown) => t.check(`${part.name} ran to its end`, false, String(e)));
    }
  } finally {
    await purgeUsers(db, [A, B, DEMO]);
  }
  t.done("save key");
});

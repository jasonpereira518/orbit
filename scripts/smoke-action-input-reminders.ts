/**
 * The reminder Server Actions check their arguments' shape before anything runs (batch 1 of
 * the action input-validation plan; schemas in `src/lib/reminder-input.ts`).
 *
 * For each of the eleven actions: a well-formed call still works exactly as before (the
 * positive control, so a refusal below means the input was judged and not that the action
 * refuses everything), and malformed ones (an extra key, a wrong type, an oversized string, a
 * bad date) are refused, change no rows, and are not reported as a fault.
 *
 * What "refused" looks like follows each action's own convention:
 *   - throwing actions (create/update reminder, the page loader, "I sent it") throw the
 *     generic `INVALID_INPUT_MESSAGE` as a `UserFacingError`;
 *   - `asActionResult` actions (list edit, bulk) return `{ ok: false, error }` with it;
 *   - the Undo actions answer `{ restored: false }`, as they always have for a snapshot they
 *     will not apply.
 * A malformed due-date VALUE (a string that is not a date) is still refused by the writer with
 * its own field-naming message ("That due date doesn't look right"), which is the better one.
 *
 * Runs as `demo-user` (no Clerk keys), the same way `smoke-action-malformed-input.ts` does.
 *
 * Run: npx tsx scripts/smoke-action-input-reminders.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, interactions, reminderLists, reminders } from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import {
  bulkReminderAction,
  clearContactFollowUp,
  completeFollowUpWithTouch,
  createReminder,
  createReminderList,
  deleteReminderAction,
  loadRemindersPage,
  markReminderDone,
  reopenReminderAction,
  restoreReminderAction,
  scheduleContactFollowUp,
  snoozeReminderAction,
  undoBulkReminderAction,
  undoClearContactFollowUpAction,
  undoFollowUpTouchAction,
  unsnoozeReminderAction,
  updateReminder,
  updateReminderList,
} from "../src/actions/reminders";

// `after()` only works inside a request; run its callback inline. The real module object (not an
// ESM namespace): the app reads the property at call time.
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => {
  void Promise.resolve(typeof fn === "function" ? fn() : fn).catch(() => {});
};
(createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};

const USER = "demo-user";
let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) return void console.log(`  ok   ${label}`);
  failures++;
  console.log(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
}

// A fault report is a console.error line; collect them per call. Input refusals are warnings.
const realError = console.error;
const realWarn = console.warn;
let faults: string[] = [];
console.error = (...args: unknown[]) => {
  faults.push(String(args[0]));
};
console.warn = () => {};

/** Everything a reminder action could change for this user, as one comparable string. */
async function state() {
  const db = await getDb();
  const [r, l, c, i] = await Promise.all([
    db
      .select({
        id: reminders.id,
        title: reminders.title,
        description: reminders.description,
        status: reminders.status,
        dueDate: reminders.dueDate,
        listId: reminders.listId,
        contactId: reminders.contactId,
        actionKind: reminders.actionKind,
      })
      .from(reminders)
      .where(eq(reminders.userId, USER))
      .orderBy(asc(reminders.id)),
    db
      .select({ id: reminderLists.id, name: reminderLists.name, icon: reminderLists.icon, color: reminderLists.color })
      .from(reminderLists)
      .where(eq(reminderLists.userId, USER))
      .orderBy(asc(reminderLists.id)),
    db
      .select({ id: contacts.id, next: contacts.nextFollowUpAt, status: contacts.followUpStatus })
      .from(contacts)
      .where(eq(contacts.userId, USER))
      .orderBy(asc(contacts.id)),
    db.select({ id: interactions.id }).from(interactions).where(eq(interactions.userId, USER)),
  ]);
  return JSON.stringify({ r, l, c, i: i.length });
}

type Outcome = { threw?: unknown; value?: unknown };
async function attempt(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await call() };
  } catch (threw) {
    return { threw };
  }
}

const isInvalidThrow = (o: Outcome) => o.threw instanceof Error && o.threw.message === INVALID_INPUT_MESSAGE;
const isInvalidResult = (o: Outcome) => {
  const v = o.value as { ok?: boolean; error?: string } | undefined;
  return o.threw === undefined && v?.ok === false && v.error === INVALID_INPUT_MESSAGE;
};
const isNotRestored = (o: Outcome) =>
  o.threw === undefined && (o.value as { restored?: boolean } | undefined)?.restored === false;

const CONVENTION = {
  throws: { test: isInvalidThrow, says: `throws "${INVALID_INPUT_MESSAGE}"` },
  result: { test: isInvalidResult, says: `returns { ok: false, error: "${INVALID_INPUT_MESSAGE}" }` },
  undo: { test: isNotRestored, says: "returns { restored: false }" },
} as const;

/** One malformed call: refused per the action's convention, writes nothing, reports nothing. */
async function malformed(label: string, convention: keyof typeof CONVENTION, call: () => Promise<unknown>) {
  const before = await state();
  faults = [];
  const outcome = await attempt(call);
  const after = await state();
  const { test, says } = CONVENTION[convention];
  check(`${label}: ${says}`, test(outcome), {
    threw: outcome.threw instanceof Error ? outcome.threw.message : outcome.threw,
    value: outcome.value,
  });
  check(`${label}: changes no rows`, before === after);
  check(`${label}: is not reported as a fault`, faults.length === 0, faults);
}

const huge = (n: number) => "x".repeat(n);
const ISO = new Date(Date.now() + 3 * 86_400_000).toISOString();

async function main() {
  const db = await getDb();
  const [contact] = await db.insert(contacts).values({ userId: USER, fullName: "Ada Lovelace" }).returning();

  // ── createReminder ──
  const created = await createReminder({
    contactId: contact.id,
    title: "Call Ada about the engine",
    description: "Bring the notes",
    dueDate: ISO,
    actionKind: "call",
  });
  check("createReminder: well-formed input saves", created?.title === "Call Ada about the engine" && created.actionKind === "call");
  // A long paste is still truncated by the writer, not refused.
  const long = await attempt(() => createReminder({ title: huge(600) }));
  check(
    "createReminder: a 600-character title is truncated to 500, as before",
    (long.value as { title?: string } | undefined)?.title?.length === 500,
    long.threw instanceof Error ? long.threw.message : undefined
  );
  await malformed("createReminder(extra key)", "throws", () =>
    createReminder({ title: "x", userId: "someone-else" } as never));
  await malformed("createReminder(title: number)", "throws", () => createReminder({ title: 5 } as never));
  await malformed("createReminder(null)", "throws", () => createReminder(null as never));
  await malformed("createReminder(description: 1 MB)", "throws", () =>
    createReminder({ title: "x", description: huge(1_000_000) }));
  await malformed("createReminder(dueDate: object)", "throws", () =>
    createReminder({ title: "x", dueDate: { $gt: 0 } } as never));
  await malformed("createReminder(actionKind: unknown)", "throws", () =>
    createReminder({ title: "x", actionKind: "launch" } as never));
  {
    const before = await state();
    const o = await attempt(() => createReminder({ title: "x", dueDate: "not-a-date" }));
    check(
      "createReminder(dueDate: 'not-a-date'): refused by the writer, naming the field",
      o.threw instanceof Error && /due date/.test(o.threw.message),
      o.threw instanceof Error ? o.threw.message : o.value
    );
    check("createReminder(dueDate: 'not-a-date'): changes no rows", before === (await state()));
  }

  // ── updateReminder ──
  const updated = await updateReminder(created.id, {
    title: "Email Ada",
    description: null,
    dueDate: null,
    listId: null,
    contactId: contact.id,
    actionKind: "email",
  });
  check("updateReminder: well-formed patch saves", updated.title === "Email Ada" && updated.description === null);
  await malformed("updateReminder(extra key)", "throws", () =>
    updateReminder(created.id, { title: "x", status: "done" } as never));
  await malformed("updateReminder(title: array)", "throws", () => updateReminder(created.id, { title: ["x"] } as never));
  await malformed("updateReminder(description: 1 MB)", "throws", () =>
    updateReminder(created.id, { description: huge(1_000_000) }));
  await malformed("updateReminder(dueDate: number)", "throws", () => updateReminder(created.id, { dueDate: 5 } as never));

  // ── loadRemindersPage ──
  const page = await loadRemindersPage({ view: "all", listId: null, q: "", kinds: [], sources: [], contactId: null });
  check("loadRemindersPage: well-formed filters load", page.items.some((i) => i.id === created.id), page.items.length);
  await malformed("loadRemindersPage(extra key)", "throws", () =>
    loadRemindersPage({ view: "all", listId: null, tz: "Mars/Olympus" } as never));
  await malformed("loadRemindersPage(kinds: string)", "throws", () =>
    loadRemindersPage({ view: "all", listId: null, kinds: "call" } as never));
  await malformed("loadRemindersPage(view: unknown)", "throws", () =>
    loadRemindersPage({ view: "everything", listId: null } as never));
  await malformed("loadRemindersPage(cursor: 1 MB)", "throws", () =>
    loadRemindersPage({ view: "all", listId: null, cursor: huge(1_000_000) }));

  // ── updateReminderList ──
  const list = await createReminderList("Work");
  check("createReminderList: set-up list made", list.ok === true, list);
  const listId = list.ok ? list.value.id : "";
  const listEdit = await updateReminderList(listId, { name: "Work stuff", icon: null, color: null });
  check("updateReminderList: well-formed patch saves", listEdit.ok === true && listEdit.value.name === "Work stuff", listEdit);
  await malformed("updateReminderList(extra key)", "result", () =>
    updateReminderList(listId, { name: "x", isInbox: 1 } as never));
  await malformed("updateReminderList(name: number)", "result", () => updateReminderList(listId, { name: 5 } as never));
  await malformed("updateReminderList(name: 1 MB)", "result", () => updateReminderList(listId, { name: huge(1_000_000) }));
  await malformed("updateReminderList(patch: null)", "result", () => updateReminderList(listId, null as never));

  // ── markReminderDone → reopenReminderAction ──
  const done = await markReminderDone(created.id);
  check("markReminderDone: set-up completion made", Boolean(done));
  await malformed("reopenReminderAction(extra key)", "undo", () =>
    reopenReminderAction({ ...done!, previousStatus: "pending", userId: "x" } as never));
  await malformed("reopenReminderAction(closedActionItemIds: string)", "undo", () =>
    reopenReminderAction({ ...done!, closedActionItemIds: "all" } as never));
  await malformed("reopenReminderAction(reminderId: number)", "undo", () =>
    reopenReminderAction({ ...done!, reminderId: 7 } as never));
  const reopened = await reopenReminderAction(done!);
  check("reopenReminderAction: well-formed snapshot restores", reopened.restored === true, reopened);

  // ── snoozeReminderAction → unsnoozeReminderAction ──
  const snoozed = await snoozeReminderAction(created.id, 3);
  check("snoozeReminderAction: set-up snooze made", Boolean(snoozed));
  await malformed("unsnoozeReminderAction(extra key)", "undo", () =>
    unsnoozeReminderAction({ ...snoozed!, status: "done" } as never));
  await malformed("unsnoozeReminderAction(previousDueDate: bad date)", "undo", () =>
    unsnoozeReminderAction({ ...snoozed!, previousDueDate: "yesterday-ish" }));
  await malformed("unsnoozeReminderAction(previousCompletedAt: bad date)", "undo", () =>
    unsnoozeReminderAction({ ...snoozed!, previousStatus: "done", previousCompletedAt: "not-a-date" }));
  await malformed("unsnoozeReminderAction(previousDueDate: 1 MB)", "undo", () =>
    unsnoozeReminderAction({ ...snoozed!, previousDueDate: huge(1_000_000) }));
  const unsnoozed = await unsnoozeReminderAction(snoozed!);
  check("unsnoozeReminderAction: well-formed snapshot restores", unsnoozed.restored === true, unsnoozed);

  // ── deleteReminderAction → restoreReminderAction ──
  const deleted = await deleteReminderAction(created.id);
  check("deleteReminderAction: set-up delete made", Boolean(deleted));
  await malformed("restoreReminderAction(extra key)", "undo", () =>
    restoreReminderAction({ ...deleted!, status: "pending" } as never));
  await malformed("restoreReminderAction(previousStatus: object)", "undo", () =>
    restoreReminderAction({ ...deleted!, previousStatus: { toString: "pending" } } as never));
  const restored = await restoreReminderAction(deleted!);
  check("restoreReminderAction: well-formed snapshot restores", restored.restored === true, restored);

  // Deleting a contact's follow-up also clears their clock, and the undo carries it back through
  // the same checks: an extra field here used to be enough to refuse the whole undo.
  {
    const due = new Date("2027-01-15T12:00:00.000Z");
    const [dana] = await db.insert(contacts).values({ userId: USER, fullName: "Dana Booked", nextFollowUpAt: due, followUpStatus: "pending" }).returning();
    const [own] = await db.insert(reminders).values({ userId: USER, contactId: dana.id, title: "Follow up with Dana", dueDate: due, status: "pending" }).returning();
    const clock = async () => (await db.query.contacts.findFirst({ where: eq(contacts.id, dana.id) }))?.nextFollowUpAt?.toISOString() ?? null;
    const gone = await deleteReminderAction(own.id);
    check("deleteReminderAction: a contact's follow-up clears their clock", (await clock()) === null, await clock());
    await malformed("restoreReminderAction(clearedFollowUp: bad date)", "undo", () =>
      restoreReminderAction({ ...gone!, clearedFollowUp: { contactId: dana.id, previousNextFollowUpAt: "soon", previousFollowUpStatus: "pending" } } as never));
    const back = await restoreReminderAction(gone!);
    check("restoreReminderAction: puts the clock back", back.restored === true && (await clock()) === due.toISOString(), await clock());
    const bulk = await bulkReminderAction([own.id], { op: "delete" });
    check("bulkReminderAction(delete): clears the clock too", (await clock()) === null, await clock());
    if (bulk.ok) await undoBulkReminderAction(bulk.value.snapshot);
    check("undoBulkReminderAction(delete): puts the clock back", (await clock()) === due.toISOString(), await clock());
    await db.delete(contacts).where(eq(contacts.id, dana.id));
    await db.delete(reminders).where(eq(reminders.id, own.id));
  }

  // ── bulkReminderAction → undoBulkReminderAction ──
  const second = await createReminder({ title: "Second one" });
  await malformed("bulkReminderAction(ids: string)", "result", () =>
    bulkReminderAction(created.id as never, { op: "done" }));
  await malformed("bulkReminderAction(ids: numbers)", "result", () =>
    bulkReminderAction([1, 2] as never, { op: "done" }));
  await malformed("bulkReminderAction(op: unknown)", "result", () =>
    bulkReminderAction([created.id], { op: "explode" } as never));
  await malformed("bulkReminderAction(op extra key)", "result", () =>
    bulkReminderAction([created.id], { op: "done", via: "admin" } as never));
  await malformed("bulkReminderAction(move without listId)", "result", () =>
    bulkReminderAction([created.id], { op: "move" } as never));
  // 201..1,000 ids still get the action's own message, which a person can act on.
  const tooMany = await bulkReminderAction(
    Array.from({ length: 201 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`),
    { op: "done" }
  );
  check("bulkReminderAction(201 ids): still says to select fewer", !tooMany.ok && /select fewer/.test(tooMany.error), tooMany);
  const bulk = await bulkReminderAction([created.id, second.id], { op: "done" });
  check("bulkReminderAction: well-formed selection completes", bulk.ok === true && bulk.value.count === 2, bulk);
  if (bulk.ok) {
    await malformed("undoBulkReminderAction(op mismatched to items)", "undo", () =>
      undoBulkReminderAction({ op: "move", items: bulk.value.snapshot.items } as never));
    await malformed("undoBulkReminderAction(items: object)", "undo", () =>
      undoBulkReminderAction({ op: "done", items: {} } as never));
    await malformed("undoBulkReminderAction(extra key)", "undo", () =>
      undoBulkReminderAction({ ...bulk.value.snapshot, userId: "x" } as never));
    const undone = await undoBulkReminderAction(bulk.value.snapshot);
    check("undoBulkReminderAction: well-formed snapshot restores", undone.restored === true, undone);
  }

  // ── clearContactFollowUp → undoClearContactFollowUpAction ──
  await scheduleContactFollowUp(contact.id, 5);
  const cleared = await clearContactFollowUp(contact.id);
  check("clearContactFollowUp: set-up clear made", cleared.ok === true && cleared.remindersClosed > 0, cleared);
  await malformed("undoClearContactFollowUpAction(extra key)", "undo", () =>
    undoClearContactFollowUpAction({ ...cleared.snapshot, userId: "x" } as never));
  await malformed("undoClearContactFollowUpAction(completions: string)", "undo", () =>
    undoClearContactFollowUpAction({ ...cleared.snapshot, completions: "all" } as never));
  await malformed("undoClearContactFollowUpAction(previousNextFollowUpAt: bad date)", "undo", () =>
    undoClearContactFollowUpAction({ ...cleared.snapshot, previousNextFollowUpAt: "soon" }));
  const unclear = await undoClearContactFollowUpAction(cleared.snapshot);
  check("undoClearContactFollowUpAction: well-formed snapshot restores", unclear.restored === true, unclear);

  // ── completeFollowUpWithTouch ──
  await malformed("completeFollowUpWithTouch(extra key)", "throws", () =>
    completeFollowUpWithTouch(contact.id, { channel: "note", direction: "in" } as never));
  await malformed("completeFollowUpWithTouch(channel: unknown)", "throws", () =>
    completeFollowUpWithTouch(contact.id, { channel: "carrier_pigeon" } as never));
  await malformed("completeFollowUpWithTouch(notes: 1 MB)", "throws", () =>
    completeFollowUpWithTouch(contact.id, { channel: "note", notes: huge(1_000_000) }));
  await malformed("completeFollowUpWithTouch(written without aiBody)", "throws", () =>
    completeFollowUpWithTouch(contact.id, { channel: "email", notes: "Hi", written: {} } as never));
  await malformed("completeFollowUpWithTouch(options: string)", "throws", () =>
    completeFollowUpWithTouch(contact.id, "email" as never));
  await malformed("completeFollowUpWithTouch(contactId: not a uuid)", "throws", () =>
    completeFollowUpWithTouch("not-a-uuid", { channel: "note" }));
  const touched = await completeFollowUpWithTouch(contact.id, { channel: "email", notes: "Sent the deck", written: { aiBody: null, handed: false } });
  const logged = await db
    .select({ id: interactions.id })
    .from(interactions)
    .where(and(eq(interactions.userId, USER), eq(interactions.contactId, contact.id)));
  check("completeFollowUpWithTouch: well-formed options log the touch", touched.ok === true && logged.length === 1, {
    touched,
    logged: logged.length,
  });
  const noOptions = await completeFollowUpWithTouch(contact.id);
  check("completeFollowUpWithTouch: no options still works (defaults to a note)", noOptions.ok === true, noOptions);

  // ── undoFollowUpTouchAction ──
  const snap = touched.snapshot;
  await malformed("undoFollowUpTouchAction(extra key)", "undo", () =>
    undoFollowUpTouchAction({ ...snap, userId: "x" } as never));
  await malformed("undoFollowUpTouchAction(extra key in cleared)", "undo", () =>
    undoFollowUpTouchAction({ ...snap, cleared: { ...snap.cleared, userId: "x" } } as never));
  await malformed("undoFollowUpTouchAction(interactionId: not a uuid)", "undo", () =>
    undoFollowUpTouchAction({ ...snap, interactionId: "not-a-uuid" }));
  await malformed("undoFollowUpTouchAction(cleared.contactId: not a uuid)", "undo", () =>
    undoFollowUpTouchAction({ ...snap, cleared: { ...snap.cleared, contactId: "not-a-uuid" } }));
  await malformed("undoFollowUpTouchAction(previousLastInteractionAt: bad date)", "undo", () =>
    undoFollowUpTouchAction({ ...snap, previousLastInteractionAt: "soon" }));
  await malformed("undoFollowUpTouchAction(201 card ids)", "undo", () =>
    undoFollowUpTouchAction({ ...snap, reachedOut: { ...snap.reachedOut, recommendationIds: Array(201).fill(contact.id) } }));
  await malformed("undoFollowUpTouchAction(reachedOut missing)", "undo", () =>
    undoFollowUpTouchAction({ ...snap, reachedOut: undefined } as never));
  await malformed("undoFollowUpTouchAction(a status the app never writes)", "undo", () =>
    undoFollowUpTouchAction({ ...snap, cleared: { ...snap.cleared, previousFollowUpStatus: "exploded" } }));
  const untouched = await undoFollowUpTouchAction(snap);
  const left = await db.select({ id: interactions.id }).from(interactions).where(eq(interactions.id, snap.interactionId));
  check("undoFollowUpTouchAction: well-formed snapshot restores", untouched.restored === true && left.length === 0, untouched);

  console.error = realError;
  console.warn = realWarn;
  if (failures) {
    console.log(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("All reminder action input checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error = realError;
  console.error(err);
  process.exit(1);
});

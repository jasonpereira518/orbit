/**
 * Guards `runToastAction`, the helper every Undo in the app goes through.
 *
 * The data-layer inverses are round-tripped in smoke-toast-undo.ts. This covers what the
 * person actually sees: that an Undo button appears, that an Undo toast is NOT filed in
 * the notification center (its callback would not survive a reload), and — the one that
 * matters — that an inverse reporting `restored: false` never produces "Undone". Saying
 * "Undone" over a state that was not restored is worse than offering no Undo at all.
 *
 * It also covers Try again, which `runToastAction` and `runEdit` offer for a change that is safe
 * to make twice: that it really does it again, and that a newer save of the same thing ends an
 * older one. The editors that must survive a late retry are in smoke-edit-retry.ts.
 *
 * Sonner is replaced with a recorder. The import is static on purpose: a dynamic
 * `import("sonner")` resolves a different module instance under tsx, so patching it
 * would never reach the copy `lib/toast.tsx` calls into.
 *
 * Run: npx tsx scripts/smoke-toast-actions.ts
 */
// The kept-notifications store and the offline queue read localStorage and window; stub them for Node.
const store = new Map<string, string>();
const g = globalThis as unknown as Record<string, unknown>;
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};
g.window = { localStorage: g.localStorage, addEventListener() {}, removeEventListener() {} };
g.document = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
// The connectivity probe a dropped request starts: answered, so the tab counts as online again.
g.fetch = async () => new Response(null, { status: 200 });

import { createElement, isValidElement } from "react";
import { Bell, PenLine } from "lucide-react";
import { toast as sonnerToast } from "sonner";
import type { ErrorCard } from "../src/lib/error-card";
import { OFFLINE_MESSAGE, UserFacingError } from "../src/lib/errors";
import type { runToastAction as RunToastAction } from "../src/lib/toast";

let failures = 0;
function check(name: string, cond: boolean, extra?: unknown) {
  if (cond) { console.log(`  ok   ${name}`); return; }
  failures++; console.log(`  FAIL ${name}`, extra ?? "");
}
/** The slice of sonner's per-toast options these checks read. */
type RecordedData = {
  action?: { label: string; onClick: () => void };
  className?: string;
  onDismiss?: unknown;
  id?: string | number;
  icon?: unknown;
  description?: { props?: { text?: string; onLayoutChange?: () => void } };
};
const calls: { variant: string; message: unknown; data: RecordedData }[] = [];
const dismissed: (string | number | undefined)[] = [];
let nextId = 0;
const patchable = sonnerToast as unknown as Record<string, unknown>;
for (const v of ["error", "success", "warning", "info", "message"] as const) {
  patchable[v] = (message: unknown, data?: RecordedData) => {
    calls.push({ variant: v, message, data: data ?? {} });
    return data?.id ?? `id-${++nextId}`;
  };
}
patchable.dismiss = (id?: string | number) => {
  dismissed.push(id);
  return id;
};
const ticks = () => new Promise((r) => setTimeout(r, 5));
/** Press a recorded toast's Undo — and fail loudly, not silently, if there is none. */
async function pressUndo(call: { data: RecordedData } | undefined) {
  if (!call?.data.action) throw new Error("expected an Undo button on that toast");
  call.data.action.onClick();
  await ticks();
}
// A long message arrives wrapped in ExpandableMessage, and an error as a card; read the text back out.
const text = (m: unknown) => {
  if (typeof m === "string") return m;
  const props = (m as { props?: { message?: string; card?: { problem: { words: string } } } })?.props;
  return props?.card?.problem.words ?? props?.message ?? String(m);
};

const cardOf = (call = calls[calls.length - 1]) => (call?.message as { props?: { card?: ErrorCard } })?.props?.card;
const view = () => cardOf()?.view();
/** The words of every pop-up since the last reset that wasn't an error. */
const said = () => calls.filter((c) => c.variant !== "error").map((c) => text(c.message));
const reset = () => { calls.length = 0; dismissed.length = 0; };
const refused = () => new Error("An unexpected response was received from the server.");

/** An action that is given its answers one by one, and counts how often it was asked. */
function scripted<T>(...answers: (() => T | Promise<T>)[]) {
  const action = { asked: 0, run: async () => answers[Math.min(action.asked++, answers.length - 1)]() };
  return action;
}
const no = (): never => { throw refused(); };

/** One that is still running until it is told how it went. */
function pending() {
  let works!: () => void;
  let fails!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => { works = res; fails = rej; });
  return { run: () => promise, works, fails };
}

const R1 = "0b7f6a52-1111-4e2a-9d51-6f0c2b1a0001";
const done = (subject = R1) => ({ kind: "reminder.done" as const, args: [subject] as [string], subject });

async function tryingAgain() {
  const { QUEUED_OFFLINE_COPY, endReminderSaves, runEdit, runToastAction, toast } = await import("../src/lib/toast");
  const queue = await import("../src/lib/offline-queue-store");

  console.log("a reminder that didn’t save, tried again");
  reset();
  let refreshed = 0;
  const after: unknown[] = [];
  let action = scripted<{ id: string }>(no, () => ({ id: "r1" }));
  const mark = () =>
    runToastAction({
      run: action.run,
      success: "Marked done",
      failure: "Couldn’t mark that done — try again?",
      refresh: () => { refreshed++; },
      undo: () => async () => ({ restored: true }),
      offline: done(),
      afterRetry: (result: { id: string }) => { after.push(result.id); },
    });
  check("the caller hears it didn’t work", (await mark()) === undefined);
  check("the card offers Try again", view()?.button?.kind === "retry", view());
  const { icon } = calls[0].data;
  check("…and shows a bell, the size of the other icons", isValidElement<{ className?: string }>(icon) && icon.type === Bell && icon.props.className === "size-4", icon);
  check("nothing is refreshed or announced yet", refreshed === 0 && after.length === 0 && said().length === 0);
  await cardOf()!.press();
  await ticks();
  check("a press does it again", action.asked === 2, action.asked);
  const success = calls.find((c) => c.variant === "success");
  check("then it says so, with Undo", text(success?.message) === "Marked done" && success?.data.action?.label === "Undo", said());
  check("…refreshes what is on screen", refreshed === 1, refreshed);
  check("…tells the caller, who has long had its answer", after.join() === "r1", after);
  check("…and the card goes", dismissed.length === 1 && dismissed[0] === "id-" + (nextId - 1), dismissed);

  reset();
  after.length = 0;
  action = scripted<{ id: string }>(() => ({ id: "r1" }));
  await mark();
  check("a first try that works is the caller’s to hear about", after.length === 0 && said().join() === "Marked done");

  reset();
  action = scripted<{ id: string }>(no);
  await mark();
  await cardOf()!.press();
  await ticks();
  check("a second failure says still, and offers Tell Jason", view()?.title === "Still couldn’t mark that done" && view()?.button?.kind === "tell", view());
  check("…and claims nothing", said().length === 0 && after.length === 0, said());

  console.log("the connection drops while it tries again");
  const teardown = queue.configureOfflineQueue("user_a", {
    "reminder.done": async () => {},
    "reminder.snooze": async () => {},
    "reminder.reschedule": async () => {},
  });
  reset();
  refreshed = 0;
  const dropped = (): never => { throw new TypeError("Failed to fetch"); };
  action = scripted<{ id: string }>(no, dropped);
  await mark();
  dismissed.length = 0; // The part before left a card up for this reminder, and that has just gone.
  await cardOf()!.press();
  await ticks();
  check("the change is queued", queue.isQueuedOffline(R1));
  check("…and said to be, with no Undo", said().join() === QUEUED_OFFLINE_COPY && calls[calls.length - 1].data.action === undefined, said());
  check("…the card goes, and nothing claims it is done", dismissed.length === 1 && refreshed === 0 && after.length === 0, dismissed);
  await queue.flushOfflineQueue();

  reset();
  const older = pending();
  action = scripted<{ id: string }>(no, () => older.run() as Promise<never>);
  await mark();
  void cardOf()!.press();
  await runToastAction({ run: async () => 1, success: "Snoozed for a week", failure: "x", offline: { kind: "reminder.snooze", args: [R1, 7], subject: R1 } });
  older.fails(new TypeError("Failed to fetch"));
  await ticks();
  check("a try that a newer change replaced isn’t queued to undo it later", !queue.isQueuedOffline(R1));

  reset();
  const lost = pending();
  const losing = runToastAction({ run: lost.run, success: "Snoozed", failure: "x", offline: { kind: "reminder.snooze", args: [R1, 7], subject: R1 } });
  endReminderSaves("any");
  lost.fails(new TypeError("Failed to fetch"));
  await losing;
  check("nor is one that a change of any reminders may have replaced", !queue.isQueuedOffline(R1) && view()?.title === "Couldn’t reach Orbit", said());
  toast.dismiss("orbit-offline");
  teardown();

  console.log("an action that may not be safe to do twice");
  reset();
  await runToastAction({ run: async () => { throw refused(); }, success: "Created", failure: "Couldn’t create that — try again?" });
  check("gets Tell Jason, never Try again", view()?.button?.kind === "tell", view());

  console.log("something new, made under a key that makes it safe");
  reset();
  const made: string[] = [];
  action = scripted<{ id: string }>(no, () => ({ id: "r9" }));
  const make = (run = action.run, key = "new:1") =>
    runToastAction({
      key,
      run,
      success: "Reminder set",
      failure: "Couldn’t set that reminder — try again?",
      undo: () => async () => {},
      afterRetry: (row: { id: string }) => { made.push(row.id); },
    });
  check("the caller hears it didn’t work", (await make()) === undefined);
  check("the card offers Try again, beside a bell", view()?.button?.kind === "retry" && isValidElement(calls[0].data.icon) && calls[0].data.icon.type === Bell, view());
  // It isn’t a reminder yet, so no change to the others can be one to it.
  endReminderSaves("any");
  check("…and stays when any of the reminders there are may change", dismissed.length === 0, dismissed);
  await cardOf()!.press();
  await ticks();
  check("a press makes it, says so with Undo and tells the caller", said().join() === "Reminder set" && Boolean(calls.at(-1)?.data.action) && made.join() === "r9", [said(), made]);
  check("…and the card goes", dismissed.length === 1, dismissed);

  reset();
  await make(scripted<{ id: string }>(no).run, "new:2");
  await make(scripted<{ id: string }>(no).run, "new:3");
  check("another new one leaves its card up", dismissed.length === 0, dismissed);
  await make(async () => ({ id: "r9" }), "new:2");
  check("…which saving the same one again takes down", dismissed.length === 1, dismissed);

  reset();
  await make(async () => { throw new UserFacingError("You’ve reached today’s limit"); }, "new:4");
  check("a refusal in Orbit’s own words gets no Try again", view()?.title === "You’ve reached today’s limit" && view()?.button?.kind === "tell", view());

  reset();
  await runEdit({ key: "new:5", icon: createElement(Bell), save: async () => { throw refused(); }, failure: "Couldn’t set that reminder — try again?" });
  check("an edit can have an icon of its own", isValidElement(calls[0].data.icon) && calls[0].data.icon.type === Bell);

  console.log("words with a name in them");
  reset();
  const named = { failure: "Couldn’t save Ada", record: "Couldn’t save a contact" };
  await runToastAction({ run: async () => { throw refused(); }, success: "Saved", ...named });
  check("an action passes on what to save of them", cardOf()?.problem.record === "Couldn’t save a contact", cardOf()?.problem);
  await runEdit({ key: "contact:1:named", save: async () => { throw refused(); }, ...named });
  check("…and so does an edit", cardOf()?.problem.record === "Couldn’t save a contact", cardOf()?.problem);
  await runEdit({ key: "contact:1:named", save: async () => { throw new UserFacingError("That name is taken"); }, ...named });
  check("…unless it failed in other words", cardOf()?.problem.words === "That name is taken" && cardOf()?.problem.record === undefined, cardOf()?.problem);

  console.log("an edit");
  reset();
  let rolledBack = 0;
  let save = scripted<void>(no, () => { toast.success("Name saved"); });
  const edit = (run: () => Promise<void>, key = "contact:1:name") =>
    runEdit({ key, save: run, failure: "Couldn’t save that — try again?", onFailure: () => { rolledBack++; } });
  check("it says whether it worked", (await edit(save.run)) === false);
  check("a failure is rolled back", rolledBack === 1, rolledBack);
  check("…and offers Try again, beside a pencil", view()?.button?.kind === "retry" && isValidElement(calls[0].data.icon) && calls[0].data.icon.type === PenLine, view());
  await cardOf()!.press();
  await ticks();
  check("a press saves it again", save.asked === 2 && rolledBack === 1, save.asked);
  check("…says so, and the card goes", said().join() === "Name saved" && dismissed.length === 1, dismissed);
  reset();
  check("one that works first time shows no card", (await edit(async () => {})) === true && calls.length === 0, calls.length);

  reset();
  rolledBack = 0;
  save = scripted<void>(no);
  await edit(save.run);
  await cardOf()!.press();
  check("a second failure is rolled back too", rolledBack === 2 && view()?.title === "Still couldn’t save that", rolledBack);

  reset();
  await edit(async () => { throw new UserFacingError("Give it a name first"); });
  check("words written for the person get no Try again: they would only come back", view()?.title === "Give it a name first" && view()?.button?.kind === "tell", view());

  console.log("a newer save of the same thing");
  reset();
  await edit(scripted<void>(no).run);
  const first = `id-${nextId}`;
  let goneBefore = false;
  await edit(async () => { goneBefore = dismissed.includes(first); });
  check("takes the older one’s card down before it starts", goneBefore, dismissed);
  await edit(scripted<void>(no).run);
  dismissed.length = 0;
  await edit(async () => {}, "contact:2:name");
  check("…but not another person’s", dismissed.length === 0, dismissed);

  reset();
  rolledBack = 0;
  let late = pending();
  await edit(scripted<void>(no, late.run).run);
  void cardOf()!.press();
  await edit(async () => {});
  let before = calls.length;
  late.fails(refused());
  await ticks();
  check("a card still trying when it was replaced isn’t sent again", calls.length === before, calls.length - before);
  check("…and rolls nothing back over the newer save", rolledBack === 1, rolledBack);

  reset();
  rolledBack = 0;
  late = pending();
  const slow = edit(late.run);
  await edit(async () => {});
  before = calls.length;
  late.fails(refused());
  check("nor does a first try that was replaced while it ran put a card up", (await slow) === false && calls.length === before && rolledBack === 0, calls.length - before);

  // Sonner keeps a card on the page for 200ms while it leaves, and its button still works.
  console.log("a press on a card that a newer save has just taken down");
  reset();
  let stored = "";
  save = scripted<void>(no, () => { stored = "old"; toast.success("Name saved"); });
  await edit(save.run);
  let leaving = cardOf()!;
  await edit(async () => { stored = "new"; });
  before = calls.length;
  await leaving.press();
  await ticks();
  check("doesn’t write the old edit over the new one", stored === "new" && save.asked === 1, stored);
  check("…and says nothing", calls.length === before, said());

  reset();
  refreshed = 0;
  after.length = 0;
  action = scripted<{ id: string }>(no, () => { stored = "done"; return { id: "r1" }; });
  await mark();
  leaving = cardOf()!;
  await runToastAction({ run: async () => { stored = "snoozed"; }, success: "Snoozed for a week", failure: "x", offline: { kind: "reminder.snooze", args: [R1, 7], subject: R1 } });
  before = calls.length;
  await leaving.press();
  await ticks();
  check("nor the old change to a reminder over the new one", stored === "snoozed" && action.asked === 1, stored);
  check("…and says, refreshes and tells the caller nothing", calls.length === before && refreshed === 0 && after.length === 0, [said(), refreshed, after]);

  console.log("a save that fails at once, twice");
  reset();
  await edit(scripted<void>(no).run);
  await edit(scripted<void>(no).run);
  const ids = dismissed.slice();
  check("the second card has an id of its own, or sonner would drop it", ids.length === 1 && ids[0] !== `id-${nextId}` && calls[1].data.id === undefined, ids);
  reset();
  await edit(async () => dropped());
  dismissed.length = 0; // The card of the part before.
  await edit(async () => dropped());
  check("the offline card, which only has the one, is left up", text(calls[1].message) === OFFLINE_MESSAGE && calls[1].data.id === "orbit-offline" && dismissed.length === 0, dismissed);
  check("…with no pencil, being about the connection", "icon" in calls[1].data && calls[1].data.icon === undefined);
  await edit(async () => {});
  check("…until a save gets through", dismissed.join() === "orbit-offline", dismissed);
  await edit(async () => dropped());
  dismissed.length = 0;
  await runToastAction({ run: async () => ({}), success: "Done", failure: "Couldn’t do that — try again?" });
  check("…or an action does", dismissed.length === 1 && /^orbit-offline/.test(String(dismissed[0])), dismissed);
}

/** A reminder's Try again must never write over a change made since, whoever made it. */
async function newerReminderWrites() {
  const { endReminderSaves, runEdit, runToastAction } = await import("../src/lib/toast");
  const R2 = "0b7f6a52-1111-4e2a-9d51-6f0c2b1a0002";
  type Opts = Parameters<typeof RunToastAction<unknown>>[0];

  /** A snooze that failed, and what its Try again would do. */
  let due = "";
  const failedSnooze = async (subject = R1) => {
    due = "before";
    const snooze = scripted<unknown>(no, () => { due = "snoozed"; });
    await runToastAction({ run: snooze.run, success: "Snoozed", failure: "Couldn’t snooze that — try again?", offline: { kind: "reminder.snooze", args: [subject, 7], subject } });
    dismissed.length = 0;
    return { card: cardOf()!, id: `id-${nextId}` };
  };
  const write = (opts: Partial<Opts>) =>
    runToastAction({ run: async () => { due = "newer"; return { count: 1 }; }, success: "Done", failure: "Couldn’t update those — try again?", ...opts });

  console.log("a newer change to the same reminder, from somewhere else");
  for (const [who, replaces] of [["one that names it", [R2, R1]], ["one that can’t say which it covers", "any"]] as const) {
    reset();
    const old = await failedSnooze();
    let goneBefore = false;
    await write({ replaces, run: async () => { goneBefore = dismissed.includes(old.id); due = "newer"; } });
    check(`${who}: the older card goes before it starts`, goneBefore, dismissed);
    await old.card.press();
    await ticks();
    check(`${who}: and a press as it leaves writes nothing`, due === "newer", due);
  }

  reset();
  let old = await failedSnooze();
  await write({ replaces: [R2] });
  check("a change to another reminder leaves it up", !dismissed.includes(old.id), dismissed);
  await old.card.press();
  check("…and working", due === "snoozed", due);

  reset();
  old = await failedSnooze();
  await write({ replaces: [R1], run: async () => { throw refused(); } });
  check("a newer change that fails has its own message, and the older one stays gone", dismissed.includes(old.id) && text(calls.at(-1)?.message) === "Couldn’t update those — try again?" && view()?.button?.kind === "tell", said());

  console.log("Undo is a newer change too");
  for (const [who, opts] of [["on a bulk change", { replaces: [R1] }], ["on one reminder", { offline: done() }]] as const) {
    reset();
    await write({ ...opts, undo: () => async () => { due = "undone"; return { restored: true }; } });
    const marked = calls.at(-1);
    old = await failedSnooze();
    await pressUndo(marked);
    check(`${who}: it takes the older card down`, dismissed.includes(old.id), dismissed);
    await old.card.press();
    await ticks();
    check(`${who}: and what it undid stays undone`, due === "undone", due);
  }

  console.log("one still running when a change that can’t say what it covers starts");
  reset();
  const slow = pending();
  const running = runToastAction({ run: slow.run, success: "Snoozed", failure: "Couldn’t snooze that — try again?", offline: { kind: "reminder.snooze", args: [R2, 7], subject: R2 } });
  endReminderSaves("any");
  slow.fails(refused());
  await running;
  check("still says it didn’t work, but offers no Try again", view()?.title === "Couldn’t snooze that" && view()?.button?.kind === "tell", view());

  /** A snooze that failed and is being tried again. */
  const pressedAgain = async () => {
    reset();
    const again = pending();
    const snooze = scripted<unknown>(no, again.run);
    await runToastAction({ run: snooze.run, success: "Snoozed", failure: "Couldn’t snooze that — try again?", offline: { kind: "reminder.snooze", args: [R2, 7], subject: R2 } });
    dismissed.length = 0;
    const id = `id-${nextId}`;
    void cardOf()!.press();
    return { ...again, id, card: cardOf()! };
  };
  let again = await pressedAgain();
  endReminderSaves("any");
  again.fails(refused());
  await ticks();
  check("so does a Try again that was running", !dismissed.includes(again.id) && again.card.view().title === "Still couldn’t snooze that" && again.card.view().button?.kind === "tell", { dismissed, view: again.card.view() });

  again = await pressedAgain();
  endReminderSaves("any");
  again.fails(new TypeError("Failed to fetch"));
  await ticks();
  check("…which isn’t kept to send later either, if the connection went", !said().length, said());

  again = await pressedAgain();
  endReminderSaves("any");
  again.works();
  await ticks();
  check("…and says so if it worked", said().join() === "Snoozed", said());

  again = await pressedAgain();
  endReminderSaves([R2]);
  check("one that is named goes at once", dismissed.includes(again.id), dismissed);
  again.fails(refused());
  await ticks();
  check("…and isn’t heard from", said().length === 0 && calls.length === 2, calls.length);

  reset();
  await runEdit({ key: `reminder:${R1}:note`, save: async () => { throw refused(); }, failure: "That note didn’t save — try again?" });
  endReminderSaves("any");
  check("a note that didn’t save is not about when it is due, and keeps its Try again", !dismissed.includes(`id-${nextId}`) && view()?.button?.kind === "retry", dismissed);
}

async function main() {
  const { runToastAction } = await import("../src/lib/toast");

  console.log("success with an Undo");
  calls.length = 0;
  let refreshed = 0, inverted = 0;
  const result = await runToastAction({
    run: async () => ({ id: "r1" }),
    success: "Marked done",
    failure: "Couldn’t mark that done",
    refresh: () => { refreshed++; },
    undo: () => async () => { inverted++; return { restored: true }; },
  });
  const t = calls[0];
  check("returns the action's result", (result as { id?: string } | undefined)?.id === "r1");
  check("one success toast", calls.length === 1 && t.variant === "success" && text(t.message) === "Marked done", calls.map((c) => c.variant));
  check("it carries an Undo button", t.data.action?.label === "Undo");
  check("an Undo toast is NOT filed in the notification center", !String(t.data.className || "").includes("orbit-toast-kept") && t.data.onDismiss === undefined);
  check("refresh ran after the action", refreshed === 1);

  await pressUndo(t);
  check("pressing Undo runs the inverse", inverted === 1);
  const undone = calls[calls.length - 1];
  check("then says Undone", undone.variant === "success" && text(undone.message) === "Undone", text(undone.message));
  check("…and refreshes again", refreshed === 2);

  console.log("an inverse that finds the state has moved on");
  calls.length = 0;
  await runToastAction({ run: async () => 1, success: "Snoozed", failure: "x", undo: () => async () => ({ restored: false }) });
  await pressUndo(calls[0]);
  const last = calls[calls.length - 1];
  check("does NOT claim Undone", text(last.message) !== "Undone", text(last.message));
  check("says honestly that nothing changed", /nothing to undo/.test(text(last.message)), text(last.message));

  console.log("an inverse that throws");
  calls.length = 0;
  await runToastAction({ run: async () => 1, success: "Dismissed", failure: "x", undo: () => async () => { throw new Error('{"leak":"sk-live-1"}'); } });
  await pressUndo(calls[0]);
  const err = calls[calls.length - 1];
  check("reports an error", err.variant === "error");
  check("…in friendly words, never the raw message", !text(err.message).includes("sk-live") && /undo/i.test(text(err.message)), text(err.message));

  console.log("an inverse that returns a plain row (moveReminderToList)");
  calls.length = 0;
  await runToastAction({ run: async () => 1, success: "Moved", failure: "x", undo: () => async () => ({ id: "row", listId: "L" }) });
  await pressUndo(calls[0]);
  check("a plain row counts as restored", text(calls[calls.length - 1].message) === "Undone");

  console.log("no inverse available");
  calls.length = 0;
  await runToastAction({ run: async () => null, success: "Moved", failure: "x", undo: () => null });
  check("plain success, no Undo button", calls.length === 1 && calls[0].data.action === undefined);

  console.log("the action itself fails");
  calls.length = 0;
  let refreshedOnFail = 0;
  const failed = await runToastAction({
    run: async () => { throw new Error("An error occurred in the Server Components render. The specific message is omitted in production builds"); },
    success: "Marked done", failure: "Couldn’t mark that done — try again?",
    refresh: () => { refreshedOnFail++; },
    undo: () => async () => ({ restored: true }),
  });
  check("returns undefined", failed === undefined);
  check("no success toast", !calls.some((c) => c.variant === "success"));
  check("the production digest becomes the caller's copy", calls[0]?.variant === "error" && text(calls[0].message) === "Couldn’t mark that done — try again?", text(calls[0]?.message));
  check("does not refresh on failure", refreshedOnFail === 0);

  console.log("a success message derived from the result");
  calls.length = 0;
  await runToastAction({ run: async () => ({ remindersClosed: 2 }), success: (r) => `Cleared — ${r.remindersClosed} closed`, failure: "x" });
  check("uses the result", text(calls[0].message) === "Cleared — 2 closed", text(calls[0].message));

  console.log("an expander that changes height makes sonner re-measure the toast");
  // Sonner measures once and locks a hovered toast to that height, so See more used to
  // expand text inside a box that stayed short. Re-sending the same id with fresh
  // elements is what makes it measure again.
  const { toast } = await import("../src/lib/toast");
  calls.length = 0;
  const LONG = "A description long enough to need its own See more control inside a toast.";
  const id = toast.success("Calendar synced", { description: LONG, duration: 8_000 });
  const first = calls[0];
  const hook = first?.data.description?.props?.onLayoutChange;
  check("the description is told how to report a height change", typeof hook === "function");
  hook?.();
  const second = calls[1];
  check("…and reporting one re-sends the toast", calls.length === 2, calls.length);
  check("…under the SAME id, so it updates rather than stacking a copy", second?.data.id === id, `${String(second?.data.id)} vs ${String(id)}`);
  check("…with a NEW description element — the identity change is what triggers sonner", second?.data.description !== first?.data.description);
  check("…carrying the same text", second?.data.description?.props?.text === LONG);
  check("…and keeping its duration", (second?.data as { duration?: number })?.duration === 8_000);

  calls.length = 0;
  const LONG_TITLE = "A title long enough to get its own See more control, which also changes the height of the toast it sits in.";
  toast.success(LONG_TITLE);
  const titled = calls[0];
  const titleHook = (titled?.message as { props?: { onLayoutChange?: () => void } })?.props?.onLayoutChange;
  check("a long TITLE's expander reports height changes too", typeof titleHook === "function");
  titleHook?.();
  check("…and re-sends under the same id", calls.length === 2 && calls[1]?.data.id !== undefined);

  calls.length = 0;
  toast.success("Short and sweet");
  check("a short toast has nothing to re-measure — sent once, as plain text", calls.length === 1 && typeof calls[0]?.message === "string");

  await tryingAgain();
  await newerReminderWrites();

  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});

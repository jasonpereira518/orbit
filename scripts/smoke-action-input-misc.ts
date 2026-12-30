/**
 * Eight remaining user-facing Server Actions check their arguments' shape before anything runs
 * (batch 3 of the action input-validation plan):
 *   queueDriveCapture, restoreGoal, refreshConstellationBatch, saveMeetingDetails,
 *   restoreOpportunity, searchDashboardContacts, confirmSuggestedReminder,
 *   listSuggestedReminders, and refreshGraphData (the constellation's conditional refetch).
 *
 * For each: a well-formed call still works as before (or, where a real call would read Google
 * Drive, gets past the schema to the action's own answer), and malformed ones (an extra key, a
 * wrong type, an oversized value, a bad enum or date) are refused per the action's convention,
 * change no rows, are not reported as a fault, and make no outbound request.
 *
 * Also pins the two restore holes this batch closes:
 *   - restoreGoal used to store a progress or category of any size; it now holds them to the
 *     caps every other goal write keeps;
 *   - restoreOpportunity kept whatever source interaction / note batch the snapshot named; it
 *     now keeps only the user's own and drops a foreign one.
 *
 * Runs as `demo-user` (no Clerk keys), the same way `smoke-action-malformed-input.ts` does.
 *
 * Run: npx tsx scripts/smoke-action-input-misc.ts
 */
import "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  contactOpportunities,
  contacts,
  interactions,
  meetingSessions,
  reminders,
  suggestedReminders,
  userGoals,
} from "../src/db/schema";
import { INVALID_INPUT_MESSAGE } from "../src/lib/action";
import { queueDriveCapture } from "../src/actions/capture-drive";
import { addGoal, deleteGoal, restoreGoal } from "../src/actions/goals";
import { refreshConstellationBatch, refreshGraphData } from "../src/actions/graph";
import { createMeetingSession, saveMeetingDetails } from "../src/actions/meetings";
import { createOpportunity, deleteOpportunity, restoreOpportunity } from "../src/actions/opportunities";
import { searchDashboardContacts } from "../src/actions/search";
import { confirmSuggestedReminder, listSuggestedReminders } from "../src/actions/suggested-reminders";

// `after()` only works inside a request; run its callback inline. The real module object (not an
// ESM namespace): the app reads the property at call time.
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = (fn) => {
  void Promise.resolve(typeof fn === "function" ? fn() : fn).catch(() => {});
};
(createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};

// Every outbound request is recorded; a refused call must make none.
const realFetch = globalThis.fetch;
let fetches: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  fetches.push(String(input instanceof Request ? input.url : input));
  return realFetch(input, init);
}) as typeof fetch;

const USER = "demo-user";
const OTHER = "smoke-misc-other-user";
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

/** Everything these actions could change for this user, as one comparable string. */
async function state() {
  const db = await getDb();
  const [g, o, m, r, s, c] = await Promise.all([
    db
      .select({ id: userGoals.id, text: userGoals.text, progress: userGoals.progress, category: userGoals.category })
      .from(userGoals)
      .where(eq(userGoals.userId, USER))
      .orderBy(asc(userGoals.id)),
    db
      .select({ id: contactOpportunities.id, label: contactOpportunities.label })
      .from(contactOpportunities)
      .where(eq(contactOpportunities.userId, USER))
      .orderBy(asc(contactOpportunities.id)),
    db
      .select({ id: meetingSessions.id, title: meetingSessions.title, attendees: meetingSessions.attendees })
      .from(meetingSessions)
      .where(eq(meetingSessions.userId, USER))
      .orderBy(asc(meetingSessions.id)),
    db.select({ id: reminders.id, title: reminders.title }).from(reminders).where(eq(reminders.userId, USER)).orderBy(asc(reminders.id)),
    db
      .select({ id: suggestedReminders.id, status: suggestedReminders.status, title: suggestedReminders.title })
      .from(suggestedReminders)
      .where(eq(suggestedReminders.userId, USER))
      .orderBy(asc(suggestedReminders.id)),
    db.select({ id: contacts.id, name: contacts.fullName }).from(contacts).where(eq(contacts.userId, USER)).orderBy(asc(contacts.id)),
  ]);
  return JSON.stringify({ g, o, m, r, s, c });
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

/** One malformed call: refused per the action's convention, writes nothing, reports and fetches nothing. */
async function malformed(label: string, convention: keyof typeof CONVENTION, call: () => Promise<unknown>) {
  const before = await state();
  faults = [];
  fetches = [];
  const outcome = await attempt(call);
  const after = await state();
  const { test, says } = CONVENTION[convention];
  check(`${label}: ${says}`, test(outcome), {
    threw: outcome.threw instanceof Error ? outcome.threw.message : outcome.threw,
    value: outcome.value,
  });
  check(`${label}: changes no rows`, before === after);
  check(`${label}: is not reported as a fault`, faults.length === 0, faults);
  check(`${label}: makes no outbound request`, fetches.length === 0, fetches);
}

const huge = (n: number) => "x".repeat(n);
const GOOD_UUID = "00000000-0000-4000-8000-000000000000";

async function main() {
  const db = await getDb();
  const [contact] = await db.insert(contacts).values({ userId: USER, fullName: "Ada Lovelace" }).returning();

  // ── queueDriveCapture ── (a real call reads Google Drive: check only that a well-formed one
  // gets past the schema, to the action's own answer)
  const batchGroupId = "batch-" + "a".repeat(12);
  const file = { id: "d".repeat(20), name: "Notes", mimeType: "application/pdf", modifiedTime: new Date().toISOString() };
  {
    fetches = [];
    const o = await attempt(() => queueDriveCapture({ file, batchGroupId }));
    const v = o.value as { ok?: boolean; error?: string } | undefined;
    check(
      "queueDriveCapture: a well-formed pick gets past the schema (the action answers for itself)",
      o.threw === undefined && v?.ok === false && v.error !== INVALID_INPUT_MESSAGE,
      { threw: o.threw instanceof Error ? o.threw.message : o.threw, value: v }
    );
    check("queueDriveCapture: that answer reads nothing from Drive", fetches.length === 0, fetches);
  }
  await malformed("queueDriveCapture(extra key)", "result", () =>
    queueDriveCapture({ file, batchGroupId, userId: "someone-else" } as never));
  await malformed("queueDriveCapture(file.extra key)", "result", () =>
    queueDriveCapture({ file: { ...file, ownerId: "x" }, batchGroupId } as never));
  await malformed("queueDriveCapture(file missing)", "result", () => queueDriveCapture({ batchGroupId } as never));
  await malformed("queueDriveCapture(file.id: number)", "result", () =>
    queueDriveCapture({ file: { ...file, id: 5 }, batchGroupId } as never));
  await malformed("queueDriveCapture(file.name: 1 MB)", "result", () =>
    queueDriveCapture({ file: { ...file, name: huge(1_000_000) }, batchGroupId }));
  await malformed("queueDriveCapture(force: string)", "result", () =>
    queueDriveCapture({ file, batchGroupId, force: "yes" } as never));
  await malformed("queueDriveCapture(null)", "result", () => queueDriveCapture(null as never));

  // ── restoreGoal ──
  const added = await addGoal("Ship the engine", { progress: "Half done", category: "Career" });
  check("addGoal: setup", added.ok === true, added);
  const goalId = added.ok ? (added.value as { id: string }).id : "";
  const snapshot = await deleteGoal(goalId);
  check("deleteGoal: returns the Undo snapshot", snapshot?.id === goalId, snapshot);
  if (snapshot) {
    await malformed("restoreGoal(extra key)", "undo", () => restoreGoal({ ...snapshot, userId: OTHER } as never));
    await malformed("restoreGoal(id: not a uuid)", "undo", () => restoreGoal({ ...snapshot, id: "goal-1" }));
    await malformed("restoreGoal(progress over the cap)", "undo", () => restoreGoal({ ...snapshot, progress: huge(501) }));
    await malformed("restoreGoal(category over the cap)", "undo", () => restoreGoal({ ...snapshot, category: huge(61) }));
    await malformed("restoreGoal(active: 7)", "undo", () => restoreGoal({ ...snapshot, active: 7 }));
    await malformed("restoreGoal(createdAt: not a date)", "undo", () => restoreGoal({ ...snapshot, createdAt: "yesterday-ish" }));
    await malformed("restoreGoal(null)", "undo", () => restoreGoal(null as never));
    const restored = await restoreGoal(snapshot);
    const [back] = await db.select().from(userGoals).where(eq(userGoals.id, goalId));
    check(
      "restoreGoal: the real snapshot restores the goal as it was",
      restored.restored === true && back?.text === "Ship the engine" && back.progress === "Half done" && back.category === "Career",
      { restored, back }
    );
  }

  // ── refreshConstellationBatch ── (a cursor past every contact: one empty page, no embedding)
  {
    const o = await attempt(() =>
      refreshConstellationBatch({ after: "ffffffff-ffff-4fff-bfff-ffffffffffff", processed: 3, total: 3, limit: 8 }));
    const v = o.value as { processed?: number; total?: number } | undefined;
    check(
      "refreshConstellationBatch: a well-formed last tick finishes as before",
      o.threw === undefined && v?.processed === 3 && v.total === 3,
      { threw: o.threw instanceof Error ? o.threw.message : o.threw, value: v }
    );
    const bad = await attempt(() => refreshConstellationBatch({ after: "not-a-uuid" }));
    check(
      "refreshConstellationBatch: a malformed cursor VALUE still gets its own message",
      bad.threw instanceof Error && bad.threw.message === "Invalid refresh cursor",
      bad.threw instanceof Error ? bad.threw.message : bad.value
    );
  }
  await malformed("refreshConstellationBatch(extra key)", "throws", () =>
    refreshConstellationBatch({ after: null, userId: OTHER } as never));
  await malformed("refreshConstellationBatch(after: number)", "throws", () =>
    refreshConstellationBatch({ after: 5 } as never));
  await malformed("refreshConstellationBatch(limit: string)", "throws", () =>
    refreshConstellationBatch({ limit: "all" } as never));
  await malformed("refreshConstellationBatch(after: 1 MB)", "throws", () =>
    refreshConstellationBatch({ after: huge(1_000_000) }));
  await malformed("refreshConstellationBatch(input: string)", "throws", () => refreshConstellationBatch("go" as never));

  // ── refreshGraphData ── (the version the payload carries comes back as "unchanged")
  {
    const first = await attempt(() => refreshGraphData(null));
    const version = (first.value as { s?: { version?: string } } | null | undefined)?.s?.version;
    check(
      "refreshGraphData: with no version it returns the payload, stamped with one",
      first.threw === undefined && typeof version === "string" && version.length > 0,
      { threw: first.threw instanceof Error ? first.threw.message : first.threw, version }
    );
    const again = await attempt(() => refreshGraphData(version ?? null));
    check(
      "refreshGraphData: the same version back is answered as unchanged (null)",
      again.threw === undefined && again.value === null,
      { threw: again.threw instanceof Error ? again.threw.message : again.threw, value: again.value === null ? null : "a payload" }
    );
    const stale = await attempt(() => refreshGraphData("0.0.0.0.0"));
    check(
      "refreshGraphData: a different version gets the payload",
      stale.threw === undefined && stale.value !== null && typeof stale.value === "object",
      { threw: stale.threw instanceof Error ? stale.threw.message : stale.threw }
    );
  }
  await malformed("refreshGraphData(version: number)", "throws", () => refreshGraphData(5 as never));
  await malformed("refreshGraphData(version: text)", "throws", () => refreshGraphData("latest"));
  await malformed("refreshGraphData(version: 1 MB)", "throws", () => refreshGraphData(huge(1_000_000)));
  await malformed("refreshGraphData(version: object)", "throws", () => refreshGraphData({ v: 1 } as never));

  // ── saveMeetingDetails ──
  const meeting = await createMeetingSession({ includesMic: true, recorderId: "rec-misc" });
  check("createMeetingSession: setup", meeting.ok === true, meeting);
  if (meeting.ok) {
    const saved = await saveMeetingDetails(meeting.id, {
      title: "  Planning   sync ",
      attendees: [{ name: "Ada Lovelace", email: "ada@example.com" }, { name: "Charles", email: null }],
    });
    const [row] = await db.select().from(meetingSessions).where(eq(meetingSessions.id, meeting.id));
    check(
      "saveMeetingDetails: well-formed details save, cleaned as before",
      saved.ok === true && row?.title === "Planning sync" && JSON.stringify(row.attendees) ===
        JSON.stringify([{ name: "Ada Lovelace", email: "ada@example.com" }, { name: "Charles" }]),
      { saved, title: row?.title, attendees: row?.attendees }
    );
    await malformed("saveMeetingDetails(extra key)", "result", () =>
      saveMeetingDetails(meeting.id, { title: "x", status: "saved" } as never));
    await malformed("saveMeetingDetails(attendees: string)", "result", () =>
      saveMeetingDetails(meeting.id, { attendees: "everyone" } as never));
    await malformed("saveMeetingDetails(attendee extra key)", "result", () =>
      saveMeetingDetails(meeting.id, { attendees: [{ name: "x", contactId: GOOD_UUID }] } as never));
    await malformed("saveMeetingDetails(title: 1 MB)", "result", () =>
      saveMeetingDetails(meeting.id, { title: huge(1_000_000) }));
    await malformed("saveMeetingDetails(1,000 attendees)", "result", () =>
      saveMeetingDetails(meeting.id, { attendees: Array.from({ length: 1_000 }, (_, i) => ({ name: `P${i}` })) }));
    await malformed("saveMeetingDetails(null)", "result", () => saveMeetingDetails(meeting.id, null as never));
  }

  // ── restoreOpportunity ──
  const [ownInteraction] = await db
    .insert(interactions)
    .values({ userId: USER, contactId: contact.id, rawNotes: "Coffee", interactionType: "note", interactionDate: new Date() })
    .returning();
  const [otherContact] = await db.insert(contacts).values({ userId: OTHER, fullName: "Someone Else" }).returning();
  const [foreignInteraction] = await db
    .insert(interactions)
    .values({ userId: OTHER, contactId: otherContact.id, rawNotes: "Theirs", interactionType: "note", interactionDate: new Date() })
    .returning();
  const createdOpp = await createOpportunity({ contactId: contact.id, kind: "referral", label: "Intro to the infra team" });
  check("createOpportunity: setup", createdOpp.ok === true, createdOpp);
  const deletedOpp = createdOpp.ok ? await deleteOpportunity(createdOpp.opportunity.id) : null;
  check("deleteOpportunity: returns the row for Undo", deletedOpp?.ok === true, deletedOpp);
  if (deletedOpp?.ok) {
    const row = deletedOpp.opportunity;
    await malformed("restoreOpportunity(extra key)", "result", () => restoreOpportunity({ ...row, owner: OTHER } as never));
    await malformed("restoreOpportunity(contactId: not a uuid)", "result", () => restoreOpportunity({ ...row, contactId: "c-1" }));
    await malformed("restoreOpportunity(label: 1 MB)", "result", () => restoreOpportunity({ ...row, label: huge(1_000_000) }));
    await malformed("restoreOpportunity(confidenceScore: 1e9)", "result", () => restoreOpportunity({ ...row, confidenceScore: 1e9 }));
    await malformed("restoreOpportunity(createdBy: unknown)", "result", () =>
      restoreOpportunity({ ...row, createdBy: "admin" } as never));
    await malformed("restoreOpportunity(dueDate: not a date)", "result", () =>
      restoreOpportunity({ ...row, dueDate: "soon" } as never));
    await malformed("restoreOpportunity(null)", "result", () => restoreOpportunity(null as never));

    const back = await restoreOpportunity(row);
    check(
      "restoreOpportunity: the real Undo row restores (under a new id)",
      back.ok === true && back.opportunity.label === "Intro to the infra team" && back.opportunity.id !== row.id,
      back
    );
    // The hole: a snapshot naming another account's interaction is restored without the link.
    const foreign = await restoreOpportunity({ ...row, sourceInteractionId: foreignInteraction.id });
    check(
      "restoreOpportunity: a foreign source interaction is dropped, not linked",
      foreign.ok === true && foreign.opportunity.sourceInteractionId === null,
      foreign
    );
    const own = await restoreOpportunity({ ...row, sourceInteractionId: ownInteraction.id });
    check(
      "restoreOpportunity: the user's own source interaction is kept",
      own.ok === true && own.opportunity.sourceInteractionId === ownInteraction.id,
      own
    );
  }

  // ── searchDashboardContacts ──
  {
    const hits = await searchDashboardContacts("Ada", { limit: 5 });
    check("searchDashboardContacts: a well-formed search finds the contact", hits.some((h) => h.id === contact.id), hits);
    const blank = await searchDashboardContacts("   ");
    check("searchDashboardContacts: a blank query still returns nothing", Array.isArray(blank) && blank.length === 0, blank);
    const long = await attempt(() => searchDashboardContacts("Ada " + huge(3_900)));
    check(
      "searchDashboardContacts: a question as long as the ask bar allows is still searched",
      long.threw === undefined && Array.isArray(long.value),
      long.threw instanceof Error ? long.threw.message : undefined
    );
  }
  await malformed("searchDashboardContacts(options extra key)", "throws", () =>
    searchDashboardContacts("Ada", { limit: 5, userId: OTHER } as never));
  await malformed("searchDashboardContacts(limit: string)", "throws", () =>
    searchDashboardContacts("Ada", { limit: "all" } as never));
  await malformed("searchDashboardContacts(query: object)", "throws", () => searchDashboardContacts({ $ne: "" } as never));
  await malformed("searchDashboardContacts(query: 1 MB)", "throws", () => searchDashboardContacts(huge(1_000_000)));

  // ── listSuggestedReminders / confirmSuggestedReminder ──
  const [suggestion] = await db
    .insert(suggestedReminders)
    .values({
      userId: USER,
      contactId: contact.id,
      captureBatchId: randomUUID(),
      title: "Send Ada the deck",
      rawDatePhrase: "next week",
      dueDate: new Date(Date.now() + 7 * 86_400_000),
      sourceExcerpt: "send her the deck next week",
      sourceHash: "h".repeat(16),
      itemHash: "i".repeat(16),
    })
    .returning();
  {
    const pending = await listSuggestedReminders();
    const all = await listSuggestedReminders({ status: "all", limit: 10 });
    check(
      "listSuggestedReminders: well-formed calls list the suggestion",
      pending.some((s) => s.id === suggestion.id) && all.some((s) => s.id === suggestion.id),
      { pending: pending.length, all: all.length }
    );
  }
  await malformed("listSuggestedReminders(extra key)", "throws", () =>
    listSuggestedReminders({ status: "all", userId: OTHER } as never));
  await malformed("listSuggestedReminders(status: unknown)", "throws", () =>
    listSuggestedReminders({ status: "discarded" } as never));
  await malformed("listSuggestedReminders(limit: string)", "throws", () =>
    listSuggestedReminders({ limit: "everything" } as never));

  await malformed("confirmSuggestedReminder(extra key)", "throws", () =>
    confirmSuggestedReminder(suggestion.id, { title: "x", status: "confirmed" } as never));
  await malformed("confirmSuggestedReminder(title: number)", "throws", () =>
    confirmSuggestedReminder(suggestion.id, { title: 5 } as never));
  await malformed("confirmSuggestedReminder(description: 1 MB)", "throws", () =>
    confirmSuggestedReminder(suggestion.id, { description: huge(1_000_000) }));
  await malformed("confirmSuggestedReminder(actionKind: unknown)", "throws", () =>
    confirmSuggestedReminder(suggestion.id, { actionKind: "launch" } as never));
  await malformed("confirmSuggestedReminder(patch: string)", "throws", () =>
    confirmSuggestedReminder(suggestion.id, "now" as never));
  {
    const ymd = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const confirmed = await confirmSuggestedReminder(suggestion.id, { title: "Send Ada the new deck", dueDate: ymd });
    // The row the action made, by its id: in a CI shard other smokes leave reminders for this
    // user in the same database, so "the user's first reminder" is not necessarily this one.
    const [made] = confirmed
      ? await db.select().from(reminders).where(eq(reminders.id, confirmed.reminderId))
      : [];
    check(
      "confirmSuggestedReminder: the panel's edit (title + day) confirms into a reminder",
      Boolean(confirmed) && made?.title === "Send Ada the new deck",
      { confirmed, made: made?.title }
    );
  }

  console.error = realError;
  console.warn = realWarn;
  globalThis.fetch = realFetch;
  if (failures) {
    console.log(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("All misc action input checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error = realError;
  console.error(err);
  process.exit(1);
});

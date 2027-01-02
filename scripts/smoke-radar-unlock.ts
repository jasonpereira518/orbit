/**
 * Radar's unlock (`src/lib/radar/unlock.ts`, schema v271). On a throwaway PGlite. Checks:
 *   - the bar: 10 people, 15 notes, 1 goal or project, each just below and exactly at it;
 *   - what counts: a sentence or more, one note about five people is one note and five people,
 *     an event the person wrote up, and nothing nobody wrote (job changes, calendar entries,
 *     Orbit's own event records, the tour's made-up people) and no email;
 *   - ready is stamped once and never taken back, even when the notes are deleted;
 *   - `turnOnRadar` refuses a locked account on the server and writes nothing;
 *   - an account that already turned Radar on, paused or not, is never locked, counted or marked;
 *   - each save that can unlock it does: a typed note, a capture, a goal, a LinkedIn messages
 *     import; a calendar sync's `markRadarDirty` never counts;
 *   - ready and on accounts run exactly the statements they ran before, and no count;
 *   - the app pulse's "Radar is ready" goes away once the page is seen or Radar is on.
 * The actions run as `demo-user`, which `requireUserId()` resolves to with no Clerk keys.
 */
import "./smoke/_env";
import { run } from "./smoke/_env";

process.env.ORBIT_DEMO_DATA = "off";
(process.env as Record<string, string>).NODE_ENV = "development";

import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  contacts,
  importJobRows,
  imports,
  interactions,
  noteBatches,
  userGoals,
  userProjects,
  userSettings,
  type ImportJobRowPayload,
} from "../src/db/schema";
import { markRadarReadySeen, turnOnRadar } from "../src/actions/radar";
import { loadAppPulse } from "../src/lib/app-pulse";
import { logInteractionForUser } from "../src/lib/contact-writes";
import { runImportJobById } from "../src/lib/import-job-dispatch";
import { saveNoteBatch } from "../src/lib/note-batch-save";
import { emptyNoteBatchResult } from "../src/lib/note-batches";
import { hashSourceNote } from "../src/lib/suggested-reminder-utils";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { loadRadarActivation } from "../src/lib/radar/page-data";
import { markRadarDirty } from "../src/lib/radar/triggers";
import { checkRadarUnlock } from "../src/lib/radar/unlock";
import { addGoalForUser } from "../src/lib/user-goals";
import { ensureUserSettings } from "../src/lib/user-settings";

// `after` and `revalidatePath` need a request; the work they defer is not what is tested here.
(createRequire(__filename)("next/server") as { after: (fn: () => unknown) => void }).after = () => {};
(createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};

const USER = "demo-user";
const NOW = new Date();

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

type Row = Partial<typeof interactions.$inferInsert>;
const sentence = (i: number) => `Note ${i}: we talked about the spring launch and who to hire.`;

/** A fresh account with `people` contacts, `notes` notes spread over them, and maybe a goal. */
async function account({ people = 0, notes = 0, goal = false, settings = {} as Partial<typeof userSettings.$inferInsert> }) {
  const db = await getDb();
  for (const t of [importJobRows, imports, interactions, noteBatches, contacts, userGoals, userProjects, userSettings]) {
    await db.delete(t).where(eq(t.userId, USER));
  }
  await ensureUserSettings(USER);
  if (Object.keys(settings).length) await db.update(userSettings).set(settings).where(eq(userSettings.userId, USER));
  const ids = people
    ? (
        await db
          .insert(contacts)
          .values(Array.from({ length: people }, (_, i) => ({ userId: USER, fullName: `Person ${i}` })))
          .returning()
      ).map((c) => c.id)
    : [];
  if (notes) await write(Array.from({ length: notes }, (_, i) => ({ contactId: ids[i % people], rawNotes: sentence(i) })));
  if (goal) await db.insert(userGoals).values({ userId: USER, text: "Find a design partner", active: 1 });
  return ids;
}
async function write(rows: Row[]) {
  const db = await getDb();
  await db
    .insert(interactions)
    .values(rows.map((r) => ({ userId: USER, interactionType: "note", interactionDate: NOW, ...r }) as typeof interactions.$inferInsert));
}
async function readyAt() {
  const db = await getDb();
  const [row] = await db.select({ at: userSettings.radarReadyAt }).from(userSettings).where(eq(userSettings.userId, USER));
  return row?.at ?? null;
}
async function enabledAt() {
  const db = await getDb();
  const [row] = await db.select({ at: userSettings.radarEnabledAt }).from(userSettings).where(eq(userSettings.userId, USER));
  return row?.at ?? null;
}
const counted = (queries: string[]) => queries.filter((q) => q.includes("real_notes")).length;
/** Statements `fn` runs, and how many of them were the unlock count. */
async function statements(fn: () => Promise<unknown>) {
  startQueryCount();
  await fn();
  const total = stopQueryCount();
  return { total, counts: counted(capturedQueries()) };
}

async function main() {
  const db = await getDb();

  console.log("\nthe bar");
  await account({});
  const empty = await loadRadarActivation(USER);
  check("a new account is locked, with nothing counted", !empty.on && JSON.stringify(empty.locked) === '{"people":0,"notes":0,"goals":0}', JSON.stringify(empty.locked));
  check("and loads no faces", empty.faces.length === 0);

  let ids = await account({ people: 9, notes: 20, goal: true });
  let a = await loadRadarActivation(USER);
  check("9 people: locked", a.locked?.people === 9 && a.locked.notes === 20 && (await readyAt()) === null, JSON.stringify(a.locked));
  const [tenth] = await db.insert(contacts).values({ userId: USER, fullName: "Person Ten" }).returning();
  await write([{ contactId: tenth.id, rawNotes: sentence(99) }]);
  a = await loadRadarActivation(USER);
  check("10 people: ready on the next open, with the Turn on screen's faces", a.locked === null && !a.on && a.unseen && a.faces.length === 10);
  check("and it is stamped", (await readyAt()) instanceof Date);

  ids = await account({ people: 10, notes: 14, goal: true });
  a = await loadRadarActivation(USER);
  check("14 notes: locked", a.locked?.notes === 14 && a.locked.people === 10, JSON.stringify(a.locked));
  await write([{ contactId: ids[0], rawNotes: sentence(14) }]);
  check("15 notes: ready", (await loadRadarActivation(USER)).locked === null);

  await account({ people: 10, notes: 15 });
  a = await loadRadarActivation(USER);
  check("no goal or project: locked", a.locked?.goals === 0, JSON.stringify(a.locked));
  await db.insert(userGoals).values({ userId: USER, text: "An old goal", active: 0 });
  const project = { userId: USER, title: "Launch", topics: [], detectedFrom: "manual" as const, sourceRefs: [], confidence: 80, lastActivityAt: NOW };
  await db.insert(userProjects).values({ ...project, title: "Finished", status: "completed" });
  check("a goal put away and a finished project don't count", (await loadRadarActivation(USER)).locked?.goals === 0);
  await db.insert(userProjects).values({ ...project, status: "active" });
  check("one active project: ready", (await loadRadarActivation(USER)).locked === null);

  console.log("\nwhat counts");
  ids = await account({ people: 5 });
  await write(ids.map((contactId) => ({ contactId, rawNotes: sentence(1) })));
  let c = (await checkRadarUnlock(USER)).counts;
  check("one note about five people is one note and five people", c.people === 5 && c.notes === 1, JSON.stringify(c));
  const [batch] = await db
    .insert(noteBatches)
    .values({ userId: USER, sourceText: "x", sourceHash: "h", anchorDate: NOW, anchorBasis: "note", entryPoint: "capture", status: "saved", result: emptyNoteBatchResult() })
    .returning();
  await write(ids.map((contactId, i) => ({ contactId, rawNotes: sentence(50 + i), noteBatchId: batch.id })));
  c = (await checkRadarUnlock(USER)).counts;
  check("so is one capture, whatever it stored per person", c.people === 5 && c.notes === 2, JSON.stringify(c));

  ids = await account({ people: 12 });
  const long = "x".repeat(40);
  await write([
    { contactId: ids[0], rawNotes: "x".repeat(39) },
    { contactId: ids[1], rawNotes: `   ${"x".repeat(39)} \n\n` },
    { contactId: ids[2], rawNotes: null },
    { contactId: ids[3], rawNotes: `${long} job`, interactionType: "job_change" },
    { contactId: ids[4], rawNotes: `${long} event`, source: "event", interactionType: "event" },
    { contactId: ids[5], rawNotes: `${long} reach`, interactionType: "reach_out" },
    { contactId: ids[6], rawNotes: `${long} derived`, source: "ai_derived" },
    { contactId: ids[7], rawNotes: `${long} gcal`, source: "google_calendar", interactionType: "meeting" },
    { contactId: ids[8], rawNotes: `${long} outlook`, source: "microsoft_calendar", interactionType: "meeting" },
    { contactId: ids[9], rawNotes: `${long} ics`, source: "calendar_import", interactionType: "meeting" },
    { contactId: ids[10], rawNotes: `${long} tour`, source: "tour-example" },
    { contactId: ids[11], rawNotes: `${long} email`, source: "gmail", interactionType: "email" },
    { contactId: ids[11], rawNotes: `${long} typed email`, interactionType: "email" },
  ]);
  c = (await checkRadarUnlock(USER)).counts;
  check("short notes, calendar entries, job changes, derived rows, Orbit's event records, tour people and emails don't count", c.people === 0 && c.notes === 0, JSON.stringify(c));
  await write([{ contactId: ids[11], rawNotes: long }, { contactId: ids[11], rawNotes: `${long} linkedin`, interactionType: "linkedin_message", source: "linkedin_messages" }]);
  c = (await checkRadarUnlock(USER)).counts;
  check("40 characters and an imported message do", c.people === 1 && c.notes === 2, JSON.stringify(c));
  await write([
    { contactId: ids[0], rawNotes: `${long} debrief`, source: "capture", interactionType: "event" },
    { contactId: ids[1], rawNotes: `${long} ai debrief`, source: "ai_capture", interactionType: "event" },
  ]);
  c = (await checkRadarUnlock(USER)).counts;
  check("and so does an event the person wrote up", c.people === 3 && c.notes === 4, JSON.stringify(c));

  console.log("\nready stays ready");
  await account({ people: 10, notes: 15, goal: true });
  await loadRadarActivation(USER);
  const stamped = await readyAt();
  await db.delete(interactions).where(eq(interactions.userId, USER));
  await db.delete(userGoals).where(eq(userGoals.userId, USER));
  a = await loadRadarActivation(USER);
  check("deleting every note and goal does not lock it again", a.locked === null && !a.on);
  await checkRadarUnlock(USER);
  check("and the stamp does not move", (await readyAt())?.getTime() === stamped?.getTime());

  console.log("\nthe server decides");
  await account({ people: 10, notes: 14, goal: true });
  const refused = await turnOnRadar();
  check("turnOnRadar refuses a locked account", refused.ok === false, JSON.stringify(refused));
  check("and turns nothing on", (await enabledAt()) === null);
  await account({ people: 10, notes: 15, goal: true });
  await loadRadarActivation(USER);
  const accepted = await turnOnRadar();
  check("a ready account turns on", accepted.ok === true && (await enabledAt()) instanceof Date, JSON.stringify(accepted));
  check("and the page reads on", (await loadRadarActivation(USER)).on === true);

  console.log("\nalready turned on, with nothing in it");
  const on = { radarEnabledAt: new Date(NOW.getTime() - 86_400_000) };
  await account({ settings: on });
  a = await loadRadarActivation(USER);
  check("on stays on", a.on && a.locked === null);
  await account({ settings: { ...on, radarPaused: 1 } });
  a = await loadRadarActivation(USER);
  check("paused shows the Turn on screen, not the locked page", !a.on && a.locked === null && !a.unseen);
  check("and turns back on", (await turnOnRadar()).ok === true && (await loadRadarActivation(USER)).on);
  check("without ever being stamped ready", (await readyAt()) === null);

  console.log("\nwhat unlocks it");
  ids = await account({ people: 10, notes: 14, goal: true });
  await write([{ contactId: ids[0], rawNotes: sentence(14) }]);
  const sync = await statements(() => markRadarDirty(USER));
  check("a calendar sync never counts, even at the bar", sync.counts === 0 && (await readyAt()) === null, JSON.stringify(sync));

  ids = await account({ people: 10, notes: 14, goal: true });
  await logInteractionForUser(USER, { contactId: ids[0], rawNotes: sentence(14) }, { skipRevalidate: true });
  check("a typed note", (await readyAt()) instanceof Date);

  await account({ people: 10, notes: 15 });
  await addGoalForUser(USER, "Find a design partner");
  check("a goal", (await readyAt()) instanceof Date);

  ids = await account({ people: 10, notes: 14, goal: true });
  const note = sentence(14);
  const capture = () =>
    saveNoteBatch(USER, {
      sourceText: note,
      sourceHash: hashSourceNote(note),
      anchorIso: "2026-09-01",
      anchorBasis: "note",
      entryPoint: "capture",
      participants: ids.slice(0, 3).map((mergeContactId, i) => ({
        notes: note,
        mergeContactId,
        parsed: {
          name: `Person ${i}`, company: null, role: null, presence: "participant" as const, location: null, email: null,
          linkedin_url: null, met_at: null, topics: [], action_items: [], follow_up_recommendation: null, follow_up_days: null,
          relationship_score_suggestion: 3, relevance: null, tags: [], summary: "Talked about the launch", key_facts: [],
          opportunities: [], implied_next_steps: [], shared_interests: [], suggested_next_message: null, confidence: 0.9,
          interaction_date: "2026-09-01", low_confidence_fields: [],
        },
        createReminder: false,
        relationshipScore: 3,
        tagNames: [],
      })),
      commitments: [],
      skipped: { relative: 0, unverifiable: 0, past: 0 },
    });
  const captured = await statements(capture);
  check("a capture about three people, counted once", (await readyAt()) instanceof Date && captured.counts === 1, JSON.stringify(captured));

  await account({ goal: true });
  const [job] = await db
    .insert(imports)
    .values({ userId: USER, importType: "linkedin_messages", fileName: "messages.csv", status: "processing", totalRows: 10, stats: {} })
    .returning();
  await db.insert(importJobRows).values(
    Array.from({ length: 10 }, (_, i) => ({
      importId: job.id,
      userId: USER,
      rowIndex: i,
      payload: {
        kind: "linkedin_message_thread",
        conversationId: `c-${i}`,
        fullName: `Message Person ${i}`,
        firstName: "Message",
        lastName: `Person ${i}`,
        linkedinUrl: `https://www.linkedin.com/in/unlock-person-${i}`,
        messages: [
          { id: `m-${i}-a`, body: sentence(100 + i), sentAt: "2024-03-01T10:00:00Z" },
          { id: `m-${i}-b`, body: sentence(200 + i), sentAt: "2024-03-02T10:00:00Z" },
        ],
      } satisfies ImportJobRowPayload,
    }))
  );
  await runImportJobById(job.id);
  const [finished] = await db.select({ status: imports.status }).from(imports).where(eq(imports.id, job.id));
  check("a LinkedIn messages import", finished?.status === "completed" && (await readyAt()) instanceof Date, String(finished?.status));

  console.log("\nready and on accounts pay nothing");
  const ready = { radarReadyAt: NOW };
  const saves: [string, (ids: string[]) => Promise<unknown>][] = [
    ["a typed note", (p) => logInteractionForUser(USER, { contactId: p[0], rawNotes: sentence(500) }, { skipRevalidate: true })],
    ["a goal", () => addGoalForUser(USER, "Meet three founders")],
    ["opening /radar", () => loadRadarActivation(USER)],
  ];
  for (const [label, save] of saves) {
    const locked = await statements(save.bind(null, await account({ people: 2, notes: 2 })));
    const isReady = await statements(save.bind(null, await account({ people: 2, notes: 2, settings: ready })));
    const isOn = await statements(save.bind(null, await account({ people: 2, notes: 2, settings: on })));
    check(`${label}: counted once while locked, never after`, locked.counts === 1 && isReady.counts === 0 && isOn.counts === 0, JSON.stringify({ locked, isReady, isOn }));
    // Opening a ready page reads the faces instead of the count; the saves just drop the count.
    if (label !== "opening /radar")
      check(`${label}: one statement fewer once ready or on`, isReady.total === locked.total - 1 && isOn.total === isReady.total);
  }

  console.log("\nthe bell and the nav");
  const pulse = async () => (await loadAppPulse(USER, new Date())).radarReady;
  await account({ people: 1 });
  check("locked: nothing to say", (await pulse()) === false);
  await account({ people: 1, settings: { radarReadyAt: new Date(Date.now() - 1000) } });
  check("ready: says so", (await pulse()) === true);
  check("the page knows it has not been seen", (await loadRadarActivation(USER)).unseen);
  const lockedPulse = await statements(async () => {
    const [s] = await db.select().from(userSettings).where(eq(userSettings.userId, USER));
    await loadAppPulse(USER, new Date(), s as never);
  });
  await account({ people: 1 });
  const readyPulse = await statements(async () => {
    const [s] = await db.select().from(userSettings).where(eq(userSettings.userId, USER));
    await loadAppPulse(USER, new Date(), s as never);
  });
  check("at no cost to the pulse", lockedPulse.total === readyPulse.total && readyPulse.counts === 0, `${lockedPulse.total} vs ${readyPulse.total}`);
  await account({ people: 1, settings: { radarReadyAt: new Date(Date.now() - 1000) } });
  await markRadarReadySeen();
  check("seen on the page: gone", (await pulse()) === false && !(await loadRadarActivation(USER)).unseen);
  await account({ people: 1, settings: { radarReadyAt: NOW, radarEnabledAt: NOW } });
  check("turned on: gone", (await pulse()) === false);

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll Radar unlock checks passed");
  process.exit(0);
}

run(main);

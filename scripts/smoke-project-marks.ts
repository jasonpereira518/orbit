/**
 * Whether mail was in what a project was written from (`user_projects.mail_in_input`). An
 * assistant may be told a project's name only while no project may hold mail, so a mark of 0 has to
 * be true of everything in the row.
 *
 *  - A run with mail in its input marks what it writes 1. Mail is an email's event, a conversation
 *    that is mail, or a project in the prompt that isn't marked 0.
 *  - A run without any replaces the text of a project that isn't marked 0, and only then marks it 0.
 *  - The owner's own text is never replaced, and its row stays unmarked.
 *
 * The model is a stand-in at the network. PGlite, no AI key.
 * Run: npx tsx scripts/smoke-project-marks.ts
 */
import "./smoke/_env";
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

import { eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { cloudNoteFiles, contacts, emailEvents, emailThreads, events, interactions, userGoals, userProjects, userSettings } from "../src/db/schema";
import { hasHeldProjects } from "../src/lib/assistants/share-cards";
import { encrypt } from "../src/lib/crypto";
import { upsertThreadResult } from "../src/lib/email-intel/store";
import { extractActiveProjectsForUser } from "../src/lib/projects/extract";
import { startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { openRadarAi } from "../src/lib/radar/explain";
import { checker } from "./smoke/check";

const USER = "smoke-project-marks-user";
const OTHER = "smoke-project-marks-other";
const NOBODY = "00000000-0000-4000-8000-000000000000";
const t = checker();

type Proposal = { title: string; summary?: string; topics?: string[]; status?: string; detectedFrom?: string };
/** What the model answers next, and what it was asked. */
let answer: Proposal[] = [];
let prompt = "";
let calls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!/generativelanguage/.test(url)) return realFetch(input, init);
  calls++;
  prompt = String(init?.body ?? "");
  return Response.json({
    candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify({ projects: answer }) }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 },
  });
}) as typeof fetch;

type Project = typeof userProjects.$inferSelect;
let person = "";

async function clear() {
  const db = await getDb();
  const mine = [USER, OTHER];
  await db.delete(userProjects).where(inArray(userProjects.userId, mine));
  await db.delete(userGoals).where(inArray(userGoals.userId, mine));
  await db.delete(cloudNoteFiles).where(inArray(cloudNoteFiles.userId, mine));
  await db.delete(emailThreads).where(inArray(emailThreads.userId, mine));
  await db.delete(events).where(inArray(events.userId, mine));
  await db.delete(contacts).where(inArray(contacts.userId, mine));
  await db.delete(userSettings).where(inArray(userSettings.userId, mine));
}

/** An account with nothing in it but someone to have spoken to. */
async function start() {
  await clear();
  const db = await getDb();
  await db.insert(userSettings).values({ userId: USER, aiProvider: "gemini", aiModel: "gemini-3.5-flash", geminiApiKeyEncrypted: encrypt("smoke-projects-fake-key") });
  person = (await db.insert(contacts).values({ userId: USER, fullName: "Ada" }).returning())[0].id;
}

async function talk(values: Partial<typeof interactions.$inferInsert> = {}) {
  const db = await getDb();
  await db.insert(interactions).values({
    userId: USER, contactId: person, interactionType: "note", source: "capture", interactionDate: new Date(), aiSummary: "Talked about the garden for a while", ...values,
  });
}

async function mailEvent() {
  const db = await getDb();
  await upsertThreadResult(USER, {
    threadId: "t1", lastMessageId: "m1", subject: "x", participants: [], lastDirection: "in", decision: "classify", triageScore: 3, event: null,
  });
  const [thread] = await db.select().from(emailThreads).where(eq(emailThreads.userId, USER));
  await db.insert(emailEvents).values({
    userId: USER, threadRowId: thread.id, source: "ai", kind: "process_update", summary: "A phone screen with Heldco", confidence: 0.9, occurredAt: new Date(),
  });
}

const project = async (over: Partial<typeof userProjects.$inferInsert> = {}): Promise<Project> => {
  const db = await getDb();
  const [row] = await db
    .insert(userProjects)
    .values({ userId: USER, title: "Garden shed plans", summary: "OLD summary", topics: ["OLD topic"], sourceRefs: [{ type: "x", id: "OLD ref" }], detectedFrom: "gmail", confidence: 99, ...over })
    .returning();
  return row;
};
const stored = async (): Promise<Project[]> => (await getDb()).select().from(userProjects).where(eq(userProjects.userId, USER));

/** One extraction, with the model answering `proposals`. */
async function run(proposals: Proposal[] = [{ title: "Kite workshop", summary: "NEW summary", topics: ["NEW topic"], detectedFrom: "notes" }]) {
  answer = proposals;
  calls = 0;
  await extractActiveProjectsForUser(USER, (await openRadarAi(USER)) ?? undefined);
  return stored();
}
const marks = (rows: Project[]) => rows.map((p) => `${p.title}: ${p.mailInInput}`).sort().join(", ");

async function whatCounts() {
  console.log("\nWhat counts as mail in a run");
  const db = await getDb();
  const event = async (discoveredVia: "gmail" | "gcal") => (await db.insert(events).values({ userId: USER, title: "Mixer", startsAt: new Date(), discoveredVia }).returning())[0].id;
  const cases: Array<[what: string, plant: () => Promise<unknown>, mark: 0 | 1]> = [
    ["a note", () => talk(), 0],
    ["a note file", async () => db.insert(cloudNoteFiles).values({ userId: USER, name: "Shed.md", provider: "google", fileId: "x", modifiedAt: new Date() }), 0],
    ["a meeting on the calendar", () => talk({ interactionType: "meeting", source: "google_calendar" }), 0],
    ["a message someone imported", () => talk({ interactionType: "message", source: "whatsapp" }), 0],
    ["an email the owner sent from Orbit", () => talk({ interactionType: "email", source: "email_send", direction: "out" }), 0],
    ["a conversation at an event the calendar found", async () => talk({ interactionType: "meeting", source: "event", externalId: `evt:${await event("gcal")}:x` }), 0],
    ["something read in an email", mailEvent, 1],
    ["an email", () => talk({ interactionType: "email", source: "gmail_activity" }), 1],
    ["an email from a source Orbit doesn't know", () => talk({ interactionType: "email", source: "api:x" }), 1],
    ["an email with no source", () => talk({ interactionType: "email", source: null }), 1],
    ["a conversation at an event an email found", async () => talk({ interactionType: "meeting", source: "event", externalId: `evt:${await event("gmail")}:x` }), 1],
    ["one at an event that is gone", () => talk({ interactionType: "meeting", source: "event", externalId: `evt:${NOBODY}:x` }), 1],
    ["a project marked 0", async () => (await talk(), project({ mailInInput: 0 })), 0],
    ["a project marked 1", async () => (await talk(), project({ mailInInput: 1 })), 1],
    ["a project with no mark", async () => (await talk(), project()), 1],
    ["a project with no mark that isn't active, so isn't shown to the model", async () => (await talk(), project({ status: "dormant" })), 0],
  ];
  for (const [what, plant, mark] of cases) {
    await start();
    await plant();
    const made = (await run()).find((p) => p.title === "Kite workshop");
    t.check(`${what}: ${mark}`, made?.mailInInput === mark && calls === 1, `${made?.mailInInput}, ${calls} call(s)`);
  }
}

async function whatIsWritten() {
  console.log("\nWhat a run without mail does to a project already on file");
  const again = { title: "garden shed plans", summary: "NEW summary", topics: ["NEW topic"], detectedFrom: "notes" };
  for (const [what, was, said] of [
    ["that has no mark", { status: "dormant" }, again],
    ["that is marked 1", { status: "completed", mailInInput: 1 }, again],
    ["whose title is only close", { status: "dormant", title: "Garden shed plans for the north Heldco" }, { ...again, title: "Garden shed plans for the north" }],
  ] as const) {
    await start();
    await talk();
    const before = await project(was);
    const [now, ...more] = await run([said]);
    t.check(`${what}: none of its text is left, and it is marked 0`,
      !more.length && now.id === before.id && now.mailInInput === 0 && now.title === said.title && now.summary === "NEW summary" && now.detectedFrom === "notes" &&
        JSON.stringify([now.topics, now.sourceRefs]) === '[["NEW topic"],[]]' && now.status === "active" && now.confidence === 80,
      JSON.stringify(now));
  }
  await start();
  await talk();
  await project({ status: "dormant" });
  const [bare] = await run([{ title: "Garden shed plans" }]);
  t.check("a run that gives no summary leaves none", bare.summary === null && bare.topics.length === 0 && bare.mailInInput === 0, JSON.stringify(bare));

  await start();
  await talk();
  await project({ mailInInput: 0 });
  const [merged] = await run([again]);
  t.check("one marked 0 is added to, as before, and stays 0",
    merged.mailInInput === 0 && merged.title === "Garden shed plans" && merged.summary === "NEW summary" && merged.topics.join() === "OLD topic,NEW topic" && merged.sourceRefs?.length === 1 && merged.confidence === 99,
    JSON.stringify(merged));

  // The label the goal copies have, and the only one the owner's own text could have.
  for (const mark of [null, 1]) {
    await start();
    await talk();
    const own = await project({ status: "dormant", detectedFrom: "manual", mailInInput: mark });
    const [kept] = await run([again]);
    t.check(`the owner's own text, marked ${mark}, is kept and its mark too`,
      kept.mailInInput === mark && kept.title === own.title && kept.summary === own.summary && kept.topics.join() === "OLD topic" && kept.sourceRefs?.length === 1 && kept.status === "active",
      JSON.stringify(kept));
  }

  console.log("\nWhat a run with mail does");
  for (const mark of [0, null, 1]) {
    await start();
    await mailEvent();
    await project({ mailInInput: mark });
    const [now] = await run([again]);
    t.check(`one marked ${mark} is added to as before, and marked 1`,
      now.mailInInput === 1 && now.title === "Garden shed plans" && now.summary === "NEW summary" && now.topics.join() === "OLD topic,NEW topic" && now.sourceRefs?.length === 1,
      JSON.stringify(now));
  }
  t.check("  the prompt still has the mail and the project", prompt.includes("A phone screen with Heldco") && prompt.includes("Garden shed plans: OLD summary [Topics: OLD topic]"), prompt.slice(0, 200));

  console.log("\nProjects made from goals");
  await start();
  const db = await getDb();
  await db.insert(userGoals).values([{ userId: USER, text: "Garden shed plans" }]);
  await extractActiveProjectsForUser(USER);
  t.check("a new one is marked 0", marks(await stored()) === "Garden shed plans: 0", marks(await stored()));
  await db.delete(userProjects).where(eq(userProjects.userId, USER));
  await project({ status: "dormant" });
  await extractActiveProjectsForUser(USER);
  const [fromGoal] = await stored();
  t.check("one that was read from mail is written again from the goal", fromGoal.mailInInput === 0 && fromGoal.summary === "Garden shed plans" && !JSON.stringify(fromGoal).includes("OLD"), JSON.stringify(fromGoal));

  console.log("\nA check that fails");
  await start();
  await talk({ interactionType: "meeting", source: "event", externalId: `evt:${NOBODY}:x` });
  // Rows are read through `execute`, and the rule about events through `select`.
  const proto = Object.getPrototypeOf(db) as { select: (...args: unknown[]) => { from: (table: unknown) => unknown } };
  const select = proto.select;
  proto.select = function (this: unknown, ...args) {
    const builder = select.apply(this, args);
    const from = builder.from;
    builder.from = function (this: unknown, table) {
      if (table === events) throw new Error("the database is away");
      return from.call(this, table);
    };
    return builder;
  };
  const failed = await run().finally(() => { proto.select = select; });
  t.check("counts as mail", marks(failed) === "Kite workshop: 1", marks(failed));
}

async function heldProjects() {
  console.log("\nWhether an account has a project that may hold mail");
  for (const [what, rows, held] of [
    ["none at all", [], false],
    ["all marked 0", [{ mailInInput: 0 }, { mailInInput: 0, status: "dormant" }], false],
    ["one marked 1", [{ mailInInput: 0 }, { mailInInput: 1 }], true],
    ["one with no mark", [{ mailInInput: 0 }, {}], true],
    ["a finished one with no mark", [{ status: "completed" }], true],
    ["another account's", [{ userId: OTHER }], false],
  ] as const) {
    await start();
    for (const row of rows) await project(row);
    startQueryCount();
    const said = await hasHeldProjects(USER);
    const cost = stopQueryCount();
    t.check(`${what}: ${held}`, said === held && cost === 1, `${said}, ${cost} query`);
  }
}

async function main() {
  await whatCounts();
  await whatIsWritten();
  await heldProjects();
  await clear();
  t.done("Project mark checks");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

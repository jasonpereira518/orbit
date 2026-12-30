/**
 * Whether mail was in what a project was written from (`user_projects.mail_in_input`). An
 * assistant may be told a project's name only while no project may hold mail, so a mark of 0 has to
 * be true of everything in the row.
 *
 *  - A run with mail in its input marks what it writes 1. Mail is an email's event, a conversation
 *    that is mail, or a project in the prompt that may hold some.
 *  - One marked 1 holds mail. One with no mark, from before there were marks, may hold some only
 *    where there is mail on the account.
 *  - A run without any replaces the text of a project that may hold mail, and only then marks it 0.
 *  - The owner's own text is never replaced, and its row stays as it was marked.
 *  - Before the last sign of mail is deleted, the account's unmarked projects are marked 1.
 *
 * The model is a stand-in at the network. PGlite, no AI key.
 * Run: npx tsx scripts/smoke-project-marks.ts
 */
import "./smoke/_env";
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { cloudNoteFiles, contacts, emailEvents, emailThreads, events, importJobRows, imports, interactions, reminders, userGoals, userProjects, userSettings } from "../src/db/schema";
import { askMail, hasHeldProjects } from "../src/lib/assistants/share-data";
import { deleteContactForUser } from "../src/lib/contact-delete";
import { mergeContacts } from "../src/lib/contact-merge";
import { deleteOpportunityForUser, insertOpportunities } from "../src/lib/contact-opportunities";
import { deleteInteractionForUser } from "../src/lib/contact-writes";
import { encrypt } from "../src/lib/crypto";
import { deleteEmailIntelData, upsertThreadResult } from "../src/lib/email-intel/store";
import { deleteEventForUser } from "../src/lib/events/store";
import { revertImport } from "../src/lib/import-revert";
import { extractActiveProjectsForUser } from "../src/lib/projects/extract";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { openRadarAi } from "../src/lib/radar/explain";
import { purgeUserData } from "../src/lib/user-data";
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
  await db.delete(reminders).where(inArray(reminders.userId, mine));
  await db.delete(imports).where(inArray(imports.userId, mine));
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
  const [row] = await db
    .insert(interactions)
    .values({ userId: USER, contactId: person, interactionType: "note", source: "capture", interactionDate: new Date(), aiSummary: "Talked about the garden for a while", ...values })
    .returning();
  return row.id;
}
const EMAIL = { interactionType: "email", source: "gmail_activity" };
/** Mail on the account that is too old for a run to read. */
const oldMail = () => talk({ ...EMAIL, interactionDate: new Date(Date.now() - 60 * 86_400_000) });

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
    ["a project with no mark, on an account with no mail", async () => (await talk(), project()), 0],
    ["a project with no mark, on one with mail", async () => (await talk(), await oldMail(), project()), 1],
    ["one that isn't active there, so isn't shown to the model", async () => (await talk(), await oldMail(), project({ status: "dormant" })), 0],
    ["a project marked 0 there", async () => (await talk(), await oldMail(), project({ mailInInput: 0 })), 0],
    ["no project there", async () => (await talk(), oldMail()), 0],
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
    ["that has no mark, on an account with mail", { status: "dormant" }, again],
    ["that is marked 1", { status: "completed", mailInInput: 1 }, again],
    ["whose title is only close", { status: "dormant", title: "Garden shed plans for the north Heldco" }, { ...again, title: "Garden shed plans for the north" }],
  ] as const) {
    await start();
    await talk();
    if (!("mailInInput" in was)) await oldMail();
    const before = await project(was);
    const [now, ...more] = await run([said]);
    t.check(`${what}: none of its text is left, and it is marked 0`,
      !more.length && now.id === before.id && now.mailInInput === 0 && now.title === said.title && now.summary === "NEW summary" && now.detectedFrom === "notes" &&
        JSON.stringify([now.topics, now.sourceRefs]) === '[["NEW topic"],[]]' && now.status === "active" && now.confidence === 80,
      JSON.stringify(now));
  }
  await start();
  await talk();
  await oldMail();
  await project({ status: "dormant" });
  const [bare] = await run([{ title: "Garden shed plans" }]);
  t.check("a run that gives no summary leaves none", bare.summary === null && bare.topics.length === 0 && bare.mailInInput === 0, JSON.stringify(bare));

  // Without mail on the account nobody sees a difference between a project from before the marks and one since.
  for (const [what, was, mail] of [
    ["one marked 0", { mailInInput: 0 }, false],
    ["one marked 0, on an account with mail", { mailInInput: 0 }, true],
    ["one with no mark, on an account with no mail", {}, false],
    ["  or one that isn't active", { status: "dormant" }, false],
    ["  or the owner's own text", { detectedFrom: "manual" }, false],
  ] as const) {
    await start();
    await talk();
    if (mail) await oldMail();
    const before = await project(was);
    const [merged, ...more] = await run([again]);
    t.check(`${what}, is added to as before, and marked 0`,
      !more.length && merged.id === before.id && merged.mailInInput === 0 && merged.title === "Garden shed plans" && merged.summary === "NEW summary" && merged.detectedFrom === before.detectedFrom &&
        merged.topics.join() === "OLD topic,NEW topic" && merged.sourceRefs?.length === 1 && merged.confidence === 99 && merged.status === "active",
      JSON.stringify(merged));
  }

  // The label the goal copies have, and the only one the owner's own text could have.
  for (const mark of [null, 1]) {
    await start();
    await talk();
    await oldMail();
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
  for (const mail of [false, true]) {
    await db.delete(userProjects).where(eq(userProjects.userId, USER));
    if (mail) await oldMail();
    await project({ status: "dormant" });
    await extractActiveProjectsForUser(USER);
    const [fromGoal] = await stored();
    t.check(`an unmarked one ${mail ? "is written again from the goal where there is mail" : "is added to where there is none"}`,
      fromGoal.mailInInput === 0 && fromGoal.summary === "Garden shed plans" && JSON.stringify(fromGoal).includes("OLD") === !mail, JSON.stringify(fromGoal));
  }

  console.log("\nWhat a run asks");
  const asked = async (rows: Array<Partial<typeof userProjects.$inferInsert>>) => {
    await start();
    await talk();
    for (const row of rows) await project(row);
    startQueryCount({ captureText: true });
    await run([again, { title: "Boat" }]);
    stopQueryCount();
    return capturedQueries().filter((q) => /from "email_events"/.test(q)).length;
  };
  t.check("whether there is mail on the account, once, for projects with no mark", (await asked([{}, { title: "Boat" }])) === 1);
  t.check("  and not where each has one", (await asked([{ mailInInput: 0 }, { title: "Boat", mailInInput: 0 }])) === 0);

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
  await start();
  await talk();
  await project();
  const accountCheck = Object.getPrototypeOf(db) as { selectDistinct: (...args: unknown[]) => unknown };
  const { selectDistinct } = accountCheck;
  accountCheck.selectDistinct = () => { throw new Error("the database is away"); };
  const unsure = await run().finally(() => { accountCheck.selectDistinct = selectDistinct; });
  t.check("  one of the account too, for a project with no mark", marks(unsure) === "Garden shed plans: null, Kite workshop: 1", marks(unsure));
}

async function heldProjects() {
  console.log("\nWhether an account has a project that may hold mail");
  // [what, the projects, whether there is mail on the account, the answer, whether that is asked]
  for (const [what, rows, mail, held, asks] of [
    ["none at all", [], true, false, false],
    ["all marked 0", [{ mailInInput: 0 }, { mailInInput: 0, status: "dormant" }], true, false, false],
    ["one marked 1", [{ mailInInput: 0 }, { mailInInput: 1 }], false, true, false],
    ["one marked 1 and one with no mark", [{}, { mailInInput: 1 }], false, true, false],
    ["one with no mark, and mail", [{ mailInInput: 0 }, {}], true, true, true],
    ["one with no mark, and no mail", [{ mailInInput: 0 }, {}], false, false, true],
    ["a finished one with no mark, and mail", [{ status: "completed" }], true, true, true],
    ["another account's", [{ userId: OTHER }, { userId: OTHER, mailInInput: 1 }], true, false, false],
  ] as const) {
    await start();
    for (const row of rows) await project(row);
    let asked = 0;
    startQueryCount();
    const said = await hasHeldProjects(USER, async () => ((asked += 1), mail));
    const cost = stopQueryCount();
    t.check(`${what}: ${held}`, said === held && cost === 1 && asked === Number(asks), `${said}, ${cost} query, mail asked about ${asked} time(s)`);
  }
  await start();
  await project();
  t.check("asked of the account itself: no mail", !(await hasHeldProjects(USER)));
  await oldMail();
  t.check("  and some", await hasHeldProjects(USER));
}

/** Every way the last sign of mail can go while the projects stay. */
async function beforeMailGoes() {
  console.log("\nBefore mail is deleted");
  const db = await getDb();
  const event = async (discoveredVia: "gmail" | "gcal") => (await db.insert(events).values({ userId: USER, title: "Mixer", startsAt: new Date(), discoveredVia }).returning())[0].id;
  const someone = async (source: string) => (await db.insert(contacts).values({ userId: USER, fullName: "Bo", source }).returning())[0].id;
  const QUIETLY = { skipRevalidate: true, skipEmbedding: true, skipSummary: true } as const;
  // Each plants the last sign, or the same thing with no mail to it, and gives what deletes it.
  const ways: Array<[what: string, plant: (mail: boolean) => Promise<() => Promise<unknown>>]> = [
    ["mail insights, switched off or with the mailbox", async (mail) => { if (mail) await mailEvent(); return () => deleteEmailIntelData(USER); }],
    ["every note", async (mail) => { await talk(mail ? EMAIL : {}); return () => purgeUserData(USER, { only: ["notes"] }); }],
    ["every reminder", async (mail) => {
      await db.insert(reminders).values({ userId: USER, title: "x", dueDate: new Date(), reminderType: "manual", ...(mail ? { reminderType: "ai_suggested", createdBy: "ai", origin: "implied" as const, itemHash: "h" } : {}) });
      return () => purgeUserData(USER, { only: ["reminders"] });
    }],
    ["every event", async (mail) => { await event(mail ? "gmail" : "gcal"); return () => purgeUserData(USER, { only: ["events"] }); }],
    ["one person", async (mail) => { const id = await someone(mail ? "email_intel" : "manual"); return () => deleteContactForUser(USER, id); }],
    ["one conversation", async (mail) => { const id = await talk(mail ? EMAIL : {}); return () => deleteInteractionForUser(USER, id, QUIETLY); }],
    ["one event", async (mail) => { const id = await event(mail ? "gmail" : "gcal"); return () => deleteEventForUser(USER, id); }],
    ["one opportunity", async (mail) => {
      const [row] = await insertOpportunities(USER, [{ contactId: person, kind: "referral", label: "x", ...(mail ? { itemHash: "untraceable" } : {}) }]);
      return () => deleteOpportunityForUser(USER, row.id);
    }],
    ["the people an import added", async (mail) => {
      const [job] = await db.insert(imports).values({ userId: USER, importType: "x", status: "completed" }).returning();
      await db.insert(importJobRows).values({ importId: job.id, userId: USER, rowIndex: 0, payload: {} as never, status: "done", outcome: "created", contactId: await someone(mail ? "email_intel" : "manual") });
      return async () => { const undone = await revertImport(USER, job.id); if (!undone.ok) throw new Error(undone.reason); };
    }],
    ["someone joined to another person", async (mail) => { const [kept, id] = [await someone("linkedin"), await someone(mail ? "inbound_mail" : "manual")]; return () => mergeContacts(USER, kept, id); }],
  ];
  for (const [what, plant] of ways)
    for (const mail of [true, false]) {
      await start();
      const run = await plant(mail);
      await project();
      await project({ title: "Finished", status: "completed" });
      await project({ title: "Clean", mailInInput: 0 });
      await project({ title: "Theirs", userId: OTHER });
      const found = await askMail(USER)();
      await run();
      const [now, left] = [marks(await stored()), await askMail(USER)()];
      const mark = mail ? 1 : null;
      t.check(`${what}, ${mail ? "the last mail there was" : "with no mail to it"}: the unmarked ones are ${mail ? "marked 1" : "left as they are"}`,
        now === `Clean: 0, Finished: ${mark}, Garden shed plans: ${mark}` && found === mail && left === mail, `${now}, mail before: ${found}, after: ${left}`);
      const [theirs] = await db.select().from(userProjects).where(eq(userProjects.userId, OTHER));
      if (theirs.mailInInput !== null) t.check("  another account's is left alone", false, String(theirs.mailInInput));
    }

  // Nothing left but the mark says there was mail, so without it the account would look clean.
  await start();
  await mailEvent();
  await project();
  await deleteEmailIntelData(USER);
  await db.update(userProjects).set({ mailInInput: 0 }).where(and(eq(userProjects.userId, USER), eq(userProjects.mailInInput, 1)));
  t.check("the mark is what is left of it", !(await askMail(USER)()));

  await start();
  await project({ mailInInput: 0 });
  const id = await talk();
  startQueryCount({ captureText: true });
  await deleteInteractionForUser(USER, id, QUIETLY);
  stopQueryCount();
  t.check("with every project marked, nothing is asked about mail", !capturedQueries().some((q) => /from "email_events"/.test(q)));

  // A check that fails stops the deletion: marked on a guess, a project would stay held for good.
  await start();
  await project();
  const kept = await talk(EMAIL);
  const proto = Object.getPrototypeOf(db) as { selectDistinct: (...args: unknown[]) => unknown };
  const { selectDistinct } = proto;
  proto.selectDistinct = () => { throw new Error("the database is away"); };
  const refused = await deleteInteractionForUser(USER, kept, QUIETLY).then(() => false, () => true).finally(() => { proto.selectDistinct = selectDistinct; });
  t.check("a check that fails deletes nothing", refused && (await db.select().from(interactions).where(eq(interactions.id, kept))).length === 1 && marks(await stored()) === "Garden shed plans: null", marks(await stored()));
}

async function main() {
  await whatCounts();
  await whatIsWritten();
  await heldProjects();
  await beforeMailGoes();
  await clear();
  t.done("Project mark checks");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

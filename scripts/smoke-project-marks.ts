/**
 * Whether mail was in what a project was written from (`user_projects.mail_in_input`). An
 * assistant may be told a project's name only while no project may hold mail, so a mark of 0 has to
 * be true of everything in the row.
 *
 *  - A run with mail in its input marks what it writes 1. Mail is an email's event, a conversation
 *    that is mail, or a project in the prompt that may hold some.
 *  - One marked 1 holds mail. One with no mark, from before there were marks, may hold some only
 *    where there is mail on the account. A conversation at an event since deleted may too.
 *  - A run without any replaces the text of a project that may hold mail, and only then marks it 0.
 *  - The owner's own text is never replaced, and its row stays as it was marked.
 *  - Each Radar run first marks every project that has no mark: 1 where the account has mail, 0
 *    where not. That is so whether or not it goes on to look for projects.
 *  - Before mail insights are deleted, or a purge that leaves the projects, those are marked 1 if
 *    there is mail. A check that fails there counts as mail and never stops the deletion.
 *
 * The model is a stand-in at the network. PGlite, no AI key.
 * Run: npx tsx scripts/smoke-project-marks.ts
 */
import "./smoke/_env";

import { eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { cloudNoteFiles, contacts, emailEvents, emailThreads, events, interactions, reminders, userGoals, userProjects, userSettings } from "../src/db/schema";
import { askMail, hasHeldProjects } from "../src/lib/assistants/share-data";
import { encrypt } from "../src/lib/crypto";
import { deleteEmailIntelData, upsertThreadResult } from "../src/lib/email-intel/store";
import { extractActiveProjectsForUser } from "../src/lib/projects/extract";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { openRadarAi } from "../src/lib/radar/explain";
import { claimRadarLease, runRadarForUser, type RadarRunOptions } from "../src/lib/radar/run";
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
/** Of a Radar run's calls, the ones that ask for projects. */
let asked: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!/generativelanguage/.test(url)) return realFetch(input, init);
  calls++;
  prompt = String(init?.body ?? "");
  if (prompt.includes("context extraction engine")) asked.push(prompt);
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
  await db.delete(contacts).where(inArray(contacts.userId, mine));
  await db.delete(userSettings).where(inArray(userSettings.userId, mine));
}

/** An account with nothing in it but someone to have spoken to. */
async function start() {
  await clear();
  const db = await getDb();
  await db.insert(userSettings).values({ userId: USER, compedPlan: "orbit", radarEnabledAt: new Date(), aiProvider: "gemini", aiModel: "gemini-3.5-flash", geminiApiKeyEncrypted: encrypt("smoke-projects-fake-key") });
  person = (await db.insert(contacts).values({ userId: USER, fullName: "Ada" }).returning())[0].id;
}

async function talk(values: Partial<typeof interactions.$inferInsert> = {}) {
  const db = await getDb();
  await db.insert(interactions).values({
    userId: USER, contactId: person, interactionType: "note", source: "capture", interactionDate: new Date(), aiSummary: "Talked about the garden for a while", ...values,
  });
}
const EMAIL = { interactionType: "email", source: "gmail_activity" };
const SENT = { interactionType: "email", source: "email_send", direction: "out" as const };
/** Mail on the account that is too old for a run to read. */
const oldMail = () => talk({ ...EMAIL, interactionDate: new Date(Date.now() - 60 * 86_400_000) });
/** A conversation logged from an event that isn't on file any more. */
const goneEvent = () => talk({ interactionType: "meeting", source: "event", externalId: `evt:${NOBODY}:x` });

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
/** A whole Radar run, with the model answering `proposals` when it is asked for projects. */
async function radar(opts: Partial<RadarRunOptions> = {}, proposals: Proposal[] = []) {
  answer = proposals;
  await claimRadarLease(USER);
  return runRadarForUser(USER, { trigger: "schedule", mode: "weekly", ai: true, ...opts });
}
const marks = (rows: Project[]) => rows.map((p) => `${p.title}: ${p.mailInInput}`).sort().join(", ");
/** While `during` runs, nothing can be read this way, or only not from `table`. */
async function away<T>(way: "select" | "selectDistinct" | "update", during: () => Promise<T>, table?: unknown): Promise<T> {
  const proto = Object.getPrototypeOf(await getDb()) as Record<string, (...args: unknown[]) => { from: (table: unknown) => unknown }>;
  const real = proto[way];
  proto[way] = function (this: unknown, ...args) {
    if (!table || args[0] === table) throw new Error("the database is away");
    const builder = real.apply(this, args);
    const from = builder.from;
    if (from) builder.from = function (this: unknown, asked) {
      if (asked === table) throw new Error("the database is away");
      return from.call(this, asked);
    };
    return builder;
  };
  return during().finally(() => { proto[way] = real; });
}

/** Each Radar run, whatever else it does. */
async function whatIsSettled() {
  console.log("\nProjects with no mark, once Radar runs");
  const db = await getDb();
  const plant = async () => {
    await project({ title: "Active" });
    await project({ title: "Dormant", status: "dormant" });
    await project({ title: "Finished", status: "completed" });
    await project({ title: "Owner's", status: "dormant", detectedFrom: "manual" });
    await project({ title: "Clean", mailInInput: 0 });
    await project({ title: "Theirs", userId: OTHER });
  };
  const words = (rows: Project[]) => JSON.stringify(rows.map(({ mailInInput: _, ...rest }) => rest).sort((a, b) => a.title.localeCompare(b.title)));
  // The model answers that there are no projects, so what changes is the run's own doing.
  const ways: Array<[how: string, opts: Partial<RadarRunOptions>, looks: boolean, autoProjects?: 0]> = [
    ["a weekly run with AI", {}, true],
    ["a weekly run without AI", { ai: false }, false],
    ["a daily run", { mode: "daily" }, false],
    ["automatic projects switched off", { trigger: "manual" }, false, 0],
  ];
  for (const mail of [true, false])
    for (const [how, opts, looks, autoProjects] of ways) {
      await start();
      if (autoProjects === 0) await db.update(userSettings).set({ radarAutoProjects: 0 }).where(eq(userSettings.userId, USER));
      await talk();
      if (mail) await oldMail();
      await plant();
      const before = await stored();
      asked = [];
      const { ok } = await radar(opts);
      const [now, mark] = [await stored(), mail ? 1 : 0];
      t.check(`${mail ? "with" : "with no"} mail on the account, ${how}: ${mark}, whatever their status`,
        ok && marks(now) === `Active: ${mark}, Clean: 0, Dormant: ${mark}, Finished: ${mark}, Owner's: ${mark}` && words(now) === words(before) && asked.length === Number(looks), `${marks(now)}, ${asked.length} look(s) for projects`);
      const [theirs] = await db.select().from(userProjects).where(eq(userProjects.userId, OTHER));
      t.check("  another account's is left alone", theirs.mailInInput === null, String(theirs.mailInInput));
    }

  await start();
  await talk();
  await project();
  await radar();
  await oldMail();
  await radar();
  t.check("mail that comes later changes nothing for one marked 0", marks(await stored()) === "Garden shed plans: 0" && (await askMail(USER)()) && !(await hasHeldProjects(USER)), marks(await stored()));

  // The search for projects is handed the ones on file, so it has to be told the marks they were just given.
  for (const mail of [true, false]) {
    await start();
    await talk();
    if (mail) await oldMail();
    await project();
    startQueryCount({ captureText: true });
    await radar({}, [{ title: "Kite workshop" }]);
    stopQueryCount();
    const [mark, asks] = [mail ? 1 : 0, asksOfMail()];
    t.check(`what the same run then writes, ${mail ? "with" : "with no"} mail: marked ${mark} too, and mail is asked about once`,
      marks(await stored()) === `Garden shed plans: ${mark}, Kite workshop: ${mark}` && asks === 1, `${marks(await stored())}, asked ${asks} time(s)`);
  }

  const cost = async (over: Partial<typeof userProjects.$inferInsert>) => {
    await start();
    await project(over);
    startQueryCount({ captureText: true });
    await radar({ ai: false });
    stopQueryCount();
    return [capturedQueries().filter((q) => /"mail_in_input" is null/.test(q)).length, asksOfMail()].join();
  };
  t.check("with nothing to settle, that is one read and mail isn't asked about", (await cost({ mailInInput: 0 })) === "1,0", await cost({ mailInInput: 0 }));

  await start();
  await talk();
  await project();
  const failed = await away("selectDistinct", () => radar({}, [{ title: "Kite workshop" }]), interactions);
  t.check("a check that fails leaves them unmarked, and the run goes on, with one counted as mail", failed.ok && marks(await stored()) === "Garden shed plans: null, Kite workshop: 1", `${failed.ok} ${marks(await stored())}`);
}
/** How often the captured queries asked whether there is mail on the account. */
const asksOfMail = () => capturedQueries().filter((q) => /^select "id" from "email_events"/i.test(q)).length;

async function whatCounts() {
  console.log("\nWhat counts as mail in a run");
  const db = await getDb();
  const event = async (discoveredVia: "gmail" | "gcal") => (await db.insert(events).values({ userId: USER, title: "Mixer", startsAt: new Date(), discoveredVia }).returning())[0].id;
  const cases: Array<[what: string, plant: () => Promise<unknown>, mark: 0 | 1]> = [
    ["a note", () => talk(), 0],
    ["a note file", async () => db.insert(cloudNoteFiles).values({ userId: USER, name: "Shed.md", provider: "google", fileId: "x", modifiedAt: new Date() }), 0],
    ["a meeting on the calendar", () => talk({ interactionType: "meeting", source: "google_calendar" }), 0],
    ["a message someone imported", () => talk({ interactionType: "message", source: "whatsapp" }), 0],
    ["an email the owner sent from Orbit", () => talk({ ...SENT, aiSummary: "Emailed: The garden, and who brings what" }), 0],
    ["a reply they sent from it", () => talk({ ...SENT, aiSummary: "Emailed: Re: The garden, and who brings what" }), 1],
    ["  or an email to a recruiter", () => talk({ ...SENT, source: "recruiter_send", aiSummary: "Emailed: The garden, and who brings what" }), 1],
    ["  or one whose line was written again", () => talk({ ...SENT, aiSummary: "Asked about the garden and who brings what" }), 1],
    ["a conversation at an event the calendar found", async () => talk({ interactionType: "meeting", source: "event", externalId: `evt:${await event("gcal")}:x` }), 0],
    ["something read in an email", mailEvent, 1],
    ["an email", () => talk({ interactionType: "email", source: "gmail_activity" }), 1],
    ["an email from a source Orbit doesn't know", () => talk({ interactionType: "email", source: "api:x" }), 1],
    ["an email with no source", () => talk({ interactionType: "email", source: null }), 1],
    ["a conversation at an event an email found", async () => talk({ interactionType: "meeting", source: "event", externalId: `evt:${await event("gmail")}:x` }), 1],
    ["one at an event that is gone, on an account with no mail", goneEvent, 0],
    ["  or that doesn't say which event", () => talk({ interactionType: "meeting", source: "event" }), 0],
    ["one at an event that is gone, on one with mail", async () => (await goneEvent(), oldMail()), 1],
    ["  or that doesn't say which event", async () => (await talk({ interactionType: "meeting", source: "event" }), oldMail()), 1],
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
    t.check(`the owner's own text, marked ${mark}, is kept, and stays as it was marked`,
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
  const asks = async (rows: Array<Partial<typeof userProjects.$inferInsert>>, spoke = talk) => {
    await start();
    await spoke();
    for (const row of rows) await project(row);
    startQueryCount({ captureText: true });
    await run([again, { title: "Boat" }]);
    stopQueryCount();
    return asksOfMail();
  };
  t.check("whether there is mail on the account, once, for projects with no mark", (await asks([{}, { title: "Boat" }])) === 1);
  t.check("  and for a conversation at an event that is gone as well", (await asks([{}, { title: "Boat" }], goneEvent)) === 1);
  t.check("  and not where each has one", (await asks([{ mailInInput: 0 }, { title: "Boat", mailInInput: 0 }])) === 0);

  console.log("\nA check that fails");
  await start();
  await goneEvent();
  // Rows are read through `execute`, and the rule about events through `select`.
  const failed = await away("select", () => run(), events);
  t.check("counts as mail", marks(failed) === "Kite workshop: 1", marks(failed));
  await start();
  await goneEvent();
  const unknown = await away("selectDistinct", () => run());
  t.check("  one of the account too, for a conversation at an event that is gone", marks(unknown) === "Kite workshop: 1", marks(unknown));
  await start();
  await talk();
  await project();
  const unsure = await away("selectDistinct", () => run());
  t.check("  and for a project with no mark", marks(unsure) === "Garden shed plans: null, Kite workshop: 1", marks(unsure));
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

/** The two that delete mail in bulk and leave the projects. */
async function beforeMailGoes() {
  console.log("\nBefore mail is deleted");
  const db = await getDb();
  const event = (discoveredVia: "gmail" | "gcal") => db.insert(events).values({ userId: USER, title: "Mixer", startsAt: new Date(), discoveredVia });
  const reminder = (over: Partial<typeof reminders.$inferInsert>) => db.insert(reminders).values({ userId: USER, title: "x", dueDate: new Date(), reminderType: "manual", ...over });
  // [what goes, the last sign of mail in it, the same with no mail to it, what deletes it]
  const ways: Array<[what: string, mail: () => Promise<unknown>, none: () => Promise<unknown>, go: () => Promise<unknown>]> = [
    ["mail insights, switched off or with the mailbox", mailEvent, async () => {}, () => deleteEmailIntelData(USER)],
    ["every note", () => talk(EMAIL), () => talk(), () => purgeUserData(USER, { only: ["notes"] })],
    ["every reminder", () => reminder({ reminderType: "ai_suggested", createdBy: "ai", origin: "implied", itemHash: "h" }), () => reminder({}), () => purgeUserData(USER, { only: ["reminders"] })],
    ["every event", () => event("gmail"), () => event("gcal"), () => purgeUserData(USER, { only: ["events"] })],
  ];
  const plant = async () => {
    await project();
    await project({ title: "Finished", status: "completed" });
    await project({ title: "Clean", mailInInput: 0 });
    await project({ title: "Theirs", userId: OTHER });
  };
  const left = async () => {
    const [theirs] = await db.select().from(userProjects).where(eq(userProjects.userId, OTHER));
    return `${marks(await stored())}, theirs: ${theirs.mailInInput}`;
  };
  const [HELD, AS_THEY_WERE] = [1, null].map((mark) => `Clean: 0, Finished: ${mark}, Garden shed plans: ${mark}, theirs: null`);
  for (const [what, mail, none, go] of ways) {
    for (const [last, had] of [[mail, true], [none, false]] as const) {
      await start();
      await last();
      await plant();
      const found = await askMail(USER)();
      await go();
      const [now, still] = [await left(), await askMail(USER)()];
      t.check(`${what}, ${had ? "the last mail there was" : "with no mail to it"}: the unmarked ones are ${had ? "marked 1" : "left as they are"}`,
        now === (had ? HELD : AS_THEY_WERE) && found === had && still === had, `${now}, mail before: ${found}, after: ${still}`);
    }
    // Nothing the owner deletes may fail for this, and a 1 that is wrong goes with the next run that finds the project again.
    for (const [which, way, table] of [["the check for mail", "selectDistinct", undefined], ["the look for unmarked ones", "select", userProjects]] as const) {
      await start();
      await mail();
      await plant();
      const failed = await away(way, () => go().then(() => "", String), table);
      const gone = (await Promise.all([emailEvents, interactions, reminders, events].map((of) => db.select().from(of).where(eq(of.userId, USER))))).every((rows) => !rows.length);
      t.check(`  ${which} fails: it goes through all the same, and they are marked 1`, !failed && gone && (await left()) === HELD, `${failed} ${gone} ${await left()}`);
    }
    await start();
    await mail();
    await plant();
    const failed = await away("update", () => go().then(() => "", String), userProjects);
    t.check("  so does one where the mark can't be written", !failed && (await left()) === AS_THEY_WERE, `${failed} ${await left()}`);
  }

  const asks = async (only: Parameters<typeof purgeUserData>[1]) => {
    await start();
    await mailEvent();
    await project();
    startQueryCount({ captureText: true });
    await purgeUserData(USER, only);
    stopQueryCount();
    const queries = capturedQueries();
    return [queries.filter((q) => /"mail_in_input" is null/.test(q)).length, asksOfMail(), (await stored()).length].join();
  };
  t.check("a purge that leaves the projects asks once, before its first step", (await asks({ only: ["reminders", "tags", "events"] })) === "2,1,1", await asks({ only: ["reminders", "tags", "events"] }));
  for (const [what, only] of [["insights", { only: ["insights"] }], ["people, which takes them along", { only: ["contacts"] }], ["everything", {}]] as const)
    t.check(`  one of ${what} deletes them, and doesn't ask`, (await asks(only as Parameters<typeof purgeUserData>[1])) === "0,0,0", await asks(only as Parameters<typeof purgeUserData>[1]));
}

async function main() {
  await whatIsSettled();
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

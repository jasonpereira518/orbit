/**
 * The contact brief's deterministic parts — recent discussions and staleness — must work
 * with no AI key at all, and the store path must write them even when the model call fails.
 * Writes to local PGlite. Stop the worktree dev server first.
 * Run: npx tsx scripts/smoke-contact-brief.ts
 */
import "./smoke/_env";
process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke-brief";
process.env.CLERK_SECRET_KEY ||= "sk_test_smoke-brief";
// Force the no-key fallback path: local dev may carry provider keys in .env.local.
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;

import { and, eq } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  contactBriefs,
  contactCareerMoves,
  contactChanges,
  contactExperiences,
  contactOpportunities,
  contacts,
  contactTags,
  events,
  interactions,
  radarOpportunities,
  relationshipDigests,
  reminders,
  tags,
  userGoals,
  userSettings,
} from "../src/db/schema";
import { syncActionItems } from "../src/lib/action-items";
import { descriptionsHeldBack } from "../src/lib/assistants/share-data";
import { mergeContacts, unmergeContacts } from "../src/lib/contact-merge";
import { updateContactForUser } from "../src/lib/contact-writes";
import { SKIP_GATE_TUNING } from "../src/lib/decisions/catalog";
import type { Engines } from "../src/lib/decisions/engine";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { checker } from "./smoke/check";
import { buildRecentDiscussions, clampStanding, generateAndStoreContactBrief, getContactBrief, goalFitOutOfDate, isBriefStale, sanitizeGoalFit } from "../src/lib/contact-brief";
import { ensureUserSettings } from "../src/lib/user-settings";
import { encrypt } from "../src/lib/crypto";

const USER = "smoke-brief-user";
function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

// --- pure ---
{
  const rows = Array.from({ length: 7 }, (_, i) => ({
    id: `i${i}`,
    interactionDate: new Date(2026, 7, 20 - i, 12),
    interactionType: "meeting_note",
    aiSummary: i === 0 ? null : `Summary ${i}. Second sentence that must not appear.`,
    rawNotes: i === 0 ? "Raw first line about the deck\nsecond line" : null,
  }));
  const recent = buildRecentDiscussions(rows);
  check("limited to 5", recent.length === 5);
  check("newest first", recent[0].dateIso === "2026-08-20" && recent[4].dateIso === "2026-08-16");
  check("first sentence of aiSummary", recent[1].line === "Summary 1.");
  check("falls back to first line of rawNotes", recent[0].line === "Raw first line about the deck");
  const empty = buildRecentDiscussions([{ id: "x", interactionDate: new Date(), interactionType: "note", aiSummary: null, rawNotes: "   " }]);
  check("blank interactions dropped", empty.length === 0);
  const long = buildRecentDiscussions([{ id: "x", interactionDate: new Date(), interactionType: "note", aiSummary: null, rawNotes: "a".repeat(300) }]);
  check("line capped at 120 chars", long[0].line.length <= 121);
}
{
  const t0 = new Date(2026, 8, 1, 12);
  const t1 = new Date(2026, 8, 2, 12);
  check("no brief → stale", isBriefStale(null, t0));
  check("brief older than last interaction → stale", isBriefStale({ generatedAt: t0 }, t1));
  check("brief newer → fresh", !isBriefStale({ generatedAt: t1 }, t0));
  check("no interactions → fresh", !isBriefStale({ generatedAt: t0 }, null));

  // Calendar sync logs meetings up to 60 days ahead as interactions, and last_interaction_at
  // only widens. A future meeting must not make every page view regenerate the brief.
  const now = new Date(2026, 8, 19, 12);
  const nextMonth = new Date(2026, 9, 19, 12);
  check("a future meeting does not make a fresh brief stale", !isBriefStale({ generatedAt: new Date(2026, 8, 19, 9) }, nextMonth, now));
  check("…but a day-old brief is re-checked", isBriefStale({ generatedAt: new Date(2026, 8, 18, 9) }, nextMonth, now));
  check("once the meeting has happened, an older brief is stale", isBriefStale({ generatedAt: now }, new Date(2026, 8, 20, 12), new Date(2026, 8, 21, 12)));
}
{
  check("overlong standing is truncated, not rejected", clampStanding("x".repeat(700)).length === 600);
}
{
  const goals = [{ id: "g1" }, { id: "g2" }];
  const items = sanitizeGoalFit(
    [
      { goal_id: "g1", why: "  Runs infra   at Stripe.  " },
      { goal_id: "g1", why: "A duplicate of the same goal." },
      { goal_id: "not-shown", why: "A goal that was never in the prompt." },
      { goal_id: "g2", why: "   " },
    ],
    goals
  );
  check("goal fit keeps only shown goals, once, with a reason", items.length === 1 && items[0].goalId === "g1");
  check("  and collapses whitespace in the reason", items[0].why === "Runs infra at Stripe.");
  check("a missing goal_fit is an empty list, not a crash", sanitizeGoalFit(null, goals).length === 0);
  check("no goals → a fit is never out of date", !goalFitOutOfDate([], null));
  check("a brief never judged against goals is out of date", goalFitOutOfDate(goals, null));
  check("a fit that saw every goal is current", !goalFitOutOfDate(goals, { judged: ["g1", "g2"], items: [] }));
  check("a goal added since makes it out of date", goalFitOutOfDate([...goals, { id: "g3" }], { judged: ["g1", "g2"], items: [] }));
  check("a goal deleted since does not", !goalFitOutOfDate([{ id: "g1" }], { judged: ["g1", "g2"], items: [] }));
}

// A stand-in for Gemini, so the model path runs with no network: counts generateContent
// calls and answers with a well-formed brief. Embedding calls get a vector.
let modelCalls = 0;
let lastPrompt = "";
let lastBody = "";
// Runs inside the next model call, before it answers: a write landing while the model works.
let duringModel: (() => Promise<void>) | null = null;
// What the next calls answer instead of a brief: something no brief can be read from.
let modelBroken = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (/embedContent|batchEmbedContents/.test(url)) {
    return Response.json({ embeddings: [{ values: [0.1, 0.2, 0.3] }] });
  }
  if (/generativelanguage/.test(url)) {
    modelCalls += 1;
    lastBody = typeof init?.body === "string" ? init.body : "";
    try {
      const body = JSON.parse(String(init?.body ?? "{}"));
      lastPrompt = JSON.stringify(body.contents ?? []).replace(/\\n/g, "\n");
    } catch { lastPrompt = ""; }
    if (duringModel) { const run = duringModel; duringModel = null; await run(); }
    if (modelBroken) return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "{}" }] }, finishReason: "STOP" }] });
    const summary = lastPrompt.includes("Undo me") ? "She said: Undo me." : "You met Priya at the summit.";
    const brief: Record<string, unknown> = { summary, standing: "Nothing is open.", next_step: null };
    // Answer the way a sloppy model would when goals are in the prompt: one real goal, the
    // same goal twice, and one id that was never offered.
    const shown = [...lastBody.matchAll(/- ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) — /g)].map((m) => m[1]);
    if (shown.length) {
      brief.goal_fit = [
        { goal_id: shown[0], why: "Runs infra at Larkspur, where you want an intro." },
        { goal_id: shown[0], why: "Same goal again." },
        { goal_id: "00000000-0000-0000-0000-000000000000", why: "A goal that does not exist." },
      ];
    }
    return Response.json({
      candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(brief) }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 800, candidatesTokenCount: 60 },
    });
  }
  return realFetch(input, init);
}) as typeof fetch;

async function modelPath() {
  const db = await getDb();
  const user = `${USER}-model`;
  await db.delete(contacts).where(eq(contacts.userId, user));
  await db.delete(userSettings).where(eq(userSettings.userId, user));
  await db.insert(userSettings).values({
    userId: user, aiProvider: "gemini", aiModel: "gemini-3.5-flash", geminiApiKeyEncrypted: encrypt("smoke-brief-fake-key"),
  });
  const [c] = await db.insert(contacts).values({ userId: user, fullName: "Priya Raman", company: "Larkspur", title: "PM" }).returning();
  await db.insert(interactions).values({
    userId: user, contactId: c.id, interactionType: "meeting_note", interactionDate: new Date(2026, 8, 1, 12), aiSummary: "Met at the summit.",
  });

  console.log("\nWith a model: an unchanged brief is never paid for twice");
  await generateAndStoreContactBrief(user, c.id);
  const first = await getContactBrief(user, c.id);
  check("the first brief calls the model", modelCalls === 1, String(modelCalls));
  check("  and remembers what it was asked", Boolean(first?.inputHash) && first?.model === "gemini-3.5-flash");

  await new Promise((r) => setTimeout(r, 5));
  const again = await generateAndStoreContactBrief(user, c.id);
  const second = await getContactBrief(user, c.id);
  check("the same inputs again → no model call", modelCalls === 1, String(modelCalls));
  check("  the brief on file is returned", again?.standing === "Nothing is open.");
  check("  and marked current, so the page stops asking", second!.generatedAt.getTime() > first!.generatedAt.getTime());

  await db.insert(interactions).values({
    userId: user, contactId: c.id, interactionType: "note", interactionDate: new Date(2026, 8, 10, 12), rawNotes: "She offered an intro to her CTO.",
  });
  await generateAndStoreContactBrief(user, c.id);
  check("a new interaction → the model is asked again", modelCalls === 2, String(modelCalls));

  await generateAndStoreContactBrief(user, c.id, { force: true });
  check("an explicit regenerate always asks", modelCalls === 3, String(modelCalls));

  console.log("\nA note undone while the brief is being written never lands in it");
  const [undone] = await db.insert(interactions).values({
    userId: user, contactId: c.id, interactionType: "note", interactionDate: new Date(2026, 8, 20, 12), rawNotes: "Undo me",
  }).returning();
  duringModel = () => db.delete(interactions).where(eq(interactions.id, undone.id)).then(() => undefined);
  await generateAndStoreContactBrief(user, c.id);
  const afterRace = await db.query.contacts.findFirst({ where: eq(contacts.id, c.id), columns: { aiSummary: true } });
  const raceBrief = await getContactBrief(user, c.id);
  check("the model was shown the note", modelCalls === 4, String(modelCalls));
  check("  but the summary written from it is not stored", !afterRace?.aiSummary?.includes("Undo me"), afterRace?.aiSummary ?? "");
  check("  nor the brief built on it", raceBrief?.basisInteractionId !== undone.id);

  // KNOW-10: a name and nothing else gives the model nothing to say. Even a click on Refresh
  // must not pay for "You have a contact record for X but no details".
  const [bare] = await db.insert(contacts).values({ userId: user, fullName: "Minimal Person" }).returning();
  const bareOut = await generateAndStoreContactBrief(user, bare.id, { force: true });
  check("a contact with nothing on file → no model call, even when asked", modelCalls === 4, String(modelCalls));
  check("  and says what to add instead", /how you met|log a note/i.test(bareOut?.aiError ?? ""), String(bareOut?.aiError));

  // The digest replaces raw chat messages in the prompt; meetings stay.
  console.log("\nWith a digest: the brief reads it instead of the raw messages");
  const [d] = await db.insert(contacts).values({ userId: user, fullName: "Dana Whitfield", company: "Acme" }).returning();
  await db.insert(interactions).values([
    ...Array.from({ length: 30 }, (_, i) => ({
      userId: user, contactId: d.id, interactionType: "linkedin_message", interactionDate: new Date(2026, 8, 20 - (i % 15), 12, i), rawNotes: `chatline ${i}`,
    })),
    { userId: user, contactId: d.id, interactionType: "meeting", interactionDate: new Date(2026, 7, 1, 12), aiSummary: "Coffee at the office." },
  ]);
  await db.insert(relationshipDigests).values({
    contactId: d.id, userId: user, whatTheyDo: "Founder at Acme", summary: "Met at SaaStr; discussing a seed round.",
    openThreads: [{ key: "k1", text: "Send the deck", owedBy: "me", sinceIso: "2026-09-01", interactionId: "00000000-0000-0000-0000-000000000000", excerpt: "x" }],
  });
  await generateAndStoreContactBrief(user, d.id, { force: true });
  check("the prompt carries the digest", lastPrompt.includes("Conversation digest:") && lastPrompt.includes("Founder at Acme"));
  check("  and its open thread", lastPrompt.includes("Send the deck"));
  check("  raw messages are replaced", !lastPrompt.includes("· linkedin_message]") && !lastPrompt.includes("chatline"));
  check("  a meeting is kept", lastPrompt.includes("· meeting]"));
  const stored = await getContactBrief(user, d.id);
  check("  stored recent discussions still include a chat line", stored!.recentDiscussions.some((r) => r.line.startsWith("chatline")));

  await db.delete(contacts).where(eq(contacts.userId, user));
  await db.delete(userSettings).where(eq(userSettings.userId, user));
}

// --- DB, no AI key ---
async function goalFitPath() {
  const db = await getDb();
  const user = `${USER}-goals`;
  await db.delete(contacts).where(eq(contacts.userId, user));
  await db.delete(userGoals).where(eq(userGoals.userId, user));
  await db.delete(userSettings).where(eq(userSettings.userId, user));
  await db.insert(userSettings).values({
    userId: user, aiProvider: "gemini", aiModel: "gemini-3.5-flash", geminiApiKeyEncrypted: encrypt("smoke-brief-fake-key"),
  });
  const [c] = await db.insert(contacts).values({ userId: user, fullName: "Priya Raman", company: "Larkspur", title: "Infra lead" }).returning();
  await db.insert(interactions).values({
    userId: user, contactId: c.id, interactionType: "meeting_note", interactionDate: new Date(2026, 8, 1, 12), aiSummary: "Met at the summit.",
  });

  console.log("\nGoal fit: judged against the user's goals, and only when they have any");
  const before = modelCalls;
  await generateAndStoreContactBrief(user, c.id);
  const plain = await getContactBrief(user, c.id);
  check("no goals → the prompt does not ask for goal_fit", modelCalls === before + 1 && !lastBody.includes("goal_fit"));
  check("  and nothing was judged, so goalFit is null", plain!.goalFit === null);

  const [gA, gB] = await db
    .insert(userGoals)
    .values([
      { userId: user, text: "Get an intro to a Stripe infra lead", createdAt: new Date(2026, 8, 20) },
      { userId: user, text: "Find a seed investor", createdAt: new Date(2026, 8, 21) },
    ])
    .returning();
  await generateAndStoreContactBrief(user, c.id);
  check("adding goals → the brief is asked again (its inputs changed)", modelCalls === before + 2, String(modelCalls - before));
  check("  and the prompt now asks for goal_fit", lastBody.includes("goal_fit"));
  const fit = (await getContactBrief(user, c.id))!.goalFit;
  check("the fit records every goal it looked at", fit?.judged.length === 2 && fit.judged.includes(gA.id) && fit.judged.includes(gB.id));
  check("  and keeps only the one real, unrepeated goal", fit?.items.length === 1 && fit.items[0].why.startsWith("Runs infra"));

  await generateAndStoreContactBrief(user, c.id);
  check("the same goals and inputs → no model call", modelCalls === before + 2, String(modelCalls - before));

  await db.insert(interactions).values([3, 9].map((n) => ({
    userId: user, contactId: c.id, interactionType: "meeting", source: "calendar_sync",
    interactionDate: new Date(Date.now() + n * 86_400_000), aiSummary: `Booked sync in ${n} days.`,
  })));
  await generateAndStoreContactBrief(user, c.id);
  check("the prompt says the next meeting is booked, not that it happened",
    /booked, has not happened yet\] Booked sync in 3 days/.test(lastBody) && !lastBody.includes("Booked sync in 9 days"), lastBody.match(/.{60}Booked sync in 3.{20}/)?.[0]);
  await db.delete(interactions).where(and(eq(interactions.contactId, c.id), eq(interactions.source, "calendar_sync")));
  modelCalls = before + 2;

  const [gC] = await db.insert(userGoals).values({ userId: user, text: "Hire a founding designer", createdAt: new Date(2026, 8, 22) }).returning();
  check("a goal added after the fit → it reads as out of date",
    goalFitOutOfDate([gA, gB, gC], (await getContactBrief(user, c.id))!.goalFit));
  await generateAndStoreContactBrief(user, c.id);
  check("  and the next brief is re-judged even though nothing else changed", modelCalls === before + 3, String(modelCalls - before));
  const refit = (await getContactBrief(user, c.id))!.goalFit;
  check("  after which every goal, the new one included, has been judged", refit?.judged.includes(gC.id) === true);
  check("  and it is current again", !goalFitOutOfDate([gA, gB, gC], refit));

  await db.delete(contacts).where(eq(contacts.userId, user));
  await db.delete(userGoals).where(eq(userGoals.userId, user));
  await db.delete(userSettings).where(eq(userSettings.userId, user));
}

// --- what mail leaves on a person, and what a description may be written from ---

const MAILED = `${USER}-mail`;
const t = checker();
/** `t.check`, with what was found printed only where it is wrong. */
const expect = (label: string, ok: boolean, found = "") => t.check(label, ok, ok ? "" : found);
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
const NOWHERE = "00000000-0000-4000-8000-000000000000";

async function person(fields: Partial<typeof contacts.$inferInsert> = {}) {
  const db = await getDb();
  const [row] = await db.insert(contacts).values({ userId: MAILED, fullName: "Mira Okafor", ...fields }).returning();
  return row.id;
}
async function conversation(contactId: string, values: Partial<typeof interactions.$inferInsert>) {
  const db = await getDb();
  const [row] = await db
    .insert(interactions)
    .values({ userId: MAILED, contactId, interactionType: "note", interactionDate: daysAgo(3), ...values })
    .returning();
  return row.id;
}
const email = (contactId: string, mark: string, values: Partial<typeof interactions.$inferInsert> = {}) =>
  conversation(contactId, { interactionType: "email", source: "gmail_activity", aiSummary: mark, ...values });
async function eventFoundByEmail(title: string) {
  const db = await getDb();
  const [row] = await db.insert(events).values({ userId: MAILED, title, startsAt: daysAgo(4), discoveredVia: "gmail" }).returning();
  return row.id;
}
/** The shape `email-intel/reminders.ts` writes. */
const mailReminder = (contactId: string, title: string, values: Partial<typeof reminders.$inferInsert> = {}) => ({
  userId: MAILED, contactId, title, dueDate: daysAgo(-2), createdBy: "ai", reminderType: "ai_suggested", origin: "implied" as const, itemHash: crypto.randomUUID(), ...values,
});
/** Someone else, so a row about them is no sign on the person asked about. */
const bystander = () => person({ fullName: "Someone Else" });

/** Each thing that can say mail is behind what Orbit knows of a person, on its own. */
const SIGNS: Record<string, (contactId: string, mark: string) => Promise<unknown>> = {
  "an email": (id, mark) => email(id, mark),
  "an email from a source Orbit doesn't know": (id, mark) => email(id, mark, { source: "some_new_sync" }),
  "a reply sent from Orbit": (id, mark) => email(id, `Emailed: Re: ${mark}`, { source: "email_send", direction: "out" }),
  "an email to a recruiter": (id, mark) => email(id, `Emailed: ${mark}`, { source: "recruiter_send", externalId: "email-send:1:3", direction: "out" }),
  "a send whose line was written again": (id, mark) => email(id, `Told them ${mark} is fine`, { source: "follow_up", externalId: "email-send:1:2", direction: "out" }),
  "an assistant's draft the owner approved, without a line": (id, mark) =>
    email(id, "", { source: "mcp", externalId: "mcp:send:1", direction: "out", aiSummary: null, rawNotes: `Re: ${mark}\n\n${mark}` }),
  "a to-do from a reply": async (id, mark) => syncActionItems(MAILED, await email(await bystander(), "Emailed: Re: x", { source: "email_send", direction: "out" }), id, [mark]),
  "an event found by email": async (id, mark) =>
    conversation(id, { interactionType: "meeting", source: "event", externalId: `evt:${await eventFoundByEmail(mark)}:${id}`, aiSummary: mark }),
  "an event no longer on file": (id, mark) => conversation(id, { interactionType: "meeting", source: "event", externalId: `evt:${NOWHERE}:${id}`, aiSummary: mark }),
  "a booked meeting from such an event": async (id, mark) =>
    conversation(id, { interactionType: "meeting", source: "event", externalId: `evt:${await eventFoundByEmail(mark)}:${id}`, aiSummary: mark, interactionDate: daysAgo(-3) }),
  "a reminder from an email": async (id, mark) => (await getDb()).insert(reminders).values(mailReminder(id, mark)),
  "one from an email, done since": async (id, mark) => (await getDb()).insert(reminders).values(mailReminder(id, mark, { status: "completed" })),
  "an opportunity from an email": async (id, mark) => {
    const source = await email(await bystander(), "about someone else");
    await (await getDb()).insert(contactOpportunities).values({ userId: MAILED, contactId: id, kind: "referral", label: mark, sourceExcerpt: mark, sourceInteractionId: source, createdBy: "ai" });
  },
  "one from an email, closed since": async (id, mark) => {
    const source = await email(await bystander(), "about someone else");
    await (await getDb()).insert(contactOpportunities).values({ userId: MAILED, contactId: id, kind: "referral", label: mark, sourceInteractionId: source, createdBy: "ai", status: "landed" });
  },
  "an opportunity that can't be traced": async (id, mark) =>
    (await getDb()).insert(contactOpportunities).values({ userId: MAILED, contactId: id, kind: "referral", label: mark, itemHash: crypto.randomUUID(), createdBy: "ai" }),
  "a to-do from an email": async (id, mark) => syncActionItems(MAILED, await email(await bystander(), "about someone else"), id, [mark]),
  "a title read in a signature": (id, mark) => bySignature(id, { title: mark }),
  "a signature's title typed over since": async (id) => {
    await bySignature(id, { title: "Old title" });
    await updateContactForUser(MAILED, id, { title: "Potter" }, { ...QUIETLY, by: "user" });
  },
  "a phone number read in a signature": (id) => bySignature(id, { phone: "+15550100" }),
  "a change that doesn't say who made it": async (id) =>
    (await getDb()).insert(contactChanges).values({ userId: MAILED, contactId: id, field: "title", before: null, after: "Old title", source: null }),
  "someone who came out of the mailbox": async (id, mark) =>
    (await getDb()).update(contacts).set({ source: "email_intel", company: mark, title: mark, location: mark, industry: mark }).where(eq(contacts.id, id)),
};
const QUIETLY = { skipRevalidate: true, skipEmbedding: true, skipSummary: true } as const;
const bySignature = (id: string, fields: { title?: string; phone?: string }) => updateContactForUser(MAILED, id, fields, { ...QUIETLY, by: "signature" });

/** A description from before Orbit marked them. */
async function unmarked(contactId: string, values: Partial<typeof contactBriefs.$inferInsert> = {}) {
  const db = await getDb();
  const old = { standing: "OLD TEXT", nextStep: null, model: "gemini-3.5-flash", inputHash: "x", mailFree: null, recentDiscussions: [], basisInteractionId: null, ...values };
  await db.insert(contactBriefs).values({ contactId, userId: MAILED, ...old }).onConflictDoUpdate({ target: contactBriefs.contactId, set: old });
  await db.update(contacts).set({ aiSummary: "OLD TEXT" }).where(eq(contacts.id, contactId));
}
const isHeld = async (contactId: string) => (await descriptionsHeldBack(MAILED, [contactId])).has(contactId);
const onFile = async (contactId: string) => (await getContactBrief(MAILED, contactId))!;
/** Runs the writer and says how often it asked the model. */
async function rewrite(contactId: string, options?: Parameters<typeof generateAndStoreContactBrief>[2]) {
  const before = modelCalls;
  lastPrompt = "";
  await generateAndStoreContactBrief(MAILED, contactId, { meter: false, ...options });
  return modelCalls - before;
}

async function clearMailed() {
  const db = await getDb();
  await db.delete(contacts).where(eq(contacts.userId, MAILED));
  await db.delete(events).where(eq(events.userId, MAILED));
  await db.delete(tags).where(eq(tags.userId, MAILED));
  await db.delete(userGoals).where(eq(userGoals.userId, MAILED));
  await db.delete(radarOpportunities).where(eq(radarOpportunities.userId, MAILED));
  await db.delete(userSettings).where(eq(userSettings.userId, MAILED));
}

/**
 * What `input_hash` was for these two people on the commit before descriptions were written
 * without mail. If one changes, every description on file is written again at the owner's cost:
 * put the prompt back, or be sure that is wanted and record the new value.
 * The email they were sent here has had Orbit's own line since, and both were read again before replies were held.
 */
const HASHES_BEFORE = { full: "8e095e955fe077a58a138eb8d1384275ad8952ad25a716926488376bba2649bd", digest: "286ba66c4f32a085a4da8ebef51febd2f892cc88e1959e33ec56f7675c4f723f" };

/** Someone with something in every part of the prompt, and nothing from mail. */
async function neverMailed(withDigest: boolean, notes = "Climbs on Tuesdays.") {
  const db = await getDb();
  const at = (day: string) => new Date(`${day}T12:00:00Z`);
  const stamp = (s: "user" | "job_move" | "linkedin_export") => ({ s, at: "2026-08-01T00:00:00.000Z" });
  const id = await person({
    fullName: "Noor Haddad", preferredName: "Noor", title: "Staff PM", company: "Ramp", location: "Austin", industry: "Fintech", source: "linkedin",
    metContext: "conference", dateMet: at("2020-05-04"), howMet: "Shared a table", notes, keyFacts: ["Two kids", "Speaks Arabic"],
    fieldSources: { company: stamp("job_move"), title: stamp("user"), location: stamp("linkedin_export") },
  });
  const [tag] = await db.insert(tags).values({ userId: MAILED, name: withDigest ? "Alumni" : "Climbing" }).returning();
  await db.insert(contactTags).values({ contactId: id, tagId: tag.id });
  await db.insert(contactExperiences).values({
    userId: MAILED, contactId: id, kind: "role", organization: "Ramp", organizationNormalized: "ramp", title: "Staff PM", isCurrent: true, source: "extension",
  });
  await db.insert(contactCareerMoves).values({ userId: MAILED, contactId: id, kind: "joined", fromOrg: "Stripe", toOrg: "Ramp", toTitle: "Staff PM", source: "web", dedupeKey: "ramp" });
  const move = "Joined Ramp as Staff PM (from Stripe)";
  await conversation(id, { interactionType: "job_change", source: "ai_derived", interactionDate: at("2026-08-02"), aiSummary: move, rawNotes: move });
  const note = await conversation(id, { source: "capture", interactionDate: at("2026-08-01"), aiSummary: "Talked about hiring." });
  await conversation(id, { interactionType: "email", source: "email_send", direction: "out", interactionDate: at("2026-07-30"), aiSummary: "Emailed: The deck" });
  await conversation(id, { interactionType: "meeting", source: "google_calendar", interactionDate: at("2026-07-28"), aiSummary: "Coffee." });
  await conversation(id, { interactionType: "message", source: "whatsapp", direction: "in", interactionDate: at("2026-07-20"), rawNotes: "See you there" });
  const linkedin = await conversation(id, { interactionType: "linkedin_message", source: "linkedin_messages", direction: "in", interactionDate: at("2026-07-10"), rawNotes: "Happy to help" });
  await conversation(id, { interactionType: "meeting", source: "calendar_sync", interactionDate: at("2099-01-05"), aiSummary: "Planning." });
  await syncActionItems(MAILED, note, id, ["Send the reading list"]);
  await syncActionItems(MAILED, linkedin, id, ["Ask about the panel"]);
  await db.insert(contactOpportunities).values([
    { userId: MAILED, contactId: id, kind: "referral", label: "a referral at Ramp", sourceInteractionId: note, sourceExcerpt: "I can refer you", createdBy: "ai", dueDate: at("2026-09-01") },
    { userId: MAILED, contactId: id, kind: "collaboration", label: "write a post together", createdBy: "user" },
  ]);
  await db.insert(reminders).values({ userId: MAILED, contactId: id, title: "Bring the book back", dueDate: at("2026-09-03") });
  if (withDigest)
    await db.insert(relationshipDigests).values({
      contactId: id, userId: MAILED, whatTheyDo: "PM at Ramp", workingOn: "A launch", summary: "Trading notes on hiring.", topics: [{ label: "Hiring", lastDiscussedAt: "2026-07-20" }],
      openThreads: [{ key: "k1", text: "Send the deck", owedBy: "me", sinceIso: "2026-07-20", interactionId: NOWHERE, excerpt: "x" }],
    });
  return id;
}

async function mailPath() {
  const db = await getDb();
  await clearMailed();
  await db.insert(userSettings).values({ userId: MAILED, aiProvider: "gemini", aiModel: "gemini-3.5-flash", geminiApiKeyEncrypted: encrypt("smoke-brief-fake-key") });
  await db.insert(userGoals).values({ id: "11111111-1111-4111-8111-111111111111", userId: MAILED, text: "Meet fintech PMs", createdAt: new Date("2026-08-01T12:00:00Z") });

  console.log("\nSomeone Orbit has read no mail about is asked about in the same words as before");
  for (const kind of ["full", "digest"] as const) {
    const id = await neverMailed(kind === "digest");
    await rewrite(id);
    const first = await onFile(id);
    expect(`${kind}: the hash is what it was`, first.inputHash === HASHES_BEFORE[kind], String(first.inputHash));
    expect("  with the old employer and every open item in the prompt",
      ["(from Stripe)", "Send the reading list", "Ask about the panel", "a referral at Ramp", "Bring the book back", "Emailed: The deck"].every((s) => lastPrompt.includes(s)), lastPrompt);
    await unmarked(id, { inputHash: first.inputHash });
    expect("  and one on file from before is marked without asking the model", (await rewrite(id)) === 0 && (await onFile(id)).mailFree === 1 && (await onFile(id)).standing === "OLD TEXT");
  }

  {
    const id = await neverMailed(false);
    const { mergeId } = await mergeContacts(MAILED, id, await person({ fullName: "Noor Haddad" }));
    await rewrite(id);
    expect("nor does being kept in a merge change the words", (await onFile(id)).inputHash === HASHES_BEFORE.full && lastPrompt.includes("(from Stripe)"), lastPrompt);
    await unmergeContacts(MAILED, mergeId);
    await unmarked(id);
    expect("  or having one undone, but an old text is written again", (await descriptionsHeldBack(MAILED, [id])).size === 1 && (await rewrite(id)) > 0);
    expect("  in the same words", (await onFile(id)).inputHash === HASHES_BEFORE.full && lastPrompt.includes("(from Stripe)"), lastPrompt);
    expect("  and is shared then", (await descriptionsHeldBack(MAILED, [id])).size === 0);
  }

  console.log("\nA find's reason in the notes, which is the AI's");
  {
    const WHY = "FIND-REASON: they both race kites";
    await db.insert(radarOpportunities).values({ userId: MAILED, kind: "person", title: "Noor Haddad", why: WHY, dedupeKey: "noor", status: "saved" });
    const withReason = `${WHY}\n\nClimbs on Tuesdays.`;
    const hashOf = async (notes: string) => {
      const id = await neverMailed(false, notes);
      await rewrite(id);
      const { inputHash, mailFree } = await onFile(id);
      return { id, inputHash, mailFree, reason: lastPrompt.includes("FIND-REASON"), own: lastPrompt.includes("Climbs on Tuesdays.") };
    };
    const clean = await hashOf(withReason);
    expect("with no mail on the account it is in the prompt", clean.reason && clean.own, lastPrompt);
    await unmarked(clean.id, { inputHash: clean.inputHash });
    expect("  and an old text written from it isn't held, or written again", !(await isHeld(clean.id)) && (await rewrite(clean.id)) === 0 && (await onFile(clean.id)).mailFree === 1);
    await unmarked(clean.id, { inputHash: HASHES_BEFORE.full });
    expect("  and notes without one are asked about as before", (await hashOf("Climbs on Tuesdays.")).inputHash === HASHES_BEFORE.full);
    const mailed = await bystander();
    await email(mailed, "about someone else");
    const cut = await hashOf(withReason);
    expect("once there is mail on it, about anyone, the reason is left out and the owner's own words stay", !cut.reason && cut.own && cut.mailFree === 1, lastPrompt);
    expect("  which leaves the same words as notes that never had it", cut.inputHash === HASHES_BEFORE.full, String(cut.inputHash));
    expect("  and notes without one are still asked about as before", (await hashOf("Climbs on Tuesdays.")).inputHash === HASHES_BEFORE.full);
    // The hash is the one a new text has, so only what the notes hold says the old one may repeat it.
    expect("  an old text that may repeat it is held, and written again though its hash matches", (await isHeld(clean.id)) && (await rewrite(clean.id)) === 1 && (await onFile(clean.id)).standing === "Nothing is open.");
    expect("  in the same words as ever, and is marked and shared then", (await onFile(clean.id)).inputHash === HASHES_BEFORE.full && (await onFile(clean.id)).mailFree === 1 && !(await isHeld(clean.id)), lastPrompt);
    const found = (await hashOf("Climbs on Tuesdays.")).id;
    await unmarked(found, { inputHash: HASHES_BEFORE.full });
    expect("  one about someone Orbit knew before isn't", !(await isHeld(found)) && (await rewrite(found)) === 0);
    await db.update(contacts).set({ source: "radar" }).where(eq(contacts.id, found));
    await unmarked(found, { inputHash: HASHES_BEFORE.full });
    expect("  one about someone saved from a find is, whatever their notes say now", (await isHeld(found)) && (await rewrite(found)) === 1);
    expect("    and it is in the same words as well", (await onFile(found)).inputHash === HASHES_BEFORE.full && lastPrompt.includes("(from Stripe)"), lastPrompt);
    const only = await person({ notes: WHY });
    expect("  with nothing else to write from, nothing is asked", (await rewrite(only, { force: true })) === 0 && !(await getContactBrief(MAILED, only)));
    const alone = await person({ company: "Larkspur", notes: withReason });
    modelBroken = true;
    await rewrite(alone);
    modelBroken = false;
    const { aiSummary } = (await db.query.contacts.findFirst({ where: eq(contacts.id, alone) }))!;
    expect("  the one written without AI leaves it out too", Boolean(aiSummary?.includes("Climbs on Tuesdays.")) && !aiSummary!.includes("FIND-REASON"), String(aiSummary));
    await db.delete(contacts).where(eq(contacts.id, mailed));
    await db.delete(radarOpportunities).where(eq(radarOpportunities.userId, MAILED));
  }

  console.log("\nEach thing mail can leave on a person");
  for (const [sign, plant] of Object.entries(SIGNS)) {
    const id = await person({ company: "Larkspur" });
    await conversation(id, { source: "capture", aiSummary: "Talked about pottery." });
    await unmarked(id);
    expect(`${sign}: not held before it`, !(await isHeld(id)));
    await plant(id, "MAIL-MARKER");
    expect("  held with it", await isHeld(id));
    const asked = await rewrite(id, { force: true });
    expect("  its words are not in the prompt, and the person's own note is", asked === 1 && !lastPrompt.includes("MAIL-MARKER") && lastPrompt.includes("pottery"), lastPrompt);
    const written = await onFile(id);
    expect("  what is written then is marked, and shared", written.mailFree === 1 && !(await isHeld(id)));
    await unmarked(id, { inputHash: written.inputHash });
    expect("  an old text is written again even under the same hash", (await rewrite(id)) === 1 && (await onFile(id)).standing === "Nothing is open." && (await onFile(id)).mailFree === 1);
  }

  console.log("\nMail doesn't push the rest out, and the app keeps its own list");
  {
    const id = await person();
    await conversation(id, { source: "capture", aiSummary: "Talked about pottery.", interactionDate: daysAgo(60) });
    let newest = "";
    for (let i = 25; i > 0; i--) newest = await email(id, `MAIL-MARKER ${i}`, { interactionDate: daysAgo(i) });
    // Told apart from those only by its id.
    await email(id, "Emailed: The glaze recipe", { externalId: "email-send:1", direction: "out", interactionDate: daysAgo(59) });
    await db.insert(reminders).values([
      ...Array.from({ length: 10 }, (_, i) => mailReminder(id, `MAIL-MARKER due ${i}`)),
      { userId: MAILED, contactId: id, title: "Lend the kiln", dueDate: daysAgo(-30) },
    ]);
    const source = await email(await bystander(), "about someone else");
    await db.insert(contactOpportunities).values([
      ...Array.from({ length: 10 }, (_, i) => ({ userId: MAILED, contactId: id, kind: "referral" as const, label: `MAIL-MARKER ${i}`, sourceInteractionId: source, createdBy: "ai" as const, dueDate: daysAgo(-1) })),
      { userId: MAILED, contactId: id, kind: "collaboration", label: "a shared studio", createdBy: "user", dueDate: daysAgo(-90) },
    ]);
    await syncActionItems(MAILED, source, id, Array.from({ length: 10 }, (_, i) => `MAIL-MARKER do ${i}`));
    await syncActionItems(MAILED, await conversation(id, { source: "capture", interactionDate: daysAgo(61) }), id, ["Buy clay"]);
    await SIGNS["a booked meeting from such an event"](id, "MAIL-MARKER booked");
    await conversation(id, { interactionType: "meeting", source: "calendar_sync", aiSummary: "Studio visit.", interactionDate: daysAgo(-5) });
    await rewrite(id);
    expect("a note, an email of the person's own, a reminder, an opportunity, a to-do and the next meeting behind them are all still there",
      ["pottery", "glaze recipe", "Lend the kiln", "a shared studio", "Buy clay", "booked, has not happened yet] Studio visit"].every((s) => lastPrompt.includes(s)) && !lastPrompt.includes("MAIL-MARKER"), lastPrompt);
    const stored = await onFile(id);
    expect("the stored discussions still list the newest emails", stored.basisInteractionId === newest && stored.recentDiscussions[0]?.line === "MAIL-MARKER 1", JSON.stringify(stored.recentDiscussions));
  }

  console.log("\nMail that arrives while a description is being written");
  {
    const id = await person({ company: "Larkspur" });
    await conversation(id, { source: "capture", aiSummary: "Talked about pottery." });
    // The digest is read after the list is, and before the conversations are. Patched on the
    // class, because `getDb` hands out a new object each time.
    const queries = Object.getPrototypeOf(db.query.relationshipDigests) as { findFirst: (...args: unknown[]) => PromiseLike<unknown> };
    const read = queries.findFirst;
    queries.findFirst = function (this: { table: unknown }, ...args) {
      if (this.table !== relationshipDigests) return read.apply(this, args);
      return SIGNS["an opportunity from an email"](id, "MAIL-MARKER saved")
        .then(() => email(id, "MAIL-MARKER late", { interactionDate: daysAgo(1) }))
        .then(() => email(id, "MAIL-MARKER booked", { interactionDate: daysAgo(-3) }))
        .then(() => read.apply(this, args));
    };
    try {
      await rewrite(id);
    } finally {
      queries.findFirst = read;
    }
    expect("stays out of it too", (await onFile(id)).recentDiscussions[0]?.line === "MAIL-MARKER late" && lastPrompt.includes("pottery") && !lastPrompt.includes("MAIL-MARKER"), lastPrompt);
  }

  console.log("\nA job move, once there is mail about the person");
  {
    const id = await neverMailed(false);
    await db.insert(contactCareerMoves).values({ userId: MAILED, contactId: id, kind: "left", fromOrg: "Brex", source: "web", dedupeKey: "left" });
    await conversation(id, { interactionType: "job_change", source: "ai_derived", aiSummary: "Moved to Ramp from Stripe, reworded", rawNotes: "Joined Ramp as Staff PM (from Stripe)" });
    await email(id, "MAIL-MARKER");
    await rewrite(id);
    expect("says where they went and not where from", lastPrompt.includes("Recent moves: Left their last job; Joined Ramp as Staff PM\n") || lastPrompt.includes("Joined Ramp as Staff PM; Left their last job\n"), lastPrompt);
    expect("  in the conversations too", lastPrompt.includes("job_change] Joined Ramp as Staff PM\n") && !/Stripe|Brex/.test(lastPrompt), lastPrompt);
  }

  console.log("\nWhen the mark changes, and when it must not");
  const nothingNew = (() => {
    const jev = { ask: async () => ((jev.asked += 1), { answers: { yes: { probability: 0.01 } }, model: "stub" }), asked: 0 };
    return { engines: { jev, llm: null } as unknown as Engines, jev };
  })();
  const savedThreshold = SKIP_GATE_TUNING.skipAtOrBelow.brief;
  SKIP_GATE_TUNING.skipAtOrBelow.brief = 0.2;
  await db.delete(userGoals).where(eq(userGoals.userId, MAILED));
  try {
    for (const mailFree of [null, 1]) {
      const id = await person({ company: "Larkspur" });
      await unmarked(id, { mailFree });
      expect(`"nothing new" leaves a mark of ${mailFree} as it is`,
        (await rewrite(id, nothingNew)) === 0 && (await onFile(id)).mailFree === mailFree && (await onFile(id)).inputHash !== "x");
    }
    const id = await person({ company: "Larkspur" });
    await email(id, "MAIL-MARKER");
    await unmarked(id);
    const asked = nothingNew.jev.asked;
    expect("someone with mail and no mark is written again without that question",
      (await rewrite(id, nothingNew)) === 1 && nothingNew.jev.asked === asked && (await onFile(id)).mailFree === 1 && (await onFile(id)).standing === "Nothing is open.");
    const fromFind = await person({ company: "Larkspur", source: "radar" });
    await unmarked(fromFind);
    expect("  so is someone saved from a find", (await rewrite(fromFind, nothingNew)) === 1 && nothingNew.jev.asked === asked && (await onFile(fromFind)).standing === "Nothing is open.");
    await conversation(id, { source: "capture", aiSummary: "A new note." });
    expect("  and once marked, it is asked again", (await rewrite(id, nothingNew)) === 0 && nothingNew.jev.asked === asked + 1 && (await onFile(id)).mailFree === 1);
  } finally {
    SKIP_GATE_TUNING.skipAtOrBelow.brief = savedThreshold;
  }
  for (const mailFree of [null, 1]) {
    const id = await person({ company: "Larkspur" });
    await email(id, "MAIL-MARKER");
    await unmarked(id, { mailFree });
    modelBroken = true;
    await rewrite(id, { force: true });
    modelBroken = false;
    const kept = await onFile(id);
    expect(`a refresh that fails keeps the old text and its mark of ${mailFree}`, kept.standing === "OLD TEXT" && kept.mailFree === mailFree);
  }
  {
    const id = await person({ company: "Larkspur", notes: "Owns a kiln." });
    await email(id, "MAIL-MARKER");
    await bySignature(id, { title: "MAIL-MARKER" });
    await db.insert(reminders).values(mailReminder(id, "MAIL-MARKER"));
    modelBroken = true;
    await rewrite(id);
    modelBroken = false;
    const [plain, { aiSummary }] = [await onFile(id), (await db.query.contacts.findFirst({ where: eq(contacts.id, id) }))!];
    expect("the one written without AI leaves mail out too, and is marked",
      plain.model === null && plain.mailFree === 1 && plain.nextStep === null && Boolean(aiSummary?.includes("kiln")) && !`${aiSummary}${plain.standing}`.includes("MAIL-MARKER"), `${aiSummary} ${plain.nextStep}`);
  }
  {
    const id = await person();
    await email(id, "MAIL-MARKER");
    await unmarked(id);
    const before = JSON.stringify(await onFile(id));
    expect("with only mail to write from, nothing is asked or changed, and it stays held",
      (await rewrite(id, { force: true })) === 0 && JSON.stringify(await onFile(id)) === before && (await isHeld(id)));
  }

  console.log("\nA description about a conversation that is gone");
  for (const [what, gone] of [
    ["as what it was based on", { basisInteractionId: NOWHERE }],
    ["among its discussions", { recentDiscussions: [{ interactionId: NOWHERE, dateIso: "2026-01-01", line: "x" }] }],
    ["under an id that isn't one", { recentDiscussions: [{ interactionId: "demo-1", dateIso: "2026-01-01", line: "x" }] }],
  ] as const) {
    const id = await person({ company: "Larkspur" });
    await rewrite(id);
    const { inputHash } = await onFile(id);
    await unmarked(id, { inputHash, ...gone, recentDiscussions: "recentDiscussions" in gone ? [...gone.recentDiscussions] : [] });
    expect(`${what}: held`, await isHeld(id));
    expect("  and written again, not marked as it is", (await rewrite(id)) === 1 && (await onFile(id)).standing === "Nothing is open.");
    await unmarked(id, { ...gone, mailFree: 1, recentDiscussions: [] });
    expect("  a marked one is not held", !(await isHeld(id)));
  }

  console.log("\nWhat asking about a description costs");
  {
    const WHY = "FIND-REASON: they both race kites";
    const about = async (fields: Partial<typeof contacts.$inferInsert>, mail = false) => {
      const id = await person(fields);
      if (mail) await email(id, "MAIL-MARKER");
      await unmarked(id);
      let asked = 0;
      startQueryCount({ captureText: true });
      const held = await descriptionsHeldBack(MAILED, [id], async () => ((asked += 1), true));
      stopQueryCount();
      return [held.has(id), asked, capturedQueries().filter((q) => /"why" from "radar_opportunities"/.test(q)).length].join();
    };
    // [whether it is held, times mail is asked about, reads of the finds' reasons]
    const notes = await about({ notes: "Climbs." });
    expect("mail isn't asked about for the owner's own notes", notes === "false,0,1", notes);
    const none = [await about({}), await about({ notes: "  " })].join(" ");
    expect("  and nothing is where there are none", none === "false,0,0 false,0,0", none);
    await db.insert(radarOpportunities).values({ userId: MAILED, kind: "person", title: "Noor Haddad", why: WHY, dedupeKey: "noor", status: "saved" });
    const reason = await about({ notes: WHY });
    expect("  it is for a reason in them", reason === "true,1,1", reason);
    const found = await about({ source: "radar", notes: WHY });
    expect("  and for someone saved from a find, whose notes needn't be looked at", found === "true,1,0", found);
    const already = await about({ source: "radar", notes: WHY }, true);
    expect("  nothing more is asked about someone held anyway", already === "true,0,0", already);
    await db.delete(radarOpportunities).where(eq(radarOpportunities.userId, MAILED));
  }

  console.log("\nA whole list of people");
  {
    const [clean, mailed, marked, never] = [await person(), await person(), await person(), await person()];
    for (const id of [clean, mailed]) await unmarked(id);
    for (const id of [mailed, marked, never]) await email(id, "MAIL-MARKER");
    await unmarked(marked, { mailFree: 1 });
    const [theirs] = await db.insert(contacts).values({ userId: USER, fullName: "Another account's" }).returning();
    const held = await descriptionsHeldBack(MAILED, [clean, mailed, marked, never, theirs.id, NOWHERE, "not-an-id"]);
    expect("only an unmarked one with mail, and anyone who can't be found", [...held].sort().join() === [mailed, never, theirs.id, NOWHERE, "not-an-id"].sort().join(), [...held].join());
    expect("none asked, none held", (await descriptionsHeldBack(MAILED, [])).size === 0);
    await db.update(contactBriefs).set({ mailFree: null }).where(eq(contactBriefs.userId, MAILED));
    const everyone = (await db.query.contacts.findMany({ where: eq(contacts.userId, MAILED), columns: { id: true } })).map((c) => c.id);
    const cost = async (ids: string[]) => {
      startQueryCount();
      await descriptionsHeldBack(MAILED, ids);
      return stopQueryCount();
    };
    // Everyone, with every sign among them and someone saved from a find, for whom the account is
    // asked about mail as well. Then as many again: the same questions, asked once each.
    const more: string[] = [];
    while (more.length < everyone.length) {
      const id = await person();
      await unmarked(id);
      await email(id, "MAIL-MARKER");
      more.push(id);
    }
    const [some, all] = [await cost(everyone), await cost([...everyone, ...more])];
    t.check("the cost doesn't grow with the list", all === some && all < 26, `${some} for ${everyone.length}, ${all} for ${everyone.length + more.length}`);
  }
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await clearMailed();
}

async function main() {
  const db = await getDb();
  await db.delete(contacts).where(eq(contacts.userId, USER));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));
  await ensureUserSettings(USER);
  const [c] = await db.insert(contacts).values({ userId: USER, fullName: "Sarah Chen", company: "Stripe", title: "PM" }).returning();
  await db.insert(interactions).values([
    { userId: USER, contactId: c.id, interactionType: "meeting_note", interactionDate: new Date(2026, 8, 1, 12), aiSummary: "Talked fundraising and the kickoff." },
    { userId: USER, contactId: c.id, interactionType: "note", interactionDate: new Date(2026, 7, 10, 12), rawNotes: "Met at the summit afterparty." },
  ]);

  const out = await generateAndStoreContactBrief(USER, c.id);
  check("fallback returns a summary", Boolean(out?.summary));
  const brief = await getContactBrief(USER, c.id);
  check("brief row written without AI", brief !== null);
  check("  recent discussions stored", brief!.recentDiscussions.length === 2 && brief!.recentDiscussions[0].line === "Talked fundraising and the kickoff.");
  check("  standing falls back to the paragraph", brief!.standing.length > 0);
  check("  model null on fallback", brief!.model === null);
  check("  a fallback brief is never keyed as current", brief!.inputHash === null);
  t.check("  and is marked as written without mail", brief!.mailFree === 1);
  const contact = await db.query.contacts.findFirst({ where: eq(contacts.id, c.id) });
  check("contacts.aiSummary still written", Boolean(contact?.aiSummary));

  // Regeneration is an upsert, not a second row.
  await generateAndStoreContactBrief(USER, c.id, { force: true });
  const rows = await db.query.contactBriefs.findMany({ where: eq(contactBriefs.userId, USER) });
  check("upsert keeps one row", rows.length === 1);

  // Calendar sync logs meetings up to 60 days ahead. More booked ones than the brief reads must
  // not push out what was really said.
  await db.insert(interactions).values(
    Array.from({ length: 25 }, (_, i) => ({
      userId: USER, contactId: c.id, interactionType: "meeting", source: "calendar_sync",
      interactionDate: new Date(Date.now() + (i + 1) * 86_400_000), aiSummary: `Booked sync ${i + 1}.`,
    }))
  );
  const withBooked = await generateAndStoreContactBrief(USER, c.id, { force: true });
  check("without AI, a booked meeting is not written up as a past conversation", Boolean(withBooked?.summary?.includes("Talked fundraising")) && !withBooked!.summary!.includes("Booked sync"), withBooked?.summary ?? "");
  const booked = await getContactBrief(USER, c.id);
  check("a booked meeting is not a recent discussion", booked!.recentDiscussions.map((r) => r.line).join("|") === "Talked fundraising and the kickoff.|Met at the summit afterparty.", JSON.stringify(booked!.recentDiscussions));

  await db.delete(contacts).where(eq(contacts.userId, USER));
  await modelPath();
  await goalFitPath();
  await mailPath();
  // One grant per brief. `getAiConfig` mints its own, and on Orbit's key that places a credit hold
  // nothing settles, so a brief used to reserve its estimate twice.
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/lib/contact-brief.ts", "utf8");
  check("a brief does not mint a second grant just to read the model name", !/getAiConfig\(/.test(src));
  check("and hands its account to the call it makes", /completeJson\(userId, \{[^}]*access,/.test(src.replace(/\n/g, " ")));
  // AI only on request: opening a person (their page, or them in Knowledge, or a draft sheet)
  // reads what is on file. A rebuild or a draft starts from a click, never from a render.
  console.log("\nOpening a person starts no model call");
  const page = readFileSync("src/app/(clerk)/(app)/(main)/contacts/[id]/page.tsx", "utf8");
  check("the person page does not rebuild the brief on open", !/generateAndStoreContactBrief|shouldAutoRefreshBrief|\bafter\(/.test(page));
  const pane = readFileSync("src/components/knowledge/dossier-pane.tsx", "utf8");
  const refresh = readFileSync("src/components/knowledge/dossier-refresh.tsx", "utf8");
  check("the Knowledge dossier does not rebuild on open", !/shouldAutoRefreshBrief|\bauto[=}]/.test(pane) && !/useEffect/.test(refresh));
  const sheet = readFileSync("src/components/follow-up/follow-up-draft-sheet.tsx", "utf8");
  const openEffect = sheet.slice(sheet.indexOf("if (!open) return;"), sheet.indexOf("}, [open, contactId]);"));
  check("the draft sheet does not draft on open", openEffect.length > 0 && !/draftContactFollowUp/.test(openEffect));
  t.done("smoke-contact-brief");
}
main().catch((e) => { console.error(e); process.exit(1); });

/**
 * Offers that no longer stand: one a later note takes back, and one whose date has passed.
 *
 * Both must leave everywhere Orbit suggests from (the contact's list, its mirror, chat), stay
 * visible on the profile with a reason, and be easy to reopen. Neither may touch an offer the
 * person decided about themselves, a newer offer, or anybody else's. See `@/lib/stale-offers`.
 *
 * Local PGlite. Run: npx tsx scripts/smoke-stale-offers.ts
 */
import "./smoke/_env";
process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||= "pk_test_smoke-stale-offers";
process.env.CLERK_SECRET_KEY ||= "sk_test_smoke-stale-offers";

import { eq, inArray } from "drizzle-orm";
import { getDb } from "../src/db";
import { contactOpportunities, contacts, interactions, noteBatches, reminders, type ContactOpportunity } from "../src/db/schema";
import { buildChatPrompt, type ParsedNote } from "../src/lib/ai";
import { promptArgsFromContext } from "../src/lib/chat-agent-loop";
import { prepareChatContext } from "../src/lib/chat-context";
import { insertOpportunities, restoreOpportunityForUser, syncContactOpportunityMirror, updateOpportunityForUser, type NewOpportunity } from "../src/lib/contact-opportunities";
import { mergeContacts } from "../src/lib/contact-merge";
import { createContactForUser, deleteInteractionForUser, logInteractionForUser } from "../src/lib/contact-writes";
import { saveNoteBatch, undoNoteBatchForUser } from "../src/lib/note-batch-save";
import { closePassedOffers, offersNoLongerStanding, takeBackOffers } from "../src/lib/stale-offers";
import { hashSourceNote } from "../src/lib/suggested-reminder-utils";
import { ORBIT_TOOLS } from "../src/lib/tools/definitions";
import { runTool } from "../src/lib/tools/registry";

const USER = "smoke-stale-offers-user";
const OTHER = "smoke-stale-offers-other";
const DAY = 86_400_000;
const NOW = new Date();
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const WRITE_OPTS = { skipRevalidate: true, skipEmbedding: true, skipSummary: true } as const;

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
}

async function reset() {
  const db = await getDb();
  for (const u of [USER, OTHER]) {
    for (const t of [contactOpportunities, reminders, noteBatches, interactions, contacts]) {
      await db.delete(t).where(eq(t.userId, u));
    }
  }
}

const INTRO = { kind: "introduction", label: "intro to Priya at Stripe", sourceExcerpt: "She offered to introduce me to Priya at Stripe.", createdBy: "ai" } as const;
const TAKES_IT_BACK = "Coffee with Ada. She can no longer introduce me to Priya.";

async function offer(userId: string, contactId: string, over: Partial<NewOpportunity> = {}, stamps: { createdAt?: Date; updatedAt?: Date } = {}) {
  const db = await getDb();
  const [row] = await insertOpportunities(userId, [{ ...INTRO, contactId, ...over }]);
  const at = { createdAt: stamps.createdAt ?? daysAgo(60), updatedAt: stamps.updatedAt ?? stamps.createdAt ?? daysAgo(60) };
  await db.update(contactOpportunities).set(at).where(eq(contactOpportunities.id, row.id));
  await syncContactOpportunityMirror(userId, contactId);
  return row.id;
}
const now = async (id: string): Promise<ContactOpportunity | undefined> =>
  (await getDb()).query.contactOpportunities.findFirst({ where: eq(contactOpportunities.id, id) });
const status = async (id: string) => (await now(id))?.status;
const mirror = async (contactId: string) =>
  (await (await getDb()).query.contacts.findFirst({ where: eq(contacts.id, contactId) }))?.opportunities ?? [];
const person = (userId: string, fullName: string) => createContactForUser(userId, { fullName, company: "Acme" }, WRITE_OPTS);
const note = (contactId: string, rawNotes: string, interactionDate: Date = NOW) =>
  logInteractionForUser(USER, { contactId, rawNotes, interactionDate, source: "manual" }, WRITE_OPTS);

function parsed(name: string): ParsedNote {
  return {
    name, company: "Acme", role: "Engineer", presence: "participant", location: null, email: null, linkedin_url: null,
    met_at: null, topics: [], action_items: [], implied_next_steps: [], follow_up_recommendation: null, follow_up_days: null,
    relationship_score_suggestion: 3, relevance: null, tags: [], summary: `Met ${name}`, key_facts: [], opportunities: [],
    shared_interests: [], suggested_next_message: null, confidence: 0.9, interaction_date: isoDay(NOW), low_confidence_fields: [],
  };
}
const saveNote = (contactId: string, name: string, text: string) => saveFor([[contactId, name]], text);
const saveFor = (people: [contactId: string, name: string][], text: string, excerpt = text) =>
  saveNoteBatch(USER, {
    sourceText: text, sourceHash: hashSourceNote(text), anchorIso: isoDay(NOW), anchorBasis: "upload", entryPoint: "capture",
    participants: people.map(([contactId, name]) => ({ notes: excerpt, parsed: parsed(name), mergeContactId: contactId, createReminder: false, relationshipScore: 3, tagNames: [] })),
    commitments: [], skipped: { relative: 0, unverifiable: 0, past: 0 },
  });

async function main() {
  await reset();
  const db = await getDb();

  console.log("\na typed note takes an offer back");
  const ada = await person(USER, "Ada Lovelace");
  const grace = await person(USER, "Grace Hopper");
  const theirs = await person(OTHER, "Ada Lovelace");
  const intro = await offer(USER, ada.id);
  const referral = await offer(USER, ada.id, { kind: "referral", label: "could forward my resume", sourceExcerpt: "Ada could forward my resume." });
  const graces = await offer(USER, grace.id);
  const others = await offer(OTHER, theirs.id);
  await note(ada.id, TAKES_IT_BACK);
  const closed = await now(intro);
  check("the offer is marked taken back, with when", closed?.status === "withdrawn" && closed.closedAt !== null, closed);
  check("her other offer stands", (await status(referral)) === "open");
  check("someone else's same offer stands", (await status(graces)) === "open");
  check("another account's stands", (await status(others)) === "open");
  check("the mirror holds only what stands", JSON.stringify(await mirror(ada.id)) === JSON.stringify(["Referral — could forward my resume"]), await mirror(ada.id));

  console.log("\nsaying it again closes nothing else");
  const cat = await person(USER, "Cat Ito");
  const cats = await offer(USER, cat.id);
  const toGrace = await offer(USER, cat.id, { label: "intro to Grace at Figma", sourceExcerpt: null });
  await note(cat.id, "Cat can no longer introduce me to Priya.");
  await note(cat.id, "Lunch. Cat said the intro fell through.");
  check("the one she named is closed, the other intro stands", (await status(cats)) === "withdrawn" && (await status(toGrace)) === "open");
  await note(cat.id, "She can no longer introduce me to Grace at Figma.", NOW);
  check("until she names it too", (await status(toGrace)) === "withdrawn");
  const sent = await offer(USER, cat.id, { kind: "referral", label: "refer me at Acme", sourceExcerpt: null });
  await logInteractionForUser(USER, { contactId: cat.id, rawNotes: "She can no longer refer me.", interactionDate: NOW, source: "email", direction: "out" }, WRITE_OPTS);
  check("the person's own sent message is not read as a note", (await status(sent)) === "open");

  console.log("\nan older note cannot close a newer offer");
  const bea = await person(USER, "Bea Smith");
  const newer = await offer(USER, bea.id, {}, { createdAt: daysAgo(5) });
  await note(bea.id, "She can no longer introduce me to Priya.", daysAgo(30));
  check("written up late, the old note leaves it", (await status(newer)) === "open");
  const source = await note(bea.id, "She offered to introduce me to Priya at Stripe.", daysAgo(90));
  const old = await offer(USER, bea.id, { label: "a second intro to Priya", sourceInteractionId: source.id }, { createdAt: daysAgo(1) });
  await updateOpportunityForUser(USER, newer, { status: "landed" });
  await note(bea.id, "She can no longer introduce me to Priya.", daysAgo(30));
  check("an offer counts from its own note, not from when it was saved", (await status(old)) === "withdrawn", await now(old));
  check("one marked landed is left as it is", (await status(newer)) === "landed");

  console.log("\na captured note, and its undo");
  const cleo = await person(USER, "Cleo Park");
  const chased = await offer(USER, cleo.id, { status: "in_progress" });
  const text = "Lunch with Cleo. She can't introduce me to Priya after all.";
  const batch = await saveNote(cleo.id, "Cleo Park", text);
  check("the capture takes it back", (await status(chased)) === "withdrawn");
  check("  and says so in what it did", batch.result.takenBack?.length === 1 && batch.result.takenBack[0].id === chased, batch.result.takenBack);
  check("  and the mirror is empty", (await mirror(cleo.id)).length === 0);
  await undoNoteBatchForUser(USER, batch.batchId);
  const undone = await now(chased);
  check("undo puts it back as it was", undone?.status === "in_progress" && undone.closedAt === null, undone);
  check("  in the mirror too", (await mirror(cleo.id)).length === 1);
  const plain = await saveNote(cleo.id, "Cleo Park", "Lunch with Cleo again. She is still up for the intro.");
  check("a note that takes nothing back records nothing", !("takenBack" in plain.result), plain.result);

  console.log("\nundo leaves a later decision alone");
  const again = await saveNote(cleo.id, "Cleo Park", "Call with Cleo. The intro to Priya fell through.");
  await updateOpportunityForUser(USER, chased, { status: "landed" });
  await undoNoteBatchForUser(USER, again.batchId);
  check("one marked landed since stays landed", (await status(chased)) === "landed");

  console.log("\npasting the same note again after a reopen");
  const dan = await person(USER, "Dan Roe");
  const dans = await offer(USER, dan.id);
  await saveNote(dan.id, "Dan Roe", "Lunch with Dan. He can't introduce me to Priya after all.");
  check("the first paste closes it", (await status(dans)) === "withdrawn");
  await updateOpportunityForUser(USER, dans, { status: "open" });
  await saveNote(dan.id, "Dan Roe", "Lunch with Dan! He can't introduce me to Priya after all.");
  check("the same words again leave what was reopened", (await status(dans)) === "open");
  await saveNote(dan.id, "Dan Roe", "Call with Dan. He can no longer introduce me to Priya.");
  check("  new words close it", (await status(dans)) === "withdrawn");

  console.log("\npasting an old note again after the offer was made again");
  const ann = await person(USER, "Ann Lee");
  const first = await offer(USER, ann.id);
  await saveNote(ann.id, "Ann Lee", "Lunch with Ann. She can no longer introduce me to Priya.");
  check("the first is closed", (await status(first)) === "withdrawn");
  await new Promise((done) => setTimeout(done, 20));
  const [second] = await insertOpportunities(USER, [{ ...INTRO, contactId: ann.id, label: "intro to Priya" }]);
  await saveNote(ann.id, "Ann Lee", "Lunch with Ann! She can no longer introduce me to Priya.");
  check("the new one is not", (await status(second.id)) === "open");

  console.log("\ntaking the note itself away");
  const ben = await person(USER, "Ben Lee");
  const bens = await offer(USER, ben.id);
  const wrong = await note(ben.id, "Ben can no longer introduce me to Priya.");
  check("it closes the offer", (await status(bens)) === "withdrawn");
  await deleteInteractionForUser(USER, wrong.id, WRITE_OPTS);
  check("deleted, the offer stands again", (await status(bens)) === "open" && (await mirror(ben.id)).length === 1, await now(bens));
  const one = await note(ben.id, "Ben can no longer introduce me to Priya.");
  await note(ben.id, "Call with Ben. The intro fell through.");
  await deleteInteractionForUser(USER, one.id, WRITE_OPTS);
  check("unless another note says it too", (await status(bens)) === "withdrawn");
  const chat = await note(ben.id, "Ben is well.");
  await deleteInteractionForUser(USER, chat.id, WRITE_OPTS);
  check("a note about something else brings nothing back", (await status(bens)) === "withdrawn");
  await updateOpportunityForUser(USER, bens, { status: "passed" });

  console.log("\nundoing one of two captures that say it");
  const cal = await person(USER, "Cal Lee");
  const cals = await offer(USER, cal.id);
  const captureA = await saveNote(cal.id, "Cal Lee", "Call with Cal. He can no longer introduce me to Priya.");
  const captureB = await saveNote(cal.id, "Cal Lee", "Dinner with Cal. The intro to Priya fell through.");
  await undoNoteBatchForUser(USER, captureA.batchId);
  check("the other still stands, so it stays closed", (await status(cals)) === "withdrawn");
  await undoNoteBatchForUser(USER, captureB.batchId);
  check("  with both undone, it is open", (await status(cals)) === "open");

  console.log("\nundoing a capture after its person was merged");
  const keep = await person(USER, "Dee Keep");
  const lose = await person(USER, "Dee Lose");
  const dees = await offer(USER, lose.id);
  const beforeMerge = await saveNote(lose.id, "Dee Lose", "Call with Dee. She can no longer introduce me to Priya.");
  await mergeContacts(USER, keep.id, lose.id);
  await undoNoteBatchForUser(USER, beforeMerge.batchId);
  check("the offer and the list are right on who is left", (await status(dees)) === "open" && (await mirror(keep.id)).length === 1, await mirror(keep.id));

  console.log("\none note about two people");
  const eva = await person(USER, "Eva Lee");
  const ray = await person(USER, "Ray Orr");
  const [evas, rays] = [await offer(USER, eva.id), await offer(USER, ray.id)];
  await saveFor([[eva.id, "Eva Lee"], [ray.id, "Ray Orr"]], "The intro to Priya fell through.");
  check("does not say whose offer it was", (await status(evas)) === "open" && (await status(rays)) === "open");
  for (const p of [eva, ray]) {
    await logInteractionForUser(USER, { contactId: p.id, rawNotes: "The intro to Priya fell through.", interactionDate: NOW, forSeveralPeople: true }, WRITE_OPTS);
  }
  check("  nor does one logged on each guest of a meeting", (await status(evas)) === "open" && (await status(rays)) === "open");

  console.log("\na capture keeps only the sentence about a person");
  await saveFor([[eva.id, "Eva Lee"]], "She can no longer introduce me to Priya. Scratch that, she just sent the intro.", "She can no longer introduce me to Priya.");
  check("what else the note said still counts", (await status(evas)) === "open");

  console.log("\nundo after a reopen");
  await note(eva.id, "Eva can no longer introduce me to Priya.");
  await updateOpportunityForUser(USER, evas, { status: "in_progress" });
  const later = await saveNote(eva.id, "Eva Lee", "Call with Eva. The intro fell through.");
  check("the later capture closes it", (await status(evas)) === "withdrawn");
  await undoNoteBatchForUser(USER, later.batchId);
  check("undone, it is as the person had left it", (await status(evas)) === "in_progress", await status(evas));

  console.log("\ndeleting the note after the offer was made again");
  const gus = await person(USER, "Gus Lee");
  const guss = await offer(USER, gus.id);
  const said = await note(gus.id, "Gus can no longer introduce me to Priya.");
  const anew = await offer(USER, gus.id, { label: "intro to Priya" }, { createdAt: NOW });
  await deleteInteractionForUser(USER, said.id, WRITE_OPTS);
  check("there is still one, not two", (await status(anew)) === "open" && (await status(guss)) === "withdrawn");

  console.log("\nundoing the note that made the offer, then the one that took it back");
  const bob = await person(USER, "Bob Lane");
  const made = await saveNote(bob.id, "Bob Lane", "Coffee with Bob. He offered to introduce me to Priya at Stripe.");
  const [bobs] = await insertOpportunities(USER, [{ ...INTRO, contactId: bob.id, noteBatchId: made.batchId, itemHash: "smoke-stale-offers-bob" }]);
  const unmade = await saveNote(bob.id, "Bob Lane", "Call with Bob. He can no longer introduce me to Priya.");
  check("it is taken back", (await status(bobs.id)) === "withdrawn");
  await undoNoteBatchForUser(USER, made.batchId);
  await undoNoteBatchForUser(USER, unmade.batchId);
  check("it does not come back without its note", (await status(bobs.id)) === "dismissed", await status(bobs.id));

  console.log("\nediting a note");
  const dot = await person(USER, "Dot Kim");
  const edited = await offer(USER, dot.id);
  const at = { contactId: dot.id, noteDate: NOW };
  await takeBackOffers(USER, { ...at, note: "Coffee. She can no longer introduce me to Priya.", edited: { from: "Coffee.", savedAt: NOW } });
  check("words added to a note count", (await status(edited)) === "withdrawn");
  await updateOpportunityForUser(USER, edited, { status: "open" });
  await takeBackOffers(USER, { ...at, note: "Coffee! She can no longer introduce me to Priya.", edited: { from: "Coffee. She can no longer introduce me to Priya.", savedAt: NOW } });
  check("a typo fixed later does not close what was reopened", (await status(edited)) === "open");
  const mistake = await note(dot.id, "Dot said the intro fell through.");
  check("a new note closes it", (await status(edited)) === "withdrawn");
  await db.update(interactions).set({ rawNotes: "Dot is well." }).where(eq(interactions.id, mistake.id));
  await takeBackOffers(USER, { ...at, note: "Dot is well.", edited: { from: "Dot said the intro fell through.", savedAt: mistake.createdAt } });
  check("and the words edited out again, it stands", (await status(edited)) === "open");

  console.log("\noffers whose date has passed");
  const eve = await person(USER, "Eve Cho");
  const due = (daysPast: number, over: Partial<NewOpportunity> = {}, stamps = {}) =>
    offer(USER, eve.id, { label: `${over.kind ?? "intro"} ${daysPast} ${over.rawDatePhrase ?? ""} ${over.status ?? ""}`, dueDate: daysAgo(daysPast), ...over }, stamps);
  const job = await due(2, { kind: "internship", rawDatePhrase: "applications close Tuesday" });
  const jobToday = await due(0, { kind: "job", rawDatePhrase: "apply by today" });
  const worded = await due(3, { kind: "referral", rawDatePhrase: "applications close Oct 15" });
  const late = await due(10, { kind: "referral", rawDatePhrase: "by next Friday" });
  const veryLate = await due(31, { kind: "referral" });
  const landed = await due(40, { kind: "job", status: "landed" });
  const undated = await offer(USER, eve.id, { kind: "job", label: "no date at all" });
  const reopened = await due(20, { kind: "job", status: "in_progress" }, { createdAt: daysAgo(60), updatedAt: daysAgo(1) });
  const applied = await due(2, { kind: "job", status: "in_progress", rawDatePhrase: "deadline is Monday" }, { createdAt: daysAgo(30), updatedAt: daysAgo(5) });
  const promises = [
    await due(2, { kind: "referral", rawDatePhrase: "by close of business Friday" }),
    await due(2, { rawDatePhrase: "until December 28" }),
    await due(2, { kind: "investor", rawDatePhrase: "after her fund closes on the 28th" }),
    await due(2, { kind: "job", rawDatePhrase: "by Monday" }),
    await due(2, { kind: "job", rawDatePhrase: "on the 28th" }),
    await due(2, { kind: "internship", rawDatePhrase: "applications open December 28" }),
    await due(2, { kind: "internship", rawDatePhrase: "applications closed until December 28" }),
    await due(40, { kind: "internship", rawDatePhrase: "applications open November 20" }),
    await due(40, { rawDatePhrase: "after the launch on November 20" }),
  ];
  const byHand = await due(3, { kind: "job", label: "late applications welcome", rawDatePhrase: "closes Monday", createdBy: "user" }, { createdAt: daysAgo(0.01), updatedAt: daysAgo(0.01) });
  const savedLate = await due(50, { kind: "job", label: "read off an old note", itemHash: "smoke-stale-offers-late" }, { createdAt: daysAgo(0.01), updatedAt: daysAgo(0.01) });
  const elsewhere = await offer(OTHER, theirs.id, { kind: "job", label: "backend role", rawDatePhrase: "closes Monday", dueDate: daysAgo(9) });
  const count = await closePassedOffers(NOW);
  check("a role whose applications closed is expired", (await status(job)) === "expired" && (await now(job))?.closedAt !== null);
  check("  on the day itself it still stands", (await status(jobToday)) === "open");
  check("  so is anything the note says closes that day", (await status(worded)) === "expired");
  check("a promise ten days late still stands", (await status(late)) === "open");
  check("  a month late, it does not", (await status(veryLate)) === "expired");
  check("one already landed stays landed", (await status(landed)) === "landed");
  check("one with no date stands", (await status(undated)) === "open");
  check("one the person touched since stays as they left it", (await status(reopened)) === "in_progress");
  check("one the person is already working on stays theirs", (await status(applied)) === "in_progress");
  for (const id of promises) {
    const row = await now(id);
    check(`"${row?.rawDatePhrase}" is no deadline`, row?.status === "open");
  }
  check("one just added by hand, past its date, stays", (await status(byHand)) === "open");
  check("one read off an old note is closed too", (await status(savedLate)) === "expired");
  check("every account is covered, and counted", (await status(elsewhere)) === "expired" && count === 5, count);
  check("the mirrors follow", (await mirror(eve.id)).length === 15 && (await mirror(theirs.id)).length === 1, [await mirror(eve.id), await mirror(theirs.id)]);
  check("a second run finds nothing", (await closePassedOffers(NOW)) === 0);
  const read = await insertOpportunities(USER, [{ kind: "job", label: "captured just now", contactId: eve.id, dueDate: daysAgo(5), rawDatePhrase: "closes Friday", itemHash: "smoke-stale-offers-now" }]);
  check("one just captured with a date long gone is closed", (await closePassedOffers(new Date())) === 1 && (await status(read[0].id)) === "expired");
  await updateOpportunityForUser(USER, read[0].id, { status: "open" });
  await updateOpportunityForUser(USER, job, { status: "open" });
  check("reopened at once, it stays open", (await closePassedOffers(new Date())) === 0 && (await status(read[0].id)) === "open");
  check("  a month on as well", (await closePassedOffers(new Date(NOW.getTime() + 29 * DAY))) >= 5 && (await status(job)) === "open" && (await status(read[0].id)) === "open");
  await updateOpportunityForUser(USER, job, { status: "expired" });

  console.log("\nundoing a delete keeps the reason");
  const row = (await now(job))!;
  await db.delete(contactOpportunities).where(eq(contactOpportunities.id, job));
  const back = await restoreOpportunityForUser(USER, row);
  check("an expired offer comes back expired", back.status === "expired", back.status);

  console.log("\nwhat chat is told");
  const gone = await offersNoLongerStanding(USER, [ada.id, grace.id, eve.id]);
  check("the offers that ended, newest first, by person", gone.some((g) => g.contactId === ada.id && g.line.includes("intro to Priya at Stripe") && g.line.includes("taken back")), gone);
  check("  expired ones say so", gone.some((g) => g.contactId === eve.id && g.line.includes("expired")), gone);
  check("  nothing about who has none", !gone.some((g) => g.contactId === grace.id));
  check("  and never another account's", (await offersNoLongerStanding(OTHER, [ada.id])).length === 0);
  const again2 = await offer(USER, ada.id, { label: "introduce me to Priya" }, { createdAt: NOW });
  check("one that is back on is not listed as over", !(await offersNoLongerStanding(USER, [ada.id])).some((g) => g.line.includes("Priya")), await offersNoLongerStanding(USER, [ada.id]));
  await updateOpportunityForUser(USER, again2, { status: "passed" });
  check("  one the person turned down says who did", (await offersNoLongerStanding(USER, [ada.id])).some((g) => g.line.includes("you passed on it")), await offersNoLongerStanding(USER, [ada.id]));

  const ctx = await prepareChatContext(USER, "Who can introduce me to Priya at Stripe? What did Ada Lovelace offer?", {});
  const prompt = buildChatPrompt(promptArgsFromContext(ctx, { evidence: null, notePassages: ctx.notePassages ?? [] }));
  check("the prompt lists Ada's under offers that no longer stand", /Offers that no longer stand/.test(prompt.user) && /Ada Lovelace[^\n]*intro to Priya at Stripe[^\n]*taken back/.test(prompt.user), prompt.user.slice(-1500));
  check("  with the rule not to suggest them", /"Offers that no longer stand"/.test(prompt.systemCore));

  await db.delete(contactOpportunities).where(inArray(contactOpportunities.userId, [USER]));
  const quiet = await prepareChatContext(USER, "What did Ada Lovelace offer?", {});
  const quietPrompt = buildChatPrompt(promptArgsFromContext(quiet, { evidence: null, notePassages: quiet.notePassages ?? [] }));
  check("with none, chat hears nothing of it", !/no longer stand/.test(quietPrompt.user + quietPrompt.systemCore));

  console.log("\nchat's own note search");
  const fay = await person(USER, "Fay Ruiz");
  await logInteractionForUser(USER, { contactId: fay.id, rawNotes: "Fay offered to introduce me to Priya at Stripe.", interactionDate: daysAgo(80), source: "manual" }, { skipRevalidate: true, skipSummary: true });
  const fays = await offer(USER, fay.id);
  const search = async () =>
    (await runTool(ORBIT_TOOLS.find((t) => t.name === "search_notes")!, USER, { query: "introduce Priya Stripe" }, { surface: "chat", scopes: ["read"] })) as unknown;
  check("an offer that stands is found with no warning", !JSON.stringify(await search()).includes("closedOffers"), await search());
  await updateOpportunityForUser(USER, fays, { status: "passed" });
  check("one that ended is found with one", /closedOffers[^\]]*intro to Priya at Stripe/.test(JSON.stringify(await search())), await search());

  await reset();
  if (failures) throw new Error(`${failures} check(s) failed`);
  console.log("\nAll stale-offer checks passed.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

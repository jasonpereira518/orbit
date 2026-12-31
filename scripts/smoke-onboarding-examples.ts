/**
 * The guided tour's example people, end to end on PGlite: seeding plants exactly the cast
 * and nothing the plan or the gate can see; removal takes every example row with it — the
 * reminder someone marked done, the note they logged on Priya, a twin a capture created —
 * and leaves every real row alone, including a real person merged with an example either
 * way round. Then a full purge leaves nothing behind, and every door into the removal is
 * opened: after the tour, with a real person in the account who has an example's name, and
 * while it is open, with the imports, notes and chats a person may really add meanwhile.
 *
 * Run: npx tsx scripts/smoke-onboarding-examples.ts
 */
import "./smoke/_env";

import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { and, eq, getTableName, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  actionItems,
  chatMessages,
  chatThreads,
  companies,
  contactBriefs,
  contactIdentities,
  contacts,
  eventCompanies,
  events,
  importJobRows,
  imports,
  interactions,
  noteBatches,
  reminders,
  targetCompanies,
  userSettings,
  type ChatConversationRowPayload,
  type ImportJobRowPayload,
  type NoteBatchResult,
} from "../src/db/schema";
import { appendHandoff } from "../src/lib/capture-handoff";
import { normalizePastedCaptureText } from "../src/lib/capture-ingest";
import { assembleCaptureCorpus } from "../src/lib/capture-job-runner";
import { splitMeetings } from "../src/lib/capture/split-meetings";
import { resolveCompany } from "../src/lib/companies";
import { mergeContacts, unmergeContacts } from "../src/lib/contact-merge";
import { contactHeadroomForUser, contactUsageForUser, updateContactForUser } from "../src/lib/contact-writes";
import { addTargetCompany } from "../src/lib/events/target-companies";
import { runImportJobById } from "../src/lib/import-job-dispatch";
import { saveNoteBatch, type NoteBatchCommitmentInput, type NoteBatchParticipantInput, type SaveNoteBatchInput } from "../src/lib/note-batch-save";
import { needsOnboarding } from "../src/lib/onboarding";
import { EXAMPLE_PEOPLE, TOUR_EXAMPLE_NOTE } from "../src/lib/onboarding-examples/cast";
import { TOUR_EXAMPLE_SOURCE } from "../src/lib/onboarding-examples/marker";
import { removeTourExamples } from "../src/lib/onboarding-examples/remove";
import { seedTourExamples } from "../src/lib/onboarding-examples/seed";
import { countTourExamples } from "../src/lib/onboarding-examples/status";
import { createReminderForUser } from "../src/lib/reminder-writes";
import { hashSourceNote, isoDay } from "../src/lib/suggested-reminder-utils";
import { chatWriteNamed } from "../src/lib/tools/chat-writes";
import { purgeUserData } from "../src/lib/user-data";
import { ensureUserSettings } from "../src/lib/user-settings";

const USER = "smoke-onboarding-examples";
/** Who the actions run as on a dev server without Clerk keys. */
const DEMO = "demo-user";

function check(label: string, condition: boolean, detail?: string) {
  if (!condition) throw new Error(`${label} failed${detail ? `: ${detail}` : ""}`);
  console.log(`  ok  ${label}`);
}

async function counts() {
  const db = await getDb();
  const n = async (table: typeof contacts | typeof interactions | typeof reminders | typeof actionItems | typeof contactBriefs | typeof contactIdentities) => {
    const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(table).where(eq(table.userId, USER));
    return Number(row?.n ?? 0);
  };
  return {
    contacts: await n(contacts),
    interactions: await n(interactions),
    reminders: await n(reminders),
    actionItems: await n(actionItems),
    briefs: await n(contactBriefs),
    identities: await n(contactIdentities),
  };
}

async function exampleIds(userId = USER) {
  const db = await getDb();
  return db
    .select({ id: contacts.id, fullName: contacts.fullName })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), eq(contacts.source, TOUR_EXAMPLE_SOURCE)));
}

const batchResult = (participants: { contactId: string; name: string }[]): NoteBatchResult => ({
  participants: participants.map((p) => ({ ...p, interactionId: null, created: false, duplicate: false })),
  mentions: [],
  unresolvedMentions: [],
  actionItems: [],
  reminders: [],
  skipped: { relative: 0, unverifiable: 0, past: 0, duplicate: 0 },
});

/** One review card as the Capture page sends it: saved onto `mergeContactId`, or as someone new. */
const card = (name: string, mergeContactId: string | null = null, linkedinUrl: string | null = null): NoteBatchParticipantInput => ({
  notes: `About ${name}`, mergeContactId, createReminder: false, relationshipScore: 3, tagNames: [],
  parsed: {
    name, company: null, role: null, presence: "participant", location: null, email: null, linkedin_url: linkedinUrl, met_at: null,
    topics: [], action_items: [], follow_up_recommendation: null, follow_up_days: null, relationship_score_suggestion: 3,
    relevance: null, tags: [], summary: `Chat with ${name}`, key_facts: [], opportunities: [], implied_next_steps: [],
    shared_interests: [], suggested_next_message: null, confidence: 0.9, interaction_date: null, low_confidence_fields: [],
  },
});

/** A dated commitment as a review sends it: the name the note gave, and no contact id. */
const commitment = (title: string, personName: string | null): NoteBatchCommitmentInput => ({
  title, personName, description: null, rawDatePhrase: "by Friday", dueDateIso: isoDay(new Date()), yearInferred: false,
  actionKind: "task", confidenceScore: 80, sourceExcerpt: title, dateBasis: "relative", anchorIso: isoDay(new Date()),
});

/** A capture through the real save path, the one the Capture page and a profile's log sheet use. */
const saveNote = (userId: string, sourceText: string, participants: NoteBatchParticipantInput[], over: Partial<SaveNoteBatchInput> = {}) =>
  saveNoteBatch(userId, {
    sourceText, sourceHash: hashSourceNote(sourceText), anchorIso: isoDay(new Date()), anchorBasis: "upload", entryPoint: "capture",
    participants, commitments: [], skipped: { relative: 0, unverifiable: 0, past: 0 }, ...over,
  });

/**
 * The tour's note when the matcher misses: an unmarked copy of the example, here with the
 * LinkedIn link the review card's web lookup may have found for somebody new.
 */
const saveTourCopy = async (userId: string) => {
  const out = await saveNote(userId, TOUR_EXAMPLE_NOTE, [card("Priya Natarajan", null, "https://www.linkedin.com/in/priya-natarajan-77")]);
  if (out.created !== 1) throw new Error("the tour's note did not create a copy");
  return { id: out.contactIds[0], batchId: out.batchId };
};

type Kept = Record<
  string,
  [
    | typeof contacts
    | typeof interactions
    | typeof noteBatches
    | typeof reminders
    | typeof chatThreads
    | typeof targetCompanies
    | typeof eventCompanies,
    string,
  ]
>;
/** Which of these rows have gone missing since. */
const missing = (kept: Kept) => async (): Promise<string[]> => {
  const db = await getDb();
  const lost: string[] = [];
  for (const [what, [table, id]] of Object.entries(kept)) {
    if (!(await db.select({ id: table.id }).from(table).where(eq(table.id, id))).length) lost.push(what);
  }
  return lost;
};

const startChat = async (userId: string, title: string, questions: string[]) => {
  const db = await getDb();
  const [thread] = await db.insert(chatThreads).values({ userId, title }).returning();
  for (const content of questions) await db.insert(chatMessages).values({ threadId: thread.id, userId, role: "user", content });
  return thread.id;
};

/**
 * A real Priya Natarajan, and what a person keeps about someone: a note on her, the capture
 * that saved it, its reminder with no person on it, and a chat about where she works.
 * Returns what has gone missing since.
 */
async function addRealNamesake() {
  const db = await getDb();
  const [person] = await db.insert(contacts).values({ userId: DEMO, fullName: "Priya Natarajan", source: "linkedin", notes: "Climbing gym" }).returning();
  const [note] = await db.insert(interactions).values({ userId: DEMO, contactId: person.id, interactionType: "note", interactionDate: new Date(), rawNotes: "Real note" }).returning();
  const [batch] = await db.insert(noteBatches).values({
    userId: DEMO, sourceHash: "real-namesake", sourceText: "Climbed with Priya", anchorDate: new Date(),
    result: batchResult([{ contactId: person.id, name: "Priya Natarajan" }]),
  }).returning();
  const [reminder] = await db.insert(reminders).values({ userId: DEMO, contactId: null, title: "Book the climbing gym", noteBatchId: batch.id }).returning();
  const chat = await startChat(DEMO, "Priya", ["Is Priya Natarajan still at Lumen Labs?"]);
  return missing({
    contact: [contacts, person.id],
    note: [interactions, note.id],
    capture: [noteBatches, batch.id],
    reminder: [reminders, reminder.id],
    chat: [chatThreads, chat],
  });
}

/**
 * Every way the removal is reached, through the actions the buttons call. First after a tour:
 * the real namesake arrived while none was running. Then during one, with what a person may
 * really add meanwhile. In each case all of it must still be there, and no example may be.
 */
async function removalDoors() {
  process.env.ORBIT_DEMO_DATA = "off";
  (process.env as Record<string, string>).NODE_ENV = "development";
  // Revalidation needs a Next request. The real module object: the actions read it per call.
  (createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};
  const tour = await import("../src/actions/tour");
  const { completeOnboarding, resetOnboarding } = await import("../src/actions/onboarding");
  const { removeOnboardingExamples } = await import("../src/actions/onboarding-examples");
  const { createContactDetailed, updateContact } = await import("../src/actions/contacts");
  const db = await getDb();

  /** Moves everything the account has, and its tour, three weeks into the past. */
  const weeksPass = async () => {
    const back = sql`interval '21 days'`;
    for (const table of [contacts, interactions, noteBatches, reminders, chatThreads]) {
      await db.execute(sql`UPDATE ${table} SET created_at = created_at - ${back} WHERE user_id = ${DEMO}`);
    }
    await db.execute(sql`UPDATE user_settings SET tour_started_at = tour_started_at - ${back},
      tour_exited_at = tour_exited_at - ${back}, tour_completed_at = tour_completed_at - ${back} WHERE user_id = ${DEMO}`);
  };
  const setTour = (values: Partial<typeof userSettings.$inferInsert>) =>
    db.update(userSettings).set(values).where(eq(userSettings.userId, DEMO));
  /** What the Capture stop leaves when the matcher misses, and whether all of it is gone. */
  const captureTwin = async () => {
    const twin = await saveTourCopy(DEMO);
    const lost = missing({ contact: [contacts, twin.id], capture: [noteBatches, twin.batchId] });
    return async () => (await lost()).length === 2;
  };
  const expect = (what: string, ok: boolean) => {
    if (!ok) throw new Error(what);
  };
  const example = async (firstName: string) => (await exampleIds(DEMO)).find((c) => c.fullName.startsWith(firstName))!.id;
  /** An import through the real engine. Returns the contact each row landed on. */
  const runImport = async (importType: string, payloads: ImportJobRowPayload[]) => {
    const [job] = await db.insert(imports).values({ userId: DEMO, importType, fileName: "f", status: "processing", totalRows: payloads.length, stats: {} }).returning();
    await db.insert(importJobRows).values(payloads.map((payload, rowIndex) => ({ importId: job.id, userId: DEMO, rowIndex, payload })));
    await runImportJobById(job.id).catch((err: unknown) => {
      if (!String(err).includes("static generation store missing")) throw err;
    });
    const rows = await db.select().from(importJobRows).where(eq(importJobRows.importId, job.id)).orderBy(importJobRows.rowIndex);
    expect(`the import saved every row (${rows.map((r) => r.status).join(", ")})`, rows.every((r) => r.status === "done" && r.contactId));
    return rows.map((r) => r.contactId!);
  };
  /** The LinkedIn export the tour's last stop asks for, with two people who share an example's name. */
  const importConnections = async () => {
    const row = (index: number, firstName: string, lastName: string, company: string) => ({
      index, firstName, lastName, company, position: "Designer", connectedOn: "15 Mar 2024",
      email: `${firstName}@${company}.test`.toLowerCase(), url: `https://www.linkedin.com/in/${firstName}-${lastName}-real`.toLowerCase(),
    });
    const [marcus, jordan] = await runImport("linkedin_connections", [row(0, "Marcus", "Bell", "Acme"), row(1, "Jordan", "Kim", "Globex")]);
    return missing({ "Marcus Bell": [contacts, marcus], "Jordan Kim": [contacts, jordan] });
  };
  const whatsappChat = (key: string, displayName: string, resolvedContactId: string, phoneE164: string | null): ChatConversationRowPayload => ({
    kind: "chat_conversation", source: "whatsapp", conversationKey: key, isGroup: false, title: displayName,
    participant: { key, displayName, phoneE164, email: null }, resolvedContactId, createIfUnmatched: true,
    sessions: [{ startAt: "2026-01-10T10:00:00.000Z", endAt: "2026-01-10T10:20:00.000Z", messageCount: 3, direction: "in", transcript: `[10:00] ${displayName}: see you there` }],
  });
  type Lost = () => Promise<string[]>;

  const doors: [string, () => Promise<Lost>][] = [
    ["setup skipped, no tour ever taken", async () => {
      await completeOnboarding({});
      const lost = await addRealNamesake();
      expect("the Remove button finds nothing", (await removeOnboardingExamples()).removed === 0);
      await resetOnboarding({ path: "quick" });
      return lost;
    }],
    ["the first tour, by someone who already knows a Priya Natarajan", async () => {
      const lost = await addRealNamesake();
      await weeksPass();
      await tour.startInAppTour();
      await tour.finishTour();
      return lost;
    }],
    ["finished; weeks later, Take the tour again and finish that", async () => {
      await tour.startInAppTour();
      await tour.finishTour();
      await weeksPass();
      const lost = await addRealNamesake();
      await resetOnboarding({ path: "tour" });
      expect("nothing of hers goes before the replay starts", (await lost()).length === 0);
      await tour.startInAppTour();
      await tour.finishTour();
      return lost;
    }],
    ["finished; weeks later, Quick setup again", async () => {
      await tour.startInAppTour();
      await tour.finishTour();
      await weeksPass();
      const lost = await addRealNamesake();
      await resetOnboarding({ path: "quick" });
      return lost;
    }],
    ["exited; weeks later, restarted from the first stop", async () => {
      await tour.startInAppTour();
      await tour.exitTour();
      await weeksPass();
      const lost = await addRealNamesake();
      await tour.restartTour();
      return lost;
    }],
    ["exited; weeks later, resumed and finished", async () => {
      await tour.startInAppTour();
      await tour.exitTour();
      await weeksPass();
      const lost = await addRealNamesake();
      await tour.resumeTour();
      const twinGone = await captureTwin();
      const { removed } = await tour.finishTour();
      expect(`the six examples and the new twin go, nobody else (removed ${removed})`, removed === 7 && (await twinGone()));
      return lost;
    }],
    ["a second tab, still showing the rail weeks after the tour ended", async () => {
      await tour.startInAppTour();
      await tour.finishTour();
      await weeksPass();
      const lost = await addRealNamesake();
      await tour.exitTour();
      expect("Exit in the old tab takes nothing", (await lost()).length === 0);
      expect("Finish in the old tab takes nobody", (await tour.finishTour()).removed === 0);
      expect("the Remove button on an old dashboard takes nobody", (await removeOnboardingExamples()).removed === 0);
      return lost;
    }],
    ["two tabs finishing at the same moment", async () => {
      const lost = await addRealNamesake();
      await weeksPass();
      await tour.startInAppTour();
      const twinGone = await captureTwin();
      await Promise.all([tour.finishTour(), tour.finishTour()]);
      expect("the twin is gone", await twinGone());
      return lost;
    }],
    ["a tour whose example people were never planted", async () => {
      await ensureUserSettings(DEMO);
      await setTour({ tourStartedAt: new Date() });
      await weeksPass();
      const lost = await addRealNamesake();
      expect("Finish removes nobody", (await tour.finishTour()).removed === 0);
      return lost;
    }],
    ["the end was recorded but the removal failed; weeks later, the Remove button", async () => {
      await tour.startInAppTour();
      const twinGone = await captureTwin();
      await setTour({ tourExitedAt: new Date() });
      await weeksPass();
      const lost = await addRealNamesake();
      const { removed } = await removeOnboardingExamples();
      expect(`the six examples and the tour's twin go, nobody else (removed ${removed})`, removed === 7 && (await twinGone()));
      return lost;
    }],
    ["the same, but the tour is taken again instead", async () => {
      await tour.startInAppTour();
      await setTour({ tourCompletedAt: new Date() });
      await weeksPass();
      const lost = await addRealNamesake();
      await resetOnboarding({ path: "tour" });
      return lost;
    }],
    ["a merge with an example, undone weeks after the tour", async () => {
      await tour.startInAppTour();
      const marcus = (await exampleIds(DEMO)).find((c) => c.fullName.startsWith("Marcus"))!;
      const [bea] = await db.insert(contacts).values({ userId: DEMO, fullName: "Bea Winner", source: "linkedin" }).returning();
      const { mergeId } = await mergeContacts(DEMO, bea.id, marcus.id);
      await tour.finishTour();
      await unmergeContacts(DEMO, mergeId);
      expect("the undo brings the example back, marked", (await countTourExamples(DEMO)) === 1);
      await weeksPass();
      const lost = await addRealNamesake();
      expect("the Remove button takes that one example", (await removeOnboardingExamples()).removed === 1);
      return lost;
    }],
    ["an operator reset that left the examples, then a new tour", async () => {
      await tour.startInAppTour();
      await setTour({ tourStartedAt: null });
      await weeksPass();
      const lost = await addRealNamesake();
      await tour.startInAppTour();
      await tour.finishTour();
      return lost;
    }],

    // While the tour is open. The rail stays up for days if nobody closes it.
    ["open tour: a real Priya Natarajan added by hand, with a note, a capture and a chat; Exit", async () => {
      await tour.startInAppTour();
      const lost = await addRealNamesake();
      await tour.exitTour();
      return lost;
    }],
    ["open tour: the LinkedIn import its last stop asks for; Finish", async () => {
      await tour.startInAppTour();
      const lost = await importConnections();
      await tour.finishTour();
      return lost;
    }],
    ["an exit whose removal failed; weeks later the import, then Resume and Finish", async () => {
      await tour.startInAppTour();
      await setTour({ tourExitedAt: new Date() });
      await weeksPass();
      const lost = await importConnections();
      await tour.resumeTour();
      await tour.finishTour();
      return lost;
    }],
    ["open tour: its chat, carried on with real questions", async () => {
      await tour.startInAppTour();
      const chat = await startChat(DEMO, "Lumen Labs", ["Who do I know at Lumen Labs?", "Draft a thank-you to Ada for the referral", "What did she say about the visa?"]);
      await tour.finishTour();
      return missing({ chat: [chatThreads, chat] });
    }],
    ["open tour: an address book that lands on two examples, one row with a phone and an email", async () => {
      await tour.startInAppTour();
      const priya = await example("Priya");
      const grace = await example("Grace");
      const landed = await runImport("contacts_file", [
        { kind: "contacts_file_contact", fullName: "Priya Natarajan", firstName: "Priya", lastName: "Natarajan", company: "",
          title: "Software Engineer", email: "priya@initech.test", phone: "+14155550123", linkedinUrl: "", notes: "" },
        { kind: "contacts_file_contact", fullName: "Grace Holloway", firstName: "Grace", lastName: "Holloway", company: "",
          title: "Professor of Computer Science", email: "", phone: "", linkedinUrl: "", notes: "" },
      ]);
      expect("the import matched the examples", landed[0] === priya && landed[1] === grace);
      await tour.finishTour();
      return missing({ Priya: [contacts, priya], Grace: [contacts, grace] });
    }],
    ["open tour: a phone typed onto an example", async () => {
      await tour.startInAppTour();
      const sam = await example("Sam");
      await updateContactForUser(DEMO, sam, { phone: "+14155550125" }, { by: "user", skipRevalidate: true, skipEmbedding: true, skipSummary: true });
      await tour.finishTour();
      return missing({ Sam: [contacts, sam] });
    }],
    ["open tour: examples turned into real people in the edit form", async () => {
      await tour.startInAppTour();
      const [sam, marcus] = [await example("Sam"), await example("Marcus")];
      await updateContact(sam, { fullName: "Dana Reyes", firstName: "Dana", lastName: "Reyes", company: "Acme", title: "VP Sales", notes: "My first manager" });
      await updateContact(marcus, { fullName: "Marcus Bell", firstName: "Marcus", lastName: "Bell", notes: "Plays squash on Tuesdays" });
      await tour.finishTour();
      return missing({ "Dana Reyes": [contacts, sam], "their Marcus Bell": [contacts, marcus] });
    }],
    ["open tour: a real person added in the form, who has an example's name and title", async () => {
      await tour.startInAppTour();
      await createContactDetailed({ fullName: "Priya Natarajan", company: "Initech", title: "Software Engineer", notes: "College roommate" }, { typedName: true });
      const [typed] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, DEMO), sql`${contacts.notes} LIKE '%College roommate%'`));
      await tour.finishTour();
      return missing({ "what was typed about her": [contacts, typed.id] });
    }],
    ["open tour: an example's job changed from the chat", async () => {
      await tour.startInAppTour();
      const [marcus, sam] = [await example("Marcus"), await example("Sam")];
      await chatWriteNamed("update_contact")!.commit(DEMO, { contactId: marcus, company: "Acme" }, { messageId: randomUUID(), actionId: "a1" });
      await chatWriteNamed("update_contact")!.commit(DEMO, { contactId: sam, title: "VP Sales" }, { messageId: randomUUID(), actionId: "a2" });
      await tour.finishTour();
      return missing({ "Marcus at Acme": [contacts, marcus], "Sam, VP Sales": [contacts, sam] });
    }],
    ["open tour: a LinkedIn link typed onto an example and onto the tour's copy", async () => {
      await tour.startInAppTour();
      const marcus = await example("Marcus");
      const copy = await saveTourCopy(DEMO);
      await updateContact(marcus, { linkedinUrl: "https://www.linkedin.com/in/marcus-bell-real" });
      await updateContact(copy.id, { linkedinUrl: "https://www.linkedin.com/in/priya-natarajan-real" });
      await tour.finishTour();
      return missing({ Marcus: [contacts, marcus], "the copy": [contacts, copy.id] });
    }],
    ["open tour: WhatsApp chats filed on an example and on the tour's copy", async () => {
      await tour.startInAppTour();
      const jordan = await example("Jordan");
      const copy = await saveTourCopy(DEMO);
      await runImport("whatsapp_chat", [whatsappChat("c1", "Jordan Kim", jordan, null), whatsappChat("c2", "Priya Natarajan", copy.id, "+14155550124")]);
      const messages = await db.select({ id: interactions.id, contactId: interactions.contactId }).from(interactions)
        .where(and(eq(interactions.userId, DEMO), sql`${interactions.importId} IS NOT NULL`));
      expect("each chat was filed", messages.length === 2);
      await tour.finishTour();
      return missing({ "Jordan's messages": [interactions, messages.find((m) => m.contactId === jordan)!.id], "the copy's messages": [interactions, messages.find((m) => m.contactId === copy.id)!.id] });
    }],
    ["open tour: a real person added to the tour's note before it was read", async () => {
      await tour.startInAppTour();
      const out = await saveNote(DEMO, `${TOUR_EXAMPLE_NOTE} Also met Jordan Kim.`, [card("Priya Natarajan", await example("Priya")), card("Jordan Kim")]);
      const [note] = await db.select({ id: interactions.id }).from(interactions).where(eq(interactions.contactId, out.contactIds[1]));
      await tour.finishTour();
      return missing({ "Jordan Kim": [contacts, out.contactIds[1]], note: [interactions, note.id], capture: [noteBatches, out.batchId] });
    }],
    ["open tour: a real note the matcher put on an example", async () => {
      await tour.startInAppTour();
      const marcus = await example("Marcus");
      const out = await saveNote(DEMO, "Marcus Bell from the climbing gym is moving to Berlin. Call him by Friday. Find a flat by Friday.", [card("Marcus Bell", marcus)], {
        commitments: [commitment("Call Marcus", "Marcus Bell"), commitment("Find a flat", null)],
      });
      const [call, flat] = out.result.reminders;
      expect("one reminder is on the example, one on nobody", call.contactId === marcus && flat.contactId === null);
      await tour.finishTour();
      return missing({ capture: [noteBatches, out.batchId], "the reminder about him": [reminders, call.id], "the other reminder": [reminders, flat.id] });
    }],
    ["open tour: notes from an example's page that are also about somebody else", async () => {
      await tour.startInAppTour();
      const priya = await example("Priya");
      const [ada] = await db.insert(contacts).values({ userId: DEMO, fullName: "Ada Real", source: "linkedin" }).returning();
      const fromHerPage = (text: string, over: Partial<SaveNoteBatchInput>) =>
        saveNote(DEMO, text, [card("Priya Natarajan", priya)], { entryPoint: "profile", seedContactId: priya, ...over });
      const mention = (text: string, contactId: string | null) => ({ text, contactId, context: text, nearPerson: "Priya Natarajan", confidence: contactId ? 1 : 0, matchedBy: contactId ? ("user_pick" as const) : null });
      const passport = await fromHerPage("She reminded me to renew my passport by Friday.", { commitments: [commitment("Renew my passport", null)] });
      const linked = await fromHerPage("She put me in touch with Ada Real.", { mentions: [mention("Ada Real", ada.id)] });
      const unknown = await fromHerPage("Dana Reyes at Acme handles the visas.", { mentions: [mention("Dana Reyes", null)] });
      await tour.finishTour();
      return missing({
        "the passport note": [noteBatches, passport.batchId], "its reminder": [reminders, passport.result.reminders[0].id],
        "the note about Ada": [noteBatches, linked.batchId], "the note about somebody new": [noteBatches, unknown.batchId],
      });
    }],
    ["open tour: a recorded meeting, started from an example's page, that names nobody else", async () => {
      await tour.startInAppTour();
      const marcus = await example("Marcus");
      const out = await saveNote(DEMO, "Video call. Pricing review with Marcus Bell.", [card("Marcus Bell", marcus)], {
        entryPoint: "profile", seedContactId: marcus,
        meeting: {
          summary: { sessionId: randomUUID(), title: "Pricing review", summary: "Agreed the price", keyPoints: [], decisions: ["Price per workspace"], actionItems: [], blockers: [], openQuestions: [], durationMs: 60_000, startedAtIso: new Date().toISOString() },
          extraReminders: [],
        },
      });
      await tour.finishTour();
      return missing({ meeting: [noteBatches, out.batchId] });
    }],
    ["finished; weeks later a chat about a Marcus Bell who is not a contact, then the tour again", async () => {
      await tour.startInAppTour();
      await tour.finishTour();
      await weeksPass();
      const chat = await startChat(DEMO, "Cold email", ["Draft a cold email to Marcus Bell at Stripe"]);
      await tour.restartTour();
      await tour.finishTour();
      return missing({ chat: [chatThreads, chat] });
    }],
    ["the end was recorded but the removal failed; weeks later the same chat, then the Remove button", async () => {
      await tour.startInAppTour();
      await setTour({ tourCompletedAt: new Date() });
      await weeksPass();
      const chat = await startChat(DEMO, "Cold email", ["Draft a cold email to Marcus Bell at Stripe"]);
      expect("the Remove button takes the six examples", (await removeOnboardingExamples()).removed === 6);
      return missing({ chat: [chatThreads, chat] });
    }],
    ["the first tour, with one of the cast's companies on the target list", async () => {
      await addTargetCompany(DEMO, "Northwind Robotics", 1, "Dream job");
      const [target] = await db.select({ id: targetCompanies.id }).from(targetCompanies).where(eq(targetCompanies.userId, DEMO));
      await tour.startInAppTour();
      await tour.finishTour();
      return missing({ target: [targetCompanies, target.id] });
    }],
    ["the first tour, with one of the cast's companies hiring at an event", async () => {
      const company = (await resolveCompany(DEMO, "Lumen Labs"))!;
      const [fair] = await db.insert(events).values({ userId: DEMO, title: "Career fair" }).returning();
      const [employer] = await db.insert(eventCompanies).values({ userId: DEMO, eventId: fair.id, companyId: company.id, role: "employer", source: "paste" }).returning();
      await tour.startInAppTour();
      await tour.finishTour();
      return missing({ employer: [eventCompanies, employer.id] });
    }],
    ["an ordinary tour leaves nothing behind", async () => {
      await tour.startInAppTour();
      const priya = await example("Priya");
      // The log stop: a line under Notes on her page, which the sheet saves as a capture. What it
      // sets off is about the examples too.
      await saveNote(DEMO, "Marcus Bell told her about me. Send her my resume by Friday.", [card("Priya Natarajan", priya)], {
        entryPoint: "profile", seedContactId: priya, commitments: [commitment("Send her my resume", "Priya Natarajan")],
        mentions: [{ text: "Marcus Bell", context: null, nearPerson: null, contactId: await example("Marcus"), confidence: 1, matchedBy: "user_pick" }],
      });
      const { batchId } = await saveNote(DEMO, TOUR_EXAMPLE_NOTE, [card("Priya Natarajan", priya)], { commitments: [commitment("Send her the updated resume", "Priya Natarajan")] });
      await db.insert(reminders).values({ userId: DEMO, contactId: null, title: "Send the resume", noteBatchId: batchId });
      await db.update(reminders).set({ status: "completed", completedAt: new Date() }).where(eq(reminders.contactId, priya));
      await startChat(DEMO, "Lumen Labs", ["Who do I know at Lumen Labs?"]);
      // The matcher missed once too, and research found the copy a profile link on its own.
      const copy = await saveNote(DEMO, TOUR_EXAMPLE_NOTE, [card("Priya Natarajan")]);
      await updateContactForUser(DEMO, copy.contactIds[0], { linkedinUrl: "https://www.linkedin.com/in/priya-natarajan-78" }, { by: "web", skipRevalidate: true, skipEmbedding: true, skipSummary: true });
      await tour.finishTour();
      const left: string[] = [];
      for (const table of [contacts, contactIdentities, interactions, actionItems, noteBatches, reminders, chatThreads, companies]) {
        const res = await db.execute(sql`SELECT count(*)::int AS n FROM ${table} WHERE user_id = ${DEMO}`);
        const n = Number((res.rows?.[0] as { n?: number } | undefined)?.n ?? 0);
        if (n) left.push(`${n} in ${getTableName(table)}`);
      }
      expect(`left behind: ${left.join(", ")}`, left.length === 0);
      return missing({});
    }],
  ];

  const broken: string[] = [];
  for (const [name, open] of doors) {
    await purgeUserData(DEMO, { keepSettings: false });
    let problem: string | null = null;
    try {
      const lost = await (await open())();
      if (lost.length) problem = `lost: ${lost.join(", ")}`;
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
    console.log(problem ? `  FAIL ${name}: ${problem}` : `  ok  ${name}`);
    if (problem) broken.push(name);
  }
  await purgeUserData(DEMO, { keepSettings: false });
  check("no door into the removal takes anything real", broken.length === 0, `${broken.length} of ${doors.length} do`);
}

async function main() {
  console.log("Onboarding example people…");
  const db = await getDb();
  await purgeUserData(USER, { keepSettings: false }).catch(() => null);
  await ensureUserSettings(USER);

  console.log("\nseeding");
  const before = await counts();
  const seeded = await seedTourExamples(USER);
  check("seeds the whole cast", seeded.seeded === EXAMPLE_PEOPLE.length, String(seeded.seeded));
  const after = await counts();
  check("every example contact is marked", (await exampleIds()).length === EXAMPLE_PEOPLE.length);
  check("interactions, briefs, reminders and identities came with them",
    after.interactions > before.interactions && after.briefs === EXAMPLE_PEOPLE.length && after.reminders === 3 && after.identities >= EXAMPLE_PEOPLE.length);
  const marks = await db.select({ mailFree: contactBriefs.mailFree }).from(contactBriefs).where(eq(contactBriefs.userId, USER));
  check("their briefs are marked as written without mail", marks.length > 0 && marks.every((b) => b.mailFree === 1));
  check("seeding again is a no-op", (await seedTourExamples(USER)).seeded === 0 && (await counts()).contacts === after.contacts);
  check("countTourExamples sees six", (await countTourExamples(USER)) === 6);

  console.log("\na clean removal takes everything back to zero");
  const clean = await removeTourExamples(USER, { since: new Date(Date.now() - 60_000) });
  check("removes all six", clean.removed === 6, String(clean.removed));
  const afterClean = await counts();
  check("no contact, interaction, reminder, brief or identity remains", Object.values(afterClean).every((v) => v === 0), JSON.stringify(afterClean));
  const [castCompanies] = await db.select({ n: sql<number>`count(*)::int` }).from(companies).where(eq(companies.userId, USER));
  check("the cast's companies are gone once nobody works there", Number(castCompanies?.n ?? 0) === 0, String(castCompanies?.n));
  check("countTourExamples is back to zero", (await countTourExamples(USER)) === 0);
  check("removing again removes nothing", (await removeTourExamples(USER, { since: new Date() })).removed === 0);
  await seedTourExamples(USER);

  console.log("\nwhat the examples must not affect");
  const usage = await contactUsageForUser(USER);
  check("the plan's contact usage ignores them", usage.used === 0, String(usage.used));
  const headroom = await contactHeadroomForUser(USER);
  check("headroom is untouched", headroom === null || headroom === usage.limit, String(headroom));
  check("the first-run gate still sees an empty account", await needsOnboarding(USER));

  // The removal knows the tour's capture by its text, so nothing on the way from the box to
  // the saved row may add to it: not the box, the job's corpus, nor a split or a mail reading.
  const boxText = `${appendHandoff("", TOUR_EXAMPLE_NOTE)}\n`;
  const stored = assembleCaptureCorpus({ inputText: boxText, ingestedBlocks: [] });
  const read = (await normalizePastedCaptureText(stored, "UTC")).sources;
  check("the tour's note is stored as it was pre-filled",
    hashSourceNote(stored) === hashSourceNote(TOUR_EXAMPLE_NOTE) && splitMeetings(stored).length === 0 && !read.includes("email") && !read.includes("calendar"), read.join(","));

  console.log("\nwhat a person might do during the tour");
  const priya = (await exampleIds()).find((c) => c.fullName.startsWith("Priya"))!;
  const marcus = (await exampleIds()).find((c) => c.fullName.startsWith("Marcus"))!;
  const sam = (await exampleIds()).find((c) => c.fullName.startsWith("Sam"))!;
  await db.insert(interactions).values({ userId: USER, contactId: priya.id, interactionType: "note", interactionDate: new Date(), rawNotes: "Practice note on Priya" });
  await createReminderForUser(USER, { contactId: priya.id, title: "Practice reminder" });
  // A real person, and a real person's own reminder.
  const [real] = await db.insert(contacts).values({ userId: USER, fullName: "Ada Real", firstName: "Ada", lastName: "Real" }).returning();
  await createReminderForUser(USER, { contactId: real.id, title: "Real reminder" });
  // A capture that missed the matcher and created an unmarked twin of the example.
  await saveTourCopy(USER);
  // Merges either way round.
  const [realWinner] = await db.insert(contacts).values({ userId: USER, fullName: "Bea Winner", source: "linkedin" }).returning();
  await mergeContacts(USER, realWinner.id, marcus.id);
  const [realLoser] = await db.insert(contacts).values({ userId: USER, fullName: "Cal Loser", source: "linkedin" }).returning();
  await mergeContacts(USER, sam.id, realLoser.id);
  const winnerRow = await db.query.contacts.findFirst({ where: eq(contacts.id, realWinner.id), columns: { source: true } });
  check("a real winner keeps its own source after absorbing an example", winnerRow?.source === "linkedin", String(winnerRow?.source));
  const samRow = await db.query.contacts.findFirst({ where: eq(contacts.id, sam.id), columns: { source: true } });
  check("an example that absorbs a real person stops being an example", samRow?.source !== TOUR_EXAMPLE_SOURCE, String(samRow?.source));

  // ONBOARD-8: the tour's Capture stop saves a note batch about Priya; its "From notes"
  // reminder can carry no contact, so the contact cascade alone leaves it behind. The Chat stop
  // leaves a thread about Lumen Labs. A real capture and a real chat must survive.
  const tourBatch = await saveNote(USER, TOUR_EXAMPLE_NOTE, [card("Priya Natarajan", priya.id)]);
  await db.insert(reminders).values({ userId: USER, contactId: null, title: "Priya passes resume along", noteBatchId: tourBatch.batchId });
  const [realBatch] = await db.insert(noteBatches).values({
    userId: USER, sourceHash: "real-batch", sourceText: "Lunch with Ada", anchorDate: new Date(),
    result: batchResult([{ contactId: real.id, name: "Ada Real" }]),
  }).returning();
  await db.insert(reminders).values({ userId: USER, contactId: null, title: "Real note reminder", noteBatchId: realBatch.id });
  await startChat(USER, "Contacts at Lumen Labs", ["Who do I know at Lumen Labs?"]);
  const realThread = await startChat(USER, "Stripe people", ["Who do I know at Stripe?"]);
  const emptyThread = await startChat(USER, "New chat", []);

  console.log("\nremoval");
  const settingsRow = await ensureUserSettings(USER);
  const since = new Date(Date.now() - 60_000);
  void settingsRow;
  const removed = await removeTourExamples(USER, { since });
  check("removes the remaining examples and the twin", removed.removed === 5, String(removed.removed));
  const left = await db.select({ id: contacts.id, fullName: contacts.fullName, source: contacts.source }).from(contacts).where(eq(contacts.userId, USER));
  const names = left.map((c) => c.fullName).sort();
  check("the real people survive: Ada, Bea (winner) and Sam (now real)", names.join(",") === ["Ada Real", "Bea Winner", "Sam Okafor"].join(","), names.join(","));
  check("no example marker is left anywhere", left.every((c) => c.source !== TOUR_EXAMPLE_SOURCE));
  const rem = (await db.select({ title: reminders.title }).from(reminders).where(eq(reminders.userId, USER))).map((r) => r.title);
  check("the practice reminder went with Priya", !rem.includes("Practice reminder"), rem.join(","));
  check("the real reminder stays", rem.includes("Real reminder"), rem.join(","));
  // Marcus's reminder was repointed to Bea by the merge; Sam is real now and has none.
  check("the reminder adopted through a merge stays with its real owner", rem.includes("Email Marcus after you apply"), rem.join(","));
  check("the tour capture's headless reminder is gone", !rem.includes("Priya passes resume along"), rem.join(","));
  check("a real capture's reminder stays", rem.includes("Real note reminder"), rem.join(","));
  const batches = (await db.select({ id: noteBatches.id }).from(noteBatches).where(eq(noteBatches.userId, USER))).map((b) => b.id);
  check("the tour capture is gone and the real one stays", batches.length === 1 && batches[0] === realBatch.id, batches.join(","));
  const threads = (await db.select({ id: chatThreads.id }).from(chatThreads).where(eq(chatThreads.userId, USER))).map((t) => t.id);
  check("the tour chat is gone; a real one and one with no question stay", threads.length === 2 && threads.includes(realThread) && threads.includes(emptyThread), threads.join(","));
  const notes = await db.select({ id: interactions.id }).from(interactions).where(and(eq(interactions.userId, USER), eq(interactions.contactId, priya.id)));
  check("the practice note is gone", notes.length === 0);
  const orphaned = await db.execute(sql`SELECT count(*)::int AS n FROM ${companies} co WHERE co.user_id = ${USER} AND NOT EXISTS (SELECT 1 FROM ${contacts} c WHERE c.company_id = co.id)`);
  check("no cast company is left without a contact", Number((orphaned.rows?.[0] as { n?: number } | undefined)?.n ?? 0) === 0);
  check("countTourExamples is back to zero", (await countTourExamples(USER)) === 0);
  check("removing again removes nothing", (await removeTourExamples(USER, { since })).removed === 0);

  console.log("\na full purge leaves nothing");
  await seedTourExamples(USER);
  await purgeUserData(USER, { keepSettings: false });
  const end = await counts();
  check("no contact, interaction, reminder, brief or identity remains", Object.values(end).every((v) => v === 0), JSON.stringify(end));
  await db.delete(userSettings).where(eq(userSettings.userId, USER));

  console.log("\nafter the tour: every door into the removal");
  await removalDoors();

  console.log("\nAll onboarding example checks passed.");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("\nFAILED:", e);
    process.exit(1);
  });

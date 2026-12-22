/**
 * The guided tour's example people, end to end on PGlite: seeding plants exactly the cast
 * and nothing the plan or the gate can see; removal takes every example row with it — the
 * reminder someone marked done, the note they logged on Priya, a twin a capture created —
 * and leaves every real row alone, including a real person merged with an example either
 * way round. Then a full purge leaves nothing behind, and every door into the removal is
 * opened after the tour is over, with a real person in the account who has an example's name.
 *
 * Run: npx tsx scripts/smoke-onboarding-examples.ts
 */
import "./smoke/_env";

import { createRequire } from "node:module";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  actionItems,
  chatMessages,
  chatThreads,
  companies,
  contactBriefs,
  contactIdentities,
  contacts,
  interactions,
  noteBatches,
  reminders,
  userSettings,
  type NoteBatchResult,
} from "../src/db/schema";
import { mergeContacts, unmergeContacts } from "../src/lib/contact-merge";
import { contactHeadroomForUser, contactUsageForUser } from "../src/lib/contact-writes";
import { needsOnboarding } from "../src/lib/onboarding";
import { EXAMPLE_PEOPLE, TOUR_EXAMPLE_NOTE } from "../src/lib/onboarding-examples/cast";
import { TOUR_EXAMPLE_SOURCE } from "../src/lib/onboarding-examples/marker";
import { removeTourExamples } from "../src/lib/onboarding-examples/remove";
import { seedTourExamples } from "../src/lib/onboarding-examples/seed";
import { countTourExamples } from "../src/lib/onboarding-examples/status";
import { createReminderForUser } from "../src/lib/reminder-writes";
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
  const [thread] = await db.insert(chatThreads).values({ userId: DEMO, title: "Priya" }).returning();
  await db.insert(chatMessages).values({ threadId: thread.id, userId: DEMO, role: "user", content: "Is Priya Natarajan still at Lumen Labs?" });
  return async (): Promise<string[]> => {
    const has = async (table: typeof contacts | typeof interactions | typeof noteBatches | typeof reminders | typeof chatThreads, id: string) =>
      (await db.select({ id: table.id }).from(table).where(eq(table.id, id))).length === 1;
    const kept = {
      contact: await has(contacts, person.id),
      note: await has(interactions, note.id),
      capture: await has(noteBatches, batch.id),
      reminder: await has(reminders, reminder.id),
      chat: await has(chatThreads, thread.id),
    };
    return Object.entries(kept).flatMap(([what, ok]) => (ok ? [] : [what]));
  };
}

/**
 * Every way the removal is reached, through the actions the buttons call. In each case the
 * real namesake arrived while no tour was running, so all of her must still be there, and no
 * example may be.
 */
async function removalDoors() {
  process.env.ORBIT_DEMO_DATA = "off";
  (process.env as Record<string, string>).NODE_ENV = "development";
  // Revalidation needs a Next request. The real module object: the actions read it per call.
  (createRequire(__filename)("next/cache") as { revalidatePath: () => void }).revalidatePath = () => {};
  const tour = await import("../src/actions/tour");
  const { completeOnboarding, resetOnboarding } = await import("../src/actions/onboarding");
  const { removeOnboardingExamples } = await import("../src/actions/onboarding-examples");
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
  /** What the Capture stop leaves when the matcher misses: an unmarked copy of an example. */
  const captureTwin = async () => {
    const [twin] = await db.insert(contacts).values({ userId: DEMO, fullName: "Priya Natarajan", source: "capture", notes: TOUR_EXAMPLE_NOTE }).returning();
    return async () => (await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, twin.id))).length === 0;
  };
  const expect = (what: string, ok: boolean) => {
    if (!ok) throw new Error(what);
  };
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
  ];

  const broken: string[] = [];
  for (const [name, open] of doors) {
    await purgeUserData(DEMO, { keepSettings: false });
    let problem: string | null = null;
    try {
      const lost = await (await open())();
      if (lost.length) problem = `the real Priya lost: ${lost.join(", ")}`;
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
  await db.insert(contacts).values({ userId: USER, fullName: "Priya Natarajan", firstName: "Priya", lastName: "Natarajan", notes: TOUR_EXAMPLE_NOTE });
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
  const [tourBatch] = await db.insert(noteBatches).values({
    userId: USER, sourceHash: "tour-batch", sourceText: TOUR_EXAMPLE_NOTE, anchorDate: new Date(),
    result: batchResult([{ contactId: priya.id, name: "Priya Natarajan" }]),
  }).returning();
  await db.insert(reminders).values({ userId: USER, contactId: null, title: "Priya passes resume along", noteBatchId: tourBatch.id });
  const [realBatch] = await db.insert(noteBatches).values({
    userId: USER, sourceHash: "real-batch", sourceText: "Lunch with Ada", anchorDate: new Date(),
    result: batchResult([{ contactId: real.id, name: "Ada Real" }]),
  }).returning();
  await db.insert(reminders).values({ userId: USER, contactId: null, title: "Real note reminder", noteBatchId: realBatch.id });
  const [tourThread] = await db.insert(chatThreads).values({ userId: USER, title: "Contacts at Lumen Labs" }).returning();
  await db.insert(chatMessages).values({ threadId: tourThread.id, userId: USER, role: "user", content: "Who do I know at Lumen Labs?" });
  const [realThread] = await db.insert(chatThreads).values({ userId: USER, title: "Stripe people" }).returning();
  await db.insert(chatMessages).values({ threadId: realThread.id, userId: USER, role: "user", content: "Who do I know at Stripe?" });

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
  check("the tour chat is gone and the real one stays", threads.length === 1 && threads[0] === realThread.id, threads.join(","));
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

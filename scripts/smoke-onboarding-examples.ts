/**
 * The guided tour's example people, end to end on PGlite: seeding plants exactly the cast
 * and nothing the plan or the gate can see; removal takes every example row with it — the
 * reminder someone marked done, the note they logged on Priya, a twin a capture created —
 * and leaves every real row alone, including a real person merged with an example either
 * way round. Then a full purge leaves nothing behind.
 *
 * Run: npx tsx scripts/smoke-onboarding-examples.ts
 */
import "./smoke/_env";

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
import { mergeContacts } from "../src/lib/contact-merge";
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

async function exampleIds() {
  const db = await getDb();
  return db
    .select({ id: contacts.id, fullName: contacts.fullName })
    .from(contacts)
    .where(and(eq(contacts.userId, USER), eq(contacts.source, TOUR_EXAMPLE_SOURCE)));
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
  const batchResult = (participants: { contactId: string; name: string }[]): NoteBatchResult => ({
    participants: participants.map((p) => ({ ...p, interactionId: null, created: false, duplicate: false })),
    mentions: [],
    unresolvedMentions: [],
    actionItems: [],
    reminders: [],
    skipped: { relative: 0, unverifiable: 0, past: 0, duplicate: 0 },
  });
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

  console.log("\nAll onboarding example checks passed.");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("\nFAILED:", e);
    process.exit(1);
  });

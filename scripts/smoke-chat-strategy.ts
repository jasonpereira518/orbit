import { run } from "./smoke/_env";
import assert from "node:assert/strict";
import { eq, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, interactions, interactionMentions, contactOpportunities, userProjects, strategySignals, chatThreads, chatMessages } from "../src/db/schema";
import { syncMemoryChunks, memorySourceHash, buildMemoryChunks } from "../src/lib/memory-chunks";
import { factLane } from "../src/lib/chat-lanes";
import { sanitizeParsedQuery } from "../src/lib/chat-retrieval";
import { NULL_STEPS } from "../src/lib/chat-steps";
import { backfillStrategy, strategyContext, decideProject, sweepStrategy } from "../src/lib/strategy-store";
import { balancedExpertise, networkDecision, strategyPlan, publicStrategyLookup, strategyGuidance, useHybridOrder, complementaryExperts, expertiseTerms, disciplineHints } from "../src/lib/strategy";
import { listActiveProjectsForUser } from "../src/lib/projects/store";
import { resolvePassage } from "../src/lib/chat-evidence-snippet";

async function main() {
  assert(!process.env.DATABASE_URL);
  assert.deepEqual(balancedExpertise(["identify","database","migration","storage","index","compute","tradeoffs","servers","clients","payments","checkout"]), {
    query:"database migration storage index servers clients payments checkout",
    expansionTerms:["compute","tradeoffs"],
  });
  assert(networkDecision("Divide the research interviews between my contacts."));
  assert(networkDecision("Is a prototype enough for the pilot?"));
  assert(!networkDecision("Schedule a meeting with the hosts"));
  assert(!networkDecision("What is the weather?"));
  const db = await getDb();
  const userId = "strategy-" + crypto.randomUUID();
  const stripe = "Who can I talk to about getting MTS opportunities at Stripe?";
  const plan = strategyPlan(stripe, userId)!;
  const previousRank = process.env.ORBIT_STRATEGY_FAST_RANK;
  delete process.env.ORBIT_STRATEGY_FAST_RANK;
  assert(!useHybridOrder(userId, false));
  process.env.ORBIT_STRATEGY_FAST_RANK = "on";
  assert(useHybridOrder(userId, false));
  assert(!useHybridOrder(userId, true));
  process.env.ORBIT_STRATEGY_FAST_RANK = "off";
  assert(!useHybridOrder(userId, false));
  if (previousRank === undefined) delete process.env.ORBIT_STRATEGY_FAST_RANK;
  else process.env.ORBIT_STRATEGY_FAST_RANK = previousRank;
  assert.deepEqual(publicStrategyLookup(plan, "research_company", { name: "Stripe", domain: "private.test" }), { name: "Stripe" });
  assert.equal(publicStrategyLookup(plan, "research_company", { name: "private.test" }), null);
  assert.equal(publicStrategyLookup(plan, "find_people", { query: stripe }), null);
  const growth = "Given everything you know about me and my network, how can I get my project to its first 1,000 users? What opportunities am I overlooking, who should I talk to and what should my next steps be?";
  const ask = (q: string) => factLane(userId, q, sanitizeParsedQuery({ shape: "open" }, q), { embedding: null, person: null }, NULL_STEPS);
  async function note(fullName: string, text: string, owner = userId) {
    const [person] = await db.insert(contacts).values({ userId: owner, fullName }).returning();
    const occurredAt = new Date("2026-01-01T00:00:00Z");
    const contactId = person.id;
    const [event] = await db.insert(interactions).values({ userId: owner, contactId, interactionType: "call", interactionDate: occurredAt, rawNotes: text }).returning();
    const drafts = buildMemoryChunks({ text, occurredAt, contactId, contactName: fullName, contactIds: [contactId], kindLabel: "call" });
    await syncMemoryChunks(owner, { sourceId: event.id, sourceKind: "interaction", drafts, sourceHash: memorySourceHash({ text, occurredAt, interactionType: "call", contactId }) });
    return event;
  }
  const offer = await note("Sam", "Offered to introduce me to a Stripe engineer.");
  await note("Other owner", "Stripe referral", userId + "-other");
  await note("Dana", "Runs a community of student founders seeking customers.");
  await note("Taylor", "Struggling to manage contacts for student teams manually.");
  const [op] = await db.insert(contactOpportunities).values({ userId, contactId: offer.contactId!, kind: "referral", direction: "they_offer", sourceInteractionId: offer.id, label: "Stripe introduction" }).returning();
  assert.deepEqual((await ask(stripe)).people.map(p => p.name), ["Sam"]);
  const [reference] = (await ask(stripe)).passages;
  const location = reference.location!;
  assert(location.chunkHash && location.opportunityId === op.id);
  const resolve = (owner = userId, revision = location.revision) =>
    resolvePassage(owner, offer.id, offer.contactId, revision, offer.rawNotes!, location);
  assert.match((await resolve())!, /Stripe engineer/);
  assert.equal(await resolve(userId+"-other"), null);
  assert.equal(await resolve(userId, "different"), null);
  const [withdrawal] = await db.insert(interactions).values({
    userId, contactId: offer.contactId, interactionType: "call", interactionDate: new Date("2026-02-01"),
    rawNotes: "Sam withdrew the offer to introduce me to a Stripe engineer.",
  }).returning();
  assert.deepEqual((await ask(stripe)).passages.map(p => p.sourceId), [withdrawal.id]);
  const indirect = "Can I still use the introduction to a Stripe engineer for an MTS role?";
  assert.equal(publicStrategyLookup(strategyPlan(indirect,userId)!, "research_company", {name:"Stripe"}), null);
  assert.equal((await ask(indirect)).passages[0]?.location?.disposition, "withdrawal");
  await db.delete(interactions).where(eq(interactions.id, withdrawal.id));
  await db.update(contactOpportunities).set({ status: "passed" }).where(eq(contactOpportunities.id, op.id));
  assert.match((await resolve())!, /passed/);
  assert.equal((await ask(stripe)).passages.length, 0);
  assert.deepEqual((await ask(growth)).people.map(p => p.name).sort(), ["Dana", "Taylor"]);
  process.env.ORBIT_STRATEGY_USERS = userId;
  assert.equal(await sweepStrategy(Date.now() - 1), 0);
  assert.equal(await sweepStrategy(Date.now() + 30000), 1);
  assert.equal(await sweepStrategy(Date.now() + 30000), 0);
  await db.delete(strategySignals).where(eq(strategySignals.userId, userId));
  assert.equal(await sweepStrategy(Date.now() + 30000, true), 1);
  assert.equal(await backfillStrategy(userId), 0);
  const links = await db.select({ id: strategySignals.chunkId }).from(strategySignals)
    .where(sql`user_id=${userId} and cardinality(related)>0`);
  assert.equal(links.length, 2);
  await db.update(interactions).set({ rawNotes: "Correction" }).where(eq(interactions.id, offer.id));
  await db.update(contactOpportunities).set({ status: "open" }).where(eq(contactOpportunities.id, op.id));
  assert.equal((await ask(stripe)).passages.length, 0);
  const [project] = await db.insert(userProjects).values({ userId, title: "Pilot", detectedFrom: "notes" }).returning();
  const engineer = await note("Jo Chen", "Joined Stripe as a payments engineer.");
  await db.update(contacts).set({ company: "Stripe" }).where(eq(contacts.id, engineer.contactId));
  const connector = await note("Rory", "Offered to introduce me to Jo Chen.");
  const [bridge] = await db.insert(contactOpportunities).values({
    userId, contactId: connector.contactId, kind: "introduction", direction: "they_offer",
    sourceInteractionId: connector.id, label: "Intro to Jo", sourceExcerpt: connector.rawNotes,
  }).returning();
  assert.deepEqual((await ask(stripe)).people.map(p => p.name), ["Jo Chen"]);
  await db.insert(interactionMentions).values({
    userId, interactionId: connector.id, contactId: engineer.contactId,
    mentionText: "Jo Chen", confidence: 1, matchedBy: "user_pick",
  });
  assert.deepEqual((await ask(stripe)).passages.map(p => p.sourceId), [connector.id, engineer.id]);
  const path = (await ask(stripe)).passages[0].location!;
  assert.equal(path.path?.proofId, engineer.id);
  const routeProof = () => resolvePassage(userId, connector.id, connector.contactId,
    path.revision, connector.rawNotes!, path);
  assert.match((await routeProof())!, /Jo Chen.*Stripe/);
  await db.update(contacts).set({ company: "Elsewhere" }).where(eq(contacts.id, engineer.contactId));
  assert.equal(await routeProof(), null);
  await db.update(contacts).set({ company: "Stripe" }).where(eq(contacts.id, engineer.contactId));
  await db.update(contactOpportunities).set({ status: "passed" }).where(eq(contactOpportunities.id, bridge.id));
  assert.equal(await routeProof(), null);
  assert.deepEqual((await ask(stripe)).passages.map(p => p.sourceId), [engineer.id]);
  await db.update(contactOpportunities).set({ status: "open", direction: "you_ask" }).where(eq(contactOpportunities.id, bridge.id));
  assert.deepEqual((await ask(stripe)).passages.map(p => p.sourceId), [engineer.id]);
  await decideProject(userId, project.id, "edited", "New audience");
  const [corrected] = await listActiveProjectsForUser(userId);
  assert.equal(corrected.title, "New audience");
  assert.deepEqual(corrected.topics, []);
  await decideProject(userId, project.id, "rejected", "");
  await db.update(userProjects).set({ lastActivityAt: new Date(Date.now() + 60000) }).where(eq(userProjects.id, project.id));
  const [updated] = await strategyContext(userId);
  assert.equal(updated.decision, "rejected");
  assert(updated.review);
  assert.deepEqual(await listActiveProjectsForUser(userId), []);
  const threads = await db.insert(chatThreads).values([{ userId, title: "A" }, { userId, title: "B" }]).returning();
  await db.insert(chatMessages).values(threads.map(t => ({ userId, threadId: t.id, role: "user" as const, content: stripe })));
  assert((await strategyContext(userId)).some(p => p.id === "interest:career"));
  await db.delete(chatThreads).where(eq(chatThreads.id, threads[0].id));
  assert(!(await strategyContext(userId)).some(p => p.id === "interest:career"));
  await assert.rejects(decideProject(userId + "-other", project.id, "confirmed", ""));
  assert.equal(strategyPlan("Draft an email to Stripe about MTS opportunities", userId), null);
  assert(strategyPlan("Who could critique my draft proposal?", userId));
  const areas = expertiseTerms("I need someone with experience teaching ceramics to work with a different specialist in furnace engineering");
  const profiles = ["teaching ceramics", "teaching ceramics", "furnace engineering"].map((notes,i) =>
    ({id:String(i), title:null, notes, keyFacts: []}));
  assert.deepEqual(complementaryExperts(areas, profiles).map(c => c.id).sort(), ["0", "2"]);
  assert.deepEqual(complementaryExperts(["unrelated"], profiles), []);
  assert.deepEqual(disciplineHints("Incident response for a ranking outage"), ["sre","recommender"]);
  assert.deepEqual(disciplineHints("Who could review a sculpture?"), []);
  assert.equal(strategyPlan("How many engineers are hiring?", userId), null);
  assert.equal(strategyPlan("What did Sam say about the job?", userId), null);
  const implied = strategyPlan("I applied for MTS. What changed with the Acme intro?", userId)!;
  assert.equal(implied.internalEmployer, "Acme");
  assert.equal(implied.target, undefined);
  const seller = await note("Ari", "Sells honey at the farmers market.");
  const facts = await ask("Who sells honey at a farmers market?");
  assert.equal(facts.passages[0]?.sourceId, seller.id);
  assert(facts.passages[0].location?.revision);
  assert(strategyPlan("Who can help me recruit a first cohort?", userId)?.growth);
  const mixed = "Who should I ask about a growth marketer before meeting a seed investor?";
  const mixedPlan = strategyPlan(mixed, userId)!;
  assert(mixedPlan.funding && !mixedPlan.growth);
  assert.doesNotMatch(strategyGuidance(mixed, mixedPlan), /activation event/);
  const comparison = "Who could help diagnose two different reliability failures?";
  const advice = strategyGuidance(comparison, strategyPlan(comparison, userId)!);
  assert.match(advice, /failure to reproduce/);
  assert.match(advice, /own best expert/);
  process.env.ORBIT_STRATEGY_USERS = "pilot";
  assert.equal(strategyPlan(stripe, userId), null);
  assert(!useHybridOrder(userId, false));
  assert(strategyPlan(stripe, "pilot"));
  console.log("Strategy benchmarks and isolation checks passed");
}
run(main);

/** Offline retrieval check. No model calls, personal data, or remote database. */
import { run } from "./smoke/_env";
import assert from "node:assert/strict";
import { getDb } from "../src/db";
import { contacts, interactions } from "../src/db/schema";
import { hybridSearchContacts } from "../src/lib/hybrid-search";
import { factLane } from "../src/lib/chat-lanes";
import { sanitizeParsedQuery } from "../src/lib/chat-retrieval";
import { NULL_STEPS } from "../src/lib/chat-steps";
import { buildMemoryChunks, memorySourceHash, syncMemoryChunksMany } from "../src/lib/memory-chunks";
import { discoverMatches } from "../src/lib/strategy-store";
import { generateDistractors } from "./lib/eval-ai-tasks";
import base from "./eval-fixtures/contact-search-eval.json";
import large from "./eval-fixtures/chat-large-network-eval.json";

run(async () => {
  assert(!process.env.DATABASE_URL);
  const userId = "local-strategy-" + crypto.randomUUID();
  process.env.ORBIT_STRATEGY_USERS = userId;
  const db = await getDb();
  const extra = generateDistractors({ ...large, cases: [] }, base.contacts);
  const people = [...base.contacts, ...large.contacts, ...extra.contacts];
  const rows = await db.insert(contacts).values(people.map(p => ({
    userId, fullName: p.fullName, email: p.email, company: p.company, school: p.school,
    location: p.location, industry: p.industry, title: p.title, notes: p.notes,
  }))).returning();
  const byEmail = new Map(rows.map(p => [p.email, p]));
  const byId = new Map(rows.map(p => [p.id, p]));
  const notes = [...large.notes, ...extra.notes];
  const events = await db.insert(interactions).values(notes.map(n => ({
    userId, contactId: byEmail.get(n.email)!.id, rawNotes: n.text,
    interactionType: n.type, interactionDate: new Date(n.date),
  }))).returning();
  await syncMemoryChunksMany(userId, "interaction", events.map(event => {
    const input = { text: event.rawNotes, contactId: event.contactId, occurredAt: event.interactionDate };
    return {
      sourceId: event.id,
      sourceHash: memorySourceHash({ ...input, interactionType: event.interactionType }),
      drafts: buildMemoryChunks({
        ...input, kindLabel: event.interactionType, contactIds: [event.contactId],
        contactName: byId.get(event.contactId)!.fullName,
      }),
    };
  }));
  for (let i = 0; i < events.length; i += 32) await discoverMatches(userId);
  console.log(rows.length, "contacts,", events.length, "interactions. No embeddings or answer model.");
  const cases = large.cases.filter(c => c.id.endsWith("-strategy"));
  assert.equal(cases.length, 2);
  for (const test of cases) {
    const expected = test.mustMention.map(email => byEmail.get(email)!.id);
    const times: number[] = [];
    let found = 0;
    let baseline = 0;
    for (let i = 0; i < 6; i++) {
      const start = performance.now();
      const [profiles, evidence] = await Promise.all([
        hybridSearchContacts(userId, { query: test.question, limit: 12 }),
        factLane(userId, test.question, sanitizeParsedQuery({ shape: "open" }, test.question),
          { embedding: null, person: null }, NULL_STEPS),
      ]);
      if (i) times.push(performance.now() - start);
      baseline = expected.filter(id => profiles.some(p => p.id === id)).length;
      found = expected.filter(id => evidence.people.some(p => p.id === id)).length;
      assert(evidence.passages.every(p => events.some(event => event.id === p.sourceId)));
    }
    console.log(test.id, { expected: expected.length, profileTop12: baseline, strategyEvidence: found,
      medianCombinedMs: Math.round(times.sort((a,b) => a-b)[2]) });
    assert.equal(found, expected.length);
  }
});

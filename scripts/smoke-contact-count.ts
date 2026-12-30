/**
 * How many contacts an account has, as the people search remembers it, against a local PGlite
 * database: right again as soon as anything has added or removed contacts, whichever way.
 *
 * Every word of a search is weighed by the share of the network that has it. With a count from
 * before a large import the same request puts other people first.
 *
 * Run: npx tsx scripts/run-smoke.ts --only smoke-contact-count
 */
import "./smoke/_env";

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { getDb } from "../src/db";
import { contacts, importJobRows, imports } from "../src/db/schema";
import { createCompanyResolver } from "../src/lib/companies";
import { contactChanges, contactCountChanged, forgetContactCount, rememberContactCount, rememberedContactCount } from "../src/lib/contact-count-memo";
import { deleteContactForUser, deleteContactsForUser } from "../src/lib/contact-delete";
import { mergeContacts, unmergeContacts } from "../src/lib/contact-merge";
import { createContactForUser, createContactsBulkForUser } from "../src/lib/contact-writes";
import { seedDemoWorkspace } from "../src/lib/demo-data/seed";
import { hybridSearchContacts } from "../src/lib/hybrid-search";
import { revertImport } from "../src/lib/import-revert";
import { removeTourExamples } from "../src/lib/onboarding-examples/remove";
import { seedTourExamples } from "../src/lib/onboarding-examples/seed";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { parseSearchRequest } from "../src/lib/search-request";
import { wordsArm } from "../src/lib/search-words-arm";
import { purgeUserData } from "../src/lib/user-data";
import { run } from "./smoke/_env";
import { checker } from "./smoke/check";
import { fakeUserId } from "./smoke/factories";

const t = checker();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const quietly = { skipRevalidate: true, skipEmbedding: true, skipSummary: true, skipCloseness: true, headroom: null };

type Person = { fullName: string; title?: string; location?: string; notes?: string; company?: string };

/** As an import does it, some at a time. */
async function addAll(userId: string, people: Person[]): Promise<string[]> {
  const resolve = await createCompanyResolver(userId);
  const ids: string[] = [];
  for (let i = 0; i < people.length; i += 250) {
    ids.push(...(await createContactsBulkForUser(userId, people.slice(i, i + 250), resolve, quietly)).map(({ id }) => id));
  }
  return ids;
}

/**
 * Welders are most of a small network, so that being one says little there, and few of a large
 * one. Whether a welder who mentions Lisbon goes before somebody who lives there turns on it.
 */
async function order() {
  const U = fakeUserId("count_order");
  const several = (count: number, person: (i: number) => Person) => Array.from({ length: count }, (_, i) => person(i));
  await addAll(U, [
    ...several(10, (i) => ({ fullName: `Wim Both ${i}`, title: "Welder", notes: "Grew up in Lisbon." })),
    ...several(10, (i) => ({ fullName: `Lia Lives ${i}`, location: "Lisbon" })),
    ...several(300, (i) => ({ fullName: `Wes Works ${i}`, title: "Welder" })),
    ...several(130, (i) => ({ fullName: `Ned Neither ${i}` })),
  ]);
  const first = async () => (await hybridSearchContacts(U, { query: "welder lisbon", limit: 12 })).map(({ fullName, relevance }) => [fullName, relevance]);
  const names = (answer: unknown[][]) => answer.map(([name]) => name);
  /** With nothing remembered, so this is what the network as it is now has to give. */
  const right = async () => (forgetContactCount(), await first());

  const small = await first();
  t.check("a page of a small network", small.length === 12 && same(small, await right()));
  const imported = await addAll(U, several(2550, (i) => ({ fullName: `New Person ${i}` })));
  const grown = await first();
  const large = await right();
  t.check("right after an import it is as if nothing had been remembered", same(grown, large), `${names(grown)} for ${names(large)}`);
  rememberContactCount(U, 450, contactChanges());
  t.check("which the count from before would have changed", !same(names(await first()), names(large)));

  forgetContactCount();
  await first();
  for (let i = 0; i < imported.length; i += 500) await deleteContactsForUser(U, imported.slice(i, i + 500));
  const shrunk = await first();
  t.check("and right after so many were deleted", same(shrunk, await right()) && same(shrunk, small), `${names(shrunk)} for ${names(small)}`);
  rememberContactCount(U, 3000, contactChanges());
  t.check("which it would have changed as well", !same(names(await first()), names(small)));
}

/** Everything that adds or removes contacts, and what it needs to be there first. */
async function writers() {
  const db = await getDb();
  const other = fakeUserId("count_other");
  const check = async (what: string, userId: string, write: () => Promise<unknown>) => {
    for (const id of [userId, other]) rememberContactCount(id, 1234, contactChanges());
    await write();
    t.check(`${what}: counted again, and nobody else`, rememberedContactCount(userId) === undefined && rememberedContactCount(other) === 1234);
  };

  const U = fakeUserId("count_writers");
  const created: string[] = [];
  await check("one contact added", U, async () => created.push((await createContactForUser(U, { fullName: "Ann One" }, quietly)).id));
  await check("several added", U, async () => created.push(...(await addAll(U, ["Bo Two", "Cy Three", "Di Four", "Ed Five"].map((fullName) => ({ fullName }))))));
  await check("one deleted", U, () => deleteContactForUser(U, created[4]));
  let mergeId = "";
  await check("two merged", U, async () => (mergeId = (await mergeContacts(U, created[0], created[1])).mergeId));
  await check("a merge undone", U, () => unmergeContacts(U, mergeId));

  const [job] = await db.insert(imports)
    .values({ userId: U, importType: "linkedin_connections", fileName: "a.csv", status: "completed", totalRows: 1, stats: {} }).returning();
  // Untouched since the import made it, or it would be kept.
  const at = new Date();
  await db.update(contacts).set({ createdAt: at, updatedAt: at }).where(eq(contacts.id, created[2]));
  await db.insert(importJobRows).values({ importId: job.id, userId: U, rowIndex: 0, payload: {} as never, outcome: "created", contactId: created[2] });
  await check("an import undone", U, async () => {
    const result = await revertImport(U, job.id);
    t.check("the undone import removes its contact", result.ok && result.stats.contactsDeleted === 1, JSON.stringify(result));
  });
  await check("all contacts deleted", U, () => purgeUserData(U, { only: ["contacts"] }));

  const toured = fakeUserId("count_tour");
  await check("the examples of the tour added", toured, () => seedTourExamples(toured));
  await check("and removed", toured, () => removeTourExamples(toured));
  const demo = fakeUserId("count_demo");
  await check("a demo workspace filled", demo, () => seedDemoWorkspace(demo));
  await check("an account deleted", demo, () => purgeUserData(demo, { keepSettings: false }));
}

async function askedInTime() {
  const U = fakeUserId("count_asked");
  await createContactForUser(U, { fullName: "Ann Welder", title: "Welder" }, quietly);
  const ask = () => wordsArm(U, parseSearchRequest("welder lisbon"), { filter: null, credited: [], expansionTerms: [] });
  forgetContactCount();
  startQueryCount();
  await ask();
  await ask();
  stopQueryCount();
  t.check("two searches with nothing written between them count once",
    capturedQueries().filter((text) => text.includes("network as materialized")).length === 1 && rememberedContactCount(U) === 1);

  forgetContactCount();
  const running = ask();
  contactCountChanged(U);
  await running;
  t.check("a count asked for before a change is not kept when it comes after it", rememberedContactCount(U) === undefined);
  await ask();
  t.check("the next one is", rememberedContactCount(U) === 1);
}

/** For whoever adds a writer: the ones there are now are tried above. */
function everyWriterSaysSo() {
  const writes = /\.(insert|delete)\(\s*contacts\s*\)\s*\.(values|where)|\b(insert\s+into|delete\s+from)\s+contacts\s+?(\(|where)/gi;
  const silent: string[] = [];
  let found = 0;
  for (const file of readdirSync("src", { recursive: true }).map(String)) {
    if (!/\.tsx?$/.test(file) || /\.test\.ts|test-support/.test(file)) continue;
    const text = readFileSync(join("src", file), "utf8");
    const count = [...text.matchAll(writes)].length;
    found += count;
    if (count > [...text.matchAll(/^\s*contactCountChanged\(userId\);/gm)].length) silent.push(file);
  }
  t.check("whatever adds or removes contacts calls contactCountChanged after it", found === 11 && !silent.length, `${found} found; ${silent}`);
}

async function main() {
  await order();
  await writers();
  await askedInTime();
  everyWriterSaysSo();
  t.done("smoke-contact-count");
}

run(main);

/** The made-up network the people search benchmark runs on: 340 people whose fit is graded, plus filler for size. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { getDb } from "../../../src/db";
import { contactExperiences, contacts, contactTags, tags, userGoals, userProjects } from "../../../src/db/schema";
import { normalizeCompanyKey } from "../../../src/lib/company-name";
import type { LargeNetworkFixture, SearchFixtureContact } from "../eval-ai-fixtures";
import { generateDistractors } from "../eval-ai-tasks";
import { scaleContactRows } from "../scale-fixture";
import type { SearchQuestion } from "./questions";

type Job = { organization: string; title: string; isCurrent: boolean; endYear: number | null };

export type EvalPerson = SearchFixtureContact & {
  /** 0–100. Left out for people nobody has scored. */
  closeness?: number;
  jobs?: Job[];
};

const BATCH = 1000;

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(path.join(process.cwd(), "scripts", "eval-fixtures", name), "utf8"));
}

/** The 340 people the questions are graded against, in the same order every time. */
export function namedPeople(): EvalPerson[] {
  const base = fixture<{ contacts: EvalPerson[] }>("contact-search-eval.json").contacts;
  const large = fixture<LargeNetworkFixture>("chat-large-network-eval.json");
  const added = fixture<{ contacts: EvalPerson[] }>("people-search-network.json").contacts;

  // That fixture keeps what sets its people apart in later notes. Only contacts are seeded
  // here, so the notes join the profile: whatever can be graded can also be found.
  const largePeople = large.contacts.map((person) => ({
    ...person,
    notes: [person.notes, ...large.notes.filter((n) => n.email === person.email).map((n) => n.text)].join(" "),
  }));

  return [...base, ...largePeople, ...generateDistractors(large, base).contacts, ...added];
}

/**
 * The search breaks ties on the contact's id, so a random one would reorder tied people at
 * every seeding and move the scores. Made from the email, the order is arbitrary but fixed.
 * The id does not depend on the account, so only one account per database can be seeded.
 */
function fixedId(email: string): string {
  const hex = createHash("sha256").update(email).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function jobRows(userId: string, contactId: string, jobs: Job[]): Array<typeof contactExperiences.$inferInsert> {
  return jobs.map((job, sortIndex) => ({
    ...job,
    userId,
    contactId,
    kind: "role",
    organizationNormalized: normalizeCompanyKey(job.organization),
    sortIndex,
    source: "web",
  }));
}

/** Both functions below delete what the account holds, so neither may reach a database anyone uses. */
function assertThrowawayDatabase(): void {
  const only = "The search benchmark only runs on a throwaway local database.";
  if (process.env.DATABASE_URL) throw new Error(`${only} Unset DATABASE_URL first.`);
  // Without it the database opens in .data/pglite, where a developer's own contacts are.
  if (!process.env.ORBIT_PGLITE_DIR) throw new Error(`${only} Set ORBIT_PGLITE_DIR to a temporary folder first.`);
}

function inBatches<T>(rows: T[]): T[][] {
  return Array.from({ length: Math.ceil(rows.length / BATCH) }, (_, i) => rows.slice(i * BATCH, (i + 1) * BATCH));
}

/** The new contacts' ids, in the order given. */
async function insertContacts(rows: Array<typeof contacts.$inferInsert>): Promise<string[]> {
  const db = await getDb();
  const ids: string[] = [];
  for (const batch of inBatches(rows)) {
    const inserted = await db.insert(contacts).values(batch).returning();
    ids.push(...inserted.map((contact) => contact.id));
  }
  return ids;
}

/** Empties the account, then seeds the 340 and filler up to `size`. Returns contact id by email for the 340. */
export async function seedSearchNetwork(userId: string, size: 340 | 5000 | 50000): Promise<Map<string, string>> {
  assertThrowawayDatabase();
  const db = await getDb();

  // Tag links and jobs go with their contact.
  await db.delete(contacts).where(eq(contacts.userId, userId));
  await db.delete(tags).where(eq(tags.userId, userId));
  await setQuestionContext(userId, {});

  const people = namedPeople();
  const ids = await insertContacts(
    people.map(({ email, fullName, company, title, school, industry, location, notes, closeness }) => ({
      id: fixedId(email), userId, email, fullName, company, title, school, industry, location, notes, closeness,
    }))
  );
  const idByEmail = new Map(people.map((p, i) => [p.email, ids[i]]));

  const tagNames = [...new Set(people.flatMap((p) => p.tags))];
  const tagRows = await db.insert(tags).values(tagNames.map((name) => ({ userId, name }))).returning();
  const tagId = new Map(tagRows.map((tag) => [tag.name, tag.id]));
  await db.insert(contactTags).values(
    people.flatMap((p) => p.tags.map((name) => ({ contactId: idByEmail.get(p.email)!, tagId: tagId.get(name)! })))
  );

  const filler = scaleContactRows(userId, size - people.length);
  const fillerIds = await insertContacts(filler);
  const companies = [...new Set(filler.flatMap((row) => row.company ?? []))];
  const titles = [...new Set(filler.flatMap((row) => row.title ?? []))];
  const pastJob = (n: number): Job => ({
    organization: companies[n % companies.length],
    title: titles[n % titles.length],
    isCurrent: false,
    endYear: 2010 + (n % 15),
  });

  // A third of the filler has a work history, so looking through past jobs takes the time it would in a real network.
  const jobs = [
    ...people.flatMap((p) => jobRows(userId, idByEmail.get(p.email)!, p.jobs ?? [])),
    ...fillerIds.flatMap((id, i) => (i % 3 === 0 ? jobRows(userId, id, [pastJob(i + 1), pastJob(i)]) : [])),
  ];
  for (const batch of inBatches(jobs)) await db.insert(contactExperiences).values(batch);

  return idByEmail;
}

/** Replaces the account's goals and projects with this question's, the first of each being the newest. */
export async function setQuestionContext(
  userId: string,
  { goals = [], projects = [] }: Pick<SearchQuestion, "goals" | "projects">
): Promise<void> {
  assertThrowawayDatabase();
  const db = await getDb();
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

  await db.delete(userGoals).where(eq(userGoals.userId, userId));
  await db.delete(userProjects).where(eq(userProjects.userId, userId));

  if (goals.length) {
    await db.insert(userGoals).values(goals.map((text, i) => ({ userId, text, createdAt: minutesAgo(i) })));
  }
  if (projects.length) {
    await db.insert(userProjects).values(
      projects.map((project, i) => ({ ...project, userId, detectedFrom: "manual" as const, lastActivityAt: minutesAgo(i) }))
    );
  }
}

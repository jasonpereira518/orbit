import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { closeDb } from "../../../src/db";
import { namedPeople, seedSearchNetwork, setQuestionContext, type EvalPerson } from "./network";
import { loadQuestions, questionProblems, type SearchQuestion } from "./questions";

const people = namedPeople();
const emails = new Set(people.map((p) => p.email));

test("the network is 340 people with 340 emails", () => {
  assert.equal(people.length, 340);
  assert.equal(emails.size, 340);
});

test("the network is the same every time", () => {
  assert.deepEqual(namedPeople(), people);
});

test("facts recorded in a later note are on the profile", () => {
  const nadia = people.find((p) => p.email === "nadia@corvid.example");
  assert.match(nadia?.notes ?? "", /keeps bees/);
});

const nowhere = path.join(tmpdir(), "orbit-search-eval-never-created");

/** Checks that both functions refuse to run with these settings, then puts the real ones back. */
async function assertRefused(
  t: TestContext,
  settings: Record<"DATABASE_URL" | "ORBIT_PGLITE_DIR", string | undefined>,
  message: RegExp
) {
  const before = { DATABASE_URL: process.env.DATABASE_URL, ORBIT_PGLITE_DIR: process.env.ORBIT_PGLITE_DIR };
  const apply = (values: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  t.after(() => apply(before));
  apply(settings);
  // The default data folder is under the working directory. Should the check ever go
  // missing, this keeps the test itself from emptying it.
  t.mock.method(process, "cwd", () => nowhere);

  await assert.rejects(seedSearchNetwork("eval", 340), message);
  await assert.rejects(setQuestionContext("eval", {}), message);
}

test("seeding refuses a remote database", (t) =>
  assertRefused(
    t,
    { DATABASE_URL: "postgres://nobody@database.invalid/none", ORBIT_PGLITE_DIR: nowhere },
    /Unset DATABASE_URL/
  ));

test("seeding refuses a developer's own local data", (t) =>
  assertRefused(t, { DATABASE_URL: undefined, ORBIT_PGLITE_DIR: undefined }, /Set ORBIT_PGLITE_DIR/));

// The search breaks ties on the contact's id. Random ids would order tied people afresh at
// every seeding, and the same search would score differently from one run to the next.
test("everyone keeps the same id from one seeding to the next", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "orbit-search-eval-"));
  const before = process.env.ORBIT_PGLITE_DIR;
  process.env.ORBIT_PGLITE_DIR = folder;
  t.after(async () => {
    await closeDb();
    if (before === undefined) delete process.env.ORBIT_PGLITE_DIR;
    else process.env.ORBIT_PGLITE_DIR = before;
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const first = await seedSearchNetwork("eval", 340);
  assert.deepEqual(await seedSearchNetwork("eval", 340), first);
});

test("the tuning questions are sound", () => {
  assert.deepEqual(questionProblems(loadQuestions("tuning"), emails, 10), []);
});

// Whoever works on the search may not read the held-back questions. A failure below
// therefore names ids only, never a question, a word from one or an email.
test("the held-back questions are sound", () => {
  // A problem reads "id: what is wrong: emails", so the first two parts are safe to show.
  const problems = questionProblems(loadQuestions("heldback"), emails, 5);
  assert.deepEqual(problems.map((problem) => problem.split(": ").slice(0, 2).join(": ")), []);
});

test("no held-back question is also a tuning question", () => {
  const plain = (question: string) => question.trim().toLowerCase();
  const tuning = loadQuestions("tuning");
  const heldback = loadQuestions("heldback");
  const tuningIds = new Set(tuning.map((q) => q.id));
  const tuningTexts = new Set(tuning.map((q) => plain(q.question)));
  assert.deepEqual(heldback.filter((q) => tuningIds.has(q.id)).map((q) => q.id), []);
  assert.deepEqual(heldback.filter((q) => tuningTexts.has(plain(q.question))).map((q) => q.id), []);
});

// Held-back questions are checked here too, so a failure names the id only. That rules out
// deepEqual on a person, which prints both sides.
test("a tie question's best answer is the closer of two people who are otherwise the same", () => {
  const profile = (email: string) => {
    const { fullName, email: _, closeness, ...rest } = people.find((p) => p.email === email)!;
    return { fullName, closeness, rest };
  };
  const ties = [...loadQuestions("tuning"), ...loadQuestions("heldback")].filter((q) => q.kind === "tie");
  for (const { id, grades } of ties) {
    const best = Object.keys(grades).filter((email) => grades[email] === 3);
    assert.equal(best.length, 1, id);
    const closer = profile(best[0]);
    const twin = Object.keys(grades).map(profile).find((p) => p.closeness === 20);
    assert.equal(closer.closeness, 80, id);
    assert.ok(isDeepStrictEqual(twin?.rest, closer.rest), id);
  }
});

test("a notes question can only be answered from the notes", () => {
  const common = new Set(["what", "when", "where", "which", "whose", "could", "would", "should", "does", "have", "with",
    "from", "about", "that", "this", "their", "them", "they", "some", "someone", "anyone", "people", "know"]);
  const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  // A profile tagged "mentor" gives away "mentors", so one word starting with the other counts. Not
  // for one or two letters, or the "A" in "Texas A&M" would give away every word that starts with a.
  const has = (text: string, word: string) =>
    words(text).some((w) => w.startsWith(word) || (w.length > 2 && word.startsWith(w)));
  const besidesNotes = (p: EvalPerson) =>
    [p.fullName, p.title, p.company, p.school, p.industry, p.location, ...p.tags,
      ...(p.jobs ?? []).flatMap((job) => [job.title, job.organization])].join(" ");

  const givenAway = (questions: SearchQuestion[]) =>
    questions.filter((q) => q.kind === "notes").flatMap(({ id, question, grades }) => {
      const top = Math.max(...Object.values(grades));
      const best = people.filter((p) => grades[p.email] === top);
      const distinctive = words(question).filter((word) => word.length > 3 && !common.has(word));
      return distinctive
        .filter((word) => best.some((p) => has(p.notes, word) && has(besidesNotes(p), word)))
        .map((word) => ({ id, word }));
    });
  assert.deepEqual(givenAway(loadQuestions("tuning")).map(({ id, word }) => `${id}: ${word}`), []);
  assert.deepEqual(givenAway(loadQuestions("heldback")).map(({ id }) => id), []);
});

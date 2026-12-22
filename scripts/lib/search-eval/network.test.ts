import assert from "node:assert/strict";
import { test } from "node:test";
import { namedPeople, seedSearchNetwork, setQuestionContext } from "./network";
import { loadQuestions, questionProblems } from "./questions";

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

test("seeding refuses to touch a real database", async (t) => {
  const before = process.env.DATABASE_URL;
  t.after(() => {
    if (before === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = before;
  });
  process.env.DATABASE_URL = "postgres://nobody@database.invalid/none";
  await assert.rejects(seedSearchNetwork("eval", 340), /throwaway local database/);
  await assert.rejects(setQuestionContext("eval", {}), /throwaway local database/);
});

test("the tuning questions are sound", () => {
  assert.deepEqual(questionProblems(loadQuestions("tuning"), emails, 10), []);
});

test("a tie question's best answer is the closer of two people who are otherwise the same", () => {
  const profile = (email: string) => {
    const { fullName, email: _, closeness, ...rest } = people.find((p) => p.email === email)!;
    return { fullName, closeness, rest };
  };
  for (const { id, grades } of loadQuestions("tuning").filter((q) => q.kind === "tie")) {
    const best = Object.keys(grades).filter((email) => grades[email] === 3);
    assert.equal(best.length, 1, id);
    const closer = profile(best[0]);
    const twin = Object.keys(grades).map(profile).find((p) => p.closeness === 20);
    assert.equal(closer.closeness, 80, id);
    assert.deepEqual(twin?.rest, closer.rest, id);
  }
});

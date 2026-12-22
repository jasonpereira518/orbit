import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { inspect } from "node:util";
import { KINDS, loadQuestions, questionProblems, type SearchQuestion } from "./questions";

const emails = new Set(["a@example.com", "b@example.com"]);

/** One sound question of every kind, so each test breaks exactly one thing. */
function valid(): SearchQuestion[] {
  return KINDS.map((kind) => ({
    id: `t-${kind}`,
    kind,
    question: `a ${kind} question`,
    grades: { "a@example.com": 3, "b@example.com": 2 },
    ...(kind === "context" ? { goals: ["raise a seed round"] } : {}),
  }));
}

/** The problems after changing the question of one kind. */
function broken(kind: SearchQuestion["kind"], change: Partial<SearchQuestion>): string[] {
  const questions = valid().map((q) => (q.kind === kind ? { ...q, ...change } : q));
  return questionProblems(questions, emails, 1);
}

function assertOneProblem(problems: string[], naming: string) {
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.ok(problems[0].includes(naming), problems[0]);
}

test("sound questions have no problems", () => {
  assert.deepEqual(questionProblems(valid(), emails, 1), []);
});

test("projects alone are enough context", () => {
  const projects = [{ title: "Solar map", topics: ["energy"] }];
  assert.deepEqual(broken("context", { goals: undefined, projects }), []);
});

test("a repeated id is a problem", () => {
  assertOneProblem(broken("org", { id: "t-name" }), "t-name");
});

test("an unknown email is a problem", () => {
  assertOneProblem(broken("org", { grades: { "a@example.com": 3, "z@example.com": 1 } }), "t-org");
});

test("a question needs a grade of 2 or 3", () => {
  assertOneProblem(broken("org", { grades: { "a@example.com": 1 } }), "t-org");
});

test("a grade must be the number 1, 2 or 3", () => {
  for (const grade of [0, 4, 2.5, "3", null]) {
    const grades = { "a@example.com": 3, "b@example.com": grade } as unknown as SearchQuestion["grades"];
    assertOneProblem(broken("org", { grades }), "t-org");
  }
});

test("missing grades are a problem, not a crash", () => {
  for (const kind of ["org", "tie"] as const) {
    assertOneProblem(broken(kind, { grades: undefined }), `t-${kind}`);
  }
});

test("an unknown kind is a problem", () => {
  const stray = { ...valid()[0], id: "t-stray", kind: "orgs" } as unknown as SearchQuestion;
  assertOneProblem(questionProblems([...valid(), stray], emails, 1), "t-stray");
});

test("a context question needs goals or projects", () => {
  assertOneProblem(broken("context", { goals: undefined }), "t-context");
  assertOneProblem(broken("context", { goals: [], projects: [] }), "t-context");
});

test("a tie question needs two graded people", () => {
  assertOneProblem(broken("tie", { grades: { "a@example.com": 3 } }), "t-tie");
});

test("a kind with the wrong count is a problem naming the kind", () => {
  const questions = valid();
  const extra = { ...questions.find((q) => q.kind === "topic")!, id: "t-topic-2" };
  assertOneProblem(questionProblems([...questions, extra], emails, 1), "topic");
  assertOneProblem(questionProblems(questions.filter((q) => q.kind !== "notes"), emails, 1), "notes");
});

test("loadQuestions reads the bare array for the set asked for", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "orbit-search-eval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixtures = path.join(dir, "scripts", "eval-fixtures");
  mkdirSync(fixtures, { recursive: true });
  writeFileSync(path.join(fixtures, "people-search-heldback.json"), JSON.stringify(valid()));
  t.mock.method(process, "cwd", () => dir);
  assert.deepEqual(loadQuestions("heldback"), valid());
});

// The parser quotes the text around a fault, which would show a held-back question to
// whoever ran the tests.
test("a file that is not JSON is reported by name, with nothing from inside it", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "orbit-search-eval-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixtures = path.join(dir, "scripts", "eval-fixtures");
  mkdirSync(fixtures, { recursive: true });
  const file = path.join(fixtures, "people-search-heldback.json");
  writeFileSync(file, '[{"question": "zebra farrier" oops}]');
  t.mock.method(process, "cwd", () => dir);
  assert.throws(
    () => loadQuestions("heldback"),
    (error: Error) => {
      assert.equal(error.message, `${file} is not valid JSON`);
      assert.doesNotMatch(inspect(error), /zebra|farrier|oops/);
      return true;
    }
  );
});

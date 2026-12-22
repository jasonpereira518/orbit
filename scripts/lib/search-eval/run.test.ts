import assert from "node:assert/strict";
import { test } from "node:test";
import type { hybridSearchContacts, RankedContact } from "../../../src/lib/hybrid-search";
import { noteQuery } from "../../../src/lib/query-counter";
import type { SearchQuestion } from "./questions";
import { formatReport, runSearchEval, type Side } from "./run";

// The stubs below stand in for the search, so none of this touches a database.

const idByEmail = new Map([
  ["right@example.com", "id-right"],
  ["wrong@example.com", "id-wrong"],
]);

const questions: SearchQuestion[] = (["name", "org", "topic", "notes"] as const).map((kind) => ({
  id: `q-${kind}`,
  kind,
  question: `who knows about ${kind}`,
  grades: { "right@example.com": 3 },
}));

type Ranker = typeof hybridSearchContacts;

const returning =
  (...ids: string[]): Ranker =>
  async () =>
    ids.map((id) => ({ id }) as RankedContact);

function run(rankers: Record<Side, Ranker>, extra: Partial<Parameters<typeof runSearchEval>[0]> = {}) {
  return runSearchEval({ userId: "eval", idByEmail, questions, rankers, ...extra });
}

test("the right person first scores 1 and nobody at all scores 0", async () => {
  const report = await run({ today: returning("id-right", "id-wrong"), new: returning() });
  assert.deepEqual(report.today.overall, { bestFirst: 1, ndcg10: 1, found12: 1, questions: 4 });
  assert.deepEqual(report.new.overall, { bestFirst: 0, ndcg10: 0, found12: 0, questions: 4 });
  assert.equal(report.today.kinds.org.questions, 1);
  assert.equal(report.rows.length, 8);
  assert.equal(report.rows.find((row) => row.side === "today")?.first, "right@example.com");
  assert.equal(report.rows.find((row) => row.side === "new")?.first, null);
});

test("the sides take turns going first, after one unrecorded call each", async () => {
  const calls: Side[] = [];
  const recording =
    (side: Side): Ranker =>
    async () => {
      calls.push(side);
      return [];
    };
  await run({ today: recording("today"), new: recording("new") }, { rounds: 2 });
  assert.deepEqual(calls, [
    "today", "new",
    ...Array.from({ length: 4 }, () => ["today", "new", "new", "today"]).flat(),
  ]);
});

test("only the search itself is counted, and it is asked what chat asks", async () => {
  const asked: Array<Parameters<Ranker>[1]> = [];
  const ranker: Ranker = async (_userId, options) => {
    asked.push(options);
    noteQuery();
    noteQuery();
    return [];
  };
  const report = await run(
    { today: ranker, new: ranker },
    {
      embed: async () => {
        for (let i = 0; i < 10; i += 1) noteQuery();
        return [1, 0];
      },
    }
  );
  assert.equal(report.today.maxStatements, 2);
  assert.equal(report.new.maxStatements, 2);
  assert.deepEqual(asked.at(-1), { query: "who knows about notes", embedding: [1, 0], limit: 60 });
});

test("a hidden question counts in the totals and is never named", async () => {
  const report = await run({ today: returning("id-wrong", "id-right"), new: returning("id-right") });
  const shown = formatReport(report, new Set());
  const hidden = formatReport(report, new Set(questions.map((q) => q.id)));
  for (const secret of [...questions.flatMap((q) => [q.id, q.question]), "@example.com", "id-wrong"]) {
    assert.ok(!hidden.includes(secret), secret);
  }
  assert.ok(shown.includes("who knows about org"));
  assert.ok(shown.startsWith(hidden), "the totals are the same with nothing hidden");
  assert.match(hidden, /best person first\s+0\.000\s+1\.000/);
});

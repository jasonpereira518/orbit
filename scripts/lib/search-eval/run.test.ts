import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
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

test("who goes first changes with every question and again every round", async () => {
  const calls: Array<{ side: Side; question: string }> = [];
  const recording =
    (side: Side): Ranker =>
    async (_userId, { query }) => {
      calls.push({ side, question: query });
      return [];
    };
  await run({ today: recording("today"), new: recording("new") }, { rounds: 2 });

  // One unrecorded call per side comes before the rounds.
  assert.deepEqual(calls.slice(0, 2).map((call) => call.side), ["today", "new"]);
  const sides = calls.slice(2).map((call) => call.side);
  const first = ["today", "new", "new", "today", "today", "new", "new", "today"];
  const second = ["new", "today", "today", "new", "new", "today", "today", "new"];
  assert.deepEqual(sides, [...first, ...second]);

  // A question's place in the list must not decide who goes first on it.
  for (const { question } of questions) {
    const firsts = calls
      .slice(2)
      .filter((call) => call.question === question)
      .filter((_, i) => i % 2 === 0)
      .map((call) => call.side);
    assert.deepEqual(firsts.sort(), ["new", "today"], question);
  }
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

// A failed query quotes its parameters, and those hold the question or the goals. Held-back
// questions are run too, where nobody working on the search may read them.
const secretText = ["who keeps a zebra", "raise a zebra farm", "zoe@zebra.example"];

function queryFailure() {
  const cause = Object.assign(new Error(`bad input near ${secretText[2]}`), { code: "22P02" });
  return new Error(`Failed query: select 1\nparams: ${secretText.join(",")}`, { cause });
}

const failing: Ranker = async () => {
  throw queryFailure();
};

async function failureOf(work: Promise<unknown>): Promise<Error> {
  try {
    await work;
  } catch (error) {
    return error as Error;
  }
  return assert.fail("nothing failed");
}

function assertNothingQuoted(error: Error) {
  for (const text of [error.message, error.stack ?? "", inspect(error, { depth: 10 })]) {
    for (const secret of [...secretText, "zebra", "who knows", "q-name", "Failed query"]) {
      assert.ok(!text.includes(secret), `${secret} in ${error.message}`);
    }
  }
  assert.equal(error.cause, undefined);
}

test("a failed search says which side and the SQLSTATE, and quotes nothing", async () => {
  // The warm-up call asks today first.
  const warmUp = await failureOf(run({ today: failing, new: returning() }));
  assertNothingQuoted(warmUp);
  assert.equal(warmUp.message, "The today search failed (SQLSTATE 22P02).");

  const fresh = await failureOf(run({ today: returning(), new: failing }));
  assertNothingQuoted(fresh);
  assert.equal(fresh.message, "The new search failed (SQLSTATE 22P02).");

  let calls = 0;
  const later: Ranker = async () => {
    if (++calls > 2) throw new Error(secretText.join(" "));
    return [];
  };
  const measured = await failureOf(run({ today: later, new: returning() }));
  assertNothingQuoted(measured);
  assert.equal(measured.message, "The today search failed.");
});

test("a failed embedding or goal write quotes nothing either", async (t) => {
  const embedding = await failureOf(
    run(
      { today: returning(), new: returning() },
      {
        embed: async () => {
          throw queryFailure();
        },
      }
    )
  );
  assertNothingQuoted(embedding);
  assert.equal(embedding.message, "embedding failed (SQLSTATE 22P02).");

  // With no folder for a throwaway database, writing goals refuses before opening anything.
  const before = process.env.ORBIT_PGLITE_DIR;
  delete process.env.ORBIT_PGLITE_DIR;
  t.after(() => {
    if (before !== undefined) process.env.ORBIT_PGLITE_DIR = before;
  });
  const withGoals = [{ ...questions[0], goals: [secretText[1]] }];
  const goals = await failureOf(run({ today: returning(), new: returning() }, { questions: withGoals }));
  assertNothingQuoted(goals);
  assert.equal(goals.message, "setting the goals failed.");
});

test("a question that may be named keeps its id and the original message", async () => {
  const error = await failureOf(
    run({ today: failing, new: returning() }, { mayName: new Set(["q-name"]) })
  );
  assert.equal(error.message, `The today search failed (SQLSTATE 22P02). q-name: ${queryFailure().message}`);
  assert.equal(error.cause, undefined);

  const unnamed = await failureOf(run({ today: failing, new: returning() }, { mayName: new Set(["q-org"]) }));
  assertNothingQuoted(unnamed);
});

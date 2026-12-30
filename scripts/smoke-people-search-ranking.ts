/**
 * Fails when people search orders its results worse than the version it is replacing.
 *
 * The live search and a frozen copy of the earlier ranking answer the same graded questions
 * about the same made-up network, without an AI key. The live side may not fall below the
 * copy, or below the scores recorded in people-search-baseline.json. Nothing here reads a clock.
 *
 * Held-back questions are only ever scored as a set: a failure gives the set and the numbers,
 * never a question, an id or a person, so that the search can still be tuned fairly.
 *
 * Run: npx tsx scripts/run-smoke.ts --only smoke-people-search-ranking
 */
import "./smoke/_env";

import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { hybridSearchContacts } from "../src/lib/hybrid-search";
import { legacyHybridSearchContacts } from "./lib/legacy-hybrid-search";
import { summarise, type Scores } from "./lib/search-eval/metrics";
import { seedSearchNetwork } from "./lib/search-eval/network";
import { KINDS, loadQuestions, type Kind } from "./lib/search-eval/questions";
import { runSearchEval, type Side } from "./lib/search-eval/run";
import { run } from "./smoke/_env";
import { checker } from "./smoke/check";

const USER = "smoke-people-search-ranking-user";

/** The scores on record. `today` is what the frozen copy scores; `new` is the least the live search may. */
type Baseline = Record<"tuning" | "heldback", Record<Side, Scores>> & { kinds: Record<Side, Record<Kind, Scores>> };

const METRICS = [
  ["bestFirst", "best person first"],
  ["ndcg10", "nDCG@10"],
  ["found12", "people found in 12"],
] as const;
type Metric = (typeof METRICS)[number][0];
const EVERY_METRIC: readonly Metric[] = METRICS.map(([key]) => key);

/** Averaging the same scores in a different order can differ in the last digits. */
const ALLOWANCE = 1e-9;

const t = checker();

function notBelow(what: string, now: Scores, floor: Scores, floorName: string, metrics: readonly Metric[]) {
  for (const [key, name] of METRICS) {
    if (!metrics.includes(key)) continue;
    // A null floor would count as 0 and let anything pass.
    const ok = Number.isFinite(floor[key]) && now[key] >= floor[key] - ALLOWANCE;
    const detail = `${floorName} ${floor[key]}, now ${now[key]}. See which questions with \`npm run eval:search\``;
    t.check(`${what}: ${name} is not below ${floorName}`, ok, ok ? "" : detail);
  }
}

function unmoved(what: string, now: Scores, recorded: Scores) {
  for (const [key, name] of METRICS) {
    const ok = Math.abs(now[key] - recorded[key]) <= ALLOWANCE;
    const detail =
      `recorded ${recorded[key]}, now ${now[key]}. The yardstick itself moved: something the frozen copy ` +
      "imports from src has changed, or the questions or the network have. Find that change before " +
      "trusting any comparison; `npm run eval:search` prints both sides";
    t.check(`${what}: the frozen copy's ${name} is as recorded`, ok, ok ? "" : detail);
  }
}

async function main() {
  const file = path.join(process.cwd(), "scripts", "eval-fixtures", "people-search-baseline.json");
  const baseline: Baseline = JSON.parse(readFileSync(file, "utf8"));
  const sets = { tuning: loadQuestions("tuning"), heldback: loadQuestions("heldback") };

  const idByEmail = await seedSearchNetwork(USER, 340);
  // As the benchmark command does: PGlite has no autovacuum, so without this it plans blind.
  await (await getDb()).execute(sql`analyze`);

  const report = await runSearchEval({
    userId: USER,
    idByEmail,
    questions: [...sets.tuning, ...sets.heldback],
    rankers: { today: legacyHybridSearchContacts, new: hybridSearchContacts },
    mayName: new Set(sets.tuning.map((q) => q.id)),
  });

  for (const set of ["tuning", "heldback"] as const) {
    const ids = new Set(sets[set].map((q) => q.id));
    const scores = (side: Side) => summarise(report.rows.filter((row) => row.side === side && ids.has(row.id))).overall;
    notBelow(set, scores("new"), scores("today"), "today's", EVERY_METRIC);
    notBelow(set, scores("new"), baseline[set].new, "the recorded floor", EVERY_METRIC);
    unmoved(set, scores("today"), baseline[set].today);
  }

  for (const kind of KINDS) {
    const what = `${kind} questions`;
    notBelow(what, report.new.kinds[kind], report.today.kinds[kind], "today's", ["bestFirst"]);
    notBelow(what, report.new.kinds[kind], baseline.kinds.new[kind], "the recorded floor", EVERY_METRIC);
    unmoved(what, report.today.kinds[kind], baseline.kinds.today[kind]);
  }

  const { today, new: live } = report;
  const inBudget = live.maxStatements <= today.maxStatements + 1;
  const spent = `today's most ${today.maxStatements}, now ${live.maxStatements}. \`npm run eval:search\` prints both`;
  t.check("a search takes at most one statement more than today's", inBudget, inBudget ? "" : spent);

  t.done("smoke-people-search-ranking");
}

run(main);

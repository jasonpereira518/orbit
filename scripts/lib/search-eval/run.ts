/** Asks two versions of people search the same questions and scores them side by side. */
import { performance } from "node:perf_hooks";
import type { hybridSearchContacts } from "../../../src/lib/hybrid-search";
import { startQueryCount, stopQueryCount } from "../../../src/lib/query-counter";
import { bestFirst, foundIn, ndcg, percentile, summarise, type Scores } from "./metrics";
import { setQuestionContext } from "./network";
import { KINDS, type Kind, type SearchQuestion } from "./questions";

export type Side = "today" | "new";
export type SideReport = {
  overall: Scores;
  kinds: Record<Kind, Scores>;
  medianMs: number;
  p95Ms: number;
  maxStatements: number;
};
export type EvalRow = { side: Side; id: string; kind: Kind; question: string; first: string | null } & Omit<
  Scores,
  "questions"
>;
export type EvalReport = Record<Side, SideReport> & { rows: EvalRow[] };

const SIDES: readonly Side[] = ["today", "new"];
/** As many as chat asks for (`CANDIDATE_POOL` in chat-retrieval), so the order scored is one chat sees. */
const LIMIT = 60;

export async function runSearchEval(input: {
  userId: string;
  idByEmail: Map<string, string>;
  questions: SearchQuestion[];
  rankers: Record<Side, typeof hybridSearchContacts>;
  /** How often every question is asked. Only times differ between rounds; scores come from the first. */
  rounds?: number;
  /** Left out, the search runs without meaning matches. */
  embed?: (question: string) => Promise<number[] | null>;
}): Promise<EvalReport> {
  const { userId, idByEmail, questions, rankers, rounds = 1, embed } = input;
  const emailById = new Map([...idByEmail].map(([email, id]) => [id, email]));
  const times: Record<Side, number[]> = { today: [], new: [] };
  const statements: Record<Side, number> = { today: 0, new: 0 };
  const rows: EvalRow[] = [];

  const noContext = JSON.stringify([[], []]);
  let context = noContext;
  async function prepare({ question, goals = [], projects = [] }: SearchQuestion) {
    const wanted = JSON.stringify([goals, projects]);
    if (wanted !== context) {
      await setQuestionContext(userId, { goals, projects });
      context = wanted;
    }
    return { query: question, embedding: embed ? await embed(question) : null, limit: LIMIT };
  }

  // The first search of a process loads code and fills caches, which is not what a search costs.
  if (questions.length) {
    const options = await prepare(questions[0]);
    for (const side of SIDES) await rankers[side](userId, options);
  }

  let turn = 0;
  for (let round = 0; round < rounds; round += 1) {
    for (const question of questions) {
      const options = await prepare(question);
      // Whoever goes second finds the database warmer, so the two take turns.
      const order = turn % 2 === 0 ? SIDES : [...SIDES].reverse();
      turn += 1;
      for (const side of order) {
        startQueryCount({ captureText: false });
        const start = performance.now();
        const found = await rankers[side](userId, options);
        times[side].push(performance.now() - start);
        statements[side] = Math.max(statements[side], stopQueryCount());

        if (round > 0) continue;
        // People added only for size have no email here; their id stands in, and is graded nothing.
        const ranked = found.map((contact) => emailById.get(contact.id) ?? contact.id);
        const { id, kind, grades } = question;
        rows.push({
          side,
          id,
          kind,
          question: question.question,
          first: emailById.get(found[0]?.id) ?? null,
          bestFirst: bestFirst(ranked, grades),
          ndcg10: ndcg(ranked, grades),
          found12: foundIn(ranked, grades),
        });
      }
    }
  }
  // Left behind, the last question's goals would colour whatever runs on this account next.
  if (context !== noContext) await setQuestionContext(userId, {});

  const report = (side: Side): SideReport => ({
    ...summarise(rows.filter((row) => row.side === side)),
    medianMs: percentile(times[side], 50),
    p95Ms: percentile(times[side], 95),
    maxStatements: statements[side],
  });
  return { today: report("today"), new: report("new"), rows };
}

type Line = [label: string, today: string, fresh: string];

function table(title: string, lines: Line[]): string {
  const row = ([label, today, fresh]: Line) => `  ${label.padEnd(20)}${today.padStart(9)}${fresh.padStart(9)}`;
  return [title, row(["", "today", "new"]), ...lines.map(row)].join("\n");
}

const SCORES = [
  ["best person first", "bestFirst"],
  ["nDCG@10", "ndcg10"],
  ["found in 12", "found12"],
] as const;

export function scoreTable(title: string, today: Scores, fresh: Scores): string {
  return table(
    `${title} (${today.questions} questions)`,
    SCORES.map(([label, key]) => [label, today[key].toFixed(3), fresh[key].toFixed(3)])
  );
}

/**
 * The printed report. Questions whose id is in `hide` count in every total and are never named.
 * Everything that names a question comes last, so what comes before is the same whatever is hidden.
 */
export function formatReport(
  report: EvalReport,
  hide: ReadonlySet<string>,
  show: { scores?: boolean; kinds?: boolean } = {}
): string {
  const { today, new: fresh } = report;
  const { scores = true, kinds = true } = show;
  const blocks: string[] = [];
  if (scores) blocks.push(scoreTable("Overall", today.overall, fresh.overall));
  blocks.push(
    table("Time and database work per search", [
      ["median ms", today.medianMs.toFixed(1), fresh.medianMs.toFixed(1)],
      ["p95 ms", today.p95Ms.toFixed(1), fresh.p95Ms.toFixed(1)],
      ["statements (most)", String(today.maxStatements), String(fresh.maxStatements)],
    ])
  );
  if (!scores) return blocks.join("\n\n");

  if (kinds) {
    for (const kind of KINDS) {
      if (today.kinds[kind].questions) blocks.push(scoreTable(kind, today.kinds[kind], fresh.kinds[kind]));
    }
  }

  const missed = new Map<string, EvalRow[]>();
  for (const row of report.rows) {
    if (hide.has(row.id)) continue;
    missed.set(row.id, [...(missed.get(row.id) ?? []), row]);
  }
  const lines = [...missed.values()]
    .filter((sides) => sides.some((row) => !row.bestFirst))
    .map((sides) => {
      const answers = SIDES.flatMap((side) => sides.filter((row) => row.side === side)).map(
        (row) => `${row.side}: ${row.bestFirst ? "right" : (row.first ?? "nobody")}`
      );
      return `  ${sides[0].id} "${sides[0].question}"  ${answers.join(", ")}`;
    });
  if (lines.length) blocks.push(["Best person not first", ...lines].join("\n"));

  return blocks.join("\n\n");
}

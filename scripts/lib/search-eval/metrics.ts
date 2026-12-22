/** Scores for one ranking against graded answers. `ranked` is a list of emails, best first. */
import { KINDS, type Grades, type Kind } from "./questions";

/** 1 when the top result has the highest grade anyone was given. */
export function bestFirst(ranked: string[], grades: Grades): 0 | 1 {
  return grades[ranked[0]] === Math.max(...Object.values(grades)) ? 1 : 0;
}

function dcg(gradesInOrder: number[]): number {
  return gradesInOrder.reduce((sum, grade, i) => sum + (2 ** grade - 1) / Math.log2(i + 2), 0);
}

/** How close the top k is to the best possible order, from 0 to 1. */
export function ndcg(ranked: string[], grades: Grades, k = 10): number {
  const ideal = dcg(Object.values(grades).sort((a, b) => b - a).slice(0, k));
  if (ideal === 0) return 0;
  // A repeat keeps its place but earns nothing, as it would for someone reading the list.
  const earned = ranked.slice(0, k).map((email, i) => (ranked.indexOf(email) === i ? grades[email] ?? 0 : 0));
  return dcg(earned) / ideal;
}

/** The share of graded people in the top k, out of as many as could fit there. */
export function foundIn(ranked: string[], grades: Grades, k = 12): number {
  const possible = Math.min(Object.keys(grades).length, k);
  if (possible === 0) return 0;
  return [...new Set(ranked.slice(0, k))].filter((email) => email in grades).length / possible;
}

/** Nearest rank: always one of the values given, or 0 when there are none. */
export function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(Math.ceil((p / 100) * sorted.length), 1) - 1] ?? 0;
}

export type Scores = { bestFirst: number; ndcg10: number; found12: number; questions: number };
type Row = { kind: Kind } & Omit<Scores, "questions">;

function average(rows: Row[]): Scores {
  const mean = (key: keyof Omit<Scores, "questions">) =>
    rows.length ? rows.reduce((sum, row) => sum + row[key], 0) / rows.length : 0;
  return { bestFirst: mean("bestFirst"), ndcg10: mean("ndcg10"), found12: mean("found12"), questions: rows.length };
}

export function summarise(rows: Row[]): { overall: Scores; kinds: Record<Kind, Scores> } {
  const kinds = Object.fromEntries(
    KINDS.map((kind) => [kind, average(rows.filter((row) => row.kind === kind))])
  ) as Record<Kind, Scores>;
  return { overall: average(rows), kinds };
}

/** The questions the people search benchmark asks, and the checks that keep them sound. */
import { readFileSync } from "node:fs";
import path from "node:path";

export const KINDS = ["name", "org", "conditions", "topic", "synonym", "notes", "context", "tie"] as const;
export type Kind = (typeof KINDS)[number];

/** How well each person answers, by email: 3 exactly right, 2 a good answer, 1 partly. Unlisted is wrong. */
export type Grades = Record<string, 1 | 2 | 3>;

export type SearchQuestion = {
  id: string;
  kind: Kind;
  question: string;
  grades: Grades;
  goals?: string[];
  projects?: Array<{ title: string; topics: string[] }>;
};

export function loadQuestions(set: "tuning" | "heldback"): SearchQuestion[] {
  const file = path.join(process.cwd(), "scripts", "eval-fixtures", `people-search-${set}.json`);
  return JSON.parse(readFileSync(file, "utf8"));
}

/** One line per problem; empty when valid. */
export function questionProblems(
  questions: SearchQuestion[],
  emails: ReadonlySet<string>,
  perKind: number
): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();

  for (const { id, kind, grades, goals, projects } of questions) {
    if (ids.has(id)) problems.push(`${id}: id is used more than once`);
    ids.add(id);

    const unknown = Object.keys(grades).filter((email) => !emails.has(email));
    if (unknown.length) problems.push(`${id}: graded emails not in the network: ${unknown.join(", ")}`);

    if (!Object.values(grades).some((grade) => grade >= 2)) problems.push(`${id}: nobody has a grade of 2 or 3`);

    if (kind === "context" && !goals?.length && !projects?.length) {
      problems.push(`${id}: a context question needs goals or projects`);
    }
    if (kind === "tie" && Object.keys(grades).length < 2) {
      problems.push(`${id}: a tie question needs at least two graded people`);
    }
  }

  for (const kind of KINDS) {
    const count = questions.filter((q) => q.kind === kind).length;
    if (count !== perKind) problems.push(`kind ${kind}: ${count} questions, expected ${perKind}`);
  }

  return problems;
}

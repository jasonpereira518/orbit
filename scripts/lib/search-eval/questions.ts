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
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch {
    // Without the parser's own message: it quotes the text around the fault, which for the
    // held-back file is a question nobody working on the search may see.
    throw new Error(`${file} is not valid JSON`);
  }
}

/** One line per problem; empty when valid. The files are JSON, so the types above prove nothing about them. */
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

    if (!KINDS.includes(kind)) problems.push(`${id}: unknown kind ${JSON.stringify(kind)}`);

    if (grades) {
      const unknown = Object.keys(grades).filter((email) => !emails.has(email));
      if (unknown.length) problems.push(`${id}: graded emails not in the network: ${unknown.join(", ")}`);

      const misgraded = Object.keys(grades).filter((email) => ![1, 2, 3].includes(grades[email]));
      if (misgraded.length) problems.push(`${id}: grades that are not 1, 2 or 3: ${misgraded.join(", ")}`);

      if (!Object.values(grades).some((grade) => grade >= 2)) problems.push(`${id}: nobody has a grade of 2 or 3`);

      if (kind === "tie" && Object.keys(grades).length < 2) {
        problems.push(`${id}: a tie question needs at least two graded people`);
      }
    } else {
      problems.push(`${id}: no grades`);
    }

    if (kind === "context" && !goals?.length && !projects?.length) {
      problems.push(`${id}: a context question needs goals or projects`);
    }
  }

  for (const kind of KINDS) {
    const count = questions.filter((q) => q.kind === kind).length;
    if (count !== perKind) problems.push(`kind ${kind}: ${count} questions, expected ${perKind}`);
  }

  return problems;
}

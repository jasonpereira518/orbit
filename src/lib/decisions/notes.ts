import { NOTES_TUNING, notesKindQuestion } from "@/lib/decisions/catalog";
import { decideEach, type Engines } from "@/lib/decisions/engine";

/**
 * The docs the cloud-notes rules could not call. Jev first, then the person's own fast model;
 * with neither, `probability` is null — the caller decides what an unanswered ask means.
 */
export type NoteAnswer = { probability: number | null; engine: "jev" | "llm" | "rules" };

export async function decideNoteDocs(
  engines: Engines,
  docs: ReadonlyArray<{ name: string; head: string }>,
): Promise<NoteAnswer[]> {
  if (docs.length === 0) return [];
  const decided = await decideEach(
    engines,
    { engines: ["jev", "llm"], budgetMs: NOTES_TUNING.budgetMs, cacheDays: NOTES_TUNING.cacheDays },
    {
      operation: "notes.detect",
      items: docs,
      chunkSize: NOTES_TUNING.chunkSize,
      concurrency: NOTES_TUNING.concurrency,
      state: (chunk) => ({ docs: Object.fromEntries(chunk.map(({ key, item }) => [key, { title: item.name, first_lines: item.head }])) }),
      question: notesKindQuestion,
    },
  );
  return decided.map((d) => ({ probability: d.engine === "rules" ? null : d.answer.probability, engine: d.engine }));
}

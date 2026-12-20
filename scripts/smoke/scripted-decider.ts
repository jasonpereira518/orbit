/**
 * A scripted decision engine for smoke tests: reads each question key's doc title from
 * `state.docs[key].title` and answers `{ noul: probability(title) ?? 0.02 }`. Returns null
 * (unanswered) when every title maps to null.
 */
import { parseAnswers, type Decider, type DecisionRequest, type QuestionMap } from "../../src/lib/decisions/jev";

export function scriptedDecider(probability: (title: string) => number | null): Decider & { asked: number } {
  const d = {
    asked: 0,
    async ask(req: DecisionRequest<QuestionMap>) {
      d.asked += 1;
      const docs = ((req.state as { docs?: Record<string, { title?: string }> }).docs ?? {}) as Record<string, { title?: string }>;
      const probs: Record<string, number | null> = {};
      for (const key of Object.keys(req.questions)) probs[key] = probability(docs[key]?.title ?? "");
      if (Object.values(probs).every((p) => p === null)) return null;
      const answers = parseAnswers(req.questions, {
        answers: Object.fromEntries(Object.keys(req.questions).map((k) => [k, { noul: probs[k] ?? 0.02 }])),
      });
      return answers ? { answers, model: "scripted" } : null;
    },
  };
  return d as unknown as Decider & { asked: number };
}

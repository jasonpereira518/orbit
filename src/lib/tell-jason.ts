/**
 * The browser half of Tell Jason: one press, from any page.
 *
 * A route and not a Server Action, because actions queue behind each other, and the one that
 * just went wrong may still be holding the queue. It is downloaded at the press and runs in the
 * browser, so it takes only types from the server side.
 */
import { MAX_PATH, MAX_PROBLEM_WORDS } from "@/lib/feedback-report";
import type { ProblemReport } from "@/lib/problem-report";

/** `message` is what to show when the route gave a reason; null leaves the wording to the card. */
export type TellResult = { sent: true } | { sent: false; message: string | null };

/** Long enough for a slow connection, short enough that a card never says "Sending…" for good. */
const GIVE_UP_MS = 15_000;

export async function tellJason(problem: { words: string; ref?: string | null }): Promise<TellResult> {
  try {
    const report: ProblemReport = {
      words: problem.words.slice(0, MAX_PROBLEM_WORDS),
      // The path alone: a query can hold what someone searched for.
      page: window.location.pathname.slice(0, MAX_PATH),
      ref: problem.ref || undefined,
    };
    const res = await fetch("/api/feedback/problem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      signal: AbortSignal.timeout(GIVE_UP_MS),
    });
    if (res.ok) return { sent: true };
    // Only these two carry words written for the person who pressed.
    if (res.status !== 429 && res.status !== 422) return { sent: false, message: null };
    const body = (await res.json()) as { message?: unknown };
    return { sent: false, message: typeof body.message === "string" ? body.message : null };
  } catch {
    // Offline, timed out, or an answer that wasn't ours: the card has its own words for that.
    return { sent: false, message: null };
  }
}

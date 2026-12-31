import { requireUserId } from "@/lib/auth";
import { reportedFailure } from "@/lib/report-error";

/**
 * The call a Server Action's catch block makes instead of swallowing its error.
 *
 * An action that returns `{ ok: false, error }` answers the browser with a 200: nothing in
 * the network tab, nothing in Sentry, and the only trace a `console.error` that Vercel keeps
 * for an hour. These report the real error (with the account id) and hand back copy with,
 * beside it, a code that finds the report.
 *
 * The account id is re-read here because most actions resolve it inside the `try` whose
 * `catch` this is. `requireUserId` is request-cached, so this costs nothing when the
 * failure came later; when auth itself was what failed it answers null.
 */

/** Who is signed in, or null. For an action that finds out inside its `asActionResult`. */
export async function currentUserId(): Promise<string | null> {
  try {
    return await requireUserId();
  } catch {
    return null;
  }
}

/** A failure returned as data: the words to show and, beside them, the code of its report. */
export type ActionFailure = { error: string; ref: string | null };

/**
 * `fallback` and a code for a fault. What a service or a file refused keeps its own words and has a
 * code too; a check Orbit made itself has none.
 */
export async function actionFailure(
  err: unknown,
  fallback: string,
  where: string,
  extra?: Record<string, unknown>
): Promise<ActionFailure> {
  const userId = await currentUserId();
  return reportedFailure(err, fallback, { where: `action.${where}`, userId, extra });
}

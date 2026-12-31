/**
 * Reads `user_errors` for an admin. Nothing here asks who is calling: whoever does has checked that
 * already, because what went wrong inside Orbit is told to nobody else.
 */
import { and, desc, eq, gt, max, min, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { userErrors } from "@/db/schema";
import { UNKNOWN_ROUTE } from "@/lib/analytics-routes";

const DAY_MS = 86_400_000;
/** As long as rows are kept. */
const DETAILS_DAYS = 30;

export type ErrorDetails = {
  cause: string;
  place: string;
  /** Null also for one that has no pattern, as in the admin console: the place says more. */
  page: string | null;
  words: string | null;
  fixable: boolean;
  /** Over 30 days, for this problem. `people` counts accounts; those not known count as none. */
  times: number;
  people: number;
  yours: number;
  firstAt: string;
  lastAt: string;
};

/**
 * What is behind the error with this code. Several rows can have it, since Next makes the same code
 * for the same error: then the viewer's own speaks for it, or else the newest. Of two at the same
 * time it is the one with an account, as nobody's has no page or words. The numbers are of every
 * row with the same problem. Null when the last 30 days have no such code.
 */
export async function errorDetails(code: string, viewer: string): Promise<ErrorDetails | null> {
  const db = await getDb();
  const recent = gt(userErrors.lastAt, new Date(Date.now() - DETAILS_DAYS * DAY_MS));
  const [row] = await db
    .select({
      problem: userErrors.problem,
      cause: userErrors.cause,
      place: userErrors.place,
      page: userErrors.page,
      words: userErrors.words,
      fixable: userErrors.fixable,
    })
    .from(userErrors)
    .where(and(recent, sql`${code} = ANY(${userErrors.codes})`))
    .orderBy(desc(sql`${userErrors.userId} = ${viewer}`), desc(userErrors.lastAt), desc(userErrors.userId))
    .limit(1);
  if (!row) return null;

  const { problem, ...shown } = row;
  const [all] = await db
    .select({
      times: sql<number>`sum(${userErrors.count})::int`,
      people: sql<number>`count(DISTINCT NULLIF(${userErrors.userId}, ''))::int`,
      yours: sql<number>`COALESCE(sum(${userErrors.count}) FILTER (WHERE ${userErrors.userId} = ${viewer}), 0)::int`,
      firstAt: min(userErrors.createdAt),
      lastAt: max(userErrors.lastAt),
    })
    .from(userErrors)
    .where(and(recent, eq(userErrors.problem, problem)));
  // The cleanup may have taken the last of them in between.
  if (!all?.firstAt || !all.lastAt) return null;
  const page = shown.page === UNKNOWN_ROUTE ? null : shown.page;
  return { ...shown, page, ...all, firstAt: all.firstAt.toISOString(), lastAt: all.lastAt.toISOString() };
}

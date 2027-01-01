/**
 * Reads `user_errors` for an admin. Nothing here asks who is calling: whoever does has checked that
 * already, because what went wrong inside Orbit is told to nobody else.
 */
import { and, countDistinct, desc, eq, gt, inArray, max, min, ne, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { feedback, userErrors, userSettings } from "@/db/schema";
import { displayName } from "@/lib/admin-metrics";
import { UNKNOWN_ROUTE, normalizeRoute } from "@/lib/analytics-routes";
import { escapeLike } from "@/lib/contact-search-rank";

const DAY_MS = 86_400_000;
/** As long as rows are kept. */
const KEPT_DAYS = 30;

const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);
/** A row is a person's whole day, so its last time decides. */
const inLast = (days: number) => gt(userErrors.lastAt, daysAgo(days));
const timesSum = sql<number>`sum(${userErrors.count})::int`;
const knownPage = (page: string | null) => (page === UNKNOWN_ROUTE ? null : page);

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
  const recent = inLast(KEPT_DAYS);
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
      times: timesSum,
      people: sql<number>`count(DISTINCT NULLIF(${userErrors.userId}, ''))::int`,
      yours: sql<number>`COALESCE(sum(${userErrors.count}) FILTER (WHERE ${userErrors.userId} = ${viewer}), 0)::int`,
      firstAt: min(userErrors.createdAt),
      lastAt: max(userErrors.lastAt),
    })
    .from(userErrors)
    .where(and(recent, eq(userErrors.problem, problem)));
  // The cleanup may have taken the last of them in between.
  if (!all?.firstAt || !all.lastAt) return null;
  return { ...shown, page: knownPage(shown.page), ...all, firstAt: all.firstAt.toISOString(), lastAt: all.lastAt.toISOString() };
}

export type ProblemRow = {
  problem: string;
  /** What the newest person to read it was shown, and on which page. Null when nobody was. */
  words: string | null;
  page: string | null;
  place: string;
  cause: string;
  /** Everyone who had it can fix it themselves. */
  fixable: boolean;
  /** Every account that had it, by name, else email, else id. Most recent first. */
  people: { userId: string; name: string; times: number; lastAt: Date }[];
  /** Over 30 days, seen or not, as in Details. More than `people` add up to when some have no account. */
  times: number;
  lastAt: Date;
  /** The newest few. */
  codes: string[];
  /** Tell Jason messages sent with one of its codes. */
  told: { feedbackId: string; subject: string | null; at: Date }[];
};

export const PROBLEMS_LISTED = 100;
const CODES_LISTED = 5;

/**
 * Every problem somebody was shown in the last 30 days, newest first. With `unseen` also the ones
 * nobody was, and with `code` only those that have it, seen or not. The search looks at all of them
 * before the list is cut, and at everyone who had it, though a row keeps everyone's numbers.
 */
export async function listProblems({ search, unseen, code }: { search?: string; unseen?: boolean; code?: string }): Promise<ProblemRow[]> {
  const db = await getDb();
  const recent = inLast(KEPT_DAYS);
  const itsAccount = eq(userSettings.userId, userErrors.userId);
  const newestFirst = sql`ORDER BY ${userErrors.lastAt} DESC, ${userErrors.id}`;
  const shown = sql`FILTER (WHERE ${userErrors.seen} AND ${userErrors.words} IS NOT NULL)`;

  const conditions: SQL[] = [];
  if (code !== undefined) conditions.push(sql`bool_or(${code} = ANY(${userErrors.codes}))`);
  else if (!unseen) conditions.push(sql`bool_or(${userErrors.seen})`);
  const term = search?.trim();
  if (term) {
    // On a line each, so that nothing is found across two of them.
    const text = sql`concat_ws(chr(10), ${userErrors.words}, NULLIF(${userErrors.page}, ${UNKNOWN_ROUTE}), ${userErrors.cause}, ${userErrors.place},
      concat_ws(' ', ${userSettings.firstName}, ${userSettings.lastName}), ${userSettings.email}, ${userErrors.userId})`;
    // Words are saved with curly apostrophes and typed with straight ones.
    const pattern = `%${escapeLike(term.replaceAll("’", "'"))}%`;
    conditions.push(sql`bool_or(replace(${text}, '’', '''') ILIKE ${pattern})`);
  }

  const lastAt = max(userErrors.lastAt);
  const problems = await db
    .select({
      problem: userErrors.problem,
      words: sql<string | null>`(array_agg(${userErrors.words} ${newestFirst}) ${shown})[1]`,
      page: sql<string | null>`(array_agg(${userErrors.page} ${newestFirst}) ${shown})[1]`,
      place: sql<string>`(array_agg(${userErrors.place} ${newestFirst}))[1]`,
      cause: sql<string>`(array_agg(${userErrors.cause} ${newestFirst}))[1]`,
      fixable: sql<boolean>`bool_and(${userErrors.fixable})`,
      times: timesSum,
      lastAt,
      // A code has no spaces, and lists of different lengths can't be put into one array.
      codes: sql<string>`string_agg(array_to_string(${userErrors.codes}, ' '), ' ' ${newestFirst})`,
    })
    .from(userErrors)
    .leftJoin(userSettings, itsAccount)
    .where(recent)
    .groupBy(userErrors.problem)
    .having(and(...conditions))
    .orderBy(desc(lastAt), userErrors.problem)
    .limit(PROBLEMS_LISTED);
  if (problems.length === 0) return [];

  const [people, messages] = await Promise.all([
    db
      .select({
        problem: userErrors.problem,
        userId: userErrors.userId,
        firstName: userSettings.firstName,
        lastName: userSettings.lastName,
        email: userSettings.email,
        times: timesSum,
        lastAt,
      })
      .from(userErrors)
      .leftJoin(userSettings, itsAccount)
      .where(and(recent, ne(userErrors.userId, ""), inArray(userErrors.problem, problems.map((p) => p.problem))))
      .groupBy(userErrors.problem, userErrors.userId, userSettings.firstName, userSettings.lastName, userSettings.email)
      .orderBy(desc(lastAt), userErrors.userId),
    db
      .select({
        feedbackId: feedback.id,
        subject: feedback.subject,
        at: feedback.createdAt,
        code: sql<string>`${feedback.context} ->> 'errorRef'`,
        path: sql<string | null>`${feedback.context} ->> 'route'`,
      })
      .from(feedback)
      .where(and(eq(feedback.kind, "freeform"), gt(feedback.createdAt, daysAgo(KEPT_DAYS)), sql`${feedback.context} ->> 'errorRef' IS NOT NULL`))
      .orderBy(desc(feedback.createdAt)),
  ]);

  const rows = problems.map((row) => ({ ...row, page: knownPage(row.page), codes: new Set(row.codes.split(" ").filter(Boolean)) }));
  // An uncaught error has one code on every page, so the page a message came from says which problem it is about.
  const told = messages.map(({ code, path, ...message }) => {
    const page = path && knownPage(normalizeRoute(path));
    const having = rows.filter((row) => row.codes.has(code));
    const there = having.filter((row) => page && row.page === page);
    return { message, rows: there.length > 0 ? there : having };
  });
  return rows.map((row) => ({
    ...row,
    lastAt: row.lastAt!,
    people: people
      .filter((p) => p.problem === row.problem)
      .map((p) => ({ userId: p.userId, name: displayName(p), times: p.times, lastAt: p.lastAt! })),
    codes: [...row.codes].slice(0, CODES_LISTED),
    told: told.filter((t) => t.rows.includes(row)).map((t) => t.message),
  }));
}

/** Problems seen in the last 24 hours that the person couldn't fix. */
export async function countRecentProblems(): Promise<number> {
  const db = await getDb();
  const [row] = await db
    .select({ problems: countDistinct(userErrors.problem) })
    .from(userErrors)
    .where(and(inLast(1), eq(userErrors.seen, true), eq(userErrors.fixable, false)));
  return row.problems;
}

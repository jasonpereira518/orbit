import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userGoals } from "@/db/schema";
import { z } from "zod";
import { UserFacingError } from "@/lib/errors";
import { isUuid } from "@/lib/input/ids";
import { markRadarDirty } from "@/lib/radar/triggers";

/**
 * The user's active goal texts, used to weight closeness and to steer AI
 * suggestions toward what they're actually trying to do.
 *
 * Parameterized by userId so callers outside a server-action request context
 * (route handlers) can use it; `listActiveGoalTexts` in src/actions/goals.ts
 * wraps this with `requireUserId()`.
 *
 * Newest first, and `limit` bounds how many reach a prompt. Chat had its own private copy
 * of this query for exactly that reason; one list is better than two that can disagree about
 * which goals the user is currently working on.
 */
export async function listActiveGoalTextsForUser(
  userId: string,
  options: { limit?: number } = {}
) {
  const db = await getDb();
  const rows = await db.query.userGoals.findMany({
    where: and(eq(userGoals.userId, userId), eq(userGoals.active, 1)),
    columns: { text: true },
    orderBy: [desc(userGoals.createdAt)],
    ...(options.limit ? { limit: options.limit } : {}),
  });
  return rows.map((r) => r.text);
}

/**
 * Active goals WITH their ids, newest first. The brief's goal-fit judgement has to name a
 * goal it is talking about, and a text is not a stable name: the same sentence can be
 * deleted and re-added (`restoreGoal`). Everything that only steers a prompt should keep
 * using `listActiveGoalTextsForUser`; this is for the callers that store a reference.
 */
export async function listActiveGoalsForUser(
  userId: string,
  options: { limit?: number } = {}
) {
  const db = await getDb();
  return db.query.userGoals.findMany({
    where: and(eq(userGoals.userId, userId), eq(userGoals.active, 1)),
    columns: { id: true, text: true, progress: true, category: true, createdAt: true, updatedAt: true },
    orderBy: [desc(userGoals.createdAt)],
    ...(options.limit ? { limit: options.limit } : {}),
  });
}

/** A deleted goal, exactly as `restoreGoalForUser` needs it to put it back. */
export type GoalSnapshot = {
  id: string;
  text: string;
  progress?: string | null;
  category?: string | null;
  active: number;
  createdAt: string;
};

/** Longest goal text Settings and chat accept. */
export const MAX_GOAL_CHARS = 200;
export const MAX_PROGRESS_CHARS = 500;
/** A goal's category is a short tag ("Career", "Fundraising"). */
export const MAX_GOAL_CATEGORY_CHARS = 60;

/**
 * Add one active goal. The body of `addGoal` (src/actions/goals.ts), user-scoped so chat's
 * writes (@/lib/tools/chat-writes) can call it; revalidation stays with the callers.
 */
export async function addGoalForUser(
  userId: string,
  text: string,
  options?: { progress?: string | null; category?: string | null }
) {
  const trimmed = text.trim();
  if (!trimmed) throw new UserFacingError("Write the goal first");
  if (trimmed.length > MAX_GOAL_CHARS) throw new UserFacingError("Keep the goal under 200 characters");
  const progressTrimmed = options?.progress?.trim() || null;
  if (progressTrimmed && progressTrimmed.length > MAX_PROGRESS_CHARS) {
    throw new UserFacingError("Keep goal progress under 500 characters");
  }
  const db = await getDb();
  const [row] = await db
    .insert(userGoals)
    .values({
      userId,
      text: trimmed,
      progress: progressTrimmed,
      category: options?.category?.trim().slice(0, MAX_GOAL_CATEGORY_CHARS) || null,
      active: 1,
    })
    .returning();
  if (row) await markRadarDirty(userId, { unlock: true });
  return row;
}

/** Update the progress notes/status of an existing goal. */
export async function updateGoalProgressForUser(
  userId: string,
  id: string,
  progress: string | null
) {
  const trimmed = progress?.trim() || null;
  if (trimmed && trimmed.length > MAX_PROGRESS_CHARS) {
    throw new UserFacingError("Keep goal progress under 500 characters");
  }
  const db = await getDb();
  const [row] = await db
    .update(userGoals)
    .set({
      progress: trimmed,
      updatedAt: new Date(),
    })
    .where(and(eq(userGoals.id, id), eq(userGoals.userId, userId)))
    .returning();
  if (row) await markRadarDirty(userId);
  return row ?? null;
}

/** Hard-delete one of the user's goals — see `deleteGoal` for why — returning what Undo needs. */
export async function deleteGoalForUser(userId: string, id: string): Promise<GoalSnapshot | null> {
  const db = await getDb();
  const [deleted] = await db
    .delete(userGoals)
    .where(and(eq(userGoals.id, id), eq(userGoals.userId, userId)))
    .returning();
  if (deleted) await markRadarDirty(userId);
  return deleted
    ? {
        id: deleted.id,
        text: deleted.text,
        progress: deleted.progress,
        category: deleted.category,
        active: deleted.active,
        createdAt: deleted.createdAt.toISOString(),
      }
    : null;
}

/**
 * The input boundary of `restoreGoal` (`src/actions/goals.ts`): the Undo snapshot
 * `deleteGoalForUser` returned, posted back by the browser. A Server Action is a public POST
 * endpoint, so this is the SHAPE gate `parseInput` runs first: exactly the snapshot's keys
 * (strict, the audit H-01 lesson), a uuid id (a malformed one used to reach Postgres as a 500),
 * an `active` flag of 0 or 1, a `createdAt` that parses, and progress and category held to the
 * same caps `addGoal` enforces. Before this, a restore could store a progress or category of
 * any size, past the caps every other goal write keeps.
 *
 * The text ceiling is above `MAX_GOAL_CHARS` on purpose: `restoreGoalForUser` still answers a
 * too-long or blank text with `{ restored: false }`, as it always has.
 */
export const goalSnapshotSchema = z.strictObject({
  id: z.string().refine(isUuid, { message: "Not an id" }),
  text: z.string().max(MAX_GOAL_CHARS * 5),
  progress: z.string().max(MAX_PROGRESS_CHARS).nullish(),
  category: z.string().max(MAX_GOAL_CATEGORY_CHARS).nullish(),
  active: z.number().int().min(0).max(1),
  createdAt: z
    .string()
    .max(64)
    .refine((v) => !Number.isNaN(Date.parse(v)), { message: "Not a timestamp" }),
});

/**
 * Undo for `deleteGoalForUser`: the row back with its own id and `createdAt`. The snapshot is
 * re-validated as an add would be, and an id that already exists is left alone.
 */
export async function restoreGoalForUser(userId: string, snapshot: GoalSnapshot): Promise<{ restored: boolean }> {
  const text = typeof snapshot?.text === "string" ? snapshot.text.trim() : "";
  const createdAt = new Date(snapshot?.createdAt);
  if (typeof snapshot?.id !== "string" || !text || text.length > MAX_GOAL_CHARS || Number.isNaN(createdAt.getTime())) {
    return { restored: false };
  }
  const db = await getDb();
  const inserted = await db
    .insert(userGoals)
    .values({
      id: snapshot.id,
      userId,
      text,
      progress: snapshot.progress ?? null,
      category: snapshot.category ?? null,
      active: snapshot.active === 0 ? 0 : 1,
      createdAt,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted.length > 0) await markRadarDirty(userId, { unlock: true });
  return { restored: inserted.length > 0 };
}

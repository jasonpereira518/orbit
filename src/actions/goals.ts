"use server";

import { desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userGoals } from "@/db/schema";
import { requireUserId } from "@/lib/auth";
import { refreshRadarAfterResponse } from "@/lib/radar/run";
import {
  addGoalForUser,
  deleteGoalForUser,
  listActiveGoalTextsForUser,
  goalSnapshotSchema,
  restoreGoalForUser,
  updateGoalProgressForUser,
  MAX_GOAL_CATEGORY_CHARS,
  MAX_PROGRESS_CHARS,
  type GoalSnapshot,
} from "@/lib/user-goals";
import { z } from "zod";
import { parseInput } from "@/lib/action";
import { revalidatePathIfRequestScoped } from "@/lib/reminder-paths";
import { UserFacingError, asActionResult } from "@/lib/errors";

export async function listGoals() {
  const userId = await requireUserId();
  const db = await getDb();
  return db.query.userGoals.findMany({
    where: eq(userGoals.userId, userId),
    orderBy: [desc(userGoals.createdAt)],
  });
}

export async function listActiveGoalTexts() {
  return listActiveGoalTextsForUser(await requireUserId());
}

/** Validation comes back as data — see `asActionResult` in lib/errors.ts. */
/** Caps the client can't skip: progress as `addGoalForUser` checks it, and a short category. */
const addGoalOptionsSchema = z
  .object({
    progress: z.string().max(MAX_PROGRESS_CHARS).nullish(),
    category: z.string().trim().max(MAX_GOAL_CATEGORY_CHARS).nullish(),
  })
  .optional();

export async function addGoal(
  text: string,
  options?: { progress?: string | null; category?: string | null }
) {
  return asActionResult(async () => {
    const parsed = parseInput(addGoalOptionsSchema, options, "goals.add");
    if (!parsed.ok) throw new UserFacingError(parsed.error);
    const userId = await requireUserId();
    const row = await addGoalForUser(userId, text, parsed.value);
    refreshRadarAfterResponse(userId);
    revalidateGoalPaths();
    return row;
  });
}

export async function updateGoalProgress(id: string, progress: string | null) {
  return asActionResult(async () => {
    const userId = await requireUserId();
    const row = await updateGoalProgressForUser(userId, id, progress);
    refreshRadarAfterResponse(userId);
    revalidateGoalPaths();
    return row;
  });
}

function revalidateGoalPaths() {
  for (const path of ["/settings", "/graph", "/contacts", "/dashboard", "/radar"]) {
    revalidatePathIfRequestScoped(path);
  }
}

/**
 * Returns the deleted row so the toast can offer Undo — see `restoreGoal`.
 *
 * Why a hard delete plus a re-insert, rather than flipping the `active` column: four
 * readers ignore `active` (`listGoals` below, `lib/graph-data.ts`, and two admin counts),
 * so a soft-deleted goal would stay visible in Settings and on the constellation.
 * `user_goals` has no inbound foreign keys, so putting the row back with its own id and
 * `createdAt` is an exact restore that asks nothing of any reader.
 */
export async function deleteGoal(id: string) {
  const userId = await requireUserId();
  const snapshot = await deleteGoalForUser(userId, id);
  refreshRadarAfterResponse(userId);
  revalidateGoalPaths();
  return snapshot;
}

/**
 * Undo for `deleteGoal`: re-insert the row with its original id and `createdAt`, so it
 * returns to the same place in the list. The snapshot comes from the client, so the owner
 * is always the signed-in user, the text is re-validated as `addGoal` would, and an id
 * that already exists is left alone rather than overwritten.
 */
export async function restoreGoal(snapshot: GoalSnapshot) {
  // A malformed snapshot is answered the way the restore has always answered one it can't
  // use: nothing restored (the toast's Undo then says so), before any auth or write.
  const parsed = parseInput(goalSnapshotSchema, snapshot, "goals.restoreGoal");
  if (!parsed.ok) return { restored: false };
  const userId = await requireUserId();
  const result = await restoreGoalForUser(userId, parsed.value);
  refreshRadarAfterResponse(userId);
  revalidateGoalPaths();
  return result;
}

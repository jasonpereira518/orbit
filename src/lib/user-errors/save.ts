/**
 * Writes `user_errors`: one upsert per error a person was shown.
 *
 * It never throws, and what goes wrong here never goes to `reportError`, which would hand it
 * straight back.
 */
import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { recordsHere } from "@/lib/records-here";
import { cleanCause, plainWords, problemKey } from "@/lib/user-errors/clean";
import type { ErrorToSave } from "@/lib/user-errors/hook";

/** `at` is when it happened: its UTC day picks the row. */
export async function saveUserError(e: ErrorToSave, at = new Date()): Promise<void> {
  if (!recordsHere()) return;
  try {
    const userId = e.userId ?? "";
    const cause = cleanCause(e.err);
    const words = (e.words && plainWords(e.words)) || null;
    const now = at.toISOString();
    const db = await getDb();
    // Nothing for an account without a settings row: it was deleted, perhaps by the very click
    // that failed, and what is written after that would stay behind.
    await db.execute(sql`
      INSERT INTO user_errors (user_id, day, problem, place, words, cause, fixable, codes, created_at, last_at)
      SELECT ${userId}::text, ${now.slice(0, 10)}::date, ${problemKey(e.place, cause)}::text, ${e.place}::text,
             ${words}::text, ${cause}::text, ${e.fixable}::boolean, ARRAY[${e.code}::text],
             ${now}::timestamptz, ${now}::timestamptz
      WHERE ${userId}::text = '' OR EXISTS (SELECT 1 FROM user_settings WHERE user_id = ${userId}::text)
      ON CONFLICT (user_id, day, problem) DO UPDATE SET
        count = user_errors.count + 1,
        words = COALESCE(excluded.words, user_errors.words),
        cause = excluded.cause,
        fixable = user_errors.fixable OR excluded.fixable,
        codes = (excluded.codes || array_remove(user_errors.codes, excluded.codes[1]))[1:5],
        last_at = excluded.last_at
    `);
  } catch (err) {
    console.warn(`[orbit:user-errors] not saved: ${cleanCause(err)}`);
  }
}

/**
 * Writes `user_errors`: one upsert per error a person was shown, and one update when the browser
 * says which of them was read.
 *
 * It never throws, and what goes wrong here never goes to `reportError`, which would hand it
 * straight back.
 */
import { sql } from "drizzle-orm";
import { getDb, rowsOf, runAtomicBatch } from "@/db";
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
      INSERT INTO user_errors (user_id, day, problem, place, words, cause, fixable, seen, codes, created_at, last_at)
      SELECT ${userId}::text, ${now.slice(0, 10)}::date, ${problemKey(e.place, cause)}::text, ${e.place}::text,
             ${words}::text, ${cause}::text, ${e.fixable}::boolean, ${e.seen ?? false}::boolean, ARRAY[${e.code}::text],
             ${now}::timestamptz, ${now}::timestamptz
      WHERE ${userId}::text = '' OR EXISTS (SELECT 1 FROM user_settings WHERE user_id = ${userId}::text)
      ON CONFLICT (user_id, day, problem) DO UPDATE SET
        count = user_errors.count + 1,
        words = COALESCE(excluded.words, user_errors.words),
        cause = excluded.cause,
        fixable = user_errors.fixable OR excluded.fixable,
        seen = user_errors.seen OR excluded.seen,
        codes = (excluded.codes || array_remove(user_errors.codes, excluded.codes[1]))[1:5],
        last_at = excluded.last_at
    `);
  } catch (err) {
    console.warn(`[orbit:user-errors] not saved: ${cleanCause(err)}`);
  }
}

/**
 * Someone read the error with this code, on `page` (a route's pattern), in these words. A row that
 * is theirs is marked as seen. Of a row that is nobody's, because the server didn't know whose the
 * error was, one occurrence moves to a row of theirs. Nothing is made that the server didn't save,
 * and another person's row is never touched.
 *
 * False when the last day has no such error that this person could have read. It may still be on
 * its way: the browser can be faster than the save. Null when nobody could look.
 */
export async function saveErrorRead(read: {
  code: string;
  words: string;
  page: string;
  /** Null for someone signed out. */
  userId: string | null;
}): Promise<boolean | null> {
  if (!recordsHere()) return null;
  try {
    const { code, page } = read;
    const reader = read.userId ?? "";
    const words = plainWords(read.words) || null;
    const db = await getDb();
    // In one transaction, whose statements each see what was committed before they began. So of two
    // reports with one code the second waits for the first, then finds what that one moved: the
    // same person's second tab moves nothing more.
    const results = await runAtomicBatch(db, (tx) => [
      tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('user_errors'), hashtext(${code}::text))`),
      tx.execute(sql`
        WITH found AS (
          SELECT * FROM user_errors
          WHERE user_id IN ('', ${reader}::text) AND ${code}::text = ANY(codes) AND last_at > now() - interval '1 day'
          -- Two pages can share a code, and an uncaught error's place names its page. Then their
          -- own before nobody's, or a reload of the page would move another.
          ORDER BY day DESC, (split_part(place, ':', 2) = ${page}::text) DESC, user_id DESC, last_at DESC
          LIMIT 1
          FOR UPDATE
        ), marked AS (
          UPDATE user_errors SET seen = true, page = ${page}::text, words = COALESCE(user_errors.words, ${words}::text)
          FROM found
          WHERE user_errors.id = found.id AND found.user_id = ${reader}::text
        ), moved AS (
          INSERT INTO user_errors (user_id, day, problem, place, page, words, cause, fixable, seen, codes, created_at, last_at)
          SELECT ${reader}::text, day, problem, place, ${page}::text, COALESCE(words, ${words}::text), cause, fixable, true,
                 ARRAY[${code}::text], last_at, last_at
          FROM found
          WHERE user_id <> ${reader}::text AND EXISTS (SELECT 1 FROM user_settings WHERE user_id = ${reader}::text)
          ON CONFLICT (user_id, day, problem) DO UPDATE SET
            count = user_errors.count + 1,
            seen = true,
            page = excluded.page,
            words = COALESCE(user_errors.words, excluded.words),
            fixable = user_errors.fixable OR excluded.fixable,
            codes = (excluded.codes || array_remove(user_errors.codes, excluded.codes[1]))[1:5],
            last_at = GREATEST(user_errors.last_at, excluded.last_at)
          RETURNING 1
        ), taken AS (
          UPDATE user_errors SET count = user_errors.count - 1
          FROM found, moved
          WHERE user_errors.id = found.id
        )
        SELECT id FROM found
      `),
      tx.execute(sql`DELETE FROM user_errors WHERE user_id = '' AND count < 1 AND ${code}::text = ANY(codes)`),
    ]);
    return rowsOf(results[1]).length > 0;
  } catch (err) {
    console.warn(`[orbit:user-errors] not marked as read: ${cleanCause(err)}`);
    return null;
  }
}

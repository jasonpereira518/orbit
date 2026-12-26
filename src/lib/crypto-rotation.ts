import { sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { decryptWithStatus, encrypt } from "@/lib/crypto";

/**
 * Re-encrypt every stored secret under the CURRENT `ENCRYPTION_SECRET`.
 *
 * Main re-encrypts a stale value lazily, when it is read (`crypto-rewrap.ts`). A row nobody
 * reads during the rotation (a dormant account's key, an old connection's token) stays under
 * the previous secret, and removing `ENCRYPTION_SECRET_PREVIOUS` then makes it unreadable for
 * good. This pass rewrites them all, so the previous secret can be removed on evidence rather
 * than on a guess. Ported from claude/youthful-johnson-s3u52r (024bd1378) to main's `v2:`
 * ciphertext format and its `decryptWithStatus().stale`.
 *
 * Rotation: set `ENCRYPTION_SECRET_PREVIOUS` to the old secret and `ENCRYPTION_SECRET` to the
 * new one, deploy, run this until `remaining` is 0 with no `undecryptable`, then remove the
 * previous secret. Only stale values (legacy format, or made with the previous secret) are
 * rewritten, each with an update that matches the value it read, so a row changed in the
 * meantime is left alone and picked up on the next run. Idempotent and resumable.
 *
 * Columns are found by name (`*encrypted*`), so a new secret column is covered without editing
 * this list, plus `calendar_subscriptions.ics_url`, which holds sealed URLs among plain ones.
 * Values that are only HMAC-keyed by the secret (unsubscribe links, OAuth state, log tags) are
 * not stored ciphertext and are not touched here.
 */
export type ReencryptReport = {
  columns: number;
  scanned: number;
  rewritten: number;
  /** Present but opened by no configured secret. Rotation is not safe to finish while > 0. */
  undecryptable: number;
  /** Stale rows left (dry run), or rows that changed under the pass and wait for the next run. */
  remaining: number;
};

const LEGACY = /^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/;
const V2 = /^v2:[0-9a-f]+:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/;
const BATCH = 500;

/** Whether a stored value is one of our ciphertexts (either format), not plain text. */
export function isSealedValue(value: string): boolean {
  return LEGACY.test(value) || V2.test(value);
}

/** Every text column that holds ciphertext, on tables with an `id` primary key. */
export async function ciphertextColumns(): Promise<Array<{ table: string; column: string }>> {
  const db = await getDb();
  const rows = rowsOf<{ table_name: string; column_name: string }>(
    await db.execute(sql`
      SELECT c.table_name, c.column_name
        FROM information_schema.columns c
        JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        JOIN information_schema.key_column_usage k
          ON k.table_schema = c.table_schema AND k.table_name = c.table_name AND k.column_name = 'id'
        JOIN information_schema.table_constraints tc
          ON tc.constraint_name = k.constraint_name AND tc.table_schema = k.table_schema AND tc.constraint_type = 'PRIMARY KEY'
       WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.data_type = 'text'
         AND (c.column_name LIKE '%encrypted%' OR (c.table_name = 'calendar_subscriptions' AND c.column_name = 'ics_url'))
       ORDER BY 1, 2`)
  );
  return rows.map((r) => ({ table: r.table_name, column: r.column_name }));
}

export async function reencryptAll(options: { apply: boolean }): Promise<ReencryptReport> {
  const db = await getDb();
  const columns = await ciphertextColumns();
  const report: ReencryptReport = { columns: columns.length, scanned: 0, rewritten: 0, undecryptable: 0, remaining: 0 };
  for (const { table, column } of columns) {
    const t = sql.identifier(table);
    const c = sql.identifier(column);
    // Keyed on id::text so a table whose id is not a uuid is walked the same way.
    let after = "";
    for (;;) {
      const batch = rowsOf<{ id: string; v: string }>(
        await db.execute(sql`SELECT id::text AS id, ${c} AS v FROM ${t}
                              WHERE ${c} IS NOT NULL AND id::text > ${after}
                              ORDER BY id::text LIMIT ${BATCH}`)
      );
      if (batch.length === 0) break;
      for (const { id, v } of batch) {
        if (!isSealedValue(v)) continue; // plain text (older ICS urls) or not ours
        report.scanned += 1;
        let status;
        try {
          status = decryptWithStatus(v);
        } catch {
          report.undecryptable += 1;
          continue;
        }
        if (!status.stale) continue;
        if (!options.apply) {
          report.remaining += 1;
          continue;
        }
        const updated = rowsOf(
          await db.execute(sql`UPDATE ${t} SET ${c} = ${encrypt(status.plaintext)} WHERE id::text = ${id} AND ${c} = ${v} RETURNING 1`)
        );
        if (updated.length) report.rewritten += 1;
        else report.remaining += 1; // changed under us: next run
      }
      after = batch[batch.length - 1].id;
    }
  }
  return report;
}

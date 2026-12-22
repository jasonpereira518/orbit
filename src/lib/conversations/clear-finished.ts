/**
 * A finished WhatsApp or iMessage import stops holding the messages.
 *
 * The browser uploads each conversation's transcripts into `import_job_rows.payload` so the
 * engine can work through them in resumable chunks. Once a row is done (or skipped: an
 * unticked group member), the messages it carried already live where they belong, on the
 * linked contacts' timelines (`interactions`), and nothing reads them from the row again. They
 * used to stay there anyway, indefinitely, even after those contacts were deleted: every
 * session's full text, everyone's in a group chat, plus participants' phone numbers and email
 * addresses.
 *
 * What is cleared: `sessions` (the transcripts) becomes empty, and `participant.phoneE164` and
 * `participant.email` become null. What stays is who the conversation was with (`title`,
 * `conversationKey`, `participant.key` / `displayName`) and how it was settled
 * (`resolvedContactId`, `createIfUnmatched`): that is all undo (`import-undo.ts`, via the chat
 * adapter's `toCreate`), the problem list (`nameFromRowPayload`) and same-person matching
 * within a running job (`samePersonPaths`, done rows only) read.
 *
 * Which rows: every row of a completed import (a completed import cannot be retried, see
 * `retryImport`), and done or skipped rows of any import, which no retry processes again.
 * Pending and failed rows of an unfinished import keep their messages so it can still finish.
 *
 * Called once when an import finishes (the chat adapter's `finalize`) and by the hourly
 * process-stalled job, which also catches every import that finished before this existed.
 */
import { sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { IMESSAGE_CHAT_IMPORT_TYPE, WHATSAPP_CHAT_IMPORT_TYPE } from "@/lib/import-adapters/chat-types";

/** Rows per statement: each can carry up to ~1 MB of transcripts. */
const CLEAR_BATCH = 200;

/**
 * Clears up to `maxRounds` batches of `CLEAR_BATCH` rows, stopping early once a batch comes back
 * short. Returns how many rows were cleared. Batched because one statement rewriting thousands
 * of ~1 MB payloads would run past the statement timeout.
 */
export async function clearFinishedChatTranscripts(opts: { importId?: string; maxRounds?: number } = {}): Promise<number> {
  let total = 0;
  for (let round = 0; round < (opts.maxRounds ?? 5); round++) {
    const n = await clearBatch(opts.importId);
    total += n;
    if (n < CLEAR_BATCH) break;
  }
  return total;
}

async function clearBatch(importId: string | undefined): Promise<number> {
  const db = await getDb();
  const scope = importId ? sql`AND r.import_id = ${importId}::uuid` : sql``;
  const cleared = rowsOf<{ id: string }>(
    await db.execute(sql`
      UPDATE import_job_rows AS t
         SET payload = jsonb_set(
               jsonb_set(
                 jsonb_set(t.payload, '{sessions}', '[]'::jsonb),
                 '{participant,phoneE164}', 'null'::jsonb
               ),
               '{participant,email}', 'null'::jsonb
             ),
             updated_at = now()
       WHERE t.id IN (
         SELECT r.id
           FROM import_job_rows r
           JOIN imports i ON i.id = r.import_id
          WHERE i.import_type IN (${WHATSAPP_CHAT_IMPORT_TYPE}, ${IMESSAGE_CHAT_IMPORT_TYPE})
            AND (i.status = 'completed' OR r.status IN ('done', 'skipped'))
            AND r.payload->>'kind' = 'chat_conversation'
            AND jsonb_typeof(r.payload->'sessions') = 'array'
            AND (
              jsonb_array_length(r.payload->'sessions') > 0
              OR r.payload #>> '{participant,phoneE164}' IS NOT NULL
              OR r.payload #>> '{participant,email}' IS NOT NULL
            )
            ${scope}
          LIMIT ${CLEAR_BATCH}
       )
      RETURNING t.id
    `)
  );
  return cleared.length;
}

/**
 * The capture job's storage: creating rows, claiming them for a runner, recording card
 * decisions, and the view the client renders. Auth-free — `src/actions/capture-jobs.ts`
 * adds `requireUserId()` and scopes everything by user.
 *
 * Every state change is one guarded UPDATE. There are no transactions on neon-http, so
 * "claim then write the outcome" is two statements that can interleave with another
 * runner's; the `claim_token` is what makes the second statement safe — only the holder's
 * outcome lands, the other runner's UPDATE matches zero rows.
 */
import { and, arrayOverlaps, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { CAPTURE_INPUT_MAX_CHARS } from "@/lib/capture/limits";
import { combineCaptureResults } from "@/lib/capture/combine-results";
import { randomBytes } from "node:crypto";
import { getDb } from "@/db";
import { captureJobs, noteBatches } from "@/db/schema";
import type { CaptureParseHints } from "@/lib/ai";
import { sanitizeMentionPicks, type MentionPick } from "@/lib/mentions/mention-picks";
import {
  ACTIVE_CAPTURE_JOB_STATUSES,
  type CaptureDecision,
  type CaptureDecisions,
  type CaptureIngestedBlock,
  type CaptureJobResult,
  type CaptureJobStatus,
  type CaptureOpportunityChoices,
  type CapturePendingCard,
  type CaptureReminderChoices,
  type CaptureJobSource,
} from "@/lib/capture/types";
import { internalFetch } from "@/lib/internal-auth";
import { trackCaptureDiscarded, trackCaptureFailed } from "@/lib/capture-events";
import { reportError } from "@/lib/report-error";

export type CaptureJobRow = typeof captureJobs.$inferSelect;

/**
 * How long a runner may hold a claim before the next reader or the sweep may take it. The
 * two-pass parse is a handful of sequential model calls, each bounded by `aiSignal`; a
 * save is a contact write per person.
 *
 * Longer than the runner routes' 300s `maxDuration`, so a claim can only go stale once its
 * invocation is certainly gone. At four minutes a slow but live run (a save does not
 * heartbeat) could be taken over and run twice side by side.
 */
export const CAPTURE_CLAIM_STALE_MS = 5.5 * 60 * 1000;
/** A queued job nobody picked up in this long lost its kick (preview → prod, a crash). */
export const CAPTURE_QUEUE_STALE_MS = 30 * 1000;
/** Backstop resumes before the sweep gives up on a job. */
export const MAX_CAPTURE_STALL_RESUMES = 3;
/** Terminal rows are kept this long for the receipt link, then swept. */
export const CAPTURE_JOB_RETENTION_DAYS = 30;

/** A job that failed this recently is still shown on /capture so the person sees why. */
const FAILED_VISIBLE_MS = 24 * 60 * 60 * 1000;


// ---------------------------------------------------------------------------------------
// The client's view

/** What the /capture page renders from. Text and structure only — nothing a client could misuse. */
export type CaptureJobView = {
  id: string;
  status: CaptureJobStatus;
  sourceKind: CaptureJobSource;
  entryPoint: "capture" | "profile";
  seedContactId: string | null;
  inputText: string | null;
  blocks: CaptureIngestedBlock[];
  sources: string[];
  photoIds: string[];
  transcriptionEngine: string | null;
  meetingSessionId: string | null;
  /** Shared by every job from one multi-file drop; null for a single capture. */
  batchGroupId: string | null;
  /** The uploaded filename, for the queue row. `sources` holds provenance, not names. */
  sourceLabel: string | null;
  /** Contacts the person named with `@` while writing. */
  mentionPicks: MentionPick[];
  result: CaptureJobResult | null;
  decisions: CaptureDecisions;
  noteBatchId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export function toCaptureJobView(row: Omit<CaptureJobRow, "sourceText">): CaptureJobView {
  return {
    id: row.id,
    status: row.status,
    sourceKind: row.sourceKind,
    entryPoint: row.entryPoint,
    seedContactId: row.seedContactId,
    inputText: row.inputText,
    blocks: row.ingestedBlocks ?? [],
    sources: row.sources ?? [],
    photoIds: row.photoIds ?? [],
    transcriptionEngine: row.transcriptionEngine,
    meetingSessionId: row.meetingSessionId,
    batchGroupId: row.batchGroupId,
    sourceLabel: row.sourceLabel,
    mentionPicks: row.mentionPicks ?? [],
    result: row.result ?? null,
    decisions: row.decisions ?? {},
    noteBatchId: row.noteBatchId,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------------------
// Reads

export async function getCaptureJobRow(userId: string, id: string): Promise<CaptureJobRow | null> {
  const db = await getDb();
  const row = await db.query.captureJobs.findFirst({
    where: and(eq(captureJobs.id, id), eq(captureJobs.userId, userId)),
  });
  return row ?? null;
}

/** Loaded by the runner, which has the id and no user. */
export async function getCaptureJobById(id: string): Promise<CaptureJobRow | null> {
  const db = await getDb();
  const row = await db.query.captureJobs.findFirst({ where: eq(captureJobs.id, id) });
  return row ?? null;
}

/**
 * The job the /capture page should resume: the newest one still in flight, or one that
 * failed recently (so the error is seen once, with a way to start over).
 */
export async function findActiveCaptureJob(userId: string, now = new Date()): Promise<CaptureJobRow | null> {
  const db = await getDb();
  const row = await db.query.captureJobs.findFirst({
    where: and(
      eq(captureJobs.userId, userId),
      // One file of a multi-file upload is never resumed on its own: the upload is reviewed
      // together, once every file is read (`mergeCaptureBatchRows`). Until then it is
      // reachable through its drop in Recent captures, which `findActiveCaptureJobs` still feeds.
      isNull(captureJobs.batchGroupId),
      or(
        inArray(captureJobs.status, [...ACTIVE_CAPTURE_JOB_STATUSES]),
        and(eq(captureJobs.status, "failed"), gt(captureJobs.updatedAt, new Date(now.getTime() - FAILED_VISIBLE_MS)))
      )
    ),
    orderBy: [desc(captureJobs.updatedAt)],
  });
  return row ?? null;
}

/**
 * Every job the /capture page should still be able to reach, newest first.
 *
 * The plural of `findActiveCaptureJob`, for the multi-file queue. Same predicate on
 * purpose: a queue that showed a different set of jobs than the single-job resume would
 * strand rows in exactly the gap between the two definitions.
 */
export async function findActiveCaptureJobs(
  userId: string,
  limit = 25,
  now = new Date()
): Promise<Omit<CaptureJobRow, "sourceText">[]> {
  const db = await getDb();
  return db.query.captureJobs.findMany({
    // Everything but the assembled corpus the model read (`source_text`, written by the
    // runner, up to a whole meeting transcript per job). Nothing downstream of this reads
    // it — the page and the polling client see `toCaptureJobView`, which never has — and
    // this list is re-fetched while a queue is in flight.
    columns: { sourceText: false },
    where: and(
      eq(captureJobs.userId, userId),
      or(
        inArray(captureJobs.status, [...ACTIVE_CAPTURE_JOB_STATUSES]),
        and(eq(captureJobs.status, "failed"), gt(captureJobs.updatedAt, new Date(now.getTime() - FAILED_VISIBLE_MS)))
      )
    ),
    orderBy: [desc(captureJobs.updatedAt)],
    limit,
  });
}

/** Still being read: while any file of an upload is here, the upload is not ready to review. */
const BATCH_BUSY: CaptureJobStatus[] = ["ingesting", "transcribed", "queued", "extracting"];

/**
 * Fold a multi-file upload's ready jobs into one job, reviewed as a single deck.
 *
 * Nothing happens while any file is still being read — the upload is reviewed together, so
 * it waits for the slowest file. Files that failed stay on the drop's card in Recent captures with their error;
 * they are not held up by, and do not hold up, the rest.
 *
 * The ready rows are CLAIMED first (`ready` → `merged`, returning), which is what makes two
 * callers safe: a second tab, or a second poll, finds nothing left to claim and gets null.
 * If writing the combined row then fails, the claim is undone so the files are not stranded.
 *
 * One ready file needs no fold: it just leaves the batch and becomes an ordinary capture.
 */
export async function mergeCaptureBatchRows(
  userId: string,
  batchGroupId: string
): Promise<CaptureJobRow | null> {
  const db = await getDb();
  const inBatch = and(eq(captureJobs.userId, userId), eq(captureJobs.batchGroupId, batchGroupId));
  const busy = await db
    .select({ id: captureJobs.id })
    .from(captureJobs)
    .where(and(inBatch, inArray(captureJobs.status, BATCH_BUSY)))
    .limit(1);
  if (busy.length) return null;

  const claimed = await db
    .update(captureJobs)
    .set({ status: "merged", updatedAt: new Date() })
    .where(and(inBatch, eq(captureJobs.status, "ready")))
    .returning();
  const parts = claimed
    .filter((r) => r.result && r.sourceText)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const unusable = claimed.filter((r) => !parts.includes(r));
  if (unusable.length) {
    // A ready row always has both; if one somehow does not, it goes back rather than vanish.
    await db.update(captureJobs).set({ status: "ready" }).where(inArray(captureJobs.id, unusable.map((r) => r.id)));
  }
  if (!parts.length) return null;

  if (parts.length === 1) {
    const [only] = await db
      .update(captureJobs)
      .set({ status: "ready", batchGroupId: null, updatedAt: new Date() })
      .where(eq(captureJobs.id, parts[0].id))
      .returning();
    return only ?? null;
  }

  try {
    const combined = combineCaptureResults(
      parts.map((r) => ({ label: r.sourceLabel, sourceText: r.sourceText!, sourceHash: r.sourceHash ?? "", result: r.result! }))
    );
    const union = <T,>(lists: T[][]) => [...new Set(lists.flat())];
    const [row] = await db
      .insert(captureJobs)
      .values({
        userId,
        sourceKind: "messy",
        status: "ready",
        entryPoint: parts[0].entryPoint,
        sourceLabel: `${parts.length} notes`,
        result: { ...combined.result, parts: parts.map((r) => r.id) },
        sourceText: combined.sourceText,
        sourceHash: combined.sourceHash,
        sources: union(parts.map((r) => r.sources)),
        photoIds: union(parts.map((r) => r.photoIds)),
        sourceFileHashes: union(parts.map((r) => r.sourceFileHashes)),
      })
      .returning();
    return row ?? null;
  } catch (err) {
    await db
      .update(captureJobs)
      .set({ status: "ready" })
      .where(inArray(captureJobs.id, parts.map((r) => r.id)));
    throw err;
  }
}

/**
 * Discard every job in one multi-file drop.
 *
 * Scoped to the batch, never to the user: "start over" on one queue must not throw away a
 * single capture the person left open in another tab.
 */
export async function discardCaptureBatchRows(userId: string, batchGroupId: string): Promise<number> {
  const db = await getDb();
  const rows = await db
    .update(captureJobs)
    .set({ status: "discarded", updatedAt: new Date() })
    .where(
      and(
        eq(captureJobs.userId, userId),
        eq(captureJobs.batchGroupId, batchGroupId),
        // Failed files too: Discard on a drop's card in Recent captures lists them, and a
        // drop whose only file failed would otherwise come straight back.
        inArray(captureJobs.status, [...ACTIVE_CAPTURE_JOB_STATUSES, "failed"])
      )
    )
    .returning();
  // The person threw these away: one `capture_discarded` per job that actually moved.
  for (const r of rows) trackCaptureDiscarded(r, r.result?.items?.length ?? 0);
  if (rows.length) await closeDiscardedBatches(userId);
  return rows.length;
}

/** Who a capture has put in contacts so far. What its discard toast says stays. */
export async function savedPeopleNames(userId: string, jobId: string): Promise<string[]> {
  const row = await getCaptureJobRow(userId, jobId);
  if (!row) return [];
  const db = await getDb();
  const batches = await db
    .select({ result: noteBatches.result })
    .from(captureJobs)
    .innerJoin(noteBatches, eq(noteBatches.id, captureJobs.noteBatchId))
    .where(and(eq(captureJobs.userId, userId), eq(noteBatches.userId, userId), inArray(captureJobs.id, [jobId, ...(row.result?.parts ?? [])])));
  return [...new Map(batches.flatMap((b) => b.result.participants).map((p) => [p.contactId, p.name])).values()];
}

/**
 * A discarded review leaves the people already saved from it where they are, so what it saved
 * becomes a finished capture: listed in the history, with its notes, and undoable there. One
 * statement over the account's discarded jobs, so every way of discarding can call it, and so
 * can the runner that was still writing a person when it happened. The hourly sweep calls it for
 * every account, in case that runner died first.
 */
export async function closeDiscardedBatches(userId?: string): Promise<void> {
  const db = await getDb();
  await db.execute(sql`
    UPDATE note_batches b SET status = 'saved'
     WHERE b.status IN ('saving', 'failed')
       ${userId ? sql`AND b.user_id = ${userId}` : sql``}
       AND jsonb_array_length(b.result->'participants') > 0
       AND EXISTS (
         SELECT 1 FROM capture_jobs j
          WHERE j.user_id = b.user_id AND j.note_batch_id = b.id
            AND (
              j.status = 'discarded'
              -- One file of an upload reviewed together: the review is the job that was discarded.
              OR (j.status = 'merged' AND EXISTS (
                SELECT 1 FROM capture_jobs whole
                 WHERE whole.user_id = b.user_id AND whole.status = 'discarded' AND jsonb_exists(whole.result->'parts', j.id::text)
              ))
            )
       )
  `);
}

// ---------------------------------------------------------------------------------------
// Creating and feeding

export type CreateCaptureJobInput = {
  sourceKind: CaptureJobSource;
  status: Extract<CaptureJobStatus, "ingesting" | "transcribed" | "queued">;
  inputText?: string | null;
  inputHints?: CaptureParseHints | null;
  entryPoint?: "capture" | "profile";
  seedContactId?: string | null;
  meetingSessionId?: string | null;
  /** The event this capture debriefs. The caller proves it is the user's (`assertEventOwnedBy`). */
  eventId?: string | null;
  batchGroupId?: string | null;
  sourceLabel?: string | null;
  mentionPicks?: MentionPick[] | null;
  result?: CaptureJobResult | null;
  /**
   * SHA-256 of each original file this job is read from. See the column in schema.ts.
   * Typed loosely because it arrives from a browser; `cleanFileHashes` is the filter.
   */
  sourceFileHashes?: readonly unknown[] | null;
  /** Provenance tags ("cloud:google"), not names. Server-set only: see `createCaptureFromText`. */
  sources?: string[];
};

export async function createCaptureJob(userId: string, input: CreateCaptureJobInput): Promise<CaptureJobRow> {
  const db = await getDb();
  const [row] = await db.insert(captureJobs).values(captureJobValues(userId, input)).returning();
  return row;
}

/**
 * `createCaptureJob` under an id the BROWSER minted, or null when that id is already taken.
 *
 * Exists for Stop. An upload's job id otherwise comes back only in the response, and a
 * person who presses Stop mid-transcription has, by definition, not had the response yet —
 * so the tab could abort the request but never discard the job, which the server then
 * finishes, marks `transcribed`, and the next visit to /capture restores as if the person
 * had wanted it. With the id minted up front, Stop can discard it at once.
 *
 * Taken means one of two things, and both answer the same way: a Stop that arrived before
 * this insert left a `discarded` tombstone under the id (`discardCaptureJobRow` with
 * `tombstone`), or somebody sent an id that is not theirs to use. `ON CONFLICT DO NOTHING`
 * on the primary key refuses both without reading, or revealing, whose row it is.
 */
export async function createCaptureJobWithId(
  userId: string,
  id: string,
  input: CreateCaptureJobInput
): Promise<CaptureJobRow | null> {
  const db = await getDb();
  const [row] = await db
    .insert(captureJobs)
    .values({ ...captureJobValues(userId, input), id })
    .onConflictDoNothing({ target: captureJobs.id })
    .returning();
  return row ?? null;
}

function captureJobValues(userId: string, input: CreateCaptureJobInput) {
  return {
    userId,
    sourceKind: input.sourceKind,
    status: input.status,
    inputText: clipInput(input.inputText),
    inputHints: input.inputHints ?? {},
    entryPoint: input.entryPoint ?? "capture",
    seedContactId: input.seedContactId ?? null,
    meetingSessionId: input.meetingSessionId ?? null,
    eventId: input.eventId ?? null,
    batchGroupId: input.batchGroupId ?? null,
    sourceLabel: input.sourceLabel?.slice(0, 200) ?? null,
    // Sanitised here rather than at the caller: this is the only door into the column,
    // and both doors into this function carry a browser-supplied payload.
    mentionPicks: sanitizeMentionPicks(input.mentionPicks ?? []),
    result: input.result ?? null,
    sourceFileHashes: cleanFileHashes(input.sourceFileHashes),
    sources: input.sources ?? [],
  } satisfies typeof captureJobs.$inferInsert;
}

/**
 * Well-formed, deduped, bounded. Both doors into the column carry a browser-supplied list,
 * so a malformed entry is dropped here rather than trusted — a hash that is not 64 hex
 * characters can never match a real one, and storing it would only grow the index.
 */
export function cleanFileHashes(hashes: readonly unknown[] | null | undefined): string[] {
  const out = new Set<string>();
  for (const h of hashes ?? []) {
    if (typeof h === "string" && /^[0-9a-f]{64}$/.test(h)) out.add(h);
    if (out.size >= MAX_FILE_HASHES_PER_JOB) break;
  }
  return [...out];
}

/** More than any one note's files; the sorter stages at most 60. */
export const MAX_FILE_HASHES_PER_JOB = 100;

/** Record more original-file hashes on a job — a later part of a multi-part upload. */
export async function appendSourceFileHashes(id: string, hashes: readonly unknown[]): Promise<void> {
  const clean = cleanFileHashes(hashes);
  if (!clean.length) return;
  const db = await getDb();
  await db
    .update(captureJobs)
    .set({
      sourceFileHashes: sql`array_cat(coalesce(${captureJobs.sourceFileHashes}, '{}'::text[]), ARRAY[${sql.join(
        clean.map((h) => sql`${h}`),
        sql`, `
      )}]::text[])`,
      updatedAt: new Date(),
    })
    // A discarded job is finished with. See `discardCaptureJobRow`.
    .where(and(eq(captureJobs.id, id), ne(captureJobs.status, "discarded")));
}

export type CapturedFileMatch = {
  hash: string;
  jobId: string;
  capturedAt: string;
  /** The job's `source_label` — what the queue row called it. Null for older jobs. */
  label: string | null;
};

/**
 * Which of these file hashes this user has already captured, newest capture first per hash.
 *
 * Anything but `discarded` counts. A discarded job is one the person threw away (or
 * stopped), and treating its files as captured would refuse the very retry they are
 * attempting. Everything else — in flight, waiting for review, saved, even failed — means
 * the file already has a row somewhere they can reach.
 */
export async function findCapturedFileRows(userId: string, hashes: readonly unknown[]): Promise<CapturedFileMatch[]> {
  const wanted = cleanFileHashes(hashes);
  if (!wanted.length) return [];
  const db = await getDb();
  const rows = await db.query.captureJobs.findMany({
    columns: { id: true, createdAt: true, sourceLabel: true, sourceFileHashes: true },
    where: and(
      eq(captureJobs.userId, userId),
      ne(captureJobs.status, "discarded"),
      arrayOverlaps(captureJobs.sourceFileHashes, wanted)
    ),
    orderBy: [desc(captureJobs.createdAt)],
    // Bounded: a hash matches at most a handful of jobs, and one match per hash is all
    // anyone reads. Enough headroom that a file captured many times still finds itself.
    limit: 200,
  });
  const wantedSet = new Set(wanted);
  const out = new Map<string, CapturedFileMatch>();
  for (const row of rows) {
    for (const hash of row.sourceFileHashes ?? []) {
      if (!wantedSet.has(hash) || out.has(hash)) continue;
      out.set(hash, { hash, jobId: row.id, capturedAt: row.createdAt.toISOString(), label: row.sourceLabel });
    }
  }
  return [...out.values()];
}

/**
 * A job of this user's whose corpus hashed to `sourceHash` (`hashSourceNote`), newest
 * first — the same pasted notes extracted before. `excludeId` is the job being queued,
 * which must not count as its own duplicate. Discarded jobs do not count, for the reason
 * given on `findCapturedFileRows`.
 */
export async function findJobBySourceHash(
  userId: string,
  sourceHash: string,
  excludeId?: string | null
): Promise<Pick<CaptureJobRow, "id" | "createdAt" | "sourceLabel"> | null> {
  const db = await getDb();
  const row = await db.query.captureJobs.findFirst({
    columns: { id: true, createdAt: true, sourceLabel: true },
    where: and(
      eq(captureJobs.userId, userId),
      eq(captureJobs.sourceHash, sourceHash),
      ne(captureJobs.status, "discarded"),
      ...(excludeId ? [ne(captureJobs.id, excludeId)] : [])
    ),
    orderBy: [desc(captureJobs.createdAt)],
  });
  return row ?? null;
}

/**
 * Whether this user has already captured notes with this hash (`hashSourceNote`), and when —
 * the question a duplicate upload asks BEFORE it spends a model call.
 *
 * Two places can know: an extracted job (`capture_jobs.source_hash`, set when the parse
 * finishes) and a saved batch (`note_batches.source_hash`, which also covers notes saved from
 * the chat sheet or the API, where no job survives). An UNDONE batch does not count — the
 * person took that capture back, so the same notes are fair game again — and neither does a
 * discarded job, for the reason given on `findCapturedFileRows`. A job still being read has no
 * hash yet, so two identical uploads racing each other are not caught; that costs one extra
 * read, not a wrong answer.
 */
export async function findPriorCapture(
  userId: string,
  sourceHash: string,
  excludeJobId?: string | null
): Promise<{ jobId: string | null; capturedAt: Date } | null> {
  const job = await findJobBySourceHash(userId, sourceHash, excludeJobId);
  if (job) return { jobId: job.id, capturedAt: job.createdAt };
  const db = await getDb();
  const batch = await db.query.noteBatches.findFirst({
    columns: { createdAt: true },
    where: and(
      eq(noteBatches.userId, userId),
      eq(noteBatches.sourceHash, sourceHash),
      eq(noteBatches.status, "saved")
    ),
    orderBy: [desc(noteBatches.createdAt)],
  });
  return batch ? { jobId: null, capturedAt: batch.createdAt } : null;
}

function clipInput(text: string | null | undefined): string | null {
  const t = text?.trim();
  if (!t) return null;
  return t.length > CAPTURE_INPUT_MAX_CHARS ? t.slice(0, CAPTURE_INPUT_MAX_CHARS) : t;
}

/** Append transcribed media to a job that is still collecting (`ingesting`). */
export async function appendIngestedBlocks(
  id: string,
  blocks: CaptureIngestedBlock[],
  extra: { sources?: string[]; transcriptionEngine?: string | null; photoIds?: string[] } = {}
): Promise<void> {
  if (!blocks.length && !extra.photoIds?.length) return;
  const db = await getDb();
  await db
    .update(captureJobs)
    .set({
      ingestedBlocks: sql`coalesce(${captureJobs.ingestedBlocks}, '[]'::jsonb) || ${JSON.stringify(blocks)}::jsonb`,
      sources: sql`coalesce(${captureJobs.sources}, '[]'::jsonb) || ${JSON.stringify(extra.sources ?? [])}::jsonb`,
      photoIds: sql`coalesce(${captureJobs.photoIds}, '[]'::jsonb) || ${JSON.stringify(extra.photoIds ?? [])}::jsonb`,
      ...(extra.transcriptionEngine ? { transcriptionEngine: extra.transcriptionEngine } : {}),
      updatedAt: new Date(),
    })
    // Stop arrives while the transcription is still running; its text must not land on a
    // job the person has already thrown away. See `discardCaptureJobRow`.
    .where(and(eq(captureJobs.id, id), ne(captureJobs.status, "discarded")));
}

/**
 * Keep one part's parse hints on a job still collecting parts, so the part that finishes
 * it can queue with the hints of the WHOLE note (a date read off page 1 still counts when
 * page 9 arrives last). Replaces the column: the caller has already merged.
 */
export async function setIngestingHints(id: string, hints: CaptureParseHints): Promise<void> {
  const db = await getDb();
  await db
    .update(captureJobs)
    .set({ inputHints: hints, updatedAt: new Date() })
    .where(and(eq(captureJobs.id, id), eq(captureJobs.status, "ingesting")));
}

/**
 * Media is all in; the person can now read the transcript and press Extract.
 *
 * `status = 'ingesting'` is what refuses a discarded row here — a job that was stopped
 * mid-transcription stays discarded rather than reappearing, transcribed, on the next visit.
 */
export async function markCaptureJobTranscribed(id: string): Promise<void> {
  const db = await getDb();
  await db
    .update(captureJobs)
    .set({ status: "transcribed", error: null, updatedAt: new Date() })
    .where(and(eq(captureJobs.id, id), eq(captureJobs.status, "ingesting")));
}

/**
 * Extract pressed. From `transcribed` (edited text replaces the input) or a fresh row.
 * Returns the row when it moved to `queued`, null when it was in no state to — which
 * includes `discarded`: the status allowlist below is the refusal, so a Stop that landed
 * first is never undone by an `autoQueue` that finishes after it.
 */
export async function queueCaptureJobRow(
  userId: string,
  id: string,
  input: {
    inputText?: string | null;
    inputHints?: CaptureParseHints | null;
    mentionPicks?: MentionPick[] | null;
  }
): Promise<CaptureJobRow | null> {
  const db = await getDb();
  const [row] = await db
    .update(captureJobs)
    .set({
      status: "queued",
      ...(input.inputText !== undefined ? { inputText: clipInput(input.inputText) } : {}),
      ...(input.inputHints ? { inputHints: input.inputHints } : {}),
      ...(input.mentionPicks ? { mentionPicks: sanitizeMentionPicks(input.mentionPicks) } : {}),
      error: null,
      claimToken: null,
      claimedAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(captureJobs.id, id),
        eq(captureJobs.userId, userId),
        inArray(captureJobs.status, ["transcribed", "ingesting", "failed"])
      )
    )
    .returning();
  return row ?? null;
}

// ---------------------------------------------------------------------------------------
// Claims

export function newClaimToken(): string {
  return randomBytes(12).toString("hex");
}

/**
 * Take ownership of a job for one phase. Succeeds from the phase's entry status, from the
 * phase's own status when nobody holds a token yet (`saveCaptureJob` moves the row to
 * `saving` before it kicks, so the runner arrives to a row already in its phase), or when
 * the previous holder went quiet for `CAPTURE_CLAIM_STALE_MS`.
 */
export async function claimCaptureJob(
  id: string,
  phase: "extracting" | "saving",
  opts: { now?: Date; staleMs?: number } = {}
): Promise<{ row: CaptureJobRow; token: string } | null> {
  const now = opts.now ?? new Date();
  const stale = new Date(now.getTime() - (opts.staleMs ?? CAPTURE_CLAIM_STALE_MS));
  const token = newClaimToken();
  const from: CaptureJobStatus[] = phase === "extracting" ? ["queued"] : ["ready", "reviewing", "failed"];
  const db = await getDb();
  const [row] = await db
    .update(captureJobs)
    .set({ status: phase, claimToken: token, claimedAt: now, updatedAt: now, error: null })
    .where(
      and(
        eq(captureJobs.id, id),
        or(
          inArray(captureJobs.status, from),
          and(eq(captureJobs.status, phase), isNull(captureJobs.claimToken)),
          and(eq(captureJobs.status, phase), lt(captureJobs.updatedAt, stale))
        )
      )
    )
    .returning();
  return row ? { row, token } : null;
}

/**
 * Keep the claim fresh between model calls so the sweep does not take it mid-parse.
 *
 * Returns whether we STILL HOLD it. False means the row is gone, was discarded (which
 * clears the token — see `discardCaptureJobRow`), or was re-claimed by another runner; in
 * every case the work in progress is for nobody, and the runner stops before paying for
 * another model pass (see `runExtraction`).
 */
export async function heartbeatCaptureJob(id: string, token: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .update(captureJobs)
    .set({ updatedAt: new Date() })
    .where(and(eq(captureJobs.id, id), eq(captureJobs.claimToken, token), ne(captureJobs.status, "discarded")))
    // Whole-row `returning()`: `getDb()` is a union of two drivers, and a partial
    // selection does not type-check against it.
    .returning();
  return rows.length > 0;
}

/**
 * Take the job to save the people checked so far, while the rest are still being checked. The
 * status stays `ready`/`reviewing`: what is claimed is the writing, not the review. Staleness
 * is read off `claimed_at`, because `updated_at` moves with every card.
 */
export async function claimCaptureReview(id: string, opts: { now?: Date } = {}): Promise<{ row: CaptureJobRow; token: string } | null> {
  const now = opts.now ?? new Date();
  const token = newClaimToken();
  const db = await getDb();
  const [row] = await db
    .update(captureJobs)
    .set({ claimToken: token, claimedAt: now })
    .where(
      and(
        eq(captureJobs.id, id),
        inArray(captureJobs.status, ["ready", "reviewing"]),
        or(isNull(captureJobs.claimToken), lt(captureJobs.claimedAt, new Date(now.getTime() - CAPTURE_CLAIM_STALE_MS)))
      )
    )
    .returning();
  return row ? { row, token } : null;
}

/** Let go, and see what happened to the job meanwhile. Null when the claim was already lost. */
export async function releaseCaptureReview(id: string, token: string): Promise<CaptureJobRow | null> {
  const db = await getDb();
  const [row] = await db
    .update(captureJobs)
    .set({ claimToken: null })
    .where(and(eq(captureJobs.id, id), eq(captureJobs.claimToken, token)))
    .returning();
  return row ?? null;
}

/** The claim of a runner still writing a person checked in review; null for any other. */
const liveReviewClaim = (now: Date) =>
  sql<string | null>`CASE WHEN ${captureJobs.status} IN ('ready', 'reviewing') AND ${gt(captureJobs.claimedAt, new Date(now.getTime() - CAPTURE_CLAIM_STALE_MS))} THEN ${captureJobs.claimToken} END`;

/**
 * Save pressed: the job moves to `saving` for `runSave` to take. A runner still writing the
 * last person checked keeps its claim, and finishes the job when it lets go.
 * ponytail: if that runner died, this save waits for its claim to go stale (5.5 minutes) and
 * the stall sweep. A heartbeat would shorten it, if it ever happens to anyone.
 */
export async function startCaptureSaveRow(userId: string, id: string): Promise<CaptureJobRow | null> {
  const now = new Date();
  const db = await getDb();
  const [row] = await db
    .update(captureJobs)
    .set({ status: "saving", error: null, claimToken: liveReviewClaim(now), updatedAt: now })
    .where(and(eq(captureJobs.id, id), eq(captureJobs.userId, userId), inArray(captureJobs.status, ["ready", "reviewing", "failed"])))
    .returning();
  return row ?? null;
}

/** Write a phase's outcome — only if we still hold the claim. Returns whether it landed. */
export async function settleCaptureJob(
  id: string,
  token: string,
  patch: Partial<Pick<CaptureJobRow, "status" | "result" | "sourceText" | "sourceHash" | "noteBatchId" | "error">>
): Promise<boolean> {
  const db = await getDb();
  // A settled phase releases its claim, so the next phase's claim never depends on the
  // caller remembering to clear it.
  const releases = patch.status && patch.status !== "extracting" && patch.status !== "saving";
  const rows = await db
    .update(captureJobs)
    .set({ ...patch, ...(releases ? { claimToken: null } : {}), updatedAt: new Date() })
    // The status check is belt to the token's braces: a discard clears the token, but an
    // outcome must never resurrect a discarded row even if something left one behind.
    .where(and(eq(captureJobs.id, id), eq(captureJobs.claimToken, token), ne(captureJobs.status, "discarded")))
    .returning();
  return rows.length > 0;
}

// ---------------------------------------------------------------------------------------
// Decisions

/**
 * One card decided — or stored with no verdict (`CapturePendingCard`: Back, or edits made
 * before deciding), or, with `decision: null`, removed altogether. Atomic and
 * idempotent: the people map is merged in SQL, so two tabs deciding different cards both
 * land, and the same card decided twice is last-writer-wins. Refused unless the job is
 * open for review.
 */
export async function recordCaptureDecisionRow(
  userId: string,
  id: string,
  personKey: string,
  decision: CaptureDecision | CapturePendingCard | null
): Promise<CaptureJobRow | null> {
  const db = await getDb();
  const people = decision
    ? sql`coalesce(${captureJobs.decisions}->'people', '{}'::jsonb) || ${JSON.stringify({ [personKey]: decision })}::jsonb`
    : sql`coalesce(${captureJobs.decisions}->'people', '{}'::jsonb) - ${personKey}::text`;
  const [row] = await db
    .update(captureJobs)
    .set({
      decisions: sql`coalesce(${captureJobs.decisions}, '{}'::jsonb) || jsonb_build_object('people', ${people})`,
      status: "reviewing",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(captureJobs.id, id),
        eq(captureJobs.userId, userId),
        inArray(captureJobs.status, ["ready", "reviewing"])
      )
    )
    .returning();
  return row ?? null;
}

/** Multiple cards decided at once (e.g. Keep all remaining). Atomic batch merge. */
export async function recordCaptureDecisionsBulkRow(
  userId: string,
  id: string,
  decisionsMap: Record<string, CaptureDecision>
): Promise<CaptureJobRow | null> {
  const db = await getDb();
  const peoplePatch = JSON.stringify(decisionsMap);
  const [row] = await db
    .update(captureJobs)
    .set({
      decisions: sql`coalesce(${captureJobs.decisions}, '{}'::jsonb) || jsonb_build_object('people', coalesce(${captureJobs.decisions}->'people', '{}'::jsonb) || ${peoplePatch}::jsonb)`,
      status: "reviewing",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(captureJobs.id, id),
        eq(captureJobs.userId, userId),
        inArray(captureJobs.status, ["ready", "reviewing"])
      )
    )
    .returning();
  return row ?? null;
}

/** The summary's non-person choices: which dated commitments and meeting items to keep. */
export async function recordCaptureChoicesRow(
  userId: string,
  id: string,
  choices: {
    reminders?: CaptureReminderChoices;
    meeting?: CaptureDecisions["meeting"];
    opportunities?: CaptureOpportunityChoices;
  }
): Promise<CaptureJobRow | null> {
  // A `||` merge of named sections, so writing one never disturbs another — the reminder
  // ticks and the opportunity ticks are saved by different debounces and would otherwise
  // race each other to overwrite the whole column.
  const patch: Record<string, unknown> = {};
  if (choices.reminders) patch.reminders = choices.reminders;
  if (choices.meeting) patch.meeting = choices.meeting;
  if (choices.opportunities) patch.opportunities = choices.opportunities;
  if (!Object.keys(patch).length) return getCaptureJobRow(userId, id);
  const db = await getDb();
  const [row] = await db
    .update(captureJobs)
    .set({
      decisions: sql`coalesce(${captureJobs.decisions}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
      status: "reviewing",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(captureJobs.id, id),
        eq(captureJobs.userId, userId),
        inArray(captureJobs.status, ["ready", "reviewing"])
      )
    )
    .returning();
  return row ?? null;
}

/**
 * Throw a job away — Start over, Clear, or Stop while it is still being read.
 *
 * Clears `claim_token` as it goes, and that is what makes Stop actually stop: a runner
 * mid-parse holds the token, its next heartbeat matches nothing, and it gives up before the
 * next model pass instead of finishing a parse nobody will look at (`runExtraction`). Every
 * later write — the outcome, a transcription landing, an `autoQueue` — also refuses a
 * `discarded` row, so none of them can bring it back.
 *
 * `tombstone` is for a Stop that may have beaten the job's own INSERT: the upload route
 * creates the row under a browser-minted id only once the body has arrived, and a Stop
 * pressed just before that finds nothing to discard. So when nothing matched, a discarded
 * row is written under the id instead, and the route's insert then conflicts and gives up
 * (`createCaptureJobWithId`). Swept with every other discarded row after
 * `CAPTURE_JOB_RETENTION_DAYS`.
 */
export async function discardCaptureJobRow(
  userId: string,
  id: string,
  opts: { tombstone?: boolean; /** Only discard a row in one of these statuses (default: any active one or failed). */ onlyStatuses?: CaptureJobStatus[] } = {}
): Promise<boolean> {
  const db = await getDb();
  const now = new Date();
  const rows = await db
    .update(captureJobs)
    // A person being written this moment is finished first, so an Undo cannot start a second
    // runner beside that one.
    .set({ status: "discarded", claimToken: liveReviewClaim(now), updatedAt: now })
    .where(
      and(
        eq(captureJobs.id, id),
        eq(captureJobs.userId, userId),
        inArray(captureJobs.status, opts.onlyStatuses ?? [...ACTIVE_CAPTURE_JOB_STATUSES, "failed"])
      )
    )
    .returning();
  if (rows.length > 0) {
    // Stop pressed on a half-uploaded job is still the person discarding it; the id is the
    // dedupe key, so a repeated press is one event.
    trackCaptureDiscarded(rows[0], rows[0].result?.items?.length ?? 0);
    await closeDiscardedBatches(userId);
    return true;
  }
  if (opts.tombstone) {
    // Nothing here when the id is already somebody's row, discarded or otherwise.
    await db
      .insert(captureJobs)
      .values({ id, userId, sourceKind: "messy", status: "discarded" })
      .onConflictDoNothing({ target: captureJobs.id });
  }
  return false;
}

/**
 * Undo of Start over: a discarded capture that had already been read comes back for review,
 * with its decisions as they were. Only a row that holds a result — a job stopped mid-read,
 * or a Stop's tombstone, has nothing to review and stays discarded. `reviewing` rather than
 * `ready`, so the page opens on the cards (or the summary) instead of asking again. What it
 * had already saved is opened again with it, for the rest to join.
 */
export async function restoreCaptureJobRow(userId: string, id: string): Promise<CaptureJobRow | null> {
  const db = await getDb();
  const [row] = await db
    .update(captureJobs)
    .set({ status: "reviewing", error: null, updatedAt: new Date() })
    .where(
      and(
        eq(captureJobs.id, id),
        eq(captureJobs.userId, userId),
        eq(captureJobs.status, "discarded"),
        isNotNull(captureJobs.result)
      )
    )
    .returning();
  if (!row) return null;
  const jobIds = [row.id, ...(row.result?.parts ?? [])];
  await db
    .update(noteBatches)
    .set({ status: "saving" })
    .where(
      and(
        eq(noteBatches.userId, userId),
        eq(noteBatches.status, "saved"),
        inArray(
          noteBatches.id,
          db
            .select({ id: sql<string>`${captureJobs.noteBatchId}` })
            .from(captureJobs)
            .where(and(eq(captureJobs.userId, userId), inArray(captureJobs.id, jobIds), ne(captureJobs.status, "saved"), isNotNull(captureJobs.noteBatchId)))
        )
      )
    );
  return row;
}

// ---------------------------------------------------------------------------------------
// Stalls

/** Whether a read of this row should re-kick the runner (the primary safety net). */
export function captureJobLooksStuck(row: Pick<CaptureJobRow, "status" | "updatedAt">, now = new Date()): boolean {
  const age = now.getTime() - row.updatedAt.getTime();
  if (row.status === "queued") return age > CAPTURE_QUEUE_STALE_MS;
  if (row.status === "extracting" || row.status === "saving") return age > CAPTURE_CLAIM_STALE_MS;
  return false;
}

export async function bumpCaptureStallResumes(id: string): Promise<number> {
  const db = await getDb();
  const [row] = await db
    .update(captureJobs)
    .set({ stallResumes: sql`${captureJobs.stallResumes} + 1` })
    .where(eq(captureJobs.id, id))
    .returning();
  return row?.stallResumes ?? 0;
}

export async function failCaptureJob(
  id: string,
  message: string,
  /**
   * What to record in `capture_failed`. The stage defaults to "ingest" because the only
   * caller that does not say is the upload route, whose failures are all ingest failures.
   */
  event: { stage?: "ingest" | "parse" | "save"; errorKind?: string } = {}
): Promise<void> {
  const db = await getDb();
  const rows = await db
    .update(captureJobs)
    .set({ status: "failed", error: message, claimToken: null, updatedAt: new Date() })
    .where(eq(captureJobs.id, id))
    .returning();
  if (rows[0]) trackCaptureFailed(rows[0], event.stage ?? "ingest", event.errorKind ?? "unexpected");
}

/** Stalled capture jobs picked up per sweep; the same bound as `STALL_SWEEP_LIMIT`. */
export const CAPTURE_STALL_SWEEP_LIMIT = 50;

/**
 * Resume a capture job through its internal run route, which has its own 300s invocation,
 * rather than awaiting it inside the hourly backstop. See `kickImportContinuation`.
 */
export async function kickCaptureJob(id: string): Promise<void> {
  const res = await internalFetch(`/api/capture/jobs/${id}/run`, { method: "POST" });
  if (!res.ok) throw new Error(`capture job kick answered ${res.status}`);
}

export type CaptureStallSweepResult = {
  found: number;
  resumed: number;
  resumeFailed: number;
  gaveUp: number;
  swept: number;
  /** Uploads sent in parts whose final part never came. */
  abandoned: number;
};

/** How long a capture may sit collecting parts before it is called abandoned. */
export const ABANDONED_INGEST_MS = 30 * 60 * 1000;

/**
 * The cron backstop, a copy of `resumeStalledImports`: pick up jobs that went quiet, a
 * bounded number of times, and purge terminal rows past their retention.
 */
export async function resumeStalledCaptureJobs(options: {
  now?: Date;
  thresholdMs?: number;
  maxResumes?: number;
  limit?: number;
  runner: (id: string) => Promise<unknown>;
}): Promise<CaptureStallSweepResult> {
  const now = options.now ?? new Date();
  const threshold = options.thresholdMs ?? CAPTURE_CLAIM_STALE_MS;
  const maxResumes = options.maxResumes ?? MAX_CAPTURE_STALL_RESUMES;
  const db = await getDb();

  const stalled = await db.query.captureJobs.findMany({
    where: and(
      inArray(captureJobs.status, ["queued", "extracting", "saving"]),
      lt(captureJobs.updatedAt, new Date(now.getTime() - threshold))
    ),
    columns: { id: true },
    // Oldest first, and bounded: the rest wait for the next sweep.
    orderBy: [asc(captureJobs.updatedAt)],
    limit: options.limit ?? CAPTURE_STALL_SWEEP_LIMIT,
  });

  const result: CaptureStallSweepResult = { found: stalled.length, resumed: 0, resumeFailed: 0, gaveUp: 0, swept: 0, abandoned: 0 };
  for (const job of stalled) {
    const resumes = await bumpCaptureStallResumes(job.id);
    if (resumes > maxResumes) {
      await failCaptureJob(job.id, "Reading those notes stalled a few times and gave up — try extracting again.", {
        stage: "parse",
        errorKind: "stalled",
      });
      result.gaveUp += 1;
      continue;
    }
    try {
      await options.runner(job.id);
      result.resumed += 1;
    } catch (err) {
      result.resumeFailed += 1;
      reportError(err, { where: "job.capture.resume-stalled", extra: { jobId: job.id } });
    }
  }

  await closeDiscardedBatches();

  // A capture sent in parts sits `ingesting` between its requests. If the tab closed
  // mid-way, nothing will ever send the final part, and the queue would show it collecting
  // forever. Phone scans are excluded: their handoff has its own expiry sweep.
  const abandoned = await db
    .update(captureJobs)
    .set({
      status: "failed",
      error: "That upload stopped part-way — add the files again.",
      updatedAt: now,
    })
    .where(
      and(
        eq(captureJobs.status, "ingesting"),
        ne(captureJobs.sourceKind, "phone"),
        lt(captureJobs.updatedAt, new Date(now.getTime() - ABANDONED_INGEST_MS))
      )
    )
    .returning();
  result.abandoned = abandoned.length;
  for (const r of abandoned) trackCaptureFailed(r, "ingest", "abandoned");

  const cutoff = new Date(now.getTime() - CAPTURE_JOB_RETENTION_DAYS * 86_400_000);
  const swept = await db
    .delete(captureJobs)
    .where(and(inArray(captureJobs.status, ["saved", "failed", "discarded", "merged"]), lt(captureJobs.updatedAt, cutoff)))
    .returning();
  result.swept = swept.length;
  return result;
}

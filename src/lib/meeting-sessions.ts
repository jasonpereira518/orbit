/**
 * The server half of meeting capture: sessions and their transcript segments.
 *
 * No auth and no request scope in here, same split as `note-batch-save.ts`, so that
 * `scripts/smoke-meeting-sessions.ts` can drive every rule against PGlite. The callers —
 * `src/actions/meetings.ts` and `src/app/api/capture/meetings/[id]/chunks/route.ts` — resolve
 * the user first and pass the id in.
 *
 * AUDIO IS NEVER STORED. A chunk arrives as WAV bytes, is transcribed, and only the text is
 * written. That is the same promise `ingestCaptureMedia` makes for every capture upload.
 *
 * Idempotency is the whole design of the segment write. The recorder keeps a chunk in its
 * outbox until this module has acknowledged it, and a flaky connection means the same
 * `(session, seq)` can arrive twice — or arrive after a crashed tab was resumed in a new
 * one. The unique index on `(session_id, seq)` makes a repeat a read of the stored text,
 * never a second transcription and never a repeated line.
 */
import { and, asc, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  meetingSessions,
  meetingTranscriptSegments,
  noteBatches,
  userSettings,
  type MeetingDigest,
  type MeetingSegmentEngine,
  type MeetingSessionStatus,
  type NoteBatchMeeting,
} from "@/db/schema";
import type { TranscribeOptions, TranscriptionResult } from "@/lib/ai";
import { deepgramOpenFor, meetingHasAudio } from "@/lib/speech-credit";
import { RATE_LIMITS, consumeBucket, isRateLimitedError, releaseBucket } from "@/lib/rate-limit";
import { recordSpeechSeconds, speechAllowance } from "@/lib/speech-quota";
import { recordGateRefusal } from "@/lib/gate-refusal";
import { cleanSpeakerName } from "@/lib/speaker-display";

export type MeetingAttendee = { name: string; email?: string | null };

export type MeetingSessionRow = typeof meetingSessions.$inferSelect;
export type MeetingSegmentRow = typeof meetingTranscriptSegments.$inferSelect;

/** Sessions nobody finished are swept after this long. Saved ones are kept, like note batches. */
export const ABANDONED_SESSION_TTL_DAYS = 30;

/** How far back the capture page looks for a meeting to offer resuming. */
export const RESUMABLE_WINDOW_DAYS = 7;

/**
 * Statuses a chunk — or a stream token — may still land in. `ended` is here for the
 * outbox draining after Stop, and because a token can legitimately be minted moments
 * before the first chunk arrives. Exported so the stream-token route checks the same
 * list rather than keeping a second one that could drift.
 */
export const ACCEPTS_CHUNKS: MeetingSessionStatus[] = ["recording", "ended"];

/** Statuses the capture page offers to resume. */
const UNFINISHED: MeetingSessionStatus[] = ["recording", "ended", "analyzed"];

export type Transcriber = (
  userId: string,
  input: { mimeType: string; base64: string; filename?: string },
  opts?: TranscribeOptions,
) => Promise<TranscriptionResult>;

/** Loaded lazily so this module stays importable by pure smoke scripts without the AI SDKs. */
const defaultTranscriber: Transcriber = async (userId, input, opts) => {
  const { transcribeAudioWithAI } = await import("@/lib/ai");
  return transcribeAudioWithAI(userId, input, opts);
};

// ── Sessions ──────────────────────────────────────────────────────────────────────────

export async function getMeetingSession(
  userId: string,
  sessionId: string,
): Promise<MeetingSessionRow | null> {
  if (!isUuid(sessionId)) return null;
  const db = await getDb();
  const row = await db.query.meetingSessions.findFirst({
    where: and(eq(meetingSessions.id, sessionId), eq(meetingSessions.userId, userId)),
  });
  return row ?? null;
}

/**
 * Start a new meeting.
 *
 * Any session this user still has marked `recording` is moved to `ended` first: starting a
 * new one is proof the old recorder is gone (a tab can only hold one), and leaving it as
 * `recording` would keep its resume banner pointing at a dead recorder. It keeps its
 * transcript — `ended` still accepts a straggling outbox flush and can still be analyzed.
 *
 * Also the lazy sweep for abandoned sessions, so no cron is needed for them.
 */
export async function createMeetingSessionRow(
  userId: string,
  input: {
    title?: string | null;
    attendees?: MeetingAttendee[];
    includesMic: boolean;
    captureSurface?: string | null;
    recorderId: string;
    calendarEventKey?: string | null;
    calendarSeriesId?: string | null;
  },
): Promise<MeetingSessionRow> {
  const db = await getDb();
  const now = new Date();

  await db
    .update(meetingSessions)
    .set({ status: "ended", endedAt: now, updatedAt: now, recorderId: null })
    .where(and(eq(meetingSessions.userId, userId), eq(meetingSessions.status, "recording")));

  await sweepAbandonedSessions(userId, now);

  const [row] = await db
    .insert(meetingSessions)
    .values({
      userId,
      title: cleanTitle(input.title),
      attendees: cleanAttendees(input.attendees),
      includesMic: input.includesMic ? 1 : 0,
      captureSurface: input.captureSurface?.slice(0, 32) ?? null,
      // Client-supplied, so shape-checked: it is only ever compared against the user's own events.
      calendarEventKey: calendarIdOrNull(input.calendarEventKey),
      calendarSeriesId: calendarIdOrNull(input.calendarSeriesId),
      recorderId: input.recorderId,
      status: "recording",
      startedAt: now,
    })
    .returning();
  return row;
}

/**
 * Hand a session to a new recorder — a resumed tab, or "Continue recording" after Stop.
 *
 * Swaps the recorder id, so the old tab (if it is somehow still alive) is locked out with a
 * 409 rather than interleaving its audio into the same transcript.
 */
export async function resumeMeetingSessionRow(
  userId: string,
  sessionId: string,
  recorderId: string,
): Promise<{ ok: true; session: MeetingSessionRow } | { ok: false; error: string }> {
  const session = await getMeetingSession(userId, sessionId);
  if (!session) return { ok: false, error: "That meeting no longer exists" };
  if (session.status === "saved" || session.status === "discarded") {
    return { ok: false, error: "That meeting was already saved" };
  }
  const db = await getDb();
  const [row] = await db
    .update(meetingSessions)
    .set({
      status: "recording",
      recorderId,
      endedAt: null,
      // A resumed recording changes the transcript, so an earlier analysis is stale.
      digest: null,
      digestError: null,
      updatedAt: new Date(),
    })
    .where(eq(meetingSessions.id, session.id))
    .returning();
  return { ok: true, session: row };
}

export async function endMeetingSessionRow(
  userId: string,
  sessionId: string,
  input: { durationMs?: number } = {},
): Promise<MeetingSessionRow | null> {
  const session = await getMeetingSession(userId, sessionId);
  if (!session) return null;
  if (session.status !== "recording") return session;
  const db = await getDb();
  const now = new Date();
  const [row] = await db
    .update(meetingSessions)
    .set({
      status: "ended",
      endedAt: now,
      updatedAt: now,
      recorderId: null,
      durationMs: Math.max(session.durationMs, Math.round(input.durationMs ?? 0)),
    })
    .where(eq(meetingSessions.id, session.id))
    .returning();
  return row;
}

export async function updateMeetingDetails(
  userId: string,
  sessionId: string,
  input: { title?: string | null; attendees?: MeetingAttendee[] },
): Promise<MeetingSessionRow | null> {
  const session = await getMeetingSession(userId, sessionId);
  if (!session) return null;
  const db = await getDb();
  const [row] = await db
    .update(meetingSessions)
    .set({
      ...(input.title !== undefined ? { title: cleanTitle(input.title) } : {}),
      ...(input.attendees !== undefined ? { attendees: cleanAttendees(input.attendees) } : {}),
      updatedAt: new Date(),
    })
    .where(eq(meetingSessions.id, session.id))
    .returning();
  return row;
}

/** The meeting's notes box. Empty text clears it. False when there is no such meeting of theirs. */
export async function setMeetingUserNotes(userId: string, sessionId: string, notes: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return false;
  const db = await getDb();
  const rows = await db
    .update(meetingSessions)
    .set({ userNotes: notes || null, updatedAt: new Date() })
    .where(and(eq(meetingSessions.id, sessionId), eq(meetingSessions.userId, userId)))
    .returning();
  return rows.length > 0;
}

/** A provider event or series id from the client: shape-checked, since it is only ever compared. */
function calendarIdOrNull(v: unknown): string | null {
  return typeof v === "string" && /^[\w@.-]{1,256}$/.test(v) ? v : null;
}

/** Remember which calendar event a recording was of, once it is known (see `matchEventForSession`). */
export async function linkMeetingSessionToEvent(
  userId: string,
  sessionId: string,
  link: { eventKey: string; seriesId: string | null }
): Promise<void> {
  const db = await getDb();
  await db
    .update(meetingSessions)
    .set({ calendarEventKey: link.eventKey, calendarSeriesId: link.seriesId })
    .where(and(eq(meetingSessions.id, sessionId), eq(meetingSessions.userId, userId)));
}

/**
 * Set or clear which calendar event a recording was of — chat's `link_meeting_to_event` and
 * its undo. Returns false when the session is not the user's.
 */
export async function setMeetingSessionEventLink(
  userId: string,
  sessionId: string,
  link: { eventKey: string | null; seriesId: string | null }
): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .update(meetingSessions)
    .set({ calendarEventKey: link.eventKey, calendarSeriesId: link.seriesId, updatedAt: new Date() })
    .where(and(eq(meetingSessions.id, sessionId), eq(meetingSessions.userId, userId)))
    .returning();
  return rows.length > 0;
}

/**
 * The most recent summarized meeting in a recurring series, before `beforeSessionId` when given:
 * what "last time" means for a weekly 1:1.
 */
export async function lastSeriesMeeting(
  userId: string,
  seriesId: string,
  beforeSessionId?: string
): Promise<{ startedAt: Date; decisions: string[]; actionItems: { text: string; owner: string | null }[] } | null> {
  const db = await getDb();
  const rows = await db
    .select({ id: meetingSessions.id, startedAt: meetingSessions.startedAt, digest: meetingSessions.digest })
    .from(meetingSessions)
    .where(
      and(
        eq(meetingSessions.userId, userId),
        eq(meetingSessions.calendarSeriesId, seriesId),
        inArray(meetingSessions.status, ["analyzed", "saved"])
      )
    )
    .orderBy(desc(meetingSessions.startedAt))
    .limit(3);
  const last = rows.find((r) => r.id !== beforeSessionId && r.digest);
  if (!last?.digest) return null;
  return {
    startedAt: last.startedAt,
    decisions: last.digest.decisions.slice(0, 6),
    actionItems: last.digest.actionItems.slice(0, 8).map((a) => ({ text: a.text, owner: a.owner })),
  };
}

export async function storeMeetingDigest(
  userId: string,
  sessionId: string,
  outcome: { digest: MeetingDigest } | { error: string },
): Promise<void> {
  const db = await getDb();
  await db
    .update(meetingSessions)
    .set(
      "digest" in outcome
        ? { digest: outcome.digest, digestError: null, status: "analyzed", updatedAt: new Date() }
        : { digestError: outcome.error.slice(0, 500), updatedAt: new Date() },
    )
    .where(and(eq(meetingSessions.id, sessionId), eq(meetingSessions.userId, userId)));
}

export async function markMeetingSessionSaved(
  userId: string,
  sessionId: string,
  noteBatchId: string,
): Promise<void> {
  const db = await getDb();
  await db
    .update(meetingSessions)
    .set({ status: "saved", noteBatchId, recorderId: null, updatedAt: new Date() })
    .where(and(eq(meetingSessions.id, sessionId), eq(meetingSessions.userId, userId)));
}

/**
 * Throw a meeting away: the session and every line of its transcript.
 *
 * Deleted, not flagged. A discarded recording is one the user decided should not exist,
 * and a transcript is other people's words verbatim — there is no reason to keep it.
 * Segments go explicitly rather than by cascade, for the reason `purgeUserData` gives.
 */
export async function discardMeetingSessionRow(userId: string, sessionId: string): Promise<boolean> {
  const session = await getMeetingSession(userId, sessionId);
  if (!session) return false;
  const db = await getDb();
  await db
    .delete(meetingTranscriptSegments)
    .where(
      and(
        eq(meetingTranscriptSegments.sessionId, session.id),
        eq(meetingTranscriptSegments.userId, userId),
      ),
    );
  await db.delete(meetingSessions).where(eq(meetingSessions.id, session.id));
  return true;
}

export type ResumableMeeting = {
  id: string;
  title: string | null;
  status: MeetingSessionStatus;
  startedAtIso: string;
  durationMs: number;
  segmentCount: number;
  lastSeq: number;
  hasDigest: boolean;
  includesMic: boolean;
  /** Recorded through the microphone alone, so "Continue recording" asks for the mic, not a share. */
  micOnly: boolean;
  attendees: MeetingAttendee[];
  /**
   * The highest "speaker-N" stored. A resumed recording numbers its voices on from here, so a
   * new voice never takes a label an earlier one already wrote — a rename by label would
   * otherwise reach the wrong person's lines.
   */
  speakerOffset: number;
};

/** The newest unfinished meeting, for the capture page's resume banner. */
export async function getResumableMeeting(userId: string): Promise<ResumableMeeting | null> {
  const db = await getDb();
  const since = new Date(Date.now() - RESUMABLE_WINDOW_DAYS * 86_400_000);
  const session = await db.query.meetingSessions.findFirst({
    where: and(
      eq(meetingSessions.userId, userId),
      inArray(meetingSessions.status, UNFINISHED),
      gte(meetingSessions.updatedAt, since),
    ),
    orderBy: [desc(meetingSessions.updatedAt)],
  });
  if (!session) return null;
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(meetingTranscriptSegments)
    .where(eq(meetingTranscriptSegments.sessionId, session.id));
  const labels = await db
    .selectDistinct({ speaker: meetingTranscriptSegments.speaker })
    .from(meetingTranscriptSegments)
    .where(eq(meetingTranscriptSegments.sessionId, session.id));
  return {
    id: session.id,
    title: session.title,
    status: session.status,
    startedAtIso: session.startedAt.toISOString(),
    durationMs: session.durationMs,
    segmentCount: Number(count) || 0,
    lastSeq: session.lastSeq,
    hasDigest: Boolean(session.digest),
    includesMic: session.includesMic === 1,
    micOnly: session.captureSurface === "mic",
    attendees: session.attendees ?? [],
    speakerOffset: Math.max(0, ...labels.map((l) => Number(/^speaker-(\d+)$/.exec(l.speaker ?? "")?.[1] ?? 0))),
  };
}

/** Sessions deleted per global sweep, so a backlog cannot eat the cron's budget. */
const GLOBAL_SWEEP_BATCH = 500;

function abandonedSessionPredicate(now: Date) {
  const cutoff = new Date(now.getTime() - ABANDONED_SESSION_TTL_DAYS * 86_400_000);
  return or(
    eq(meetingSessions.status, "discarded"),
    and(inArray(meetingSessions.status, UNFINISHED), lt(meetingSessions.updatedAt, cutoff)),
  );
}

async function deleteSessions(ids: string[]) {
  const db = await getDb();
  await db.delete(meetingTranscriptSegments).where(inArray(meetingTranscriptSegments.sessionId, ids));
  await db.delete(meetingSessions).where(inArray(meetingSessions.id, ids));
}

async function sweepAbandonedSessions(userId: string, now: Date) {
  const db = await getDb();
  const stale = await db
    .select({ id: meetingSessions.id })
    .from(meetingSessions)
    .where(and(eq(meetingSessions.userId, userId), abandonedSessionPredicate(now)));
  if (!stale.length) return;
  await deleteSessions(stale.map((s) => s.id));
}

/**
 * Every user's abandoned sessions, from the daily cron. The per-user sweep above only runs
 * when that user starts another meeting, so someone who recorded once and never again kept
 * the transcript forever. Returns how many sessions it deleted.
 */
export async function sweepAbandonedMeetingSessions(now: Date = new Date(), limit = GLOBAL_SWEEP_BATCH): Promise<number> {
  const db = await getDb();
  const stale = await db
    .select({ id: meetingSessions.id })
    .from(meetingSessions)
    .where(abandonedSessionPredicate(now))
    .limit(limit);
  if (!stale.length) return 0;
  await deleteSessions(stale.map((s) => s.id));
  return stale.length;
}

// ── Segments ──────────────────────────────────────────────────────────────────────────

export type ChunkMeta = {
  seq: number;
  startMs: number;
  endMs: number;
  recorderId: string | null;
};

export type IngestChunkResult =
  | {
      ok: true;
      seq: number;
      text: string;
      engine: MeetingSegmentEngine;
      /** True when this seq was already stored and nothing was transcribed. */
      duplicate: boolean;
    }
  | { ok: false; status: 400 | 402 | 404 | 409 | 410; error: string }
  /** Another upload of this seq is being transcribed right now; retry after it. */
  | { ok: false; status: 429; error: string; retryAfterSec: number };

/** A chunk this far past the start is not a real recording. Three hours plus slack. */
const MAX_CHUNK_OFFSET_MS = 4 * 60 * 60_000;
const MAX_SEQ = 10_000;

export function validateChunkMeta(meta: ChunkMeta): string | null {
  const { seq, startMs, endMs } = meta;
  if (!Number.isInteger(seq) || seq < 0 || seq > MAX_SEQ) return "Bad chunk number";
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return "Bad chunk timing";
  if (startMs < 0 || endMs < startMs || endMs > MAX_CHUNK_OFFSET_MS) return "Bad chunk timing";
  return null;
}

/**
 * Store one chunk of a meeting: transcribe it (unless this seq is already stored) and
 * write the text.
 *
 * `wav === null` is a chunk the recorder measured as silent. It is still recorded — as an
 * empty `silent` segment — so the transcript's timeline has no unexplained holes and the
 * seq numbering stays dense, but it costs no transcription call.
 */
export async function ingestMeetingChunk(
  userId: string,
  sessionId: string,
  meta: ChunkMeta,
  wav: Uint8Array | null,
  transcribe: Transcriber = defaultTranscriber,
): Promise<IngestChunkResult> {
  const invalid = validateChunkMeta(meta);
  if (invalid) return { ok: false, status: 400, error: invalid };

  const session = await getMeetingSession(userId, sessionId);
  if (!session) return { ok: false, status: 404, error: "Meeting not found" };

  const db = await getDb();
  const existing = await findSegment(session.id, meta.seq);
  if (existing) {
    return { ok: true, seq: existing.seq, text: existing.text, engine: existing.engine, duplicate: true };
  }

  if (!ACCEPTS_CHUNKS.includes(session.status)) {
    return { ok: false, status: 410, error: "This meeting is no longer recording" };
  }
  // Only the live recorder may write while recording. Once ended, any tab may drain its
  // outbox — the recorder id is cleared on end, and by then there is no audio to interleave.
  if (session.status === "recording" && session.recorderId && meta.recorderId !== session.recorderId) {
    return { ok: false, status: 409, error: "Another tab is recording this meeting" };
  }

  let text = "";
  let engine: MeetingSegmentEngine = "silent";
  if (wav && wav.byteLength > 0) {
    // Recovery is not free: this chunk goes to Deepgram on Orbit's key, exactly like a live
    // one, so it is refused once the month's meeting hours are gone. Checked here rather
    // than only inside the transcriber so it is a clean 402 the recorder can act on — and so
    // a meeting whose live socket never opened cannot run past the cap chunk by chunk.
    // A quota that cannot be READ throws out of here, which is a 502 the recorder retries:
    // meetings fail closed.
    //
    // ONLY WHEN DEEPGRAM IS THE ENGINE. The cap exists to bound what Orbit spends on its own
    // key, and `ORBIT_DEEPGRAM=off` is an incident lever that sends every surface back to the
    // user's own OpenAI or Gemini key. With the switch off, this chunk costs Orbit nothing,
    // so a spent cap has nothing to protect and refusing would lock a paying account out of
    // its own meeting during exactly the incident the lever was pulled for. The allowance is
    // not even read in that case: it could only produce a refusal we would have to ignore.
    // A spent Deepgram credit is the same case for a meeting that has not recorded on
    // Deepgram yet; one that has keeps going (`deepgramOpenFor`).
    if (await deepgramOpenFor(userId, "meeting", { sessionId: session.id })) {
      const allowance = await speechAllowance(userId, "meeting");
      // Lenient: a meeting already recording finishes past the cap (`meetingSecondsAllowed`).
      if (allowance.exhausted && !(await meetingHasAudio(session.id))) {
        await recordGateRefusal(userId, "speechMeeting", { surface: "web", route: "meeting.chunk" });
        return { ok: false, status: 402, error: "You’ve used this month’s meeting transcription minutes" };
      }
    }
    // CLAIM BEFORE PAYING. The duplicate check above runs before the transcription and the
    // unique insert below only after it, so two concurrent uploads of this seq used to BOTH
    // pay Deepgram. The claim makes the second one wait: it gets a 429, the recorder retries
    // after the window, and by then the first one's segment is stored and returned as a
    // duplicate. See `RATE_LIMITS.meetingChunkClaim`.
    const claimKey = `${session.id}:${meta.seq}`;
    try {
      await consumeBucket("meetingChunkClaim", claimKey, RATE_LIMITS.meetingChunkClaim);
    } catch (err) {
      if (isRateLimitedError(err)) {
        return {
          ok: false,
          status: 429,
          error: "That part of the meeting is already being transcribed",
          retryAfterSec: err.retryAfterSec,
        };
      }
      throw err;
    }
    const previous = await findSegment(session.id, meta.seq - 1);
    let result: Awaited<ReturnType<Transcriber>>;
    try {
      result = await transcribe(
        userId,
        {
          mimeType: "audio/wav",
          base64: Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength).toString("base64"),
          filename: `meeting-${meta.seq}.wav`,
        },
        {
          contextText: previous?.text ?? null,
          allowEmpty: true,
          operation: "meeting.transcribe",
          sessionId: session.id,
        },
      );
    } catch (err) {
      // Nothing was stored, so the recorder's retry must not wait out the claim.
      await releaseBucket("meetingChunkClaim", claimKey).catch(() => {});
      throw err;
    }
    text = result.text.trim();
    engine = result.engine;
  }

  const inserted = await db
    .insert(meetingTranscriptSegments)
    .values({
      sessionId: session.id,
      userId,
      seq: meta.seq,
      startMs: Math.round(meta.startMs),
      endMs: Math.round(meta.endMs),
      text,
      engine,
    })
    .onConflictDoNothing({
      target: [meetingTranscriptSegments.sessionId, meetingTranscriptSegments.seq],
    })
    .returning();

  if (!inserted.length) {
    // Lost a race with a concurrent upload of the same seq. Theirs is the stored truth.
    const winner = await findSegment(session.id, meta.seq);
    if (winner) {
      return { ok: true, seq: winner.seq, text: winner.text, engine: winner.engine, duplicate: true };
    }
  }

  // A chunk Orbit did not pay Deepgram for raises the session's off-Deepgram total by
  // exactly its own span, in the same statement that advances the clock. That covers the
  // fallback engines (Deepgram errored and `transcribeAudioWithAI` used the user's own
  // Whisper or Gemini key) and a silent chunk, which is never sent to anyone at all.
  //
  // Safe to add here because a seq already stored returns far above this, before any write:
  // the only way to reach this statement is to have just inserted this segment, so no chunk
  // can be counted twice however often the recorder retries it.
  const offDeepgramDelta = engine === "deepgram" ? 0 : Math.max(0, Math.round(meta.endMs) - Math.round(meta.startMs));

  const [updated] = await db
    .update(meetingSessions)
    .set({
      lastSeq: sql`greatest(${meetingSessions.lastSeq}, ${meta.seq})`,
      durationMs: sql`greatest(${meetingSessions.durationMs}, ${Math.round(meta.endMs)})`,
      offDeepgramMs: sql`${meetingSessions.offDeepgramMs} + ${offDeepgramDelta}`,
      updatedAt: new Date(),
    })
    .where(eq(meetingSessions.id, session.id))
    .returning(); // bare: a field selector breaks over the Db union (see recordLiveSegments)

  // METERED AS A POSITION ON THE MEETING'S CLOCK, not as this chunk's own duration — the
  // same number `recordLiveSegments` books, into the same session-keyed row, so the two
  // paths converge on one high-water mark instead of each adding their own. That is what
  // stops a recovery chunk during a healthy live stretch from being charged twice: it books
  // a total the live path has already booked, and `greatest(...)` keeps the larger.
  //
  // MINUS THE AUDIO ORBIT NEVER PAID FOR. The clock alone is not Orbit's spend: when
  // Deepgram errors mid-meeting a chunk falls through to the user's own key and books
  // nothing, and booking the raw elapsed clock on the next Deepgram chunk would then charge
  // the user's meeting cap for that whole stretch too. `offDeepgramMs` is what the meeting
  // spent elsewhere, and the difference is what Deepgram actually carried. The difference
  // only grows — a fallback chunk raises both terms by the same span — so subtracting it
  // does not break the high-water rule the two paths depend on.
  //
  // Only booked when DEEPGRAM ran: a chunk on the user's own key, and a silent chunk, cost
  // Orbit nothing, and this meter exists to count Orbit's Deepgram spend.
  //
  // ONE CASE STILL OVER-BOOKS, against the user, and it is the price of the high-water rule.
  // A fallback chunk that arrives OUT OF ORDER — after a later chunk already carried the clock
  // past its span — raises `offDeepgramMs` without lowering `durationMs`, so the difference
  // dips below a figure already booked and `greatest(...)` keeps the higher, earlier one.
  // Deepgram at 0-60s, Deepgram at 120-180s, then the user's own key arriving late for
  // 60-120s books 180 seconds for 120 seconds of Orbit's spend. It is bounded by the
  // out-of-order span and can never exceed the clock, so it is a fraction of the bug this
  // replaced — but it is the same direction as that bug, and the honest fix is a running sum
  // rather than a high-water mark, which is the one thing the two paths cannot share.
  if (engine === "deepgram") {
    await recordSpeechSeconds({
      userId,
      kind: "meeting",
      source: "file",
      sessionId: session.id,
      seconds: deepgramSecondsFor(updated ?? {
        durationMs: Math.round(meta.endMs),
        offDeepgramMs: offDeepgramDelta,
      }),
    });
  }

  return { ok: true, seq: meta.seq, text, engine, duplicate: false };
}

/** The sentences one connection posted under `claim.label` were the user's all along. */
async function relabelYou(db: Awaited<ReturnType<typeof getDb>>, sessionId: string, claim: YouClaim): Promise<void> {
  await db
    .update(meetingTranscriptSegments)
    .set({ speaker: "you" })
    .where(
      and(
        eq(meetingTranscriptSegments.sessionId, sessionId),
        eq(meetingTranscriptSegments.speaker, claim.label),
        gte(meetingTranscriptSegments.seq, claim.fromSeq),
      ),
    );
}

/**
 * The person said who a voice is: its lines get that name as their label ("you" for Me), the
 * same way "you" is stored. Only lines still under `from` change, and the seqs that did come
 * back, so an Undo (`seqs`) reverses exactly those and nothing a later rename touched.
 * Null when the meeting isn't this user's.
 */
export async function relabelSpeaker(
  userId: string,
  sessionId: string,
  change: { from: string; to: string; seqs?: number[] },
): Promise<number[] | null> {
  const session = await getMeetingSession(userId, sessionId);
  if (!session) return null;
  const db = await getDb();
  const rows = await db
    .update(meetingTranscriptSegments)
    .set({ speaker: change.to })
    .where(
      and(
        eq(meetingTranscriptSegments.sessionId, session.id),
        eq(meetingTranscriptSegments.speaker, change.from),
        change.seqs ? inArray(meetingTranscriptSegments.seq, change.seqs.length ? change.seqs : [-1]) : undefined,
      ),
    )
    .returning();
  return rows.map((r) => r.seq).sort((a, b) => a - b);
}

export type LiveSegmentInput = {
  seq: number;
  startMs: number;
  endMs: number;
  speaker: string | null;
  text: string;
};

export type RecordLiveSegmentsResult =
  | { ok: true; written: number; durationMs: number }
  | { ok: false; status: 400 | 404 | 409 | 410; error: string };

const MAX_LIVE_BATCH = 200;
const MAX_LIVE_TEXT_LEN = 5_000;

/**
 * The browser's claim that one stable speaker label is the user (`claimedYou` in
 * `speaker-map.ts`), and the first seq of the connection that label belongs to. Only that
 * connection's segments are relabelled: an earlier connection (or the first recording of a
 * resumed meeting) numbered its own voices, and its `speaker-1` may be someone else.
 */
export type YouClaim = { label: string; fromSeq: number };

const STABLE_SPEAKER = /^speaker-\d{1,4}$/;

export function validYouClaim(raw: unknown): YouClaim | null {
  if (!raw || typeof raw !== "object") return null;
  const { label, fromSeq } = raw as { label?: unknown; fromSeq?: unknown };
  if (typeof label !== "string" || !STABLE_SPEAKER.test(label)) return null;
  if (typeof fromSeq !== "number" || !Number.isInteger(fromSeq) || fromSeq < 0 || fromSeq > MAX_SEQ) return null;
  return { label, fromSeq };
}

/**
 * Runtime shape check, not just a static one: `segments` reaches this function through a
 * route that does `JSON.parse` and an `as LiveSegmentInput[]` cast, so nothing upstream
 * actually guarantees a field is the type it claims to be. A missing or wrong-typed field
 * (no `text`, a non-string `speaker`, a numeric field sent as a string) must come back as
 * this function's ordinary 400, not throw a `TypeError` out of `.length` or `Math.round`
 * that the caller has to catch as a 502.
 *
 * An empty batch is valid here — `recordLiveSegments` turns it into a no-op success rather
 * than an error; see there for why.
 */
function validateLiveSegments(segments: LiveSegmentInput[]): string | null {
  if (segments.length > MAX_LIVE_BATCH) return "Too many segments in one batch";
  for (const s of segments) {
    if (!s || typeof s !== "object") return "Bad segment";
    if (!Number.isInteger(s.seq) || s.seq < 0 || s.seq > MAX_SEQ) return "Bad chunk number";
    if (!Number.isFinite(s.startMs) || !Number.isFinite(s.endMs)) return "Bad chunk timing";
    if (s.startMs < 0 || s.endMs < s.startMs || s.endMs > MAX_CHUNK_OFFSET_MS) return "Bad chunk timing";
    if (typeof s.text !== "string") return "Segment text is missing";
    if (s.text.length > MAX_LIVE_TEXT_LEN) return "Segment text is too long";
    if (s.speaker !== null && typeof s.speaker !== "string") return "Bad segment speaker";
    // A voice's name rides on its later lines (`relabel` in use-meeting-live.ts).
    if (s.speaker !== null && s.speaker !== cleanSpeakerName(s.speaker) && s.speaker !== "you" && !STABLE_SPEAKER.test(s.speaker)) {
      return "Bad segment speaker";
    }
  }
  return null;
}

/**
 * Write a batch of live (Deepgram) segments in one statement and meter the seconds they
 * cover, same shape as `ingestMeetingChunk` but for finished sentences streamed straight
 * from the browser rather than uploaded audio.
 *
 * `(session_id, seq)` still makes a repeat a no-op: `onConflictDoNothing` drops any seq
 * already stored, so a retried batch writes nothing new. Usage is metered from the
 * highest `endMs` across the WHOLE session so far (not just this batch), and
 * `recordSpeechSeconds` keeps that a high-water mark per session — so re-reporting the
 * same total, or a lower one from an out-of-order batch, never double-charges.
 */
export async function recordLiveSegments(
  userId: string,
  sessionId: string,
  input: { recorderId: string; segments: LiveSegmentInput[]; you?: YouClaim | null },
): Promise<RecordLiveSegmentsResult> {
  const invalid = validateLiveSegments(input.segments);
  if (invalid) return { ok: false, status: 400, error: invalid };

  const session = await getMeetingSession(userId, sessionId);
  if (!session) return { ok: false, status: 404, error: "Meeting not found" };

  if (!ACCEPTS_CHUNKS.includes(session.status)) {
    return { ok: false, status: 410, error: "This meeting is no longer recording" };
  }
  if (session.status === "recording" && session.recorderId && input.recorderId !== session.recorderId) {
    return { ok: false, status: 409, error: "Another tab is recording this meeting" };
  }

  const db = await getDb();

  // An empty batch (a heartbeat, or a retry that lost its race entirely) is a no-op
  // success, the same shape of event as a batch that lands but conflicts on every seq —
  // not an error. Returning here also keeps the two `Math.max(...)` calls below from ever
  // running on an empty array, which would evaluate to `-Infinity`. A "you" claim can ride
  // on an empty batch (the last flush at Stop), so it is applied first.
  if (!input.segments.length) {
    if (input.you) await relabelYou(db, session.id, input.you);
    return { ok: true, written: 0, durationMs: session.durationMs };
  }

  const inserted = await db
    .insert(meetingTranscriptSegments)
    .values(
      input.segments.map((s) => ({
        sessionId: session.id,
        userId,
        seq: s.seq,
        startMs: Math.round(s.startMs),
        endMs: Math.round(s.endMs),
        text: s.text,
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- keeps the literal type through the insert array
        engine: "deepgram" as MeetingSegmentEngine,
        speaker: s.speaker,
      })),
    )
    .onConflictDoNothing({
      target: [meetingTranscriptSegments.sessionId, meetingTranscriptSegments.seq],
    })
    .returning();

  // After the insert, so a claim that rides with the sentences it covers relabels them too.
  if (input.you) await relabelYou(db, session.id, input.you);

  const maxSeq = Math.max(...input.segments.map((s) => s.seq));
  const maxEndMs = Math.max(...input.segments.map((s) => Math.round(s.endMs)));

  const [row] = await db
    .update(meetingSessions)
    .set({
      lastSeq: sql`greatest(${meetingSessions.lastSeq}, ${maxSeq})`,
      durationMs: sql`greatest(${meetingSessions.durationMs}, ${maxEndMs})`,
      updatedAt: new Date(),
    })
    .where(eq(meetingSessions.id, session.id))
    .returning(); // bare: a field selector breaks over the Db union (see ingestMeetingChunk's sibling calls)

  // The same expression `ingestMeetingChunk` books, off the same two columns, which is what
  // keeps the two paths converging on one high-water mark rather than each charging its own
  // total. This path never moves `offDeepgramMs` itself: a live segment arrived over a
  // Deepgram socket that is billed for as long as it is open, silences included.
  //
  // The two paths are MOSTLY exclusive, not strictly. `LiveCoverageGate.release()` flushes
  // chunks it was holding when the socket drops or the meeting ends — including a silent one
  // held while the socket was perfectly healthy — and a chunk with three or more uncovered
  // seconds uploads even though the socket carried the rest of it. Either one raises
  // `offDeepgramMs` for audio the open socket did in fact bill, so the meter reads low by at
  // most a chunk per drop. That is Orbit's money, not the user's, and the nightly
  // reconciliation job is what notices if it stops being a rounding error.
  await recordSpeechSeconds({
    userId,
    kind: "meeting",
    source: "stream",
    sessionId: session.id,
    seconds: deepgramSecondsFor(row ?? { durationMs: maxEndMs, offDeepgramMs: session.offDeepgramMs }),
  });

  return { ok: true, written: inserted.length, durationMs: row?.durationMs ?? maxEndMs };
}

/**
 * What the meeting meter books for a session: the seconds of its clock that Orbit actually
 * paid Deepgram for.
 *
 * Both metering paths go through here so they cannot compute it two ways. Clamped at zero
 * because nothing good comes of a negative meter reading if the two columns ever disagree —
 * a chunk whose span lands outside the clock, say.
 */
function deepgramSecondsFor(session: { durationMs: number; offDeepgramMs: number }): number {
  return Math.ceil(Math.max(0, session.durationMs - session.offDeepgramMs) / 1000);
}

async function findSegment(sessionId: string, seq: number): Promise<MeetingSegmentRow | null> {
  if (seq < 0) return null;
  const db = await getDb();
  const row = await db.query.meetingTranscriptSegments.findFirst({
    where: and(
      eq(meetingTranscriptSegments.sessionId, sessionId),
      eq(meetingTranscriptSegments.seq, seq),
    ),
  });
  return row ?? null;
}

export type MeetingTranscript = {
  session: MeetingSessionRow;
  segments: Pick<MeetingSegmentRow, "seq" | "startMs" | "endMs" | "text" | "engine" | "speaker">[];
  /** The spoken text only, in order, one paragraph per chunk. What the analysis reads. */
  text: string;
  /** Seqs missing from 0..lastSeq — chunks that never arrived. */
  missingSeqs: number[];
};

export async function getMeetingTranscript(
  userId: string,
  sessionId: string,
): Promise<MeetingTranscript | null> {
  const session = await getMeetingSession(userId, sessionId);
  if (!session) return null;
  const db = await getDb();
  const segments = await db
    .select({
      seq: meetingTranscriptSegments.seq,
      startMs: meetingTranscriptSegments.startMs,
      endMs: meetingTranscriptSegments.endMs,
      text: meetingTranscriptSegments.text,
      engine: meetingTranscriptSegments.engine,
      speaker: meetingTranscriptSegments.speaker,
    })
    .from(meetingTranscriptSegments)
    .where(eq(meetingTranscriptSegments.sessionId, session.id))
    .orderBy(asc(meetingTranscriptSegments.seq));
  return {
    session,
    segments,
    text: assembleTranscriptText(segments),
    missingSeqs: missingSeqs(segments.map((s) => s.seq), session.lastSeq),
  };
}

/** Pure: segments (any order) → the transcript text. Exported for the smoke test. */
export function assembleTranscriptText(segments: { seq: number; text: string }[]): string {
  return [...segments]
    .sort((a, b) => a.seq - b.seq)
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join("\n\n");
}

export function missingSeqs(present: number[], lastSeq: number): number[] {
  const have = new Set(present);
  const out: number[] = [];
  for (let i = 0; i <= lastSeq; i++) if (!have.has(i)) out.push(i);
  return out;
}

// ── Saving ────────────────────────────────────────────────────────────────────────────

/** The results-page snapshot of a meeting, taken from its stored digest. */
export function toNoteBatchMeeting(session: MeetingSessionRow): NoteBatchMeeting {
  const digest = session.digest;
  if (!digest) throw new Error("Analyze the meeting before saving it");
  return {
    sessionId: session.id,
    title: session.title || digest.title,
    summary: digest.summary,
    keyPoints: digest.keyPoints,
    decisions: digest.decisions,
    actionItems: digest.actionItems.map((a) => ({ text: a.text, owner: a.owner })),
    blockers: digest.blockers.map((b) => ({ text: b.text, owner: b.owner })),
    openQuestions: digest.openQuestions.map((q) => ({ text: q.text, askedBy: q.askedBy })),
    durationMs: session.durationMs,
    startedAtIso: session.startedAt.toISOString(),
  };
}

export async function getNoteBatchForUser(userId: string, batchId: string) {
  const db = await getDb();
  const row = await db.query.noteBatches.findFirst({
    where: and(eq(noteBatches.id, batchId), eq(noteBatches.userId, userId)),
  });
  return row ?? null;
}

/**
 * Who "I" is — on a recording, and in any note the user writes — so the user is never
 * offered as a contact from their own capture.
 */
export async function loadMeetingSelf(userId: string): Promise<{
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  linkedinUrl: string | null;
}> {
  const db = await getDb();
  const row = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: { firstName: true, lastName: true, email: true, socialLinks: true },
  });
  return {
    firstName: row?.firstName ?? null,
    lastName: row?.lastName ?? null,
    email: row?.email ?? null,
    linkedinUrl: row?.socialLinks?.linkedin ?? null,
  };
}

// ── Input hygiene ─────────────────────────────────────────────────────────────────────

function cleanTitle(title: string | null | undefined): string | null {
  const t = title?.replace(/\s+/g, " ").trim().slice(0, 200);
  return t || null;
}

function cleanAttendees(attendees: MeetingAttendee[] | undefined): MeetingAttendee[] {
  const seen = new Set<string>();
  const out: MeetingAttendee[] = [];
  for (const a of attendees ?? []) {
    const name = a.name?.replace(/\s+/g, " ").trim().slice(0, 120);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const email = a.email?.trim().slice(0, 254) || null;
    out.push(email ? { name, email } : { name });
    if (out.length >= 50) break;
  }
  return out;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Postgres rejects a malformed uuid with an error; a bad id from a URL is a 404, not a 500. */
export function isUuid(id: string): boolean {
  return UUID_RE.test(id);
}

import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { chatMessages, chatThreads, type ChatRecommendation } from "@/db/schema";
import { ANSWER_NOW } from "@/lib/chat-deep-decision";
import type { AnswerOutcome } from "@/lib/chat-abstention";
import type { EvidenceSource } from "@/lib/chat-evidence";
import type { StoredProposedAction } from "@/lib/chat-proposed-actions";
import type { ChatStep } from "@/lib/chat-stream-protocol";
import { track } from "@/lib/product-events";
import { eventId } from "@/lib/product-event-ids";
import { eventErrorKind } from "@/lib/event-error-kind";

const TITLE_MAX = 72;

export function titleFromQuestion(question: string) {
  const trimmed = question.trim().replace(/\s+/g, " ");
  if (trimmed.length <= TITLE_MAX) return trimmed;
  return `${trimmed.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}

/**
 * Store both halves of a completed exchange and title the thread. Shared by the streaming
 * route and the server action; a no-op (null ids) when the question was asked outside a
 * thread.
 *
 * The CALLER writes the user's row, not this function. Both callers need its id and its
 * `attachedContacts` before the model runs, and a version request has to write it into the
 * slot it is versioning (`resolveVersionTarget`), so the write cannot move in here —
 * attempting it wrote the question into the thread twice, the unversioned copy being the
 * one a reloaded thread rendered.
 *
 * What a failed send must not leave behind is that row with no answer under it: it looks
 * exactly like a conversation the assistant ignored, and `prepareChatContext` feeds the
 * last PRIOR_TURN_LIMIT (8) messages back to the model, so once a key was finally added
 * the first real answer came preceded by up to eight unanswered questions. With no AI key
 * configured, every send produced one. `discardUnansweredQuestion` below is what clears
 * it, called from both callers' failure paths.
 */
export async function persistAssistantTurn(
  userId: string,
  threadId: string | null,
  existingTitle: string | null,
  question: string,
  turn: {
    answer: string;
    recommendations: ChatRecommendation[];
    /** The stages this answer actually ran, so a reloaded thread still shows its work. */
    activity?: ChatStep[];
    /**
     * A summary of the first message, when one was written in time. Only ever used to NAME an
     * untitled thread; a thread that already has a title keeps it, so a later turn cannot
     * rename a conversation out from under the person.
     */
    title?: string | null;
    /** Every source actually cited in `answer` — see `@/lib/chat-evidence`. */
    evidence?: Record<string, EvidenceSource>;
    /** Actions this answer proposed — see `@/lib/chat-proposed-actions`. */
    proposedActions?: StoredProposedAction[];
    /** Whether the answer answered — see `labelAnswer` in `@/lib/chat-abstention`. */
    answerOutcome?: AnswerOutcome | null;
    /** The follow-up chips this answer offered — see `deriveFollowUps`. */
    followUps?: string[];
    /**
     * Set for a version request: writes the assistant row into this slot/version, inactive,
     * and flips exactly it and its paired user row active once it lands — see
     * `@/lib/chat-versions`. Omitted for an ordinary new turn, which leaves `slot` null (the
     * column default) exactly like a row from before this feature — `resolveVersionTarget`
     * backfills a real slot for BOTH rows of a pair together, the first time either is
     * edited or regenerated, so a half-backfilled pair (one row slotted, its partner not)
     * can never happen.
     */
    version?: { slot: string; version: number; userMessageId: string };
    /**
     * How the answer was produced, for `chat_answer_landed`: wall time since the request began
     * and the research loop's rounds (0 when one retrieval answered it). Counts only.
     */
    metrics?: { durationMs: number; toolRounds: number };
  }
): Promise<{ messageId: string | null; title: string | null }> {
  if (!threadId) return { messageId: null, title: existingTitle };
  const db = await getDb();
  const [assistantMessage] = await db
    .insert(chatMessages)
    .values({
      threadId,
      userId,
      role: "assistant",
      // Voice policy must not capture text proposals in a thread that also hosts calls.
      clientTurnId: turn.proposedActions?.length ? "chat-proposal" : null,
      content: turn.answer,
      recommendations: turn.recommendations,
      activity: turn.activity ?? [],
      evidence: turn.evidence ?? {},
      proposedActions: turn.proposedActions ?? [],
      answerOutcome: turn.answerOutcome ?? null,
      followUps: turn.followUps ?? [],
      ...(turn.version
        ? { slot: turn.version.slot, version: turn.version.version, isActive: false }
        : {}),
    })
    .returning();
  if (turn.version && assistantMessage) {
    const { activateVersion } = await import("@/lib/chat-versions");
    await activateVersion(db, threadId, turn.version.slot, turn.version.userMessageId, assistantMessage.id);
  }
  // Precedence: the name the thread already has, then a written summary, then the old cut of
  // the first message — which is what a summary that failed or ran late falls back to, so a
  // conversation is never left unnamed.
  const title = existingTitle || turn.title?.trim() || titleFromQuestion(question);
  await db
    .update(chatThreads)
    .set({ updatedAt: new Date(), title })
    .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)));
  // The answer is stored: the one moment it "landed". Keyed by the message id, so a retried
  // persist cannot count it twice. Counts and ids only; never the answer or its citations.
  if (assistantMessage?.id) {
    track(
      "chat_answer_landed",
      {
        message_id: assistantMessage.id,
        duration_ms: Math.max(0, Math.round(turn.metrics?.durationMs ?? 0)),
        tool_rounds: Math.max(0, Math.round(turn.metrics?.toolRounds ?? 0)),
        evidence_count: Object.keys(turn.evidence ?? {}).length,
      },
      { userId, actor: "system", id: eventId("chat_answer_landed", assistantMessage.id) }
    );
  }
  return { messageId: assistantMessage?.id ?? null, title };
}

/**
 * Remove a question whose turn failed before any answer was stored.
 *
 * Narrow on purpose: it deletes the one row by id, and only while it is still the LAST
 * message in its thread. A retry that already landed an answer, or a later turn, leaves
 * the question exactly where it is — a question with an answer under it is a real part of
 * the conversation, however the first attempt went.
 */
export async function discardUnansweredQuestion(
  userId: string,
  threadId: string | null,
  messageId: string | null
) {
  if (!threadId || !messageId) return;
  const db = await getDb();
  const last = await db.query.chatMessages.findFirst({
    where: and(eq(chatMessages.threadId, threadId), eq(chatMessages.userId, userId)),
    orderBy: [desc(chatMessages.createdAt)],
    columns: { id: true, role: true },
  });
  if (last?.id !== messageId || last.role !== "user") return;
  await db
    .delete(chatMessages)
    .where(and(eq(chatMessages.id, messageId), eq(chatMessages.userId, userId)));
}

/**
 * Remove a thread that was auto-created for a turn that then failed, leaving it empty.
 *
 * The client calls `ensureThread()` before sending, so a failed first send used to leave
 * a permanent, untitled "New chat" in the history — the title is only ever set by
 * `persistAssistantTurn`, which never runs on the failure path. Only ever deletes a
 * thread with no messages at all, so an existing conversation is never touched.
 */
export async function discardEmptyThread(userId: string, threadId: string | null) {
  if (!threadId) return;
  const db = await getDb();
  const existing = await db.query.chatMessages.findFirst({
    where: and(eq(chatMessages.threadId, threadId), eq(chatMessages.userId, userId)),
    columns: { id: true },
  });
  if (existing) return;
  await db
    .delete(chatThreads)
    .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)));
}

/**
 * `chat_answer_failed`: the stream ended in an error before an answer was stored. A machine
 * code for the cause, never the message, and the thread it belongs to. The caller has already
 * returned for a Stop (the person leaving is not a failure), and a turn with no thread has
 * nothing to key the event to.
 */
export function trackChatAnswerFailed(userId: string, threadId: string | null, err: unknown): void {
  if (!threadId) return;
  track("chat_answer_failed", { thread_id: threadId, error_kind: eventErrorKind(err) }, { userId, actor: "system" });
}

/**
 * A Stop the person pressed (audit L-25). To the server a Stop and a dropped connection are
 * the same abort, so the client says which it was: this marks the turn stopped and discards
 * its question if it is already saved. The route saves the question BEFORE it reads the
 * mark (`wasTurnStopped`), so whichever of the two requests lands first, the stopped
 * question ends up gone and a merely dropped one stays.
 */
export async function markTurnStopped(userId: string, threadId: string, turnId: string) {
  const db = await getDb();
  await db
    .update(chatThreads)
    .set({ stoppedTurnId: turnId })
    .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)));
  const row = await db.query.chatMessages.findFirst({
    where: and(
      eq(chatMessages.threadId, threadId),
      eq(chatMessages.userId, userId),
      eq(chatMessages.clientTurnId, turnId),
      eq(chatMessages.role, "user")
    ),
    columns: { id: true },
  });
  if (row) await discardUnansweredQuestion(userId, threadId, row.id);
  await discardEmptyThread(userId, threadId);
}

/** Whether the person stopped this turn on purpose. See `markTurnStopped`. */
export async function wasTurnStopped(userId: string, threadId: string | null, turnId: string | null): Promise<boolean> {
  if (!threadId || !turnId) return false;
  const db = await getDb();
  const thread = await db.query.chatThreads.findFirst({
    where: and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)),
    columns: { stoppedTurnId: true },
  });
  return thread?.stoppedTurnId === turnId;
}

/**
 * Asking again after a dropped connection: the first copy of the question was kept with no
 * answer under it, so drop that copy rather than show the question twice. Only the thread's
 * last row, only a question, and only when the text is the same.
 */
export async function supersedeDanglingQuestion(userId: string, threadId: string | null, content: string) {
  if (!threadId) return;
  const db = await getDb();
  const last = await db.query.chatMessages.findFirst({
    where: and(eq(chatMessages.threadId, threadId), eq(chatMessages.userId, userId)),
    orderBy: [desc(chatMessages.createdAt)],
    columns: { id: true, role: true, content: true, isActive: true },
  });
  if (!last || last.role !== "user" || !last.isActive || last.content !== content) return;
  await db.delete(chatMessages).where(and(eq(chatMessages.id, last.id), eq(chatMessages.userId, userId)));
}

/**
 * A question was just asked on this thread: move it to the top of the history now, not when
 * the answer lands, so a chat left answering in the background sorts as the latest.
 */
export async function touchThread(userId: string, threadId: string) {
  const db = await getDb();
  await db
    .update(chatThreads)
    .set({ updatedAt: new Date() })
    .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)));
}

/** How many steers one turn takes. Past it, the client's queue sends the rest as new turns. */
export const MAX_TURN_STEERS = 3;

export type TurnSteer = { id: string; text: string };

/**
 * A message the person sent to steer the answer being written.
 *
 * The running turn cannot be reached from another request, so the note waits on the thread
 * row and the turn reads it between lookup rounds (`readTurnSteers`). One statement, so two
 * steers sent together both land: it appends when the row already holds this turn's notes
 * and starts over when it holds an older turn's.
 */
export async function addTurnSteer(userId: string, threadId: string, turnId: string, note: TurnSteer) {
  const db = await getDb();
  const col = chatThreads.pendingSteer;
  const one = JSON.stringify([note]);
  // "Answer now" always gets through: it is how the person stops paying for more lookups.
  const max = note.text === ANSWER_NOW ? MAX_TURN_STEERS + 1 : MAX_TURN_STEERS;
  await db
    .update(chatThreads)
    .set({
      pendingSteer: sql`CASE
        WHEN ${col}->>'turnId' = ${turnId} AND jsonb_array_length(${col}->'notes') >= ${max} THEN ${col}
        WHEN ${col}->>'turnId' = ${turnId} THEN jsonb_set(${col}, '{notes}', (${col}->'notes') || ${one}::jsonb)
        ELSE jsonb_build_object('turnId', ${turnId}::text, 'notes', ${one}::jsonb)
      END`,
    })
    .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)));
}

/** Every steer sent to this turn so far, oldest first. Never cleared: the turn counts what it took. */
export async function readTurnSteers(userId: string, threadId: string, turnId: string): Promise<TurnSteer[]> {
  const db = await getDb();
  const thread = await db.query.chatThreads.findFirst({
    where: and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)),
    columns: { pendingSteer: true },
  });
  return thread?.pendingSteer?.turnId === turnId ? thread.pendingSteer.notes : [];
}

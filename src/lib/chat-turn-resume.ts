/**
 * Picking a chat answer back up after the person left mid-turn.
 *
 * `/api/chat` finishes a new question on a saved thread whether or not anyone is still
 * reading the stream, and saves it on the thread. So a thread reopened mid-turn only has to
 * wait for the answer row to appear. Two signs that one is coming:
 *
 * - this tab sent it and the send has not settled (`inFlight`, module state, so it outlives
 *   the panel unmounting on a client-side navigation — and covers the seconds of retrieval
 *   before the question row is written);
 * - the thread's last row is a recent question from a streamed turn with nothing under it
 *   (another tab, or this one after a reload).
 *
 * ponytail: the answer appears when it lands rather than streaming live into the reopened
 * thread; replaying live tokens would need a shared buffer of the stream (Redis or similar).
 *
 * The same map drives the history list's dots: several chats can be answering at once
 * (start a new chat while one is still writing), and a chat whose answer lands while the
 * person is elsewhere is marked unread until they open it.
 */

import { createExternalStore } from "@/lib/create-external-store";

/** A quick answer is cut at 55s; this leaves slack for retrieval and the save. */
export const RESUME_WINDOW_MS = 90_000;
export const RESUME_POLL_MS = 2_000;

/** A question this tab sent and has not heard the end of. */
export type LiveTurn = {
  startedAt: number;
  turnId: string;
  /** The send's own abort, so Stop on a reopened thread can end it like the original Stop. */
  controller?: AbortController;
  /**
   * How long this turn may still be running, when longer than `RESUME_WINDOW_MS`: a Deep
   * answer takes minutes. Only this tab knows a turn was Deep, so a turn found from its saved
   * question alone (a reload, another tab) still gets the ordinary window.
   */
  windowMs?: number;
};

/** A Deep answer is cut at 240s; this leaves room for it to be saved. */
export const DEEP_RESUME_WINDOW_MS = 270_000;

const inFlight = new Map<string, LiveTurn>();

/**
 * How many answers may run at once in a tab. Each is a model call (or a Deep run of many)
 * on the person's credits; three covers "ask, start another, start a third" without letting
 * a stuck key fan out into a dozen parallel runs.
 */
export const MAX_LIVE_TURNS = 3;

/** The threads this tab has an answer running on, for the history list's running dots. */
let liveIds: ReadonlySet<string> = new Set();
/** Threads whose answer landed while the person was looking at something else. */
let unreadIds: ReadonlySet<string> | null = null;
const UNREAD_KEY = "orbit:chat-unread";
const EMPTY: ReadonlySet<string> = new Set();

function readUnread(): ReadonlySet<string> {
  if (unreadIds) return unreadIds;
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(UNREAD_KEY);
    const ids: unknown = raw ? JSON.parse(raw) : [];
    unreadIds = new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  } catch {
    unreadIds = new Set();
  }
  return unreadIds;
}

function writeUnread(next: Set<string>): void {
  unreadIds = next;
  try {
    // ponytail: unbounded until each is opened or deleted; a deleted chat's id lingers harmlessly.
    localStorage.setItem(UNREAD_KEY, JSON.stringify([...next]));
  } catch {
    // Private mode or full storage: the dot still shows for this page's life.
  }
  publish();
}

export type ChatTurnSnapshot = { live: ReadonlySet<string>; unread: ReadonlySet<string> };
const SERVER_SNAPSHOT: ChatTurnSnapshot = { live: EMPTY, unread: EMPTY };
let snapshot = SERVER_SNAPSHOT;

/** Running and unread chats, read with `useSyncExternalStore`. */
export const turnStore = createExternalStore<ChatTurnSnapshot>({
  getSnapshot: () => snapshot,
  getServerSnapshot: () => SERVER_SNAPSHOT,
  // The stored unread set is read on first use, never at module load (SSR has no storage).
  beforeSubscribe: () => {
    if (snapshot === SERVER_SNAPSHOT) snapshot = { live: liveIds, unread: readUnread() };
  },
});

function publish(): void {
  snapshot = { live: liveIds, unread: readUnread() };
  turnStore.emit();
}

function syncLive(): void {
  liveIds = new Set(inFlight.keys());
  publish();
}

export function markTurnInFlight(threadId: string, turn: LiveTurn): void {
  inFlight.set(threadId, turn);
  syncLive();
}

/** Only the send that set it may clear it: a newer send on the same thread keeps its entry. */
export function clearTurnInFlight(threadId: string, turnId: string): void {
  if (inFlight.get(threadId)?.turnId !== turnId) return;
  inFlight.delete(threadId);
  syncLive();
}

/** This tab's running answer on a thread, if any (its controller ends it). */
export function liveTurn(threadId: string): LiveTurn | undefined {
  return inFlight.get(threadId);
}

/** Answers this tab still has running, counting only ones inside their window. */
export function liveTurnCount(now = Date.now()): number {
  let n = 0;
  for (const turn of inFlight.values()) if (now - turn.startedAt < (turn.windowMs ?? RESUME_WINDOW_MS)) n++;
  return n;
}

/** An answer landed on a chat the person was not looking at. */
export function markThreadUnread(threadId: string): void {
  const current = readUnread();
  if (current.has(threadId)) return;
  writeUnread(new Set([...current, threadId]));
}

/** The person opened it (or deleted it): the dot goes. */
export function markThreadSeen(threadId: string): void {
  const current = readUnread();
  if (!current.has(threadId)) return;
  const next = new Set(current);
  next.delete(threadId);
  writeUnread(next);
}

/** The thread this tab most recently sent a still-unsettled question on, if any. */
export function inFlightThreadId(now = Date.now()): string | null {
  let best: [string, LiveTurn] | null = null;
  for (const entry of inFlight) {
    if (now - entry[1].startedAt < (entry[1].windowMs ?? RESUME_WINDOW_MS) && (!best || entry[1].startedAt > best[1].startedAt)) best = entry;
  }
  return best?.[0] ?? null;
}

type Row = { role: string; createdAt: Date | string; clientTurnId?: string | null };

/**
 * The turn still being written on this thread, if any: the turn id is what Stop marks
 * (`stopChatTurn`). Null when the answer has landed, failed, or the window has passed.
 */
export function pendingTurn(threadId: string, rows: readonly Row[], now = Date.now()): LiveTurn | null {
  const sent = inFlight.get(threadId);
  if (sent && now - sent.startedAt < (sent.windowMs ?? RESUME_WINDOW_MS)) return sent;
  const last = rows[rows.length - 1];
  if (!last || last.role !== "user" || !last.clientTurnId) return null;
  // A finalized voice utterance has no text-generation request waiting behind it.
  if (last.clientTurnId.startsWith("voice:")) return null;
  const startedAt = new Date(last.createdAt).getTime();
  return now - startedAt < RESUME_WINDOW_MS ? { startedAt, turnId: last.clientTurnId } : null;
}

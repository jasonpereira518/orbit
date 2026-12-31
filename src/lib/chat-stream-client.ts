import type { ChatAttachment } from "@/lib/chat-attachments";
import type { ChatBlocks } from "@/lib/chat-directives";
import type { ChatRecommendation } from "@/db/schema";
import type { EvidenceSource } from "@/lib/chat-evidence";
import type { StoredProposedAction } from "@/lib/chat-proposed-actions";
import { parseSseChunk, type ChatStep, type ChatStreamEvent } from "@/lib/chat-stream-protocol";
import { reportRequestError, reportRequestOk } from "@/lib/connectivity-store";
import { friendlyError } from "@/lib/errors";

/**
 * Browser side of `/api/chat`: POST the question, read the event stream, dispatch.
 *
 * A plain `fetch` + `ReadableStream` reader rather than a chat SDK: the protocol is a
 * handful of event types and the app already owns its message state. Errors before the
 * stream starts (no key, paywall, bad input) arrive as a JSON body with a non-2xx status;
 * errors from retrieval onwards arrive as an `error` event, since the status line has
 * already been sent.
 */
export type DoneInfo = Extract<ChatStreamEvent, { type: "done" }>;

export type ChatStreamHandlers = {
  onAnswer: (delta: string) => void;
  onRecommendations: (items: ChatRecommendation[]) => void;
  /**
   * A stage of the work starting or finishing. Steps are keyed by `step.id`, and a later
   * step with the same id replaces the earlier one rather than being appended.
   */
  onStep?: (step: ChatStep) => void;
  /** The sources actually cited in the answer — see `@/lib/chat-evidence`. Sent once, if any. */
  onEvidence?: (items: Record<string, EvidenceSource>) => void;
  /** Actions this answer proposed, already validated. Sent once, if any. */
  onActions?: (items: StoredProposedAction[]) => void;
  /** What the answer's `::people` / `::list` blocks show — see `@/lib/chat-directives`. */
  onBlocks?: (blocks: ChatBlocks) => void;
  onDone: (info: DoneInfo) => void;
  /** `ref` is the code of the server's report, when the failure was one. */
  onError: (message: string, ref?: string | null) => void;
};

export const CHAT_SIGNED_OUT_MESSAGE = "You’re signed out — sign in again to keep chatting";

/** A non-2xx with no message of its own. */
export const CHAT_FAILED_MESSAGE = "Couldn’t get an answer — try again";

/**
 * The connection died after the answer had started. Distinct from "couldn't reach Orbit":
 * the question DID arrive, so the remedy is to ask again, not to check the Wi-Fi first.
 */
export const CHAT_DROPPED_MESSAGE = "The connection dropped before the answer finished — ask again";

/**
 * The stream closed cleanly but never said it was finished — no `done`, no `error`. A proxy
 * or the platform cut it (a function timeout ends the response without a word). It used to
 * pass silently, leaving a half-answer that looked whole.
 */
export const CHAT_CUT_OFF_MESSAGE = "The answer got cut off — ask again";

export type ChatResponseKind = "stream" | "signed_out" | "error";

/**
 * What came back from `/api/chat`, before a byte of it is parsed. A 200 that is not an
 * event stream is the sign-in page reached through a followed redirect — the one way a
 * signed-out request used to look like success.
 */
export function classifyChatResponse(res: {
  status: number;
  ok: boolean;
  contentType: string | null;
}): ChatResponseKind {
  if (res.status === 401) return "signed_out";
  if (!res.ok) return "error";
  return (res.contentType ?? "").toLowerCase().includes("text/event-stream")
    ? "stream"
    : "signed_out";
}

export async function streamChat(
  body: {
    question: string;
    threadId?: string | null;
    contactId?: string | null;
    /** Contact ids the composer's `@Name` chips resolved to. */
    contextContactIds?: string[];
    /**
     * Ask for another version of the last turn instead of a new one — omitting `question`
     * regenerates the same ask, a `question` edits it. See `@/lib/chat-versions`.
     */
    versionOf?: { assistantMessageId: string; question?: string };
    /**
     * A uuid minted per question. Lets a Stop (`stopChatTurn`) be told apart from a dropped
     * connection, which keeps the question on the server.
     */
    turnId?: string;
    /** Files attached to the question: names and the text read from them. */
    attachments?: ChatAttachment[];
    /** "deep" asks for a thorough answer that may take minutes. Absent is a quick one. */
    mode?: "quick" | "deep";
    /** The chat's web choice: "on" / "off", or absent for auto (the question decides, server-side). */
    web?: "on" | "off";
  },
  handlers: ChatStreamHandlers,
  signal?: AbortSignal
): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      // The browser's zone, so "Friday at 3" means 3 where the person is.
      body: JSON.stringify({ ...body, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      signal,
    });
  } catch (err) {
    reportRequestError(err);
    // `friendlyError` says "couldn't reach Orbit" for a network failure, and turns a Stop
    // (an abort) into the timeout line — which callers never show, since they ignore any
    // error after their own abort.
    handlers.onError(friendlyError(err, CHAT_FAILED_MESSAGE));
    return;
  }
  reportRequestOk();

  const kind = classifyChatResponse({
    status: res.status,
    ok: res.ok,
    contentType: res.headers.get("content-type"),
  });
  if (kind === "signed_out") {
    handlers.onError(CHAT_SIGNED_OUT_MESSAGE);
    return;
  }
  if (kind === "error" || !res.body) {
    let message = CHAT_FAILED_MESSAGE;
    let ref: string | null = null;
    try {
      const data = (await res.json()) as { error?: string; ref?: string | null };
      if (data?.error) message = data.error;
      ref = data?.ref ?? null;
    } catch {
      // Not JSON; keep the status message.
    }
    handlers.onError(message, ref);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let carry = "";
  let done = false;
  // Whether the server said how it ended. Anything else is a stream that was cut.
  let settled = false;
  const send = (event: ChatStreamEvent) => {
    if (event.type === "done" || event.type === "error") settled = true;
    dispatch(event, handlers);
  };
  try {
    while (!done) {
      const { value, done: finished } = await reader.read();
      done = finished;
      const chunk = value ? decoder.decode(value, { stream: !finished }) : "";
      const parsed = parseSseChunk(chunk, carry);
      carry = parsed.carry;
      for (const event of parsed.events) send(event);
    }
    // A final frame without a trailing blank line.
    if (carry.trim()) {
      const parsed = parseSseChunk("\n\n", carry);
      for (const event of parsed.events) send(event);
    }
  } catch (err) {
    if (settled) return;
    const network = reportRequestError(err);
    handlers.onError(network ? CHAT_DROPPED_MESSAGE : friendlyError(err, CHAT_DROPPED_MESSAGE));
    return;
  }
  if (!settled && !signal?.aborted) handlers.onError(CHAT_CUT_OFF_MESSAGE);
}

function dispatch(event: ChatStreamEvent, handlers: ChatStreamHandlers) {
  switch (event.type) {
    case "answer":
      handlers.onAnswer(event.delta);
      return;
    case "recommendations":
      handlers.onRecommendations(event.items as ChatRecommendation[]);
      return;
    case "step":
      handlers.onStep?.(event.step);
      return;
    case "evidence":
      handlers.onEvidence?.(event.items);
      return;
    case "actions":
      handlers.onActions?.(event.items);
      return;
    case "blocks":
      handlers.onBlocks?.(event.blocks);
      return;
    case "done":
      handlers.onDone(event);
      return;
    case "error":
      handlers.onError(event.message, event.ref);
      return;
  }
}

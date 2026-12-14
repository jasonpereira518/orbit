/**
 * Pure helpers for showing an assistant's connection, shared by Settings and the
 * "Continue in Claude / ChatGPT" button. No server imports: both callers are client
 * components.
 */
export type AssistantId = "claude" | "chatgpt";

export const ASSISTANT_LABELS: Record<AssistantId, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
};

/** A hand-off code: `oh_` and 20 lowercase base32 characters (100 bits). */
export const HANDOFF_CODE_SHAPE = /^oh_[a-z2-7]{20}$/;

/**
 * The one line the assistant receives. It carries the code and nothing else — no name, no
 * question, no draft — so the URL it rides in is worthless to anyone but the account that
 * made it, and safe to sit in browser history.
 */
export function handoffInstruction(code: string): string {
  return `Use Orbit to open hand-off ${code} and do the task it describes.`;
}

/**
 * Where to send it. Both assistants prefill their compose box from `?q=`. Neither parameter
 * is documented, so the caller always copies the same text to the clipboard as well, and
 * this is the one line to change if either moves.
 */
export function assistantDeepLink(assistant: AssistantId, text: string): string {
  const q = encodeURIComponent(text);
  return assistant === "claude" ? `https://claude.ai/new?q=${q}` : `https://chatgpt.com/?q=${q}`;
}

/** "just now", "5 min ago", "2h ago", "3 days ago". */
export function relativeAgo(iso: string, now: number = Date.now()): string {
  const ms = Math.max(0, now - new Date(iso).getTime());
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

/** The status line under an assistant in Settings. */
export function connectionStatusLabel(
  connection: { lastSeenAt: string; lastToolAt: string | null } | undefined,
  now: number = Date.now()
): string {
  if (!connection) return "Not connected yet";
  if (connection.lastToolAt) return `Connected · last used ${relativeAgo(connection.lastToolAt, now)}`;
  return `Connected · seen ${relativeAgo(connection.lastSeenAt, now)}`;
}

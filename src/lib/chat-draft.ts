/**
 * What a draft on a recommendation card is allowed to be — pure, so both the parser that first
 * receives the model's `draft_message` and the rewrite that later replaces it can share it
 * without importing the AI layer.
 */

/** The most a draft may be. Matches the send path's body cap, so an edit can always be sent. */
export const DRAFT_MAX_CHARS = 5000;


function isStripped(code: number): boolean {
  if (code < 32) return code !== 9 && code !== 10 && code !== 13;
  return (
    code === 127 ||
    // The joiners (U+200C, U+200D) stay, as in `@/lib/input/text`: 👩‍💻, Persian and Hindi need them.
    code === 0x200b ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}

/**
 * A message, cleaned: control characters and text that renders as nothing (zero-width,
 * bidirectional overrides) removed, line endings folded, runs of blank lines collapsed. Returns
 * null for anything empty. Plain text stays plain — this does not rewrite the prose, only
 * removes what a reader could not see. Not cut short: whoever sends it measures it, and says so.
 */
export function cleanMessage(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let kept = "";
  for (const ch of raw) {
    if (!isStripped(ch.codePointAt(0)!)) kept += ch;
  }
  const text = kept.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return /[^\s\u200C\u200D]/.test(text) ? text : null;
}

/** A draft for display and editing: `cleanMessage`, cut to what a draft may be. */
export function sanitizeDraft(raw: unknown): string | null {
  const cleaned = cleanMessage(raw);
  if (!cleaned) return null;
  const chars = Array.from(cleaned);
  return (chars.length > DRAFT_MAX_CHARS ? chars.slice(0, DRAFT_MAX_CHARS).join("").trim() : cleaned) || null;
}

const URL_LIKE = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi;
const EMAIL_LIKE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** Every link-shaped or address-shaped thing in `raw`, lower-cased. A joiner cannot break one up. */
function reach(raw: string): Set<string> {
  const text = raw.replace(/[\u200C\u200D]/g, "");
  const found = new Set<string>();
  for (const m of text.matchAll(URL_LIKE)) found.add(m[0].toLowerCase().replace(/[.,;:!?]+$/, ""));
  for (const m of text.matchAll(EMAIL_LIKE)) found.add(m[0].toLowerCase());
  return found;
}

/** Whether `after` contains a URL or email address that `before` did not. */
export function gainedReach(before: string, after: string): boolean {
  const had = reach(before);
  for (const item of reach(after)) if (!had.has(item)) return true;
  return false;
}

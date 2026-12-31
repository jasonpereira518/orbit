import { isPlaceholderAddress } from "@/lib/outreach-quality";
import { cleanMessage, DRAFT_MAX_CHARS } from "@/lib/chat-draft";

/**
 * The rules for sending a chat draft from the user's Gmail, kept pure so they can be pinned
 * without a mailbox. The action that uses them is `src/actions/chat-send.ts`; the rule at the
 * top of `src/lib/mcp/server.ts` applies here in full — an agent composes, a human sends. The
 * model only ever wrote the DRAFT. Who it goes to, and whether it goes, are decided by the
 * contact record and a person's click, never by anything the model or the page supplied.
 */

export const SEND_SUBJECT_MAX = 200;
export const SEND_BODY_MAX = DRAFT_MAX_CHARS;
export const TOO_LONG_TO_SEND = "That message is too long to send";
export const DEFAULT_SEND_SUBJECT = "Following up";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export type RecipientCheck =
  | { ok: true; email: string }
  | { ok: false; reason: "no_email" | "invalid_recipient" | "placeholder" };

/**
 * Whether a stored address is exactly one real mailbox.
 *
 * `sendGmailMessage` writes the value straight into a `To:` header and never checks it, so a
 * stored `a@b.com, c@d.com` would go to two people and `Ann <a@b.com>` to whoever the header
 * parser decides. A contact's email is text somebody typed or an import guessed, so the check
 * is deliberately narrower than RFC 5322: one `@`, no whitespace, comma, semicolon, angle
 * bracket, quote, parenthesis or backslash, a dotted domain, and nothing reserved for
 * placeholders. Refusing a rare valid-but-odd address is a fine trade for never sending to two.
 */
export function checkRecipient(raw: string | null | undefined): RecipientCheck {
  const email = (raw ?? "").trim();
  if (!email) return { ok: false, reason: "no_email" };
  if (email.length > 254) return { ok: false, reason: "invalid_recipient" };
  const parts = email.split("@");
  if (parts.length !== 2) return { ok: false, reason: "invalid_recipient" };
  const [local, domain] = parts as [string, string];
  if (!local || local.length > 64 || !domain) return { ok: false, reason: "invalid_recipient" };
  // Every character code, not a regex range: this file must not carry control bytes.
  for (const ch of email) {
    const code = ch.codePointAt(0)!;
    if (code <= 32 || code === 127) return { ok: false, reason: "invalid_recipient" };
    if (",;<>()[]\"'\\".includes(ch)) return { ok: false, reason: "invalid_recipient" };
  }
  const labels = domain.split(".");
  if (labels.length < 2 || labels.some((l) => !l || l.startsWith("-") || l.endsWith("-"))) {
    return { ok: false, reason: "invalid_recipient" };
  }
  if (isPlaceholderAddress(email)) return { ok: false, reason: "placeholder" };
  return { ok: true, email };
}

export type ContentCheck =
  | { ok: true; subject: string; body: string }
  | { ok: false; reason: "empty_body" | "body_too_long" | "subject_too_long" };

/**
 * The subject and body as they will actually be sent.
 *
 * Both are cleaned of what a reader cannot see (control and zero-width characters, bidi
 * overrides), so nothing goes that the person had no way to notice. A blank subject becomes the
 * default rather than an error: an email needs one and "Following up" is the honest default for
 * a follow-up. A subject is one line, so any line break becomes a space.
 */
export function checkContent(input: { subject?: string | null; body: string }): ContentCheck {
  const body = cleanMessage(input.body);
  if (!body) return { ok: false, reason: "empty_body" };
  if (Array.from(body).length > SEND_BODY_MAX) return { ok: false, reason: "body_too_long" };
  const oneLine = (cleanMessage(input.subject) ?? "").replace(/\s+/g, " ").trim();
  if (Array.from(oneLine).length > SEND_SUBJECT_MAX) return { ok: false, reason: "subject_too_long" };
  return { ok: true, subject: oneLine || DEFAULT_SEND_SUBJECT, body };
}

/**
 * The key that makes a send claimable exactly once: one message, one person. Lower-cased, so
 * the same ids spelled differently cannot claim a second time.
 */
export function chatSendExternalId(messageId: string, contactId: string): string {
  return `chat-send:${messageId}:${contactId}`.toLowerCase();
}

/** Past the undo window's own few seconds, so a send that is merely on its way isn't "scheduled". */
export function isScheduledSend(at: string, now = Date.now()): boolean {
  return Date.parse(at) - now > 30_000;
}

/** The contact a claim key names, or null when it is not one of ours. */
export function contactIdFromSendKey(externalId: string, messageId: string): string | null {
  const prefix = `chat-send:${messageId}:`;
  if (!externalId.startsWith(prefix)) return null;
  const rest = externalId.slice(prefix.length);
  return isUuid(rest) ? rest : null;
}

import { createHmac } from "node:crypto";
import { safeEqual } from "@/lib/crypto";
import type { BlockReason } from "@/lib/orbit-mail/blocked";

/**
 * Standard Webhooks signature verification, as used by Resend (and by Svix, which is where
 * Clerk's `verifyWebhook` gets it).
 *
 * IMPLEMENTED RATHER THAN INSTALLED. The scheme is a documented twenty lines — an HMAC over
 * `id.timestamp.body` — and `svix` is not already a dependency here. Clerk brings its own
 * verifier and Stripe brings its own; adding a third party's SDK to parse three headers
 * would be the larger commitment.
 *
 * The parts that are easy to get wrong, and are therefore deliberate:
 *   - The signature covers the RAW body. Parsing to JSON first and re-serialising changes
 *     the bytes and every signature fails, so the caller must pass `await req.text()`.
 *   - Timestamp tolerance is enforced. Without it a captured request replays forever.
 *   - Comparison is timing-safe, and the header may carry several space-separated
 *     signatures (Svix sends both during a secret rotation), so every one is checked.
 */

/** How far out of step a delivery's timestamp may be before it is treated as a replay. */
export const TIMESTAMP_TOLERANCE_S = 5 * 60;

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: "missing_headers" | "bad_timestamp" | "bad_signature" };

export function resendWebhookSecret(): string | null {
  return process.env.RESEND_WEBHOOK_SECRET?.trim() || null;
}

/** `whsec_<base64>` — the prefix is not part of the key material. */
function secretKey(secret: string): Buffer {
  const raw = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  return Buffer.from(raw, "base64");
}

export function verifyResendSignature(input: {
  secret: string;
  /** The raw request body, byte-for-byte as received. */
  payload: string;
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  /** Seconds since epoch; injectable so the tolerance window is testable. */
  nowSeconds?: number;
}): VerifyResult {
  const { secret, payload, id, timestamp, signature } = input;
  if (!id || !timestamp || !signature) return { ok: false, reason: "missing_headers" };

  const sent = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(sent)) return { ok: false, reason: "bad_timestamp" };

  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  // Both directions: a future timestamp is as suspicious as an old one.
  if (Math.abs(now - sent) > TIMESTAMP_TOLERANCE_S) {
    return { ok: false, reason: "bad_timestamp" };
  }

  const expected = createHmac("sha256", secretKey(secret))
    .update(`${id}.${timestamp}.${payload}`)
    .digest("base64");

  // `v1,<sig>` entries, space separated. Versions other than v1 are ignored rather than
  // guessed at.
  const candidates = signature
    .split(" ")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const comma = part.indexOf(",");
      return comma === -1
        ? { version: "v1", value: part }
        : { version: part.slice(0, comma), value: part.slice(comma + 1) };
    })
    .filter((part) => part.version === "v1")
    .map((part) => part.value);

  const matched = candidates.some((candidate) => safeEqual(candidate, expected));
  return matched ? { ok: true } : { ok: false, reason: "bad_signature" };
}

export type ResendEvent = {
  type?: string;
  created_at?: string;
  data?: {
    email_id?: string;
    to?: string[] | string;
    bounce?: { type?: string; subType?: string };
  };
};

/** Recipients of the event, lowercased — Resend sends `to` as an array or a bare string. */
export function recipientsOf(event: ResendEvent): string[] {
  const to = event.data?.to;
  const list = Array.isArray(to) ? to : to ? [to] : [];
  return list
    .map((address) => address?.trim().toLowerCase())
    .filter((address): address is string => Boolean(address));
}

/** The engagement column a Resend event stamps on its send, or null for any other type. */
export function engagementOf(event: ResendEvent): "deliveredAt" | "openedAt" | "clickedAt" | null {
  switch (event.type) {
    case "email.delivered":
      return "deliveredAt";
    case "email.opened":
      return "openedAt";
    case "email.clicked":
      return "clickedAt";
    default:
      return null;
  }
}

/** When the event happened, per Resend; now when absent or unparseable. */
export function eventTimeOf(event: ResendEvent, now = new Date()): Date {
  const at = event.created_at ? new Date(event.created_at) : null;
  return at && Number.isFinite(at.getTime()) && at.getTime() <= now.getTime() + 5 * 60_000 ? at : now;
}

/**
 * Whether this event should take the address off the list.
 *
 * Soft bounces are deliberately excluded. A full mailbox clears; suppressing on one would
 * silently lose a real subscriber to a temporary condition.
 */
export function shouldSuppress(event: ResendEvent): boolean {
  if (event.type === "email.complained") return true;
  if (event.type !== "email.bounced") return false;
  const kind = event.data?.bounce?.type?.toLowerCase();
  // Absent bounce metadata is treated as hard: Resend does not always populate it, and a
  // bounce we cannot classify is safer suppressed than retried forever.
  return kind === undefined || kind === "hard" || kind === "permanent";
}

/**
 * Why this event should stop every email Orbit sends to its recipients, or null when it
 * shouldn't. Wider than `shouldSuppress` by one type: `email.suppressed` is Resend itself
 * refusing an address already on its own list, so there is no use in trying it again.
 */
export function blockReasonOf(event: ResendEvent): BlockReason | null {
  if (event.type === "email.suppressed") return "bounced";
  if (!shouldSuppress(event)) return null;
  return event.type === "email.complained" ? "complained" : "bounced";
}

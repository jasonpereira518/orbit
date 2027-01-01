/**
 * Hands one of Orbit's emails to Resend, and says what became of it. The part that matters is
 * telling "no" from "no answer": after a no the email can be sent again under a new key, but
 * after no answer it may already be in someone's inbox.
 */
import type { Resend } from "resend";

/** The SDK's own `emails.send`, so a test can stand in for it. */
export type ResendSend = Resend["emails"]["send"];

export type MailMessage = {
  from: string;
  replyTo: string | null;
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Turns this email off in one click (RFC 8058). */
  turnOffUrl: string | null;
  /** Resend sends one email per key for 24 hours. */
  key: string;
};

/** refused: Resend answered no, so nothing went out. Otherwise nobody can tell. */
export type MailResult = { ok: true; id: string | null } | { ok: false; error: string; refused: boolean };
export type MailDeliver = (message: MailMessage) => Promise<MailResult>;

/** Resend counts requests by the second, so just over one is enough. */
const BUSY_PAUSE_MS = 1_100;
/** One request that hangs must not hold up everyone after it. */
const TIMEOUT_MS = 30_000;

/** Answers that leave it open whether the email went out. The SDK also gives the first one when it got no answer. */
const UNCLEAR = new Set<string>(["application_error", "internal_server_error", "concurrent_idempotent_requests"]);

/**
 * What was said about an email, without anyone's address. The one it was sent to goes first,
 * whatever its capitals, because it can hold a space. Then so does every word with an @ in it.
 */
export function withoutAddresses(text: string, to: string): string {
  // Escaped, so that an address is looked for as it is written and never read as a pattern.
  const literal = to.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (literal ? text.replace(new RegExp(literal, "giu"), "[address]") : text)
    .split(/(\s+)/)
    .map((word) => (word.includes("@") ? "[address]" : word))
    .join("");
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The app's sender, named "Orbit" when the setting is a bare address. */
export function mailSender(): string | null {
  const configured = process.env.RESEND_FROM_EMAIL?.trim();
  if (!configured) return null;
  return configured.includes("<") ? configured : `Orbit <${configured}>`;
}

/** Where replies go, or null to leave them to the sender's own address. */
export function mailReplyTo(): string | null {
  return process.env.ORBIT_MAIL_REPLY_TO?.trim() || null;
}

/**
 * Whether Orbit can send at all. Check it before starting a run: without it every email in the
 * run is claimed, refused and logged as a failure.
 */
export function mailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim() && mailSender());
}

export function deliverWith(send: ResendSend, pauseMs = BUSY_PAUSE_MS): MailDeliver {
  return async (message) => {
    const failed = (error: string, refused: boolean): MailResult => ({
      ok: false,
      error: withoutAddresses(error, message.to),
      refused,
    });
    const attempt = () =>
      send(
        {
          from: message.from,
          to: message.to,
          subject: message.subject,
          html: message.html,
          text: message.text,
          ...(message.replyTo ? { replyTo: message.replyTo } : {}),
          ...(message.turnOffUrl
            ? {
                headers: {
                  "List-Unsubscribe": `<${message.turnOffUrl}>`,
                  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
                },
              }
            : {}),
        },
        { idempotencyKey: message.key, signal: AbortSignal.timeout(TIMEOUT_MS) }
      );
    try {
      let answer = await attempt();
      if (answer.error?.name === "rate_limit_exceeded") {
        await pause(pauseMs);
        answer = await attempt();
      }
      const { data, error } = answer;
      if (!error) return { ok: true, id: data?.id ?? null };
      // The key was already used for this email with other words, so an earlier try got through.
      if (error.name === "invalid_idempotent_request") return { ok: true, id: null };
      // The SDK passes on whatever JSON came back, so an error from a gateway in front of Resend
      // can have a name Resend doesn't list, or none.
      const refused = Boolean(error.name) && !UNCLEAR.has(error.name) && (error.statusCode ?? 0) < 500;
      return failed(error.message || "Resend gave no reason.", refused);
    } catch (err) {
      return failed(err instanceof Error ? err.message : "Sending threw.", false);
    }
  };
}

export const resendDeliver: MailDeliver = async (message) => {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey || !mailSender()) return { ok: false, error: "Resend is not configured.", refused: true };
  return deliverWith(async (payload, options) => {
    // Loaded on send: the SDK stays off every cold start that sends nothing.
    const { Resend } = await import("resend");
    return new Resend(apiKey).emails.send(payload, options);
  })(message);
};

import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { getDb, isUniqueViolation, rowsOf } from "@/db";
import {
  emailSends,
  gmailConnections,
  type EmailFailureKind,
  type EmailOrigin,
  type EmailProviderId,
  type EmailAttachmentRef,
  type EmailSendRecord,
  type EmailSendStatus,
} from "@/db/schema";
import { logInteractionForUser } from "@/lib/contact-writes";
import {
  EMAIL_LEASE_SECONDS,
  EMAIL_RECIPIENT_DAILY_CAP,
  MAX_EMAIL_ATTEMPTS,
  SCHEDULE_MAX_LEAD_MS,
  SCHEDULE_MIN_LEAD_MS,
  emailBackoffSeconds,
} from "@/lib/email/config";
import { loadAttachmentBytes } from "@/lib/email/attachments";
import { resolveRecipientContacts } from "@/lib/email/contacts";
import { newRfcMessageId } from "@/lib/email/mime";
import { originHooks } from "@/lib/email/origins";
import { providerFor } from "@/lib/email/providers";
import { MailProviderError, type SendResult } from "@/lib/email/providers/types";
import { normalizeRecipients } from "@/lib/email/recipients";
import { countEmailRecipientsToday, resolveSender, type MailboxId } from "@/lib/email/sender";
import { getEntitlements } from "@/lib/entitlements";
import { markOutlookNeedsReauth } from "@/lib/outlook";
import { keepFingerprint } from "@/lib/own-words-store";
import { consumeBucket, isRateLimitedError, RATE_LIMITS } from "@/lib/rate-limit";
import { reportError } from "@/lib/report-error";
import { track } from "@/lib/product-events";
import { eventId } from "@/lib/product-event-ids";

/**
 * The person-to-person email outbox. Every 1:1 send in Orbit — Compose, follow-ups, Chat,
 * approved assistant drafts, recruiter replies — enters through `enqueueEmail` and leaves
 * through `dispatchEmailSend`. Spec: docs/superpowers/specs/2026-09-29-direct-email-design.md.
 *
 * Claim and settle follow `src/lib/connectors/outbox.ts`:
 *   1. A claim is one UPDATE that takes a `queued` row, or a `sending` row whose lease has
 *      lapsed, and stamps `claimed_by` + `lease_until = now() + …` on the DATABASE clock.
 *   2. Every settle write is guarded on `claimed_by`, so a dispatcher whose lease lapsed
 *      mid-send cannot overwrite the one that re-claimed the row.
 *   3. A retry of a send that may have reached the provider looks for its fixed Message-ID
 *      in Sent before sending again, and gives up rather than guess when it can't look. An
 *      attempt that never settled is one of those: its function may have died after the
 *      provider took the email.
 */

export type EnqueueRefusal =
  | "not_connected"
  | "no_send_scope"
  | "needs_reauth"
  | "cap_reached"
  | "rate_limited"
  | "no_recipient"
  | "too_many"
  | "invalid_recipient"
  | "placeholder"
  | "empty_body"
  | "duplicate"
  | "bad_schedule"
  | "too_many_files"
  | "too_large"
  | "blocked_type"
  | "file_missing";

export const ENQUEUE_COPY: Record<EnqueueRefusal, string> = {
  not_connected: "Connect your email to send from your own address",
  no_send_scope: "Allow Orbit to send from your email, then try again",
  needs_reauth: "Your email connection expired — reconnect to send",
  cap_reached: "That's past today's limit of people to email — it resets over the next 24 hours",
  rate_limited: "That's a lot of email in a few minutes — try again shortly",
  no_recipient: "Add at least one recipient",
  too_many: "That's more than 20 recipients — trim the list",
  invalid_recipient: "One of those addresses doesn't look right",
  placeholder: "That's a placeholder address, not a real inbox",
  empty_body: "Write something before sending",
  duplicate: "That message is already on its way",
  bad_schedule: "Pick a time between a minute and 30 days from now",
  too_many_files: "Attach up to 10 files",
  too_large: "Those attachments are too big to send",
  blocked_type: "One of those files can’t be sent by email",
  file_missing: "One of those files isn’t available — attach it again",
};

export type EnqueueInput = {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
  /** The sender's display name. Captured here because the drain has no request to ask Clerk. */
  fromName?: string | null;
  origin: EmailOrigin;
  originRef?: string | null;
  idempotencyKey?: string | null;
  /** 10s for interactive sends (the undo window), 0 for already-confirmed ones. */
  delayMs: number;
  /** Provider thread to reply into (recruiter replies). */
  threadId?: string | null;
  inReplyToRfcId?: string | null;
  /** The Orbit send this replies to (P5), for the thread picker and retries. */
  inReplyToSendId?: string | null;
  /** Skip the lookup when the caller already knows (e.g. a contact-page send). */
  contactIds?: string[];
  /** The person it was written to, for the lookup above. Checked there to be this user's. */
  aboutContactId?: string | null;
  /**
   * False when the caller already charged the burst bucket for a whole batch (recruiter
   * sends): a batch the person approved at once is one action, not twenty. The daily cap
   * still counts every message.
   */
  chargeBurst?: boolean;
  /**
   * Send from this mailbox specifically (Compose's From picker, recruiter replies). Honoured
   * only if it can send; an explicit choice is refused rather than silently swapped.
   */
  provider?: MailboxId;
  /** Already verified by the caller (`verifyAttachmentRefs`). */
  attachments?: EmailAttachmentRef[];
  /** Send at this time instead of after `delayMs` (a scheduled send, P4). */
  sendAt?: Date;
  /** Whether the body is in the person's own words, as `wroteThis` says it. Omitted = not known to be. */
  ownWords?: boolean | null;
};

export type EnqueueResult =
  | { ok: true; id: string; sendAt: Date; to: string[]; provider: EmailProviderId }
  | { ok: false; reason: EnqueueRefusal; message: string };

const refuse = (reason: EnqueueRefusal): EnqueueResult => ({ ok: false, reason, message: ENQUEUE_COPY[reason] });

function cleanSubject(subject: string): string {
  const one = subject.replace(/\s+/g, " ").trim();
  return (one || "(no subject)").slice(0, 200);
}

/**
 * The only way a person-to-person email enters Orbit's outbox. Validates, checks the sender,
 * the burst bucket and the daily cap, then inserts a `queued` row due at now() + delayMs on
 * the database clock. It never sends: `dispatchEmailSend` does, from `after()` or the drain.
 */
export async function enqueueEmail(userId: string, input: EnqueueInput): Promise<EnqueueResult> {
  const bodyText = input.bodyText.replace(/\r\n/g, "\n").trim();
  if (!bodyText) return refuse("empty_body");

  const recipients = normalizeRecipients({ to: input.to, cc: input.cc, bcc: input.bcc });
  if (!recipients.ok) return refuse(recipients.reason);

  const sender = await resolveSender(userId, input.provider ?? null);
  if (!sender.ok) return refuse(sender.reason);
  if (input.provider && sender.provider !== input.provider) return refuse("not_connected");

  if (input.sendAt) {
    const lead = input.sendAt.getTime() - Date.now();
    if (!Number.isFinite(lead) || lead < SCHEDULE_MIN_LEAD_MS || lead > SCHEDULE_MAX_LEAD_MS) {
      return refuse("bad_schedule");
    }
  }

  if (input.chargeBurst !== false) {
    const limited = await chargeEmailBurst(userId);
    if (limited) return limited;
  }

  const [ent, used] = await Promise.all([getEntitlements(userId), countEmailRecipientsToday(userId)]);
  if (used + recipients.all.length > EMAIL_RECIPIENT_DAILY_CAP[ent.plan]) return refuse("cap_reached");

  const about = input.aboutContactId ? { contactId: input.aboutContactId, to: recipients.to } : undefined;
  const contactIds = input.contactIds ?? (await resolveRecipientContacts(userId, recipients.all, about));
  const db = await getDb();
  try {
    const [row] = await db
      .insert(emailSends)
      .values({
        userId,
        provider: sender.provider,
        fromEmail: sender.fromEmail,
        fromName: input.fromName?.trim() || null,
        to: recipients.to,
        cc: recipients.cc,
        bcc: recipients.bcc,
        subject: cleanSubject(input.subject),
        bodyText,
        bodyHtml: input.bodyHtml ?? null,
        contactIds,
        origin: input.origin,
        originRef: input.originRef ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        status: "queued",
        sendAt: input.sendAt ?? sql`now() + (${Math.max(0, input.delayMs) / 1000}::double precision * interval '1 second')`,
        attachments: input.attachments ?? [],
        rfcMessageId: newRfcMessageId(),
        providerThreadId: input.threadId ?? null,
        inReplyToRfcId: input.inReplyToRfcId ?? null,
        inReplyToSendId: input.inReplyToSendId ?? null,
        ownWords: input.ownWords ?? null,
      })
      .returning(); // bare: a field selector breaks over the Db union
    return { ok: true, id: row.id, sendAt: row.sendAt, to: recipients.to, provider: sender.provider };
  } catch (err) {
    if (isUniqueViolation(err)) return refuse("duplicate");
    throw err;
  }
}

/** One unit of the `emailSend` burst bucket; a refusal when the bucket is empty. */
export async function chargeEmailBurst(userId: string): Promise<EnqueueResult | null> {
  try {
    await consumeBucket("emailSend", userId, RATE_LIMITS.emailSend);
    return null;
  } catch (err) {
    if (isRateLimitedError(err)) return refuse("rate_limited");
    throw err;
  }
}

export type CancelResult = "canceled" | "maybe_sent" | "already_sent" | "not_found";

/**
 * Undo. Only a row nobody has claimed yet can be canceled. `maybe_sent` is a row whose earlier
 * attempt may have reached them: it stops, but nothing may say that nothing went out. `forEdit`
 * leaves such a row alone, because its text sent again would be a second copy.
 */
export async function cancelEmailSend(
  userId: string,
  id: string,
  opts: { forEdit?: boolean } = {}
): Promise<CancelResult> {
  const db = await getDb();
  const [canceled] = await db
    .update(emailSends)
    .set({ status: "canceled", updatedAt: new Date() })
    .where(
      and(
        eq(emailSends.id, id),
        eq(emailSends.userId, userId),
        eq(emailSends.status, "queued"),
        opts.forEdit ? sql`${emailSends.failureKind} IS DISTINCT FROM 'ambiguous'` : undefined
      )
    )
    .returning();
  if (canceled) {
    await originHooks(canceled.origin)
      .onCanceled?.(canceled)
      .catch((err) => reportError(err, { where: `email.on-canceled.${canceled.origin}`, userId }));
    return canceled.failureKind === "ambiguous" ? "maybe_sent" : "canceled";
  }
  const existing = await db.query.emailSends.findFirst({
    where: and(eq(emailSends.id, id), eq(emailSends.userId, userId)),
    columns: { status: true, failureKind: true },
  });
  if (!existing) return "not_found";
  if (existing.failureKind === "ambiguous") return "maybe_sent";
  // Idempotent: a second cancel (Undo after Edit already took it off the schedule) is not "sent".
  return existing.status === "canceled" ? "canceled" : "already_sent";
}

/** The outbox's origins as `email_send_failed.kind`. Every origin here is a person's own mail; digests and notices go through Resend elsewhere. */
const EMAIL_FAILED_KIND = {
  compose: "outreach",
  follow_up: "followup",
  chat: "outreach",
  agent: "outreach",
  recruiter: "outreach",
} as const satisfies Record<EmailOrigin, "outreach" | "followup">;

/** Where one of this user's sends stands, for the undo toast's "Sent" confirmation. */
export async function getEmailSendStatus(userId: string, id: string): Promise<EmailSendStatus | null> {
  const db = await getDb();
  const row = await db.query.emailSends.findFirst({
    where: and(eq(emailSends.id, id), eq(emailSends.userId, userId)),
    columns: { status: true },
  });
  return row?.status ?? null;
}

export type DispatchOutcome = "sent" | "retry" | "failed" | "not_due" | "not_claimable";

/** Claim → (Sent check on retries) → send → settle. See the file header for the rules. */
export async function dispatchEmailSend(id: string, opts: { worker?: string } = {}): Promise<DispatchOutcome> {
  const db = await getDb();
  const worker = opts.worker ?? randomUUID();
  // SET reads the row as it was, so `status` in the CASE is what it was claimed from: `sending`
  // is an attempt that never settled. This is the only place that still knows.
  const claimed = rowsOf<{ id: string }>(
    await db.execute(sql`
      UPDATE email_sends
         SET status = 'sending',
             claimed_by = ${worker}::uuid,
             lease_until = now() + (${EMAIL_LEASE_SECONDS}::double precision * interval '1 second'),
             attempts = attempts + 1,
             failure_kind = CASE WHEN status = 'sending' THEN 'ambiguous' ELSE failure_kind END,
             updated_at = now()
       WHERE id = ${id}::uuid
         AND send_at <= now()
         AND (status = 'queued' OR (status = 'sending' AND lease_until < now()))
      RETURNING id
    `)
  )[0];
  if (!claimed) {
    const probe = await db.query.emailSends.findFirst({
      where: eq(emailSends.id, id),
      columns: { status: true, sendAt: true },
    });
    if (probe?.status === "queued" && probe.sendAt.getTime() > Date.now()) return "not_due";
    return "not_claimable";
  }
  const send = (await db.query.emailSends.findFirst({ where: eq(emailSends.id, id) }))!;
  const provider = providerFor(send.provider);

  // A retry whose earlier attempt may have reached the provider: look in Sent first. A
  // definite earlier failure (transient) skips straight to sending when Sent can't be read.
  if (send.attempts > 1) {
    const prior = await provider
      .findSent(send.userId, { rfcMessageId: send.rfcMessageId, subject: send.subject, since: send.createdAt })
      .catch(() => "unknown" as const);
    if (prior && prior !== "unknown") return settleSent(send, worker, prior);
    if (prior === "unknown" && send.failureKind === "ambiguous") {
      return settleFailed(send, worker, "ambiguous", "May have sent — no read access to check Sent");
    }
    // Past the limit only when earlier attempts never settled: each one took its function down
    // with it. Trying again would do the same, on every run, ahead of everyone else's mail.
    if (send.attempts > MAX_EMAIL_ATTEMPTS) {
      return settleFailed(send, worker, "exhausted", "Every attempt was cut off");
    }
  }

  let result: SendResult;
  try {
    // Inside the try: a Blob outage is transient, a vanished file permanent — same as a send.
    const files = send.attachments.length ? await loadAttachmentBytes(send.attachments) : undefined;
    result = await provider.send(
      send.userId,
      {
        from: { name: send.fromName, email: send.fromEmail },
        to: send.to,
        cc: send.cc,
        bcc: send.bcc,
        subject: send.subject,
        bodyText: send.bodyText,
        bodyHtml: send.bodyHtml,
        messageId: send.rfcMessageId,
        inReplyTo: send.inReplyToRfcId,
        references: send.inReplyToRfcId,
        attachments: files,
      },
      { threadId: send.providerThreadId, sendId: send.id }
    );
  } catch (err) {
    const kind = err instanceof MailProviderError ? err.kind : "ambiguous";
    const message = err instanceof Error ? err.message : String(err);
    if (kind === "auth" || kind === "permanent") return settleFailed(send, worker, kind, message);
    if (send.attempts >= MAX_EMAIL_ATTEMPTS) {
      return settleFailed(send, worker, kind === "ambiguous" ? "ambiguous" : "exhausted", message);
    }
    return settleRetry(send, worker, kind === "ambiguous", message);
  }
  return settleSent(send, worker, result);
}

async function settleSent(send: EmailSendRecord, worker: string, result: SendResult): Promise<DispatchOutcome> {
  const db = await getDb();
  const settled = await db
    .update(emailSends)
    .set({
      status: "sent",
      sentAt: new Date(),
      providerMessageId: result.providerMessageId,
      providerThreadId: result.providerThreadId ?? send.providerThreadId,
      claimedBy: null,
      leaseUntil: null,
      lastError: null,
      failureKind: null,
      updatedAt: new Date(),
    })
    .where(and(eq(emailSends.id, send.id), eq(emailSends.claimedBy, worker)))
    .returning();
  const done = settled[0];
  if (!done) return "not_claimable";
  // Only now that it has gone: an undone send never reached anyone.
  if (!done.ownWords) {
    await keepFingerprint(done.userId, done.bodyText, done.ownWords === false).catch((err) =>
      reportError(err, { where: "email.keep-fingerprint", userId: done.userId, level: "warning" })
    );
  }
  const hooks = originHooks(done.origin);
  for (const contactId of done.contactIds) {
    // Logged at send time, never at enqueue: an undone send is not a touch.
    await logInteractionForUser(
      done.userId,
      {
        contactId,
        interactionType: "email",
        direction: "out",
        source: hooks.interactionSource,
        externalId: hooks.interactionExternalId(done, contactId),
        interactionDate: done.sentAt ?? new Date(),
        rawNotes: done.bodyText,
        aiSummary: `Emailed: ${done.subject}`,
        ownWords: done.ownWords ?? false,
      },
      { skipRevalidate: true }
    ).catch((err) => reportError(err, { where: "email.log-interaction", userId: done.userId, level: "warning" }));
  }
  await hooks
    .onSent?.(done)
    .catch((err) => reportError(err, { where: `email.on-sent.${done.origin}`, userId: done.userId }));
  return "sent";
}

async function settleFailed(
  send: EmailSendRecord,
  worker: string,
  kind: EmailFailureKind,
  message: string
): Promise<DispatchOutcome> {
  const db = await getDb();
  const settled = await db
    .update(emailSends)
    .set({
      status: "failed",
      failureKind: kind,
      lastError: message.slice(0, 500),
      claimedBy: null,
      leaseUntil: null,
      updatedAt: new Date(),
    })
    .where(and(eq(emailSends.id, send.id), eq(emailSends.claimedBy, worker)))
    .returning();
  const done = settled[0];
  if (!done) return "not_claimable";
  // The terminal failed state, reached once per row (the claim guard above is what makes it
  // once; the id makes a replay harmless too). Provider and kind are closed enums, never the
  // error text. The demo provider sends nothing, so its "failure" is not a delivery problem.
  if (done.provider !== "demo") {
    track(
      "email_send_failed",
      { provider: done.provider, kind: EMAIL_FAILED_KIND[done.origin] },
      { userId: done.userId, actor: "system", id: eventId("email_send_failed", done.id) }
    );
  }
  if (kind === "auth" && done.provider === "gmail") {
    // A refused token is flagged by `getValidAccessToken`; a 401/403 on the send itself isn't.
    await db
      .update(gmailConnections)
      .set({ status: "needs_reauth", nextSyncAt: null, updatedAt: new Date() })
      .where(eq(gmailConnections.userId, done.userId))
      .catch(() => null);
  }
  if (kind === "auth" && done.provider === "outlook") {
    await markOutlookNeedsReauth(done.userId).catch(() => null);
  }
  await originHooks(done.origin)
    .onFailed?.(done, kind, message)
    .catch((err) => reportError(err, { where: `email.on-failed.${done.origin}`, userId: done.userId }));
  return "failed";
}

async function settleRetry(
  send: EmailSendRecord,
  worker: string,
  ambiguous: boolean,
  message: string
): Promise<DispatchOutcome> {
  const db = await getDb();
  const settled = await db
    .update(emailSends)
    .set({
      status: "queued",
      sendAt: sql`now() + (${emailBackoffSeconds(send.attempts)}::double precision * interval '1 second')`,
      // Once ambiguous, always ambiguous until found in Sent: a later transient failure must
      // not launder it into a blind resend.
      failureKind: ambiguous || send.failureKind === "ambiguous" ? "ambiguous" : null,
      lastError: message.slice(0, 500),
      claimedBy: null,
      leaseUntil: null,
      updatedAt: new Date(),
    })
    .where(and(eq(emailSends.id, send.id), eq(emailSends.claimedBy, worker)))
    .returning();
  return settled.length ? "retry" : "not_claimable";
}

/** Whether `drainEmailSends` would find a row: the same predicate, one cheap read. */
export async function hasDueEmailSends(): Promise<boolean> {
  const db = await getDb();
  return (
    rowsOf(
      await db.execute(sql`
        SELECT 1 FROM email_sends
         WHERE send_at <= now()
           AND (status = 'queued' OR (status = 'sending' AND lease_until < now()))
         LIMIT 1
      `)
    ).length > 0
  );
}

/**
 * The backstop. `after()` dispatches interactive sends; this catches everything it didn't —
 * a recycled function, a retry, a lapsed lease, and (P4) scheduled sends. Runs from the
 * half-hourly tick (`src/lib/schedules.ts`). Rows go oldest-due first, one at a time, within
 * the budget.
 */
export async function drainEmailSends(opts: { budgetMs: number; max: number }) {
  const db = await getDb();
  const deadline = Date.now() + opts.budgetMs;
  const stats = { attempted: 0, sent: 0, retried: 0, failed: 0, skipped: 0 };
  const due = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT id FROM email_sends
       WHERE send_at <= now()
         AND (status = 'queued' OR (status = 'sending' AND lease_until < now()))
       ORDER BY send_at
       LIMIT ${opts.max}
    `)
  );
  for (const { id } of due) {
    // One provider call is capped at 20s (60s for Gmail with files, plus a Blob read); stop while
    // there is room for a typical one — a slow item simply finishes in the next run.
    if (deadline - Date.now() < 30_000) break;
    stats.attempted++;
    const outcome = await dispatchEmailSend(id).catch((err) => {
      reportError(err, { where: "email.drain-item" });
      return "failed" as const;
    });
    if (outcome === "sent") stats.sent++;
    else if (outcome === "retry") stats.retried++;
    else if (outcome === "failed") stats.failed++;
    else stats.skipped++;
  }
  return stats;
}

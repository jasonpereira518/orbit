import { and, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  chatMessages,
  contactIdentities,
  contacts,
  emailSends,
  interactions,
  type EmailAttachmentRef,
  type EmailFailureKind,
  type EmailOrigin,
} from "@/db/schema";
import { cleanMessage, DRAFT_MAX_CHARS } from "@/lib/chat-draft";
import { DEFAULT_SEND_SUBJECT, SEND_SUBJECT_MAX, TOO_LONG_TO_SEND, chatSendExternalId } from "@/lib/chat-send";
import { chatSendTarget } from "@/lib/chat-send-target";
import { hasBlobTokenInEnv } from "@/lib/contact-avatar";
import { clientAvatarUrlSql } from "@/lib/contact-avatar-sql";
import type { ComposeChannel, Written } from "@/lib/compose-text";
import { contactSearchCondition } from "@/lib/contact-search-rank";
import { verifyAttachmentRefs, type AttachmentFailure, type AttachmentInput } from "@/lib/email/attachments";
import { UNDO_DELAY_MS } from "@/lib/email/config";
import { ENQUEUE_COPY, enqueueEmail, type EnqueueRefusal } from "@/lib/email/outbox";
import { normalizeRecipients } from "@/lib/email/recipients";
import {
  listReplyTargets,
  replySubject,
  resolveReplyTarget,
  type ReplyTarget,
  type ResolvedReply,
} from "@/lib/email/reply-targets";
import { isUuid } from "@/lib/ids";
import { channelFromHistory } from "@/lib/message-format";
import { wroteThis } from "@/lib/own-words-store";
import { reportError } from "@/lib/report-error";
import { getSendCapability, resolveSender, type MailboxId, type SendCapability } from "@/lib/email/sender";
import { loadEmailSettings } from "@/lib/email/settings";
import { appendSignature } from "@/lib/email/signature";

/**
 * Compose, request-free: what the composer shows before anything is typed, who a recipient
 * might be, and queuing what was written. The `"use server"` wrappers in
 * `src/actions/email-compose.ts` add auth, the surface gate, and `scheduleDispatch`.
 */

export type ComposeRecipient = {
  email: string;
  contactId: string | null;
  name: string | null;
  avatarUrl: string | null;
};

export type ComposeContext = {
  capability: SendCapability;
  signature: string | null;
  /** Blob storage is configured, so the composer can offer attachments (P4). */
  attachmentsAvailable: boolean;
  /** Conversations this can reply into, newest first (P5). Empty without a contact. */
  replyTargets: ReplyTarget[];
  contact: {
    id: string;
    name: string;
    firstName: string | null;
    avatarUrl: string | null;
    /** Primary email first, then identity emails; lowercased and deduped. */
    emails: string[];
    linkedinUrl: string | null;
    phone: string | null;
    /** Where the two of you last wrote to each other. */
    lastChannel: ComposeChannel | null;
  } | null;
};

/** A contact's addresses: primary email first, then identity emails; lowercased and deduped. */
async function contactAddresses(userId: string, contactId: string, primary: string | null): Promise<string[]> {
  const db = await getDb();
  const identities = await db
    .select({ value: contactIdentities.value })
    .from(contactIdentities)
    .where(
      and(
        eq(contactIdentities.userId, userId),
        eq(contactIdentities.contactId, contactId),
        eq(contactIdentities.kind, "email")
      )
    );
  const emails: string[] = [];
  for (const e of [primary, ...identities.map((i) => i.value)]) {
    const v = e?.trim().toLowerCase();
    if (v && !emails.includes(v)) emails.push(v);
  }
  return emails;
}

/** Null for a contact that isn't this user's. */
export async function getComposeContext(userId: string, contactId: string | null): Promise<ComposeContext | null> {
  const db = await getDb();
  const [capability, { signature }] = await Promise.all([getSendCapability(userId), loadEmailSettings(userId)]);
  const attachmentsAvailable = hasBlobTokenInEnv();
  if (!contactId) return { capability, signature, attachmentsAvailable, replyTargets: [], contact: null };
  const [row] = await db
    .select({
      id: contacts.id,
      fullName: contacts.fullName,
      preferredName: contacts.preferredName,
      firstName: contacts.firstName,
      email: contacts.email,
      linkedinUrl: contacts.linkedinUrl,
      phone: contacts.phone,
      avatarUrl: clientAvatarUrlSql.as("avatar_url"),
    })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)));
  if (!row) return null;
  // Only once the contact is confirmed as this user's.
  const [emails, recent, replyTargets] = await Promise.all([
    contactAddresses(userId, contactId, row.email),
    db
      .select({ type: interactions.interactionType })
      .from(interactions)
      .where(and(eq(interactions.userId, userId), eq(interactions.contactId, contactId)))
      .orderBy(desc(interactions.interactionDate))
      .limit(25),
    listReplyTargets(userId, contactId),
  ]);
  return {
    capability,
    signature,
    attachmentsAvailable,
    replyTargets,
    contact: {
      id: row.id,
      name: row.preferredName || row.fullName,
      firstName: row.firstName,
      avatarUrl: row.avatarUrl,
      emails,
      linkedinUrl: row.linkedinUrl,
      phone: row.phone,
      lastChannel: channelFromHistory(recent.map((r) => r.type)),
    },
  };
}

/** Recipient suggestions: one row per address — a contact's primary email and identity emails. */
export async function searchRecipients(userId: string, q: string, limit = 8): Promise<ComposeRecipient[]> {
  const term = q.trim();
  if (!term) return [];
  const db = await getDb();
  const like = `%${term.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const matched = await db
    .select({
      id: contacts.id,
      fullName: contacts.fullName,
      preferredName: contacts.preferredName,
      email: contacts.email,
      avatarUrl: clientAvatarUrlSql.as("avatar_url"),
    })
    .from(contacts)
    .where(
      and(
        eq(contacts.userId, userId),
        or(contactSearchCondition(term, userId), sql`lower(coalesce(${contacts.email}, '')) like ${like}`)
      )
    )
    .limit(limit);
  const ids = matched.map((m) => m.id);
  const identities = ids.length
    ? await db
        .select({ contactId: contactIdentities.contactId, value: contactIdentities.value })
        .from(contactIdentities)
        .where(
          and(
            eq(contactIdentities.userId, userId),
            eq(contactIdentities.kind, "email"),
            inArray(contactIdentities.contactId, ids)
          )
        )
    : [];
  const out: ComposeRecipient[] = [];
  const seen = new Set<string>();
  for (const m of matched) {
    const addresses = [m.email, ...identities.filter((i) => i.contactId === m.id).map((i) => i.value)];
    for (const a of addresses) {
      const email = a?.trim().toLowerCase();
      if (!email || seen.has(email)) continue;
      seen.add(email);
      out.push({ email, contactId: m.id, name: m.preferredName || m.fullName, avatarUrl: m.avatarUrl });
    }
  }
  return out.slice(0, limit);
}

export type ComposeInput = {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  contactId: string | null;
  fromName: string | null;
  /** Send from this mailbox (the From picker). Omitted = the user's default. */
  provider?: MailboxId;
  /** Uploaded files (pathnames under the user's prefix), verified here before queueing. */
  attachments?: AttachmentInput[];
  /** ISO instant for a scheduled send; omitted = send after the undo window. */
  scheduledFor?: string;
  /** A reply key from ComposeContext.replyTargets or a pending row's replyKey (P5). */
  replyTo?: string;
  /** `follow_up` is honoured only for this contact's own address; omitted = `compose`. */
  origin?: "compose" | "follow_up";
  /** How the body was written. Omitted = nobody can say, so it never counts as their own words. */
  written?: Written;
  /** A draft from this chat answer, for `contactId`. It is held to that answer's own checks. */
  chat?: { messageId: string };
};

export type ComposeResult =
  | { ok: true; sendId: string; sendAt: string; to: string[]; scheduled: boolean }
  | {
      ok: false;
      /** `invalid_input`: the action's shape gate refused the request before anything ran. */
      reason: EnqueueRefusal | "empty_body" | "too_long" | "not_retryable" | "reply_gone" | "invalid_input" | "chat_refused";
      message: string;
    };

const REPLY_GONE = "That conversation isn’t available any more — send it as a new email?";

const ATTACHMENT_REFUSAL: Record<AttachmentFailure["reason"], EnqueueRefusal> = {
  too_many: "too_many_files",
  too_large: "too_large",
  blocked_type: "blocked_type",
  not_found: "file_missing",
};

/**
 * The name a follow-up goes to, or null when it isn't one: the contact has to be this user's,
 * with one of their addresses in To. Sending a follow-up closes that person's reminders, so
 * the client's word isn't enough.
 */
async function followUpName(userId: string, contactId: string | null, to: string[]): Promise<string | null> {
  if (!isUuid(contactId)) return null;
  const recipients = normalizeRecipients({ to });
  if (!recipients.ok) return null;
  const db = await getDb();
  const contact = await db.query.contacts.findFirst({
    where: and(eq(contacts.id, contactId), eq(contacts.userId, userId)),
    columns: { email: true, fullName: true, preferredName: true },
  });
  if (!contact) return null;
  const emails = await contactAddresses(userId, contactId, contact.email);
  return recipients.to.some((a) => emails.includes(a)) ? contact.preferredName || contact.fullName : null;
}

const CHAT_ALREADY_SENT = "This was already sent to them, or is on its way";

/** Why this draft from chat may not be queued, or null when it may. */
async function chatRefusal(userId: string, input: ComposeInput, messageId: string): Promise<string | null> {
  if (input.to.length !== 1 || input.cc.length || input.bcc.length) {
    return "A draft from chat only goes to the person it was written for";
  }
  const target = input.contactId ? await chatSendTarget(userId, messageId, input.contactId) : null;
  if (!target) return "That answer isn’t available any more — copy your message and send it from their page";
  const emails = await contactAddresses(userId, target.id, target.email);
  if (!emails.includes(input.to[0].trim().toLowerCase())) {
    return "Their email address changed since you opened this — close it and open the draft again";
  }
  if (target.sentAt) return CHAT_ALREADY_SENT;
  // A draft Orbit Voice proposed obeys the voice kill switch. Loaded lazily: the voice session
  // module stays out of the static graph of whatever sends mail.
  const { guardVoiceProposal } = await import("@/lib/voice/sessions");
  await guardVoiceProposal(userId, messageId);
  return null;
}

/** Queue a composed email: cleaned, signed, sent after the undo window. */
export async function sendComposed(userId: string, input: ComposeInput): Promise<ComposeResult> {
  const body = cleanMessage(input.body);
  if (!body) return { ok: false, reason: "empty_body", message: ENQUEUE_COPY.empty_body };
  if (Array.from(body).length > DRAFT_MAX_CHARS) {
    return { ok: false, reason: "too_long", message: TOO_LONG_TO_SEND };
  }
  const subject = (cleanMessage(input.subject) ?? "").replace(/\s+/g, " ").trim();
  if (Array.from(subject).length > SEND_SUBJECT_MAX) {
    return { ok: false, reason: "too_long", message: "That subject is too long" };
  }
  let sendAt: Date | undefined;
  if (input.scheduledFor) {
    sendAt = new Date(input.scheduledFor);
    if (Number.isNaN(sendAt.getTime())) return { ok: false, reason: "bad_schedule", message: ENQUEUE_COPY.bad_schedule };
  }
  const { chat } = input;
  if (chat) {
    const message = await chatRefusal(userId, input, chat.messageId);
    if (message) return { ok: false, reason: "chat_refused", message };
  }
  let reply: ResolvedReply | null = null;
  if (input.replyTo) {
    reply = await resolveReplyTarget(userId, input.replyTo);
    if (!reply) return { ok: false, reason: "reply_gone", message: REPLY_GONE };
  }
  // Files and threads depend on the mailbox this send will actually use (Outlook takes ~3 MB,
  // 2 MB for a reply; a Gmail thread id is only valid inside its own mailbox).
  let refs: EmailAttachmentRef[] = [];
  let threadId: string | null = null;
  if (input.attachments?.length || reply) {
    const sender = await resolveSender(userId, input.provider ?? null);
    if (!sender.ok) return { ok: false, reason: sender.reason, message: ENQUEUE_COPY[sender.reason] };
    if (input.attachments?.length) {
      const verified = await verifyAttachmentRefs(userId, input.attachments, sender.provider, { reply: Boolean(reply) });
      if (!verified.ok) return { ok: false, reason: ATTACHMENT_REFUSAL[verified.reason], message: verified.message };
      refs = verified.refs;
    }
    if (reply?.thread && reply.thread.provider === sender.provider && reply.thread.email === sender.fromEmail) {
      threadId = reply.thread.threadId;
    }
  }
  const { signature } = await loadEmailSettings(userId);
  const followUp = !chat && input.origin === "follow_up" ? await followUpName(userId, input.contactId, input.to) : null;
  // Asked while it is known how this was written, and never worth losing the send over.
  const ownWords = await wroteThis(userId, body, input.written).catch((err) => {
    reportError(err, { where: "email.own-words", userId, level: "warning" });
    return null;
  });
  const queued = await enqueueEmail(userId, {
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    subject: reply
      ? replySubject(reply.subject)
      : subject || (chat ? DEFAULT_SEND_SUBJECT : followUp ? `Following up · ${followUp}` : ""),
    bodyText: appendSignature(body, signature),
    inReplyToRfcId: reply?.rfcMessageId ?? null,
    inReplyToSendId: reply?.inReplyToSendId ?? null,
    threadId,
    fromName: input.fromName,
    origin: chat ? "chat" : followUp ? "follow_up" : "compose",
    originRef: chat ? chat.messageId : input.contactId,
    // Keyed as chat's own send is, so neither path can mail the same draft to them twice.
    ...(chat && input.contactId
      ? { idempotencyKey: chatSendExternalId(chat.messageId, input.contactId), contactIds: [input.contactId] }
      : {}),
    aboutContactId: input.contactId,
    provider: input.provider,
    delayMs: UNDO_DELAY_MS,
    sendAt,
    attachments: refs,
    ownWords,
  });
  if (!queued.ok) {
    return chat && queued.reason === "duplicate" ? { ok: false, reason: "chat_refused", message: CHAT_ALREADY_SENT } : queued;
  }
  return { ok: true, sendId: queued.id, sendAt: queued.sendAt.toISOString(), to: queued.to, scheduled: Boolean(sendAt) };
}

export type PendingSend = {
  id: string;
  status: "queued" | "sending" | "failed";
  subject: string;
  to: string[];
  sendAt: string;
  failureKind: EmailFailureKind | null;
  origin: EmailOrigin;
  /** The chat answer this was drafted in, while there still is one. */
  chatMessageId: string | null;
  bodyText: string;
  /** Set when this is a scheduled send (P4), not one waiting out its undo window or for a retry. */
  scheduledFor: string | null;
  /** An attempt failed and Orbit will try again. `failureKind` is `ambiguous` if it may have arrived. */
  retrying: boolean;
  attachments: { filename: string; size: number; pathname: string }[];
  /** Edit keeps the reply: resolves to this row's own reply fields (P5). */
  replyKey: string | null;
};

/** Failed sends these surfaces can resend; agent and recruiter failures are handled on their own screens. */
const RETRYABLE_ORIGINS: ReadonlySet<EmailOrigin> = new Set(["compose", "follow_up", "chat"]);

/**
 * What's waiting or went wrong for this contact — the outbox rows the timeline doesn't show:
 * queued and in-flight sends, and failures from the last 7 days that nobody dismissed.
 */
export async function listContactPendingSends(userId: string, contactId: string): Promise<PendingSend[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(emailSends)
    .where(
      and(
        eq(emailSends.userId, userId),
        sql`${emailSends.contactIds} @> ${JSON.stringify([contactId])}::jsonb`,
        or(
          inArray(emailSends.status, ["queued", "sending"]),
          and(
            eq(emailSends.status, "failed"),
            isNull(emailSends.dismissedAt),
            gte(emailSends.updatedAt, sql`now() - interval '7 days'`)
          )
        )
      )
    )
    .orderBy(desc(emailSends.createdAt))
    .limit(10);
  // An answer can be gone before its email is (a temporary chat is, once left), and a send tied to
  // one that is gone is refused.
  const answerIds = rows.flatMap((r) => (r.origin === "chat" && isUuid(r.originRef) ? [r.originRef] : []));
  const answers = answerIds.length
    ? await db.query.chatMessages.findMany({
        where: and(eq(chatMessages.userId, userId), inArray(chatMessages.id, answerIds)),
        columns: { id: true },
      })
    : [];
  return rows.map((r) => ({
    id: r.id,
    status: r.status as PendingSend["status"],
    subject: r.subject,
    to: r.to,
    sendAt: r.sendAt.toISOString(),
    failureKind: r.failureKind,
    origin: r.origin,
    chatMessageId: answers.find((a) => a.id === r.originRef)?.id ?? null,
    bodyText: r.bodyText,
    scheduledFor:
      r.status === "queued" && r.attempts === 0 && r.sendAt.getTime() > r.createdAt.getTime() + UNDO_DELAY_MS + 5_000
        ? r.sendAt.toISOString()
        : null,
    retrying: r.status === "queued" && r.attempts > 0,
    attachments: r.attachments.map((a) => ({ filename: a.filename, size: a.size, pathname: a.blobKey })),
    replyKey: r.inReplyToRfcId ? `copy:${r.id}` : null,
  }));
}

/**
 * Send a definitely-failed email again, as a fresh row with its own undo window. The old row
 * is dismissed. Its idempotency key is reusable: a failed, non-ambiguous row no longer holds it.
 */
export async function retryFailedSend(userId: string, sendId: string, fromName: string | null): Promise<ComposeResult> {
  const db = await getDb();
  const old = await db.query.emailSends.findFirst({
    where: and(eq(emailSends.id, sendId), eq(emailSends.userId, userId)),
  });
  if (!old || old.status !== "failed" || old.dismissedAt) {
    return { ok: false, reason: "not_retryable", message: "That email isn’t waiting to be retried" };
  }
  if (old.failureKind === "ambiguous") {
    return { ok: false, reason: "not_retryable", message: "That may have sent — check your Sent folder first" };
  }
  if (!RETRYABLE_ORIGINS.has(old.origin)) {
    return { ok: false, reason: "not_retryable", message: "Retry that from where you sent it" };
  }
  // From the mailbox it was written in or not at all: `enqueueEmail` falls back to another one,
  // and a reply's thread only exists in its own.
  const provider = old.provider === "demo" ? undefined : old.provider;
  const sender = await resolveSender(userId, provider);
  if (!sender.ok || sender.provider !== old.provider || sender.fromEmail.toLowerCase() !== old.fromEmail.toLowerCase()) {
    return { ok: false, reason: "not_connected", message: `Reconnect ${old.fromEmail} to send that again` };
  }
  const queued = await enqueueEmail(userId, {
    provider,
    to: old.to,
    cc: old.cc,
    bcc: old.bcc,
    subject: old.subject,
    bodyText: old.bodyText,
    fromName: fromName ?? old.fromName,
    origin: old.origin,
    originRef: old.originRef,
    idempotencyKey: old.idempotencyKey,
    contactIds: old.contactIds,
    threadId: old.providerThreadId,
    inReplyToRfcId: old.inReplyToRfcId,
    inReplyToSendId: old.inReplyToSendId,
    attachments: old.attachments,
    ownWords: old.ownWords,
    delayMs: UNDO_DELAY_MS,
  });
  if (!queued.ok) return queued;
  await db.update(emailSends).set({ dismissedAt: new Date() }).where(eq(emailSends.id, old.id));
  return { ok: true, sendId: queued.id, sendAt: queued.sendAt.toISOString(), to: queued.to, scheduled: false };
}

/** Hide a failed send from the contact page and the account alert. Only its owner can. */
export async function dismissFailedSend(userId: string, sendId: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .update(emailSends)
    .set({ dismissedAt: new Date() })
    .where(and(eq(emailSends.id, sendId), eq(emailSends.userId, userId), eq(emailSends.status, "failed")))
    .returning();
  return rows.length > 0;
}

"use server";

/**
 * Send a chat draft from the user's own Gmail.
 *
 * Outbound and irreversible, so it is built to the rule at the top of `src/lib/mcp/server.ts`:
 * an agent composes, a human sends. The model wrote the draft and nothing else. This is a
 * Clerk-authed action reached only from a person's own confirmation of From, To, Subject and the
 * final body. It takes NO recipient from the client: the address is the contact record's, and
 * the contact must be one this message actually recommended (`chatSendTarget`, which the
 * composer's send of a chat draft is held to as well, in `sendComposed`). The client's
 * `shownTo` is only compared, so a contact whose address changed after the card rendered is
 * refused rather than mailed at the new one unseen.
 *
 * The send goes through the email outbox (`src/lib/email/outbox.ts`) with a 10-second undo
 * window. Its idempotency key is the same `chat-send:<message>:<contact>` key the interaction
 * is logged under, so a second click is refused while the first is queued or sent, and the
 * card's "already sent" lookup in `src/actions/chat.ts` keeps working unchanged. Ambiguous
 * provider outcomes are the outbox's to handle: it checks Sent before any retry and never
 * resends blind.
 */

import { getCurrentUserProfile } from "@/lib/auth";
import { requireUserForSurface } from "@/lib/plan-guards";
import { parseInput } from "@/lib/action";
import { chatSendInputSchema } from "@/lib/email/action-input";
import { chatSendTarget } from "@/lib/chat-send-target";
import { UNDO_DELAY_MS } from "@/lib/email/config";
import { ENQUEUE_COPY, enqueueEmail, type EnqueueRefusal } from "@/lib/email/outbox";
import { scheduleDispatch } from "@/lib/email/schedule";
import { getSendCapability, type MailboxId, type SendBlockReason } from "@/lib/email/sender";
import {
  DEFAULT_SEND_SUBJECT,
  checkContent,
  checkRecipient,
  chatSendExternalId,
  TOO_LONG_TO_SEND,
} from "@/lib/chat-send";

export type ChatSendReason =
  | "not_connected"
  | "needs_reconnect"
  | "missing_scope"
  | "no_email"
  | "invalid_recipient"
  | "placeholder"
  | "changed_recipient"
  | "already_sent"
  | "invalid"
  | "rate_limited"
  | "cap_reached";

export type ChatSendResult =
  | { ok: true; sendId: string; sendAt: string; to: string }
  | { ok: false; reason: ChatSendReason; message: string };

const COPY: Record<ChatSendReason, string> = {
  not_connected: "Connect your email to send from your own address.",
  needs_reconnect: "Your email needs to be reconnected before it can send.",
  missing_scope: "Orbit doesn’t have permission to send from your email yet.",
  no_email: "There’s no email address on this contact yet.",
  invalid_recipient: "The email address on this contact doesn’t look like a single valid address, so nothing was sent.",
  placeholder: "That’s a placeholder address, so there’s no real inbox to send to.",
  changed_recipient: "This contact’s email changed since you opened this. Reopen the draft to see where it will go.",
  already_sent: "This message was already sent to them.",
  invalid: "That message can’t be sent as written.",
  rate_limited: "You’re sending quickly — wait a few minutes and try again.",
  cap_reached: ENQUEUE_COPY.cap_reached,
};

const CHAT_REASON_FOR: Record<EnqueueRefusal, ChatSendReason> = {
  not_connected: "not_connected",
  no_send_scope: "missing_scope",
  needs_reauth: "needs_reconnect",
  cap_reached: "cap_reached",
  rate_limited: "rate_limited",
  duplicate: "already_sent",
  no_recipient: "no_email",
  too_many: "invalid_recipient",
  invalid_recipient: "invalid_recipient",
  placeholder: "placeholder",
  empty_body: "invalid",
  // Chat never schedules or attaches.
  bad_schedule: "invalid",
  too_many_files: "invalid",
  too_large: "invalid",
  blocked_type: "invalid",
  file_missing: "invalid",
};

const fail = (reason: ChatSendReason): { ok: false; reason: ChatSendReason; message: string } => ({
  ok: false,
  reason,
  message: COPY[reason],
});

export type ChatSendContext = {
  /**
   * The mailbox this send would leave from (Gmail or Outlook — whichever `resolveSender`
   * picks), or why nothing can send right now and which mailbox to fix.
   */
  identity: {
    canSend: boolean;
    sendingAs: string | null;
    displayName: string | null;
    block: { reason: SendBlockReason | "cap_reached"; provider: MailboxId | null } | null;
    outlookAvailable: boolean;
  };
  contactName: string;
  /** The address the message will go to, or null when there is none worth showing. */
  to: string | null;
  /** Why it cannot go to that address, when it cannot. */
  recipientProblem: "no_email" | "invalid_recipient" | "placeholder" | null;
  defaultSubject: string;
  alreadySent: { at: string; to: string | null } | null;
};

/** Where a spoken "send it" would go, and which mailbox it would leave from. Read-only. */
export async function getChatSendContext(messageId: string, contactId: string): Promise<ChatSendContext | null> {
  const userId = await requireUserForSurface("page.chat");
  const contact = await chatSendTarget(userId, messageId, contactId);
  if (!contact) return null;
  const [capability, profile] = await Promise.all([
    getSendCapability(userId),
    getCurrentUserProfile().catch(() => null),
  ]);
  const check = checkRecipient(contact.email);
  return {
    identity: {
      canSend: capability.ok,
      sendingAs: capability.ok ? capability.fromEmail : null,
      displayName: profile?.name?.trim() || null,
      block: capability.ok ? null : { reason: capability.reason, provider: capability.provider },
      outlookAvailable: capability.outlookAvailable,
    },
    contactName: contact.name,
    to: check.ok ? check.email : (contact.email?.trim() || null),
    recipientProblem: check.ok ? null : check.reason,
    defaultSubject: DEFAULT_SEND_SUBJECT,
    alreadySent: contact.sentAt ? { at: contact.sentAt.toISOString(), to: check.ok ? check.email : null } : null,
  };
}

export async function sendChatDraftViaGmail(input: {
  messageId: string;
  contactId: string;
  subject?: string | null;
  body: string;
  /** The address `getChatSendContext` gave. Compared only; it is never where the mail goes. */
  shownTo: string;
}): Promise<ChatSendResult> {
  // The shape first, before the session, the send capability or the outbox: a malformed post
  // is "can't be sent as written", the same answer an unusable draft gets.
  const parsed = parseInput(chatSendInputSchema, input, "chat-send.sendChatDraftViaGmail");
  if (!parsed.ok) return fail("invalid");
  input = parsed.value;
  const userId = await requireUserForSurface("page.chat");
  const contact = await chatSendTarget(userId, input.messageId, input.contactId);
  if (!contact) return fail("invalid");
  // A draft Orbit Voice proposed obeys the voice kill switch, as its card's commit already does.
  // Loaded lazily: the voice session module must stay out of this action's static graph.
  const { guardVoiceProposal } = await import("@/lib/voice/sessions");
  await guardVoiceProposal(userId, input.messageId);
  const recipient = checkRecipient(contact.email);
  if (!recipient.ok) return fail(recipient.reason === "placeholder" ? "placeholder" : recipient.reason);
  if (recipient.email.toLowerCase() !== (input.shownTo ?? "").trim().toLowerCase()) return fail("changed_recipient");
  const content = checkContent({ subject: input.subject, body: input.body });
  if (!content.ok) return { ...fail("invalid"), ...(content.reason === "body_too_long" ? { message: TOO_LONG_TO_SEND } : {}) };

  const profile = await getCurrentUserProfile().catch(() => null);
  const queued = await enqueueEmail(userId, {
    to: [recipient.email],
    subject: content.subject,
    bodyText: content.body,
    fromName: profile?.name?.trim() || null,
    origin: "chat",
    originRef: input.messageId,
    idempotencyKey: chatSendExternalId(input.messageId, input.contactId),
    contactIds: [input.contactId],
    delayMs: UNDO_DELAY_MS,
  });
  if (!queued.ok) return fail(CHAT_REASON_FOR[queued.reason]);
  scheduleDispatch(queued.id, queued.sendAt);
  return { ok: true, sendId: queued.id, sendAt: queued.sendAt.toISOString(), to: recipient.email };
}

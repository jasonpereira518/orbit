import type { EmailSendRecord } from "@/db/schema";
import { reopenProposedEmails } from "@/lib/chat-send-target";
import { registerOriginHooks } from "@/lib/email/origins";
import { clearContactFollowUpForUser } from "@/lib/reminder-writes";

/**
 * The email isn't going after all, so the card that proposed it waits again. Not when it may have
 * gone out: that one still holds its key, and the card could only offer a send that is refused.
 */
async function reopenCards(send: EmailSendRecord) {
  if (!send.originRef || send.failureKind === "ambiguous") return;
  for (const contactId of send.contactIds) await reopenProposedEmails(send.userId, send.originRef, contactId);
}

// Chat's "already sent" badge reads interactions by this exact key (`src/actions/chat.ts`),
// so the interaction reuses the idempotency key rather than the generic email-send id.
registerOriginHooks("chat", {
  interactionExternalId: (send, contactId) => send.idempotencyKey ?? `email-send:${send.id}:${contactId}`,
  async onSent(send) {
    // Emailing someone from Chat answers their follow-up, as it did before the outbox.
    for (const contactId of send.contactIds) await clearContactFollowUpForUser(send.userId, contactId);
  },
  onFailed: reopenCards,
  onCanceled: reopenCards,
});

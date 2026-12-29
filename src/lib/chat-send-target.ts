import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { chatMessages, contacts, emailSends, interactions } from "@/db/schema";
import { draftContactIdsIn } from "@/lib/chat-draft-block";
import { chatSendExternalId, isUuid } from "@/lib/chat-send";

/**
 * The person an answer's draft was written for, loaded by the user's own ids, with when it went
 * to them (or is due to).
 *
 * Both halves are checked: the message must be this user's and must have RECOMMENDED this
 * contact, and the contact must be this user's. A forged `contactId` therefore reaches nobody,
 * and neither does a real message id paired with someone the answer never named.
 */
export async function chatSendTarget(
  userId: string,
  messageId: string,
  contactId: string
): Promise<{ id: string; name: string; email: string | null; sentAt: Date | null } | null> {
  if (!isUuid(messageId) || !isUuid(contactId)) return null;
  const db = await getDb();
  const message = await db.query.chatMessages.findFirst({
    where: and(eq(chatMessages.id, messageId), eq(chatMessages.userId, userId), eq(chatMessages.role, "assistant")),
    columns: { id: true, content: true, recommendations: true, proposedActions: true },
  });
  if (!message) return null;
  // A person the answer recommended, one its `draft_email` card names (@/lib/tools/
  // chat-writes-features), or the addressee of an editable draft block in its text
  // (@/lib/chat-draft-block).
  const recommended = (message.recommendations ?? []).some((r) => r.contact_id === contactId);
  const drafted = (message.proposedActions ?? []).some(
    (a) => a.args.tool === "draft_email" && a.args.input?.contactId === contactId
  );
  const written = draftContactIdsIn(message.content ?? "").includes(contactId.toLowerCase());
  if (!recommended && !drafted && !written) return null;
  const contact = await db.query.contacts.findFirst({
    where: and(eq(contacts.id, contactId), eq(contacts.userId, userId)),
    columns: { id: true, fullName: true, preferredName: true, email: true },
  });
  if (!contact) return null;
  const key = chatSendExternalId(messageId, contactId);
  const [logged, pending] = await Promise.all([
    db.query.interactions.findFirst({
      where: and(eq(interactions.userId, userId), eq(interactions.externalId, key)),
      columns: { interactionDate: true },
    }),
    // A send still inside its undo window, or mid-flight, has no interaction yet.
    db.query.emailSends.findFirst({
      where: and(
        eq(emailSends.userId, userId),
        eq(emailSends.idempotencyKey, key),
        inArray(emailSends.status, ["queued", "sending"])
      ),
      columns: { sendAt: true },
    }),
  ]);
  return {
    id: contact.id,
    name: contact.preferredName || contact.fullName,
    email: contact.email,
    sentAt: logged?.interactionDate ?? pending?.sendAt ?? null,
  };
}

/**
 * An answer's email to this person isn't going out: its `draft_email` card, if it says done or was
 * left halfway there, waits again. The record of a send names the person and not the card, so
 * without `actionId` every one of theirs does. One UPDATE over the stored array and no read first,
 * so nothing done to another card in the same moment is written over.
 */
export async function reopenProposedEmails(userId: string, messageId: string, contactId: string, actionId?: string): Promise<void> {
  if (!isUuid(messageId)) return;
  const card = { id: actionId, args: { tool: "draft_email", input: { contactId } } };
  const db = await getDb();
  await db
    .update(chatMessages)
    .set({
      proposedActions: sql`(
        SELECT jsonb_agg(
                 CASE WHEN a.card @> ${JSON.stringify(card)}::jsonb AND a.card->>'status' IN ('done', 'committing')
                      THEN jsonb_set(a.card, '{status}', '"proposed"') ELSE a.card END
                 ORDER BY a.n)
          FROM jsonb_array_elements(${chatMessages.proposedActions}) WITH ORDINALITY AS a(card, n))`,
    })
    .where(
      and(
        eq(chatMessages.id, messageId),
        eq(chatMessages.userId, userId),
        sql`${chatMessages.proposedActions} @> ${JSON.stringify([card])}::jsonb`
      )
    );
}

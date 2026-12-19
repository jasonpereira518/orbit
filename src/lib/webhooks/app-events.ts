/**
 * Outbound webhook events raised by Orbit's own write paths.
 *
 * `contact.created`, `contact.updated` and `interaction.created` used to fire only when the
 * write came through the public API (`/api/v1/*`), so a contact added in the app, by a capture,
 * from the extension or by chat never reached a Zap. They are now raised by the shared writers
 * in `@/lib/contact-writes`, which every one of those paths goes through:
 *
 * - `contact.created`: `createContactForUser`, for a contact that is actually new (a create
 *   that lost an identifier race and was folded into an existing contact raises nothing).
 * - `contact.updated`: `updateContactForUser`, only when one of the fields the payload carries
 *   (name, company, title, email, location, LinkedIn) actually changed.
 * - `interaction.created`: `logInteractionForUser`, one event per logged interaction.
 *
 * Bulk paths are deliberately left out: imports (`createContactsBulkForUser`) and synced
 * calendar and email activity (`ingestEvents`). An 800-person LinkedIn import that fanned out to
 * 800 deliveries would take the drain more than a day to clear at five per endpoint per pass,
 * holding every other event for that endpoint behind it, and would spend the receiver's Zap
 * quota on a single click. The public events endpoint keeps its one summary event per batch.
 *
 * Every function here never throws: a webhook is a side effect of the user's write, and
 * failing to queue one must not fail the write (see `enqueueWebhookEvent`).
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts, webhookEndpoints } from "@/db/schema";
import { publicContact, publicContactChanged, type PublicContact, type PublicContactRow } from "@/lib/api/public-contact";
import { isTourExampleSource } from "@/lib/onboarding-examples/marker";
import { reportError } from "@/lib/report-error";
import { enqueueWebhookEvent } from "@/lib/webhooks/dispatch";
import type { WebhookEventType } from "@/lib/webhooks/sign";

/** Whether any active endpoint of this account listens for `type`. One indexed read. */
export async function hasWebhookSubscriber(userId: string, type: WebhookEventType): Promise<boolean> {
  try {
    const db = await getDb();
    const endpoints = await db.query.webhookEndpoints.findMany({
      where: and(eq(webhookEndpoints.userId, userId), eq(webhookEndpoints.status, "active")),
      columns: { eventTypes: true },
    });
    return endpoints.some((e) => (e.eventTypes ?? []).includes(type));
  } catch (err) {
    reportError(err, { where: "job.webhooks.subscribers", userId, extra: { type } });
    return false;
  }
}

/** `contact.created` for a contact a single write just added. */
export async function emitContactCreated(
  userId: string,
  contact: PublicContactRow & { source?: string | null }
): Promise<void> {
  // The guided tour's example people are props, not people the account added.
  if (isTourExampleSource(contact.source)) return;
  await enqueueWebhookEvent(userId, "contact.created", publicContact(contact));
}

/**
 * The contact as a `contact.updated` payload would show it now, read only when an endpoint is
 * listening, so the comparison after the write costs nothing for everyone else.
 */
export async function readContactBeforeUpdate(userId: string, contactId: string): Promise<PublicContact | null> {
  if (!(await hasWebhookSubscriber(userId, "contact.updated"))) return null;
  try {
    const db = await getDb();
    const [row] = await db
      .select({
        id: contacts.id,
        fullName: contacts.fullName,
        company: contacts.company,
        title: contacts.title,
        email: contacts.email,
        location: contacts.location,
        linkedinUrl: contacts.linkedinUrl,
        closenessTier: contacts.closenessTier,
        lastInteractionAt: contacts.lastInteractionAt,
      })
      .from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.userId, userId)))
      .limit(1);
    return row ? publicContact(row) : null;
  } catch (err) {
    reportError(err, { where: "job.webhooks.contact-before", userId });
    return null;
  }
}

/** `contact.updated` when the write changed something the payload carries. */
export async function emitContactUpdated(userId: string, before: PublicContact, after: PublicContactRow): Promise<void> {
  const now = publicContact(after);
  if (!publicContactChanged(before, now)) return;
  await enqueueWebhookEvent(userId, "contact.updated", now);
}

/**
 * `interaction.created` for one logged interaction. The first four fields are the summary the
 * public events endpoint sends per batch, so a Zap built on either reads the same keys; the
 * `interaction` object adds which one it was. Never the note's text: that stays in Orbit.
 */
export async function emitInteractionCreated(
  userId: string,
  row: { id: string; contactId: string; interactionType: string; interactionDate: Date; source?: string | null }
): Promise<void> {
  await enqueueWebhookEvent(userId, "interaction.created", {
    interactionsLogged: 1,
    contactsCreated: 0,
    contactsMatched: 1,
    source: row.source || "app",
    interaction: {
      id: row.id,
      contactId: row.contactId,
      type: row.interactionType,
      occurredAt: row.interactionDate.toISOString(),
    },
  });
}

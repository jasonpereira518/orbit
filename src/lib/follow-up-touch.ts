/**
 * "Mark as sent": LinkedIn and texts can't be sent from Orbit, so the person sends the message
 * themselves and says so. That closes what a send closes, and one Undo puts all of it back.
 *
 * Request-free functions that take `userId`, so the smoke can drive them. The actions
 * (`completeFollowUpWithTouch`, `undoFollowUpTouchAction`) gate, check input and revalidate.
 */
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { contacts, interactions, reminders } from "@/db/schema";
import { chatSendExternalId } from "@/lib/chat-send";
import { chatSendTarget } from "@/lib/chat-send-target";
import type { Written } from "@/lib/compose-text";
import { deleteInteractionForUser, logInteractionForUser } from "@/lib/contact-writes";
import { noteMessageLeft } from "@/lib/own-words-store";
import {
  markContactReachedOutForUser,
  undoContactReachedOutForUser,
  type ReachedOut,
} from "@/lib/radar/actions-core";
import type { FollowUpTouchChannel } from "@/lib/reminder-input";
import {
  clearContactFollowUpForUser,
  undoClearContactFollowUpForUser,
  type ClearFollowUpSnapshot,
} from "@/lib/reminder-writes";

/** The `source` of a logged touch. */
const TOUCH_SOURCE = "follow_up";
/** A chat draft's email marked as sent is logged as chat's own send, so its answer shows it. */
const CHAT_SOURCE = "chat_send";

/** What one "Mark as sent" changed, so an Undo can put exactly that back. */
export type TouchSnapshot = {
  interactionId: string;
  /** The contact's `last_interaction_at` before the message was logged. Not always a logged touch. */
  previousLastInteractionAt: string | null;
  reachedOut: ReachedOut;
  cleared: ClearFollowUpSnapshot;
};

/** Log a touch and clear the due follow-up (used after send / mark sent). */
export async function completeTouchForUser(
  userId: string,
  contactId: string,
  {
    channel,
    notes,
    written,
    chatMessageId,
  }: { channel: FollowUpTouchChannel; notes?: string; written?: Written; chatMessageId?: string }
): Promise<{ remindersClosed: number; snapshot: TouchSnapshot }> {
  const db = await getDb();
  // Read before logging overwrites it. No such contact: `logInteractionForUser` refuses below.
  const before = await db.query.contacts.findFirst({
    where: and(eq(contacts.id, contactId), eq(contacts.userId, userId)),
    columns: { lastInteractionAt: true },
  });
  // Chat logs "you talked today" with no text, so there is nothing to judge.
  const ownWords = notes ? await noteMessageLeft(userId, notes, written) : false;
  // Only the email is the answer's draft, and only while nothing has sent or queued it.
  const chat = channel === "email" && chatMessageId ? await chatSendTarget(userId, chatMessageId, contactId) : null;
  const claim = chat && !chat.sentAt ? chatSendExternalId(chatMessageId!, contactId) : null;
  // Stamped before the touch is logged, so the card's acted_at never postdates it.
  const at = new Date();
  const logged = await logInteractionForUser(
    userId,
    {
      contactId,
      interactionType: channel,
      source: claim ? CHAT_SOURCE : TOUCH_SOURCE,
      externalId: claim ?? undefined,
      // Orbit only ever logs a follow-up the user sent, so this is always outbound. Set
      // explicitly rather than left NULL: NULL means "sender unknown" and would push the
      // contact onto the legacy volume fallback in constellation eligibility.
      // Orbit only ever logs a follow-up the user sent, so this is always outbound — on every
      // channel, not just LinkedIn.
      //
      // This used to set it for `linkedin_message` alone, for a reason that turns out to apply
      // only there: NULL means "sender unknown", which pushes a contact onto the legacy volume
      // fallback in constellation eligibility. Since Oct 2026 those counts cover email and chat
      // messages too (`constellationSignalAggregates` in `closeness-cohort.ts`), so recording
      // `out` here is what makes a sent follow-up count as the outbound half of an exchange —
      // correctly. A call row is a meeting there; its direction is still invisible.
      //
      // Recording it for every channel is what makes "waiting on a reply" possible at all: the
      // job seeker's follow-ups are emails, and an email touch that recorded no direction was
      // indistinguishable from a note someone typed about a conversation they had. See
      // `@/lib/awaiting-reply`.
      direction: "out",
      rawNotes: notes,
      ownWords,
      aiSummary:
        channel === "email"
          ? "Sent follow-up email"
          : channel === "linkedin_message"
            ? "Sent LinkedIn follow-up"
            : "Completed follow-up",
    },
    { skipRevalidate: true }
  );
  // A message sent outside Orbit (LinkedIn has no send API) answers Radar like an email
  // sent from it: the card closes and a congratulations nudge retires.
  const reachedOut = await markContactReachedOutForUser(userId, contactId, at);
  const { remindersClosed, snapshot: cleared } = await clearContactFollowUpForUser(userId, contactId, "touch");
  return {
    remindersClosed,
    snapshot: {
      interactionId: logged.id,
      previousLastInteractionAt: before?.lastInteractionAt?.toISOString() ?? null,
      reachedOut,
      cleared,
    },
  };
}

/**
 * Reverse a `completeTouchForUser`. The snapshot comes back from the client, so every id in it
 * is matched against this user's rows for this contact, and anything else is left alone.
 */
export async function undoTouchForUser(userId: string, s: TouchSnapshot): Promise<{ restored: boolean }> {
  const db = await getDb();
  const { contactId } = s.cleared;
  // The logged message is the proof this mark still stands. It is checked first and deleted
  // last: a second Undo finds it gone and touches nothing, however the contact has moved on,
  // and one that failed halfway can be pressed again.
  const logged = await db.query.interactions.findFirst({
    where: and(
      eq(interactions.id, s.interactionId),
      eq(interactions.userId, userId),
      eq(interactions.contactId, contactId),
      inArray(interactions.source, [TOUCH_SOURCE, CHAT_SOURCE])
    ),
    columns: { id: true },
  });
  if (!logged) return { restored: false };

  const theirs = await db.query.reminders.findMany({
    where: and(
      eq(reminders.userId, userId),
      eq(reminders.contactId, contactId),
      inArray(reminders.id, s.cleared.completions.map((c) => c.reminderId))
    ),
    columns: { id: true },
  });
  const reopenable = new Set(theirs.map((r) => r.id));

  await undoContactReachedOutForUser(userId, contactId, s.reachedOut);
  await undoClearContactFollowUpForUser(userId, {
    ...s.cleared,
    completions: s.cleared.completions.filter(
      (c) => reopenable.has(c.reminderId) && (!c.clearedFollowUp || c.clearedFollowUp.contactId === contactId)
    ),
  });
  // From the client: a last touch that hasn't happened yet isn't one this mark overwrote.
  const previous = s.previousLastInteractionAt ? new Date(s.previousLastInteractionAt) : null;
  await deleteInteractionForUser(userId, logged.id, {
    skipRevalidate: true,
    previousLastInteractionAt: previous && previous <= new Date() ? previous : null,
  });
  return { restored: true };
}

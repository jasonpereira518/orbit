/**
 * What a person can do to a Radar card, as request-free functions that take `userId`, so
 * the server actions stay thin and the smoke can drive the same code.
 *
 * Every write is scoped to the owner's rows. Every action records feedback, because the
 * next run reads it: that is what makes a dismissal stick overnight.
 */
import { and, eq, inArray } from "drizzle-orm";
import { getDb, isUniqueViolation } from "@/db";
import { removeCalendarMeeting } from "@/lib/calendar-write";
import { recommendationFeedback, recommendations } from "@/db/schema";
import { scheduleEmailEventReminder } from "@/lib/email-intel/reminders";
import { scheduleContactFollowUpForUser } from "@/lib/reminder-writes";
import { restoreJobChangeCongratsForUser, settleJobChangeCongratsForUser } from "@/lib/job-changes";
import { recordFeedback } from "@/lib/radar/store";
import { LIVE_RECOMMENDATION_STATUSES, type RadarCalendarInvite, type RadarDismissReason } from "@/lib/radar/types";

const DAY_MS = 86_400_000;

export const SNOOZE_DAYS = { "1w": 7, "1m": 30 } as const;
export type SnoozeLength = keyof typeof SNOOZE_DAYS;
export const SCHEDULE_DAYS = [3, 7, 14] as const;
export type ScheduleDays = (typeof SCHEDULE_DAYS)[number];

async function ownedPending(userId: string, id: string) {
  const db = await getDb();
  const [row] = await db
    .select({ id: recommendations.id, contactId: recommendations.contactId, kind: recommendations.kind, status: recommendations.status, evidence: recommendations.evidence })
    .from(recommendations)
    .where(and(eq(recommendations.id, id), eq(recommendations.userId, userId)))
    .limit(1);
  return row ?? null;
}

/** Put a follow-up on the calendar and retire the card. */
export async function scheduleRecommendationForUser(userId: string, id: string, days: ScheduleDays) {
  const rec = await ownedPending(userId, id);
  if (!rec || rec.status !== "pending") return { ok: false as const };
  // A card built from mail carries a reference to its email: accepting it creates the email's
  // own task. Anything else, or an email that has since gone, is the generic follow-up.
  const ref = rec.evidence?.find((e) => e.ref?.emailEventId)?.ref ?? null;
  const fromEmail = ref
    ? await scheduleEmailEventReminder(userId, { contactId: rec.contactId, eventId: ref.emailEventId, onThread: ref.onThread, days })
    : null;
  const result = fromEmail ?? (await scheduleContactFollowUpForUser(userId, rec.contactId, days, { origin: "suggestion" }));
  const db = await getDb();
  const now = new Date();
  await db
    .update(recommendations)
    .set({ status: "accepted", resolvedAt: now, actedAt: now, updatedAt: now })
    .where(and(eq(recommendations.id, id), eq(recommendations.userId, userId)));
  await recordFeedback(userId, { contactId: rec.contactId, recommendationId: id, kind: rec.kind, action: "accepted" });
  return { ok: true as const, contactId: rec.contactId, dueDate: result.dueDate };
}

export async function snoozeRecommendationForUser(userId: string, id: string, length: SnoozeLength) {
  const rec = await ownedPending(userId, id);
  if (!rec || rec.status !== "pending") return { ok: false as const };
  const db = await getDb();
  const now = new Date();
  await db
    .update(recommendations)
    .set({ status: "snoozed", snoozedUntil: new Date(now.getTime() + SNOOZE_DAYS[length] * DAY_MS), actedAt: now, updatedAt: now })
    .where(and(eq(recommendations.id, id), eq(recommendations.userId, userId)));
  await recordFeedback(userId, { contactId: rec.contactId, recommendationId: id, kind: rec.kind, action: "snoozed" });
  return { ok: true as const };
}

/** Dismiss, with the reason the page asked for. "Not now" is a week's snooze, not a dismissal. */
export async function dismissRecommendationForUser(userId: string, id: string, reason: RadarDismissReason | null = null) {
  if (reason === "not_now") return snoozeRecommendationForUser(userId, id, "1w");
  const rec = await ownedPending(userId, id);
  if (!rec || rec.status !== "pending") return { ok: false as const };
  const db = await getDb();
  const now = new Date();
  await db
    .update(recommendations)
    .set({ status: "dismissed", resolvedAt: now, actedAt: now, updatedAt: now })
    .where(and(eq(recommendations.id, id), eq(recommendations.userId, userId)));
  await recordFeedback(userId, { contactId: rec.contactId, recommendationId: id, kind: rec.kind, action: "dismissed", reason });
  return { ok: true as const };
}

/** "Not for this person": no card about them, of any kind, ever. */
export async function neverForContactForUser(userId: string, id: string) {
  const rec = await ownedPending(userId, id);
  if (!rec) return { ok: false as const };
  const db = await getDb();
  const now = new Date();
  await db
    .update(recommendations)
    .set({ status: "dismissed", resolvedAt: now, actedAt: now, updatedAt: now })
    .where(
      and(
        eq(recommendations.userId, userId),
        eq(recommendations.contactId, rec.contactId),
        inArray(recommendations.status, [...LIVE_RECOMMENDATION_STATUSES])
      )
    );
  await recordFeedback(userId, { contactId: rec.contactId, recommendationId: id, kind: null, action: "never" });
  return { ok: true as const };
}

/**
 * Undo for dismiss, snooze, "not for this person" and "Add to calendar": the card comes back as
 * it was, and the feedback it left is removed. `restored: false` when a newer card about the same
 * person and kind already took its place.
 *
 * The meeting it put on the calendar goes first, and throws when it can't: a card brought back
 * with its event still there would add a second one.
 */
export async function restoreRecommendationForUser(userId: string, id: string) {
  const db = await getDb();
  const [rec] = await db
    .select({ contactId: recommendations.contactId, status: recommendations.status, invite: recommendations.suggestedCalendarInvite })
    .from(recommendations)
    .where(and(eq(recommendations.id, id), eq(recommendations.userId, userId)))
    .limit(1);
  if (!rec || rec.status === "pending") return { restored: rec?.status === "pending" };
  const { calendarEventKey, ...invite } = rec.invite ?? {};
  if (calendarEventKey) {
    if (!(await removeCalendarMeeting(userId, calendarEventKey))) throw new Error("No calendar Orbit may take that off");
    await db
      .update(recommendations)
      .set({ suggestedCalendarInvite: { ...invite, status: "suggested" } as RadarCalendarInvite })
      .where(and(eq(recommendations.id, id), eq(recommendations.userId, userId)));
  }
  try {
    await db
      .update(recommendations)
      .set({ status: "pending", snoozedUntil: null, resolvedAt: null, actedAt: null, updatedAt: new Date() })
      .where(and(eq(recommendations.id, id), eq(recommendations.userId, userId)));
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // The live unique index: a later run already raised this person again, and that card stands.
    // A meeting is off the calendar all the same, which is what was asked for.
    if (!calendarEventKey) return { restored: false };
  }
  await db
    .delete(recommendationFeedback)
    .where(
      and(
        eq(recommendationFeedback.userId, userId),
        eq(recommendationFeedback.recommendationId, id),
        inArray(recommendationFeedback.action, ["accepted", "dismissed", "snoozed", "never"])
      )
    );
  return { restored: true };
}

/**
 * The person wrote to this contact (an email from a card's sheet, or any follow-up send):
 * every pending card about them is answered. `at` is the send time, so the send's own
 * interaction counts as the outcome (`detectRadarOutcomes` wants interaction_date >= acted_at).
 * Returns the cards it answered.
 */
export async function markContactRecommendationsActedForUser(userId: string, contactId: string, at: Date) {
  const db = await getDb();
  const acted = await db
    .update(recommendations)
    .set({ status: "accepted", resolvedAt: at, actedAt: at, updatedAt: new Date() })
    .where(
      and(eq(recommendations.userId, userId), eq(recommendations.contactId, contactId), eq(recommendations.status, "pending"))
    )
    .returning();
  for (const rec of acted) {
    await recordFeedback(userId, { contactId, recommendationId: rec.id, kind: rec.kind, action: "accepted" });
  }
  return acted.map((rec) => rec.id);
}

/** What `markContactReachedOutForUser` changed, so it can be put back. */
export type ReachedOut = { recommendationIds: string[]; suggestionIds: string[] };

/**
 * The person reached out to this contact — an email sent from Orbit, or a message they
 * marked sent (LinkedIn has no send API). Their pending Radar cards are answered and any
 * congratulations nudge retires. Every "I wrote to them" path calls this one function.
 */
export async function markContactReachedOutForUser(userId: string, contactId: string, at: Date): Promise<ReachedOut> {
  const recommendationIds = await markContactRecommendationsActedForUser(userId, contactId, at);
  const suggestionIds = await settleJobChangeCongratsForUser(userId, contactId);
  return { recommendationIds, suggestionIds };
}

/**
 * Reverse a `markContactReachedOutForUser`: the cards it answered are live again without the
 * feedback it recorded, and the nudge is back. The ids come from the client, so only this
 * contact's rows count, and only while they are still as the mark left them. Any failure but
 * a replaced card is thrown, and running it again finishes the job.
 */
export async function undoContactReachedOutForUser(userId: string, contactId: string, done: ReachedOut): Promise<void> {
  const db = await getDb();
  // One at a time: a card that can't come back must not hold up the others.
  for (const id of done.recommendationIds) {
    await db
      .update(recommendations)
      .set({ status: "pending", resolvedAt: null, actedAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(recommendations.id, id),
          eq(recommendations.userId, userId),
          eq(recommendations.contactId, contactId),
          eq(recommendations.status, "accepted")
        )
      )
      .catch((err) => {
        // The live unique index: a later run already raised this person again.
        if (!isUniqueViolation(err)) throw err;
      });
  }
  // Goes by which cards are live now, not by which this call restored, so a second try still
  // clears what a first one missed. A replaced card is still accepted and keeps its feedback.
  await db
    .delete(recommendationFeedback)
    .where(
      and(
        eq(recommendationFeedback.userId, userId),
        eq(recommendationFeedback.action, "accepted"),
        inArray(
          recommendationFeedback.recommendationId,
          db
            .select({ id: recommendations.id })
            .from(recommendations)
            .where(
              and(
                inArray(recommendations.id, done.recommendationIds),
                eq(recommendations.userId, userId),
                eq(recommendations.contactId, contactId),
                eq(recommendations.status, "pending")
              )
            )
        )
      )
    );
  await restoreJobChangeCongratsForUser(userId, contactId, done.suggestionIds);
}

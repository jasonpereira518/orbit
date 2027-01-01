"use server";

import { z } from "zod";
import { after } from "next/server";
import { parseInput } from "@/lib/action";
import { messageRefusal } from "@/lib/message-refusal";
import { requireUserId } from "@/lib/auth";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { MICROS_PER_CREDIT } from "@/lib/credits/grants";
import { getCreditBalance } from "@/lib/credits/ledger";
import { getEntitlements } from "@/lib/entitlements";
import { ERROR_SOURCES, recordErrorEvent } from "@/lib/error-events";
import { reportError } from "@/lib/report-error";
import {
  MAX_SCREENSHOTS,
  MAX_SUBMISSION_BYTES,
  attachMessageScreenshots,
  decodeScreenshot,
  feedbackMessageInputSchema,
  feedbackSubmissionInputSchema,
  screenshotSchema,
  type FeedbackScreenshotInput,
  type FeedbackSubmissionInput,
} from "@/lib/feedback-submission";
import { notifyFeedbackReply } from "@/lib/feedback-notify";
import { MAX_THREAD_MESSAGE } from "@/lib/feedback-report";
import {
  listMyFeedback,
  loadThread,
  markThreadRead,
  postThreadMessage,
  setTyping,
  unwrapThanks,
  type FeedbackThread,
  type MyFeedbackRow,
} from "@/lib/feedback-thread";
import { RATE_LIMITS, consumeBucket, isRateLimitedError } from "@/lib/rate-limit";
import { submitFeedbackFor } from "@/lib/feedback-submit";

export type FeedbackSubmitResult =
  | { ok: true; id: string }
  | { ok: false; message: string };

/**
 * Take one feedback submission from the widget.
 *
 * Returns a result shape rather than throwing, which is the opposite of every action in
 * `src/actions/admin.ts`. Those throw because `ConfirmActionDialog` treats any resolved
 * promise as success and surfaces only rejections. This one is submitted from an ordinary
 * form that renders its own inline error, and a thrown Server Action error in production is
 * reduced to an opaque digest the person cannot act on — "an error occurred in the Server
 * Components render" is not something to show someone who was trying to do you a favour.
 */
export async function submitFeedback(
  input: FeedbackSubmissionInput
): Promise<FeedbackSubmitResult> {
  // The shape first: a malformed post must not spend one of the person's rate tokens. The
  // field rules in `submitFeedbackFor` still answer with their own words.
  const shape = parseInput(feedbackSubmissionInputSchema, input, "feedback.submitFeedback");
  if (!shape.ok) return messageRefusal(shape.error);
  const userId = await requireUserId();
  const result = await submitFeedbackFor(userId, shape.value);
  // `limited` is for the route behind Tell Jason, which answers with a status.
  return result.ok ? result : { ok: false, message: result.message };
}

/**
 * The reporter's side of a feedback conversation: read it (which marks it read), and reply.
 *
 * Read once when the feedback panel opens a conversation (the live stream takes over from
 * there, see `/api/feedback/[id]/stream`). Null when the report
 * isn't theirs — the page shows a 404 for that, never a "not yours".
 */
export async function getMyFeedbackThread(feedbackId: string): Promise<FeedbackThread | null> {
  const userId = await requireUserId();
  const thread = await loadThread(feedbackId, { userId });
  if (!thread) return null;
  // Only when there is something of the operator's to have seen, so opening a report nobody
  // has answered yet doesn't hide the NEXT reply's notification behind an early read stamp.
  if (thread.open) await markThreadRead(feedbackId, "user", userId);
  return thread;
}

export async function sendFeedbackMessage(
  feedbackId: string,
  body: string,
  /** Screenshots sent with this message — the same shape and limits as the opening report's. */
  screenshots: unknown[] = []
): Promise<{ ok: true; thread: FeedbackThread } | { ok: false; message: string; ref?: string }> {
  const shape = parseInput(feedbackMessageInputSchema, [feedbackId, body, screenshots], "feedback.sendFeedbackMessage");
  if (!shape.ok) return messageRefusal(shape.error);
  const userId = await requireUserId();
  const text = shape.value[1].trim();
  const shotsParsed = z.array(screenshotSchema).max(MAX_SCREENSHOTS).safeParse(shape.value[2]);
  if (!shotsParsed.success) return { ok: false, message: `Up to ${MAX_SCREENSHOTS} screenshots per message` };
  if (!text && shotsParsed.data.length === 0) return { ok: false, message: "Write something before sending." };
  if (text.length > MAX_THREAD_MESSAGE) {
    return { ok: false, message: `Keep it under ${MAX_THREAD_MESSAGE} characters.` };
  }

  // Decode every screenshot before writing anything, exactly as the opening report does: a
  // message must never land with one of its pictures silently missing.
  const decoded: FeedbackScreenshotInput[] = [];
  let totalBytes = 0;
  for (const [index, shot] of shotsParsed.data.entries()) {
    const image = decodeScreenshot(shot.dataUrl);
    if (!image) return { ok: false, message: `Screenshot ${index + 1} isn’t a readable image — remove it and try again` };
    totalBytes += image.buf.byteLength;
    if (totalBytes > MAX_SUBMISSION_BYTES) {
      return { ok: false, message: "Those screenshots are too large together — remove one and try again" };
    }
    decoded.push({ ...image, note: shot.note?.trim() || null, width: shot.width ?? null, height: shot.height ?? null });
  }

  try {
    await consumeBucket("feedbackChat", userId, RATE_LIMITS.feedbackChat);
  } catch (err) {
    if (isRateLimitedError(err)) return { ok: false, message: err.message };
    throw err;
  }

  const posted = await postThreadMessage({ feedbackId, author: "user", body: text, userId });
  if (!posted) return { ok: false, message: "This conversation isn’t open yet." };
  try {
    await attachMessageScreenshots({ feedbackId, messageId: posted.messageId, userId, screenshots: decoded });
  } catch (err) {
    await recordErrorEvent({
      source: ERROR_SOURCES.feedbackSubmit,
      kind: "chat_screenshot_failed",
      userId,
      message: err instanceof Error ? err.message : String(err),
      context: { screenshotCount: decoded.length, totalBytes },
    });
    const message = "Your message sent, but a screenshot didn’t — try attaching it again";
    return { ok: false, message, ref: reportError(err, { where: "action.feedback.send-screenshots", userId, words: message }) };
  }
  const dmBody = text || `(${decoded.length} screenshot${decoded.length === 1 ? "" : "s"})`;
  after(() => notifyFeedbackReply({ feedbackId, userId, body: dmBody }));

  const thread = await loadThread(feedbackId, { userId });
  return thread ? { ok: true, thread } : { ok: false, message: "That conversation is gone." };
}

/** The caller's own reports, for the feedback panel's "Your feedback" tab. */
export async function listMyFeedbackAction(): Promise<MyFeedbackRow[]> {
  const userId = await requireUserId();
  return listMyFeedback(userId);
}

/**
 * Unwrap the credit thank-you on one of your reports. Returns what it carried and your balance
 * after it, for the gift card's reveal. Idempotent; null when there's nothing to unwrap.
 */
export async function unwrapFeedbackThanks(
  feedbackId: string
): Promise<{ credits: number; balance: number | null } | null> {
  const userId = await requireUserId();
  const credits = await unwrapThanks(feedbackId, userId);
  if (credits == null) return null;
  // The same read the credits card makes (`getCreditsOverview`). A balance that can't be read
  // just isn't shown — the gift itself has already landed.
  let balance: number | null = null;
  try {
    const { plan } = await getEntitlements(userId);
    const db = await getDb();
    const row = await db.query.userSettings.findFirst({ where: eq(userSettings.userId, userId) });
    const b = await getCreditBalance(userId, plan, row, new Date(), { ensure: false });
    balance = Math.floor(b.spendable / MICROS_PER_CREDIT);
  } catch (err) {
    reportError(err, { where: "action.feedback.unwrap-thanks", userId, level: "warning" });
  }
  return { credits, balance };
}

/** The reporter is typing in one of their conversations — for the dots on the other side. */
export async function markFeedbackTyping(feedbackId: string): Promise<void> {
  const userId = await requireUserId();
  await setTyping(feedbackId, "user", userId);
}

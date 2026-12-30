/**
 * Filing one piece of feedback for a signed-in account: the limiter, the checks, the row, then
 * triage and the message to Jason. Behind both doors in, the panel's `submitFeedback` action
 * and the route behind Tell Jason.
 *
 * Not in the action's own file because it takes the account as an argument: everything a
 * `"use server"` file exports can be posted to, and this must only ever be handed the account
 * its caller read from the session.
 */
import { headers } from "next/headers";
import { after } from "next/server";
import { getEntitlements } from "@/lib/entitlements";
import { ERROR_SOURCES, recordErrorEvent } from "@/lib/error-events";
import { notifyFeedbackSubmitted } from "@/lib/feedback-notify";
import {
  MAX_SUBMISSION_BYTES,
  createFeedbackSubmission,
  decodeScreenshot,
  feedbackSubmissionSchema,
  sanitizePath,
  type FeedbackScreenshotInput,
  type FeedbackSubmissionInput,
} from "@/lib/feedback-submission";
import { triageFeedback } from "@/lib/feedback-triage";
import { RATE_LIMITS, consumeBucket, formatRetryAfter, isRateLimitedError } from "@/lib/rate-limit";

export type FilingResult =
  | { ok: true; id: string }
  /** `limited` marks the refusal that means "later", as opposed to "not like that". */
  | { ok: false; message: string; limited?: true };

export async function submitFeedbackFor(
  userId: string,
  input: FeedbackSubmissionInput,
  /** Given for Tell Jason, and only then. */
  extra?: { errorRef: string | null }
): Promise<FilingResult> {
  try {
    if (extra) await consumeBucket("feedbackProblem", userId, RATE_LIMITS.feedbackProblem);
    else await consumeBucket("feedback", userId, RATE_LIMITS.feedback);
  } catch (err) {
    if (isRateLimitedError(err)) {
      const message = extra
        ? `You’ve told Jason a few times just now — try again in ${formatRetryAfter(err.retryAfterSec)}`
        : err.message;
      return { ok: false, message, limited: true };
    }
    throw err;
  }

  const parsed = feedbackSubmissionSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      message: first?.message ?? "That submission didn't look right. Please try again.",
    };
  }
  const data = parsed.data;

  // Decode every screenshot before writing anything. A failure aborts the WHOLE
  // submission: someone who attached three shots and silently got two has been lied to,
  // and they have no way to find out which one is missing.
  const screenshots: FeedbackScreenshotInput[] = [];
  let totalBytes = 0;
  for (const [index, shot] of data.screenshots.entries()) {
    const decoded = decodeScreenshot(shot.dataUrl);
    if (!decoded) {
      return {
        ok: false,
        message: `Screenshot ${index + 1} isn’t a readable image — remove it and try again`,
      };
    }
    totalBytes += decoded.buf.byteLength;
    if (totalBytes > MAX_SUBMISSION_BYTES) {
      return {
        ok: false,
        message: "Those screenshots are too large together — remove one and try again",
      };
    }
    screenshots.push({
      ...decoded,
      note: shot.note?.trim() || null,
      width: shot.width ?? null,
      height: shot.height ?? null,
    });
  }

  // What the server knows, which is the half of `context` worth trusting. `plan` in
  // particular: a spoofed value would corrupt the one question this table gets asked
  // ("what do paying users complain about"), and it is one already-cached read.
  const [{ plan }, requestHeaders] = await Promise.all([getEntitlements(userId), headers()]);

  const context: Record<string, unknown> = {
    plan,
    // Free on the server and spoofable on the client, so `navigator.userAgent` is not sent.
    userAgent: requestHeaders.get("user-agent")?.slice(0, 300) ?? null,
    // Set by `withPathname` in `src/proxy.ts`. Next posts Server Actions to the current
    // page URL and the proxy matcher covers those POSTs, so this is the live route. Kept
    // ALONGSIDE the client's `route` rather than instead of it: a mismatch between the two
    // is itself a signal worth seeing. From Tell Jason it is that route’s own address instead.
    serverRoute: requestHeaders.get("x-pathname"),
    // Not `NEXT_PUBLIC_`, so the client cannot read it. Compared against `clientBuildTime`
    // below, a mismatch means the reporter is running a stale JS chunk — a common and
    // otherwise invisible cause of "it's broken for me".
    commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
    submittedAt: new Date().toISOString(),

    // What the client said, after validation. Deliberately NOT collected anywhere here:
    // IP address, geolocation, console or network logs. Nothing else in this codebase
    // gathers them, and the premise of this table is that it is the one place a person
    // speaks to Orbit rather than being measured by it.
    route: sanitizePath(data.path),
    viewport: data.viewport ?? null,
    devicePixelRatio: data.devicePixelRatio ?? null,
    theme: data.theme ?? null,
    timeZone: data.timeZone ?? null,
    clientBuildTime: data.clientBuildTime ?? null,
    contactOk: data.contactOk ?? false,
    screenshotCount: screenshots.length,
    // Only the code, never in the words: the sender can read their own thread, admins read this.
    ...(extra ? { errorRef: extra.errorRef } : {}),
  };

  try {
    const created = await createFeedbackSubmission({
      userId,
      text: data.text,
      subject: data.subject,
      area: data.area ?? null,
      category: data.category ?? null,
      context,
      screenshots,
    });
    // After the response: the person's Send has already landed. Triage first so the DM can
    // lead with the summary line; a triage that fails returns null and the DM goes without it.
    after(async () => {
      const triage = await triageFeedback(created.id);
      await notifyFeedbackSubmitted({
        id: created.id,
        userId,
        plan,
        area: data.area ?? null,
        category: triage?.category ?? data.category ?? null,
        text: data.text,
        subject: data.subject,
        path: sanitizePath(data.path),
        screenshotCount: created.screenshotCount,
        triage,
      });
    });
    return { ok: true, id: created.id };
  } catch (err) {
    await recordErrorEvent({
      source: ERROR_SOURCES.feedbackSubmit,
      kind: "submit_failed",
      userId,
      message: err instanceof Error ? err.message : String(err),
      context: { screenshotCount: screenshots.length, totalBytes },
    });
    return { ok: false, message: "That didn’t save — try again in a moment" };
  }
}

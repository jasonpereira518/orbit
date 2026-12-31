import * as Sentry from "@sentry/nextjs";
import type { Instrumentation } from "next";
import { shouldRecordThrottled } from "@/lib/throttle-latch";
import { redactDbError } from "@/lib/db-error-redact";
import { notifySlack } from "@/lib/ops-notify";
import { sendSlackDM } from "@/lib/slack-dm";
import { withTimeout } from "@/lib/async";
import { isDatabaseOutage, toUserFacingError } from "@/lib/errors";
import { scrubText, scrubUrl } from "@/lib/sentry-scrub";

type Args = Parameters<Instrumentation.onRequestError>;

/**
 * Where an uncaught server error goes. Wired as `onRequestError` in `src/instrumentation.ts`.
 *
 * Sentry (when `SENTRY_DSN` is set) and Slack are independent, not alternatives: Sentry
 * keeps the stack trace for debugging, Slack is "come look at this now" — a solo operator
 * wants both, not a choice. The Slack DM (a bot message to `SLACK_ALERT_USER_ID`, see
 * `slack-dm.ts`) always fires when configured; the webhook fallback only fires when the
 * DM path is NOT configured, so a deploy with neither still gets the old channel-post floor.
 * Throttled per route per hour either way, so a crash loop doesn't flood the channel/DM.
 *
 * One a person was shown is also saved in `user_errors`, whatever else is configured. Deliberately
 * NEVER `error_events`: that table is a closed set of named failures with bounded cardinality;
 * "any generic 500" is exactly the line its header draws.
 */
export async function reportRequestError(err: Args[0], request: Args[1], context: Args[2]) {
  await Promise.all([saveUncaught(err, context), alertOperator(err, request, context)]);
}

/** Routes only machines call: nobody was shown what went wrong there. Orbit's own jobs are in `schedules.ts`. */
const MACHINE_ROUTES = ["/api/webhooks", "/api/v1", "/api/mcp", "/api/cron", "/api/ops", "/api/jobs"];
const SAVE_WAIT_MS = 3_000;

/**
 * Under the digest, the one thing the browser gets of an uncaught error. Whose it was and what
 * they read isn't known here. A rate limit or a `UserFacingError` is saved too: uncaught, its own
 * words don't reach the person, who gets a general line instead.
 */
async function saveUncaught(err: unknown, { routePath, routeType, revalidateReason }: Args[2]): Promise<void> {
  // Next was rebuilding a page it keeps a copy of: people get the last good copy meanwhile.
  if (revalidateReason) return;
  const code = (err as { digest?: unknown } | null)?.digest;
  if (typeof code !== "string" || !code || isDatabaseOutage(err)) return;
  // The database is imported where the build for the edge drops it.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const save = async () => {
      const { JOB_SCHEDULES } = await import("@/lib/schedules");
      const machines = [...MACHINE_ROUTES, ...JOB_SCHEDULES.map((job) => job.path)];
      if (machines.some((path) => routePath === path || routePath.startsWith(`${path}/`))) return;
      const { isNeonRefusal } = await import("@/lib/report-error");
      if (isNeonRefusal(err)) return;
      const { saveUserError } = await import("@/lib/user-errors/save");
      await saveUserError({ err, code, place: `${routeType}:${routePath}`, userId: null, words: null, fixable: false });
    };
    const saving = save().catch(() => {});
    try {
      // Next doesn't wait for `onRequestError` when a component or an action threw, and the
      // server may stop once the answer is out.
      const { after } = await import("next/server");
      after(saving);
    } catch {
      // Outside a request, the wait below is all there is.
    }
    await withTimeout(saving, SAVE_WAIT_MS).catch(() => {});
  }
}

async function alertOperator(err: Args[0], request: Args[1], context: Args[2]) {
  if (process.env.SENTRY_DSN) {
    // Tag the digest: it is the reference `friendlyError` shows the person in production,
    // so a quoted "(ref 1234567890)" finds this event directly.
    const digest = (err as { digest?: unknown } | null)?.digest;
    Sentry.withScope((scope) => {
      if (typeof digest === "string") scope.setTag("digest", digest);
      scope.setTag("where", `${context.routeType}:${context.routePath}`);
      Sentry.captureRequestError(redactDbError(err), request, context);
    });
    // No return: Sentry was never wired to Slack, so returning here kept every 500 out of Slack.
  }

  const dmConfigured = Boolean(process.env.SLACK_BOT_TOKEN && process.env.SLACK_ALERT_USER_ID);
  if (!dmConfigured && !process.env.SLACK_OPS_WEBHOOK_URL) return;
  if (!shouldRecordThrottled(`unhandled:${context.routePath}`)) return;

  const message = scrubText(toUserFacingError(err, "Unknown error").message).slice(0, 300);
  // The request path can BE a credential (calendar feed, scan handoff, MCP key).
  const text = `:x: *Unhandled ${context.routeType} error* on \`${context.routePath}\` (${request.method} ${scrubUrl(request.path)})\n${message}`;
  if (dmConfigured) {
    await sendSlackDM(text).catch(() => {});
  } else {
    await notifySlack(text).catch(() => {});
  }
}

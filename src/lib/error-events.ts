import { getDb } from "@/db";
import { errorEvents } from "@/db/schema";
import { toUserFacingError } from "@/lib/errors";
import { scrubText } from "@/lib/sentry-scrub";

/**
 * Failures that would otherwise vanish into a `catch {}`.
 *
 * THIS IS NOT A LOGGING FRAMEWORK, and the scoping below is load-bearing. The call sites
 * are a closed set, chosen because each one is (a) currently invisible, (b) not already
 * recorded elsewhere, and (c) bounded in volume by its own nature.
 *
 * Deliberately NOT recorded:
 *  - Embedding failures in `search.ts`. `createEmbedding` / `createEmbeddingsBatch` already
 *    run inside `withUsage`, which writes a `usage_events` row with `success = 0`. Those
 *    `catch {}` blocks sit ABOVE an already-instrumented failure; duplicating them would
 *    make the two tables disagree about how many things broke.
 *  - Vercel Blob being unconfigured, and pgvector being unavailable at boot. Both are
 *    config *facts*, not events, and "once per process" on Vercel means dozens of identical
 *    rows a day. Measure the harm instead, with zero writes:
 *      count(*) FROM contacts WHERE profile_image_url LIKE 'data:%'
 *      count(*) FROM contact_embeddings WHERE embedding_vector IS NULL
 *  - Import and calendar-sync failures. Already persisted in `imports.error_message` and
 *    `calendar_subscriptions.last_sync_error`, and already read by the user inspector.
 *  - Any generic 500 or `toUserFacingError` call. That is the line. Cross it and this
 *    becomes a log table on Postgres with no sampling, no levels and no rotation.
 *
 * No `next/server` import: the call sites below (`search.ts`, `contact-avatar.ts`,
 * `apollo.ts`) sit deep in the import graph and are pulled in by tsx scripts, where that
 * import alone hangs the process — see the note in `src/lib/user-settings.ts`.
 */

/** Dotted call-site ids, same convention as `usage_events.operation`. */
export const ERROR_SOURCES = {
  /**
   * A managed (Orbit-paid) AI call failed the way an outage does: a timeout, a 5xx or a 529.
   * `kind` is the error kind, `context.provider` the provider. Three in three minutes take the
   * provider out of the managed set for as long as they keep coming (`managedPoolState`), so the
   * next provider takes over. Kept apart from `managedAi`, whose events mean "Orbit's key was
   * refused" and page as such.
   */
  managedAiOutage: "ai.managed_outage",
  oauthGmailCallback: "oauth.gmail.callback",
  oauthOutlookCallback: "oauth.outlook.callback",
  searchPgvector: "search.pgvector",
  graphRebuildEmbeddings: "graph.rebuild_embeddings",
  avatarMicrolink: "avatar.microlink",
  apolloSearch: "apollo.search",
  /**
   * A public event page could not be read (`src/lib/events/fetch-page.ts`). Recorded only
   * when the retry ladder was actually exhausted, not on a refused address — a blocked host
   * is the guard doing its job, and logging it would turn the SSRF defence into noise.
   */
  eventPageFetch: "event.page_fetch",
  oauthEventbriteCallback: "oauth.eventbrite.callback",
  oauthGranolaCallback: "oauth.granola.callback",
  oauthNotionCallback: "oauth.notion.callback",
  /**
   * A CalDAV request to iCloud (`src/lib/caldav/client.ts`) exhausted its retries. Kept
   * apart from `eventPageFetch` deliberately — the two share `guardedFetchText`'s retry
   * ladder but not a failure domain, and folding CalDAV retry exhaustion into event-page
   * fetch failures would make either signal harder to read. A 401 is NOT logged here — see
   * `eventProviderSync`'s reasoning just below: that flags `needs_reauth` instead.
   */
  caldavSync: "caldav.sync",
  /** A Luma or Eventbrite sync that exhausted its retries. Auth failures are NOT logged here
   *  — those flag the connection `needs_reauth`, which the user can see and act on. */
  eventProviderSync: "event.provider_sync",
  /** A call that outran `SLOW_CALL_THRESHOLD_MS` — see `src/lib/perf-trace.ts`. */
  perfSlow: "perf.slow",
  /**
   * A Stripe Checkout Session could not be created. Bounded by checkout attempts, recorded
   * nowhere else, and the one failure that means nobody can pay — the ops sweep pages on it.
   */
  stripeCheckout: "stripe.checkout",
  /**
   * A Content-Security-Policy violation reported by a browser (`/api/csp-report`). `kind`
   * is the violated directive; the blocked URI lives in context. Throttled per
   * (directive, blocked URI) so one noisy extension is one row an hour, not one a view.
   */
  cspReport: "csp.report",
  /**
   * A feedback submission that could not be stored — a Blob upload the configured store
   * rejected, or a failed insert. Worth a row of its own: the person is told to try again,
   * and without this there is no trace that someone tried to say something and could not.
   */
  feedbackSubmit: "feedback.submit",
  /**
   * A capture photo that could not be kept — the configured Blob store refused it, or the
   * insert failed. The capture itself carries on (the text was already read out of the
   * photo), so this row is the only trace that the history will be missing a picture.
   */
  capturePhotoStore: "capture.photo_store",
  /**
   * A provider health check that could not complete. Without it the status panel just
   * shows a stale or unavailable row and nothing says why — and the volume is bounded by
   * a four-provider poll sitting behind a sixty-second cache.
   */
  providerHealthCheck: "provider.health_check",
  /**
   * A background backfill (embeddings, LinkedIn timeline events) threw inside `after()`,
   * where nothing else would ever see it. Throttled per (kind, account) per hour by
   * `recordBackfillFailure`, so a key that keeps failing is one row an hour, not one per kick.
   */
  backfillFailed: "backfill.failed",
  /** A Stripe event no account matched (checkout, invoice, refund). Ids only. */
  stripeUnattributed: "stripe.unattributed",
  /**
   * Resend refused an email Orbit tried to send ON ORBIT'S KEY: an interest-list welcome or
   * follow-up, or a hosted outreach message. Invisible before — a console line Vercel keeps
   * for an hour (every waitlist welcome of Sep 7–9 2026 died this way) or a per-message error
   * only the sender saw. Bounded by signups and `DAILY_SEND_LIMIT`. A `RESEND_FROM_EMAIL` on
   * an unverified domain rejects every send at once, so the ops sweep opens `resend.rejected`
   * on one row. A user's own Resend key being refused is theirs to fix and is not recorded
   * here — it would page Orbit about someone else's configuration.
   */
  resendRejected: "resend.rejected",
  /**
   * A provider refused or throttled one of ORBIT'S managed AI keys (`src/lib/ai-access.ts`).
   * `kind` is the failure kind, the provider lives in context. Throttled to one row per
   * (provider, kind) per process per hour, and the ops sweep pages on any row at all: a
   * revoked or exhausted managed key takes AI away from every Lifetime account at once.
   */
  managedAi: "ai.managed",
  /**
   * A job feed could not be read (`src/lib/jobs/feed-fetch.ts`). Recorded only when the
   * retry ladder was exhausted or the document did not parse — a 304 is the steady state
   * and a few malformed listings are normal, so neither is an error.
   */
  jobFeedFetch: "jobs.feed_fetch",
  /**
   * Security-relevant AI behaviour (`src/lib/ai-security.ts`): a tool call the registry
   * refused, an MCP batch over the cap, a draft flood, an answer the output guard scrubbed,
   * agent-written text shaped like an injection. `kind` is which; context carries ids and
   * signal names, never the untrusted text itself. Throttled per (kind, account) per ten
   * minutes, and the ops sweep opens `ai.security` when an hour's rows cross its threshold.
   */
  aiSecurity: "ai.security",
  /**
   * Vercel BotID on the waitlist join (`src/lib/bot-check.ts`, `src/actions/interest-list.ts`).
   * `check_failed` is the fail-open path (the check threw, so the request went through
   * unchecked); `blocked` is a request answered as a bot. Both are throttled to one row an
   * hour per instance and carry nothing from the request: no IP, no email, no headers.
   */
  botCheck: "bot.check",
} as const;

export type ErrorEventInput = {
  source: string;
  /** Low-cardinality machine code so this groups cleanly. Never a raw message. */
  kind: string;
  userId?: string | null;
  message?: unknown;
  context?: Record<string, unknown>;
};

/**
 * Awaited rather than deferred, and that is affordable precisely because it only fires on
 * failure: the steady-state cost is exactly zero, and the path it adds a write to has
 * already degraded. Never throws — it is only ever called from a path that already failed.
 */
/** Context past this is diagnostics no one reads, and a place for personal data to pile up. */
const MAX_CONTEXT_CHARS = 4_000;

/**
 * Context is stored verbatim and read on /admin/health, so it gets the same scrub as
 * `message`: a fetch failure's context holds the URL it was calling, and a provider error
 * holds the request body it was sent. Recursive because the shapes here are one or two
 * levels deep (`{ request: { url, headers } }`), with a depth cap so a pathological object
 * cannot stall the diagnostics path.
 */
function scrubContextValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return scrubText(value);
  if (depth >= 4) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => scrubContextValue(item, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    // Leave dates, errors and other class instances to JSON.stringify rather than flattening
    // them to `{}` on the way into the column.
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 50)) {
      out[key] = scrubContextValue(item, depth + 1);
    }
    return out;
  }
  return value;
}

function boundedContext(context: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!context) return {};
  try {
    const scrubbed = scrubContextValue(context) as Record<string, unknown>;
    const json = JSON.stringify(scrubbed);
    if (json.length <= MAX_CONTEXT_CHARS) return scrubbed;
    return { truncated: true, keys: Object.keys(scrubbed).slice(0, 20) };
  } catch {
    return { unserializable: true };
  }
}

export async function recordErrorEvent(input: ErrorEventInput): Promise<void> {
  try {
    const db = await getDb();
    await db.insert(errorEvents).values({
      source: input.source,
      kind: input.kind,
      userId: input.userId ?? null,
      // Scrubbed like a Sentry event is: a failure thrown over a contact or a send names an
      // email address, and this row is read verbatim on /admin/health and kept 30 days.
      message: input.message
        ? scrubText(toUserFacingError(input.message, "Unknown error").message).slice(0, 500)
        : null,
      context: boundedContext(input.context),
    });
  } catch {
    // Diagnostics must never become the failure.
  }
}

// The latch lives in its own import-free module (see there for why); re-exported so every
// existing call site keeps importing it from here.
export { shouldRecordThrottled } from "@/lib/throttle-latch";

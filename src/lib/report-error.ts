import { randomUUID } from "node:crypto";
import { redactDbError } from "@/lib/db-error-redact";
import {
  DATABASE_OUTAGE_DIGEST,
  aiRefusal,
  friendlyError,
  isAiRefusal,
  isQuietFailureMessage,
  isUserFacingError,
  refusalBehind,
} from "@/lib/errors";
import { scrubDeep } from "@/lib/sentry-scrub";
import { saveError, saveRefusal } from "@/lib/user-errors/hook";

/**
 * Where a CAUGHT error goes.
 *
 * Uncaught server errors reach Sentry through `onRequestError` (`src/lib/request-errors.ts`).
 * A caught one never does: a catch block that turns a failure into `{ ok: false, error }`
 * or a status row answers the browser with a 200-shaped success and leaves nothing behind
 * but, at best, a `console.error` that Vercel Hobby keeps for an hour. That is how a
 * Stripe checkout failure read as "Could not start checkout" with no trace anywhere.
 *
 * `reportError` is the one call a catch block makes instead:
 *   - to Sentry (when `SENTRY_DSN` is set) with `where`, the account id and context;
 *   - to the log as one greppable line, `[orbit:<where>] ref=<ref> …`, so the reference
 *     can be found in Vercel's runtime logs even without Sentry;
 *   - with `words`, to `user_errors`, where Jason finds it by what the person read;
 *   - returning that short reference, for the message the person sees.
 *
 * It never throws — reporting a failure must not become the failure.
 *
 * Sentry is imported on the first report, not with this module. Nearly every page and
 * action imports this file, and a static import put the whole server SDK (~1.7 MB, about
 * a third of a page's server JS) into every route's cold start — to serve a catch block
 * that usually never runs. The event id is generated here and handed to Sentry, so the
 * reference is still synchronous and still names the Sentry event.
 *
 * Server-only in practice (it reads `node:crypto`); nothing in a client bundle imports it.
 */

export type ReportLevel = "error" | "warning";

export type ReportContext = {
  /** A stable, low-cardinality name for the call site: `action.capture.save`, `job.import`. */
  where: string;
  userId?: string | null;
  /** Small, non-secret facts: ids, counts, a provider, a status. Keys naming secrets are dropped. */
  extra?: Record<string, unknown>;
  /** `warning` for best-effort paths that have a backstop; throttled to one per minute per `where`. */
  level?: ReportLevel;
  /** What the person reads about it. Only an error with words is saved: without, nobody was shown one. */
  words?: string;
  /** The person can fix it themselves. */
  fixable?: boolean;
  /**
   * They do read `words`, and no browser will say so: the code doesn't get there (the extension, a
   * redirect, a page drawn here), or what shows the words drops it. Without, it counts as unseen.
   */
  seen?: true;
};

const SECRET_KEY = /key|token|secret|password|authorization|cookie|signature/i;
const WARNING_WINDOW_MS = 60_000;
const lastWarning = new Map<string, number>();

type SentrySdk = typeof import("@sentry/nextjs");
let sentry: Promise<SentrySdk> | undefined;

/**
 * `captureContext` rather than top-level `level`/`tags`/…: Sentry reads a hint that has any
 * of those keys as a bare capture context and drops the rest, `event_id` included.
 */
function sendToSentry(err: unknown, eventId: string, level: ReportLevel, ctx: ReportContext, extra?: Record<string, unknown>) {
  // The bundler hands back the module namespace; plain Node (the tsx scripts) hands back
  // the CommonJS build's exports under `default`.
  sentry ??= import("@sentry/nextjs").then((mod) =>
    "captureException" in mod ? mod : (mod as unknown as { default: SentrySdk }).default
  );
  sentry
    .then((Sentry) => {
      Sentry.captureException(err, {
        event_id: eventId,
        captureContext: {
          level,
          tags: { where: ctx.where },
          user: ctx.userId ? { id: ctx.userId } : undefined,
          extra,
        },
      });
    })
    .catch(() => {
      sentry = undefined;
    });
}

function sanitize(extra: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!extra) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(extra)) {
    if (SECRET_KEY.test(k)) continue;
    // Scrubbed (audit L-14): an extra is often an error's message or a provider's reply, and
    // either can carry model output about a person's notes, an address or a key.
    const text = scrubDeep(v);
    out[k] = typeof text === "string" && text.length > 500 ? `${text.slice(0, 500)}…` : text;
  }
  return out;
}

/**
 * Words already written for the person: Orbit's own checks, a rate limit (their pace) and a limit
 * of their plan. Shown as they are, never reported. By name, as `asActionResult` does.
 */
function isWorded(err: unknown): err is Error {
  if (isUserFacingError(err)) return true;
  return err instanceof Error && (err.name === "RateLimitedError" || err.name === "PaywallError") && Boolean(err.message);
}

/**
 * What was asked for is gone, or was never this account's. Its message is for the code, not the
 * person, who reads the caller's own words; `reportedFailure` knows it is no fault.
 */
export class GoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoneError";
  }
}

/** No faults either, though their words aren't for the person: who may come in (`@/lib/auth`), and what is gone. */
const NO_FAULT = new Set([
  "UnauthorizedError",
  "AccountHeldError",
  "AccountSuspendedError",
  "ExtensionUnauthorizedError",
  "GoneError",
  // A contact that is gone (`@/lib/contact-writes`) and a page switched off since it was opened.
  "ContactNotFoundError",
  "SurfaceHiddenError",
]);

function isNoFault(err: unknown): boolean {
  return err instanceof Error && NO_FAULT.has(err.name);
}

/**
 * Whether Neon is refusing queries outright: HTTP 402, which it answers to every statement once
 * the plan's quota is spent (the Nov and Dec 2026 outages, Sentry ORBIT-1B). The driver gives the
 * status only in its message, and drizzle wraps the driver's error as a `cause`. Keyed on the
 * driver's error name too: an AI provider out of credit is also a 402, and is not Orbit being down.
 */
export function isNeonRefusal(err: unknown): boolean {
  let current = err;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (current.name === "NeonDbError" && current.message.startsWith("Server error (HTTP status 402)")) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/**
 * The same error back, carrying `DATABASE_OUTAGE_DIGEST` when the database is refusing queries.
 * For `throw`. Here rather than in `errors.ts` because browsers load that file, and only the
 * server ever sees the driver's error.
 */
export function markDatabaseOutage(err: unknown): unknown {
  if (isNeonRefusal(err)) (err as Error & { digest?: string }).digest = DATABASE_OUTAGE_DIGEST;
  return err;
}

/** Report a caught error. Returns the reference that finds this report (8 characters). */
export function reportError(err: unknown, ctx: ReportContext): string {
  const level: ReportLevel = ctx.level ?? "error";
  // 32 hex characters: a valid Sentry event id, whose first 8 are the reference.
  const eventId = randomUUID().replace(/-/g, "");
  const ref = eventId.slice(0, 8);
  try {
    // Before the limit on warnings: each of them was somebody's answer. A database that refuses
    // everything would refuse this too.
    if (ctx.words !== undefined && !isNeonRefusal(err)) {
      saveError({
        err,
        code: ref,
        place: ctx.where,
        userId: ctx.userId ?? null,
        words: ctx.words,
        fixable: ctx.fixable ?? false,
        seen: ctx.seen,
      });
    }
    if (level === "warning") {
      const now = Date.now();
      const last = lastWarning.get(ctx.where) ?? 0;
      if (now - last < WARNING_WINDOW_MS) return ref;
      lastWarning.set(ctx.where, now);
    }
    const extra = sanitize(ctx.extra);
    // A failed statement's bound values (often a note about a named person) never leave with
    // the error: the SQL stays, the values go (`db-error-redact.ts`, privacy audit F-06).
    const safe = redactDbError(err);
    if (process.env.SENTRY_DSN) sendToSentry(safe, eventId, level, ctx, extra);
    const who = ctx.userId ? ` user=${ctx.userId}` : "";
    const log = level === "warning" ? console.warn : console.error;
    log(`[orbit:${ctx.where}] ref=${ref}${who}`, safe, extra ?? "");
  } catch {
    // Never let reporting fail the caller.
  }
  return ref;
}

/**
 * An AI provider that broke rather than refused. The words are picked from its message, and "the
 * model is overloaded" (503) reads like a model that isn't there.
 */
function aiProviderBroke(err: unknown, words: string): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  return isAiRefusal(words) && typeof status === "number" && status >= 500;
}

/**
 * What refused, when the person who read `words` can fix it themselves, or null: a service or a
 * file behind a `UserFacingError`, a sign-in that ended, or their AI provider refusing the key, the
 * balance or the model. On Orbit's own key a missing model is Orbit's fault, whatever the words say.
 */
export function theirRefusal(err: unknown, words: string): unknown {
  if (isUserFacingError(err)) return refusalBehind(err);
  if (aiProviderBroke(err, words)) return null;
  if (!(err instanceof Error)) return isAiRefusal(words) ? aiRefusal(err, "AI provider") : null;
  if (err.name === "ReauthRequiredError") return err;
  if (!isAiRefusal(words) || (err as { onOrbitsKey?: boolean }).onOrbitsKey) return null;
  // With other words than its own it is the provider's error as it came, which can quote a note.
  return err.message === words ? (err.cause ?? err) : aiRefusal(err, "AI provider");
}

/**
 * The message for a catch block that returns a failure as data.
 *
 * - What the person can fix themselves (`theirRefusal`) is saved and gets a code, and isn't
 *   reported: it is no fault. A background job's goes on as below, since nobody is reading.
 * - Any other `UserFacingError` is Orbit's own words about something the person did: shown as is,
 *   not reported. One thrown after its cause was reported keeps that report's code. A limit of
 *   their plan and a rate limit are the same.
 * - Someone signed out, held or suspended, and a thing that is gone, get `fallback` and no report.
 * - What needs no look from Orbit (no key, a rate limit, offline, out of credits) is shown as is,
 *   not reported.
 * - Anything else is a fault: reported, and its reference comes back in `ref`, not in the words.
 */
export function reportedFailure(
  err: unknown,
  fallback: string,
  ctx: ReportContext
): { error: string; ref: string | null } {
  const worded = isWorded(err);
  const message = worded ? err.message : friendlyError(markDatabaseOutage(err), fallback);
  if (isNoFault(err)) return { error: message, ref: null };
  const refusal = ctx.where.startsWith("job.") ? null : theirRefusal(err, message);
  if (refusal) {
    return { error: message, ref: saveRefusal({ err: refusal, place: ctx.where, userId: ctx.userId ?? null, words: message, seen: ctx.seen }) };
  }
  if (worded) return { error: message, ref: (err as { ref?: string | null }).ref ?? null };
  if (isQuietFailureMessage(message) && !aiProviderBroke(err, message)) return { error: message, ref: null };
  const level = ctx.level ?? (message === fallback ? "error" : "warning");
  const ref = reportError(err, { ...ctx, level, words: message });
  return { error: message, ref };
}

/**
 * For `.catch(...)` on best-effort work that has a backstop: report, then resolve to `fallback`.
 * Orbit's own words, someone signed out and a thing that is gone are no faults, as in
 * `reportUnlessQuiet`.
 */
export function reportAndContinue<T>(ctx: ReportContext, fallback: T) {
  return (err: unknown): T => {
    if (!isWorded(err) && !isNoFault(err)) reportError(err, { level: "warning", ...ctx });
    return fallback;
  };
}

/**
 * For background AI work with a fallback (a deterministic brief, a skipped row): report the
 * failure only when it is a fault. No key, a refused key and a rate limit are the person's
 * configuration, already told to them where they act on it; reporting those would bury the
 * faults. Returns the reference, or null when it stayed quiet.
 */
export function reportUnlessQuiet(err: unknown, ctx: ReportContext): string | null {
  return isQuiet(err) ? null : reportError(err, { level: "warning", ...ctx });
}

function isQuiet(err: unknown): boolean {
  if (isWorded(err) || isNoFault(err)) return true;
  const message = friendlyError(err, "");
  return isQuietFailureMessage(message) && !aiProviderBroke(err, message);
}

/**
 * Of a batch's failures, the one to report: the first that `reportUnlessQuiet` would, so that a
 * refusal met before it doesn't hide it. One for the batch, as what breaks one item breaks the next.
 */
export function firstFault(failures: readonly unknown[]): unknown {
  return failures.find((err) => !isQuiet(err));
}

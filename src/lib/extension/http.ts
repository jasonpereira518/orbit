/**
 * Shared plumbing for every `/api/extension/*` route: auth, rate limiting,
 * body-size caps, zod validation, and the single response envelope.
 *
 * Route files stay two lines plus a handler, so the security-relevant behavior
 * is defined once here rather than re-derived (and eventually forgotten) per
 * endpoint.
 */

import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import type { z } from "zod";
import { getDb } from "@/db";
import { extensionUsage } from "@/db/schema";
import { ContactNotFoundError } from "@/lib/contact-writes";
import type { ExtensionError, ExtensionErrorCode } from "./contract";
import { MAX_BODY_BYTES } from "./contract.schema";
import { readJsonBody as readJsonBodyCore } from "@/lib/route-http";
import { reportError } from "@/lib/report-error";
import {
  ExtensionRateLimitError,
  ExtensionUnauthorizedError,
  requireExtensionUser,
} from "./auth";
import { isPaywallError } from "@/lib/entitlements";
import { noteMachineSurfaceAccount } from "@/lib/attribution";
import {
  EXTENSION_INSTALL_HEADER,
  extensionVersionFrom,
  eventSiteFrom,
  trackExtensionAction,
  trackExtensionInstalled,
  type ExtensionAction,
} from "./telemetry";

/** Rolling one-minute budgets, per user. */
const REQUEST_LIMIT_PER_MINUTE = 60;
/**
 * Much tighter than the general budget: these calls spend the *user's* own
 * provider credits, so a runaway extension must not be able to burn their
 * quota overnight.
 */
const AI_LIMIT_PER_MINUTE = 10;
const WINDOW_SECONDS = 60;

export type RouteCost = "request" | "ai";

class PayloadTooLargeError extends Error {}
class InvalidRequestError extends Error {}

/* -------------------------------------------------------------------------- */
/* Responses                                                                  */
/* -------------------------------------------------------------------------- */

const STATUS_BY_CODE: Record<ExtensionErrorCode, number> = {
  unauthorized: 401,
  invalid_request: 400,
  rate_limited: 429,
  not_found: 404,
  duplicate: 409,
  limit_exceeded: 402,
  payment_required: 402,
  payload_too_large: 413,
  server_error: 500,
};

export function jsonOk<T>(data: T, init?: ResponseInit) {
  return NextResponse.json({ ok: true as const, data }, init);
}

export function jsonError(error: ExtensionError, status?: number) {
  const resolved = status ?? STATUS_BY_CODE[error.code];
  const headers: Record<string, string> = {};
  if (error.retryAfterSeconds !== undefined) {
    headers["Retry-After"] = String(error.retryAfterSeconds);
  }
  return NextResponse.json(
    { ok: false as const, error },
    { status: resolved, headers }
  );
}

/**
 * The extension declares `host_permissions` for the Orbit origin, so its
 * fetches are exempt from CORS and never send a preflight. This exists purely
 * so a stray preflight (a different client, a future browser change) gets a
 * clean 204 rather than a 405.
 */
export function preflight() {
  return new NextResponse(null, { status: 204 });
}

/** Thrown by a handler to return a specific error envelope. */
export class ExtensionRouteError extends Error {
  code: ExtensionErrorCode;
  candidates?: ExtensionError["candidates"];
  constructor(
    code: ExtensionErrorCode,
    message: string,
    candidates?: ExtensionError["candidates"]
  ) {
    super(message);
    this.name = "ExtensionRouteError";
    this.code = code;
    this.candidates = candidates;
  }
}

/* -------------------------------------------------------------------------- */
/* Rate limiting                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Bump the caller's rolling counters and return them, in one statement.
 *
 * Both CASE expressions test `window_started_at`; in Postgres every SET
 * expression in a DO UPDATE sees the pre-update row, so the window check and
 * the counter reset stay consistent with each other.
 */
async function consumeBudget(userId: string, cost: RouteCost, version: string | null = null) {
  const db = await getDb();
  const aiCost = cost === "ai" ? 1 : 0;
  const windowExpired = (column: unknown) =>
    sql`now() - ${column} > interval '${sql.raw(String(WINDOW_SECONDS))} seconds'`;

  const [row] = await db
    .insert(extensionUsage)
    .values({
      userId,
      requestCount: 1,
      aiCount: aiCost,
      lastSeenAt: new Date(),
      firstSeenAt: new Date(),
      version,
    })
    .onConflictDoUpdate({
      target: extensionUsage.userId,
      set: {
        windowStartedAt: sql`CASE WHEN ${windowExpired(extensionUsage.windowStartedAt)} THEN now() ELSE ${extensionUsage.windowStartedAt} END`,
        requestCount: sql`CASE WHEN ${windowExpired(extensionUsage.windowStartedAt)} THEN 1 ELSE ${extensionUsage.requestCount} + 1 END`,
        aiWindowStartedAt: sql`CASE WHEN ${windowExpired(extensionUsage.aiWindowStartedAt)} THEN now() ELSE ${extensionUsage.aiWindowStartedAt} END`,
        aiCount: sql`CASE WHEN ${windowExpired(extensionUsage.aiWindowStartedAt)} THEN ${aiCost} ELSE ${extensionUsage.aiCount} + ${aiCost} END`,
        lastSeenAt: sql`now()`,
        // Written once: the first authenticated request ever. Rows from before the column
        // existed get the first request after it did, which is the best that can be known.
        firstSeenAt: sql`coalesce(${extensionUsage.firstSeenAt}, now())`,
        // The latest build that identified itself; a request without the header keeps the last.
        version: sql`coalesce(${version}, ${extensionUsage.version})`,
      },
    })
    .returning();

  if (!row) return;

  const retryAfter = (startedAt: Date | null) => {
    const elapsed = startedAt
      ? Math.floor((Date.now() - startedAt.getTime()) / 1000)
      : 0;
    return Math.max(1, WINDOW_SECONDS - elapsed);
  };

  if (cost === "ai" && row.aiCount > AI_LIMIT_PER_MINUTE) {
    throw new ExtensionRateLimitError(
      retryAfter(row.aiWindowStartedAt),
      "Too many AI requests in a row. Give it a moment."
    );
  }
  if (row.requestCount > REQUEST_LIMIT_PER_MINUTE) {
    throw new ExtensionRateLimitError(
      retryAfter(row.windowStartedAt),
      "Too many requests. Give it a moment."
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Body reading                                                               */
/* -------------------------------------------------------------------------- */

/**
 * `next.config.ts`'s `serverActions.bodySizeLimit` does not apply to route
 * handlers, so the cap is enforced here. Content-Length is checked first to
 * reject cheaply, then the decoded length is re-checked because the header can
 * be absent under chunked encoding, or simply wrong.
 */
export async function readJsonBody<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  return readJsonBodyCore(req, schema, {
    maxBytes: MAX_BODY_BYTES,
    onError: (f) => {
      if (f.kind === "too_large") return new PayloadTooLargeError("Request body is too large.");
      if (f.kind === "invalid_json") return new InvalidRequestError("Request body is not valid JSON.");
      const path = f.issue?.path.join(".");
      return new InvalidRequestError(
        path ? `${path}: ${f.issue?.message}` : (f.issue?.message ?? "Invalid request.")
      );
    },
  });
}

/* -------------------------------------------------------------------------- */
/* The wrapper                                                                */
/* -------------------------------------------------------------------------- */

export type RouteContext<TIn> = {
  userId: string;
  /**
   * The caller's `user_settings` row, as authentication just read it. A route handler is
   * where `cache()` does nothing, so pass this on (`entitlementsFromSettings`,
   * `userHasApolloKey(userId, settings)`) rather than reading the row again.
   */
  settings: Awaited<ReturnType<typeof requireExtensionUser>>["settings"];
  input: TIn;
  req: Request;
};

/** What the panel is told when a request fails for a reason of Orbit's own. */
export const SERVER_ERROR_WORDS = "Orbit is having a moment. Try again.";

function toErrorResponse(error: unknown, userId: string | null, shown: string | null) {
  if (error instanceof ExtensionUnauthorizedError) {
    return jsonError({ code: "unauthorized", message: error.message });
  }
  if (error instanceof ExtensionRateLimitError) {
    return jsonError({
      code: "rate_limited",
      message: error.message,
      retryAfterSeconds: error.retryAfterSeconds,
    });
  }
  // Re-applied after a main merge dropped it: without this arm a plan refusal left the
  // extension with a 500 and "Something went wrong" instead of a reason it could act on.
  if (isPaywallError(error)) {
    return jsonError({ code: "payment_required", message: error.message });
  }
  if (error instanceof PayloadTooLargeError) {
    return jsonError({ code: "payload_too_large", message: error.message });
  }
  if (error instanceof InvalidRequestError) {
    return jsonError({ code: "invalid_request", message: error.message });
  }
  if (error instanceof ContactNotFoundError) {
    return jsonError({ code: "not_found", message: "Contact not found." });
  }
  if (error instanceof ExtensionRouteError) {
    return jsonError({
      code: error.code,
      message: error.message,
      candidates: error.candidates,
    });
  }

  // Never leak internals to the extension; the detail goes to the server log.
  reportError(error, { where: "extension.route", userId, words: shown ?? undefined, seen: shown ? true : undefined });
  return jsonError({ code: "server_error", message: SERVER_ERROR_WORDS });
}

/**
 * Build a route handler that authenticates, throttles, validates, and wraps the
 * result in the standard envelope.
 *
 * `schema` is omitted for GET/DELETE routes that take no body.
 */
export function extensionRoute<TIn, TOut>(config: {
  schema?: z.ZodType<TIn>;
  cost?: RouteCost;
  /**
   * Set ONLY on routes that perform something the person asked for (save, log, schedule,
   * roster, starters). The session probe `GET /me`, the background `POST /resolve` and
   * `POST /parse`, and the contact search are not actions and must not set it: that is what
   * keeps `extension_action` a count of use rather than of background chatter.
   */
  action?: ExtensionAction;
  /** The page adapter's site for `extension_action`, from the validated body. Else `other`. */
  siteOf?: (input: TIn) => string | null | undefined;
  /**
   * What the panel puts on screen when this fails for a reason of Orbit's own: the answer's
   * `SERVER_ERROR_WORDS`, or the panel's own line. The error is saved with it, as what this person
   * read. Leave it out when the panel says nothing, or when only some of its calls do and the
   * request doesn't tell which this was; give a function when it does.
   */
  shown?: string | ((input: TIn) => string | null);
  handler: (ctx: RouteContext<TIn>) => Promise<TOut>;
}) {
  return async function handle(req: Request) {
    let account: string | null = null;
    let shown = typeof config.shown === "string" ? config.shown : null;
    try {
      const { userId, settings } = await requireExtensionUser(req);
      account = userId;
      const version = extensionVersionFrom(req.headers);
      await consumeBudget(userId, config.cost ?? "request", version);

      // An account that only ever uses the extension never renders a web page, so nothing
      // else would attribute it. Idempotent; off the request path.
      noteMachineSurfaceAccount(userId, settings);
      // The first authenticated request after install announces itself with a header; the
      // event id is per account, so it can arrive more than once without counting twice.
      if (req.headers.get(EXTENSION_INSTALL_HEADER)?.trim() === "1") {
        trackExtensionInstalled({ userId, version, userAgent: req.headers.get("user-agent") });
      }

      const input = config.schema
        ? await readJsonBody(req, config.schema)
        : (undefined as TIn);
      if (typeof config.shown === "function") shown = config.shown(input);

      let data: TOut;
      try {
        data = await config.handler({ userId, settings, input, req });
      } catch (error) {
        // An attempted action that failed is still an action: ok=false. Auth, budget and
        // validation failures above never reach here, so they are not counted.
        if (config.action) {
          trackExtensionAction({
            userId,
            action: config.action,
            site: eventSiteFrom(config.siteOf?.(input)),
            ok: false,
          });
        }
        throw error;
      }
      if (config.action) {
        trackExtensionAction({
          userId,
          action: config.action,
          site: eventSiteFrom(config.siteOf?.(input)),
          ok: true,
        });
      }
      return jsonOk(data);
    } catch (error) {
      return toErrorResponse(error, account, shown);
    }
  };
}

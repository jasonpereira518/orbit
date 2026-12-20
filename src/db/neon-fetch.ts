/**
 * The `fetch` the Neon HTTP driver uses for every statement.
 *
 * Without it a stalled connection held its request for Node's default of about 300 s, so a
 * slow or waking Neon compute turned a page into a function killed at `maxDuration`, and one
 * transient 502/503 or dropped connection failed the request on its first attempt.
 *
 *   - Every statement gets a deadline (`DB_QUERY_TIMEOUT_MS`, default 30 s). The role's
 *     `statement_timeout` bounds the server side; this bounds the wire.
 *   - Schema statements (CREATE, ALTER, DROP, REINDEX, ...) get a longer one
 *     (`DB_DDL_TIMEOUT_MS`, default 280 s, inside the build and function limits): an index
 *     build on a large table can legitimately take minutes, and cutting it off would fail
 *     the build or leave the schema half-applied.
 *   - A plain read (SELECT / SHOW) that fails to connect or gets a 502/503/504 is retried
 *     ONCE after a short jittered pause. Writes, batches, locks and anything else are never
 *     retried here: the caller cannot tell whether a failed write landed.
 *   - A timeout is not retried: a second full wait would only double the stall.
 *
 * Ported from claude/youthful-johnson-s3u52r (9bcaa4e93); the schema-statement deadline is new.
 * Pure of app imports so a smoke script can load it.
 */

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_DDL_TIMEOUT_MS = 280_000;
const RETRY_STATUSES = new Set([502, 503, 504]);
const DDL = /^(create|alter|drop|reindex|vacuum|analyze|cluster|comment|grant|revoke|do)\b/i;

function msFrom(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1_000 ? n : fallback;
}

export function dbQueryTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  return msFrom(env.DB_QUERY_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
}

export function dbDdlTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  return Math.max(msFrom(env.DB_DDL_TIMEOUT_MS, DEFAULT_DDL_TIMEOUT_MS), dbQueryTimeoutMs(env));
}

/** The statement text of a single-statement request body, or null (a batch, or unreadable). */
function statementOf(body: unknown): string | null {
  if (typeof body !== "string") return null;
  let parsed: { query?: unknown; queries?: unknown };
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (parsed.queries !== undefined) return null; // a batch is a transaction
  return typeof parsed.query === "string" ? parsed.query.trim() : null;
}

/** Whether the request body is one plain read statement the driver may safely send twice. */
export function isRetryableRead(body: unknown): boolean {
  const text = statementOf(body);
  if (!text || !/^(select|show)\b/i.test(text)) return false;
  return !/\bfor\s+(update|share|no\s+key\s+update|key\s+share)\b/i.test(text);
}

/** Whether the request body is a schema statement, which gets the longer deadline. */
export function isSchemaStatement(body: unknown): boolean {
  const text = statementOf(body);
  return Boolean(text && DDL.test(text.replace(/^(--[^\n]*\n\s*)+/, "")));
}

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export function createResilientFetch(
  base: FetchLike = (input, init) => fetch(input, init),
  options: { timeoutMs?: number; ddlTimeoutMs?: number; retryDelayMs?: () => number } = {}
): FetchLike {
  const retryDelayMs = options.retryDelayMs ?? (() => 200 + Math.random() * 400);
  return async (input, init) => {
    const timeoutMs = isSchemaStatement(init?.body)
      ? (options.ddlTimeoutMs ?? dbDdlTimeoutMs())
      : (options.timeoutMs ?? dbQueryTimeoutMs());
    const attempt = () => base(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    const retryable = isRetryableRead(init?.body);
    try {
      const res = await attempt();
      if (!retryable || !RETRY_STATUSES.has(res.status)) return res;
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      if (!retryable || timedOut) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs()));
    return attempt();
  };
}

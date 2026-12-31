import { sql } from "drizzle-orm";
import { reportError } from "@/lib/report-error";
import { and, desc, eq, gt } from "drizzle-orm";
import { SCHEMA_VERSION, getDb, isPgvectorAvailable, rowsOf } from "@/db";
import { errorEvents, opsAlertState } from "@/db/schema";
import { ERROR_SOURCES } from "@/lib/error-events";
import { getEnvReport } from "@/lib/env";
import { getCronHealth, getSystemIssues, isSweepQuiet, recentWebhookOutcomes } from "@/lib/admin-system";
import { TimeoutError, withTimeout } from "@/lib/async";

/**
 * The health probe behind `GET /api/health`.
 *
 * Polled by the external uptime monitor and by the GitHub Actions scheduler (a healthy
 * anonymous answer is served from the CDN between ticks, see `healthCacheControl`), so it has
 * three obligations: answer 503 for the two things that make the whole app wrong (the
 * database is unreachable, or the schema is BEHIND the code), never hang past the
 * monitor's own timeout, and never tell an anonymous caller anything about
 * configuration. The DEEP view — behind HEALTH_TOKEN — adds the operational facts the ops
 * sweep also reads; a degraded deep view is still HTTP 200, because "a cron is late" must
 * not page as "the site is down". A schema AHEAD of the code is a rollback — the previous
 * deployment promoted over a newer database — and answers 200 "degraded" for the same
 * reason: it must not page, and the scheduler keys every job on this probe.
 *
 * A function killed at its `maxDuration` never answers at all; the monitor's response-time
 * alert is what covers that class, which is why the probe also reports DB latency.
 */

export type HealthReason = "db_error" | "db_timeout" | "schema_mismatch";

export type HealthReport = {
  status: "ok" | "degraded" | "down";
  httpStatus: 200 | 503;
  checkedAt: string;
  /** `VERCEL_GIT_COMMIT_SHA` — the only code production is running. */
  sha: string | null;
  deploymentId: string | null;
  builtAt: string | null;
  env: string | null;
  /** `ahead` is a rollback: the database was migrated by a newer deployment than this one. */
  schema: { expected: number; recorded: number | null; ahead: boolean };
  db: { ok: boolean; latencyMs: number | null; reason: HealthReason | null };
  cron?: {
    processStalled: { state: string | null; startedAt: string | null; missed: boolean };
    sweep: { state: string | null; startedAt: string | null };
  };
  webhooks?: Record<string, string[]>;
  issues?: { wedged: number; overdue: number; calendarErrors: number; needsReauth: number };
  config?: {
    missingRequired: string[];
    warnings: number;
    sentry: boolean;
    slack: boolean;
    pgvector: boolean | null;
    /**
     * The session's `statement_timeout`, as Postgres reports it ("20s", or "0" for none).
     * Null when the probe could not read it.
     */
    statementTimeout: string | null;
  };
  alerts?: Array<{ id: string; severity: string; openedAt: string; title: string | null }>;
  /** Slow calls recorded in the last hour (see perf-trace.ts). */
  slowCallsLastHour?: number;
};

const DEFAULT_TIMEOUT_MS = 4_000;

/** The scheduler ticks at :00 and :30 (`src/lib/schedules.ts`). */
const TICK_SECONDS = 30 * 60;
const AFTER_TICK_SECONDS = 2 * 60;

/**
 * `Cache-Control` for `GET /api/health`.
 *
 * Uptime monitors poll the anonymous view, some every minute, and every uncached answer is a
 * function run plus a statement on Neon. A query a minute means the Free compute never reaches
 * its five idle minutes, never suspends, and runs out of hours mid-month: that is how
 * production went down in November 2026. So a healthy anonymous answer is cached on the CDN
 * until two minutes after the next tick. The re-check then lands while the tick already has
 * the database awake, and a monitor costs nothing in between, whatever its interval.
 *
 * Never cached: the deep view, and any answer that is not `ok`. A monitor must hear "down" or
 * "degraded" from the function itself, and stop hearing it the moment it clears.
 *
 * The price: a database that dies between ticks still reads `ok` here for up to 32 minutes.
 * The sweep's heartbeat (30 min period, see docs/RUNBOOK.md) covers that window.
 */
export function healthCacheControl(view: { deep: boolean; status: HealthReport["status"] }, now: Date): string {
  if (view.deep || view.status !== "ok") return "no-store";
  const sinceTick = Math.floor(now.getTime() / 1000) % TICK_SECONDS;
  return `public, s-maxage=${TICK_SECONDS - sinceTick + AFTER_TICK_SECONDS}`;
}

/** The recorded schema version, via one statement on the real database. */
async function probeSchemaVersion(): Promise<{ recorded: number | null }> {
  const db = await getDb();
  const res = await db.execute(sql`SELECT version FROM schema_migrations WHERE id = 1`);
  const row = rowsOf<{ version: number | string }>(res)[0];
  return { recorded: row ? Number(row.version) : null };
}

/**
 * The role's `statement_timeout`.
 *
 * `docs/RUNBOOK.md` instructs setting this on the Neon role and nothing ever checked that
 * anyone did — and the HTTP driver cannot set it per session, so if the role does not carry
 * it, no query in production has an upper bound and one runaway scan degrades every user on
 * a shared compute. A setting nobody checks is a setting nobody has, so it is reported here
 * where the ops sweep and /admin/health can both see it.
 */
export async function probeStatementTimeout(): Promise<string | null> {
  const db = await getDb();
  const res = await db.execute(sql`SHOW statement_timeout`);
  const row = rowsOf<{ statement_timeout: string }>(res)[0];
  return row?.statement_timeout ?? null;
}

/**
 * The size of the database in bytes. The plan's storage limit is a wall: past it writes fail
 * and the whole product stops taking captures, syncs and sign-ups. Nothing watched the number
 * against the limit, so the first sign would have been the failure.
 */
export async function probeDatabaseSize(): Promise<number | null> {
  const db = await getDb();
  const res = await db.execute(sql`SELECT pg_database_size(current_database())::bigint AS bytes`);
  const bytes = Number(rowsOf<{ bytes: string | number }>(res)[0]?.bytes);
  return Number.isFinite(bytes) ? bytes : null;
}

/** Best-effort: a failing section reads as null rather than failing the probe. */
async function section<T>(work: () => Promise<T>, ms: number): Promise<T | null> {
  try {
    return await withTimeout(work(), ms);
  } catch (err) {
    reportError(err, { where: "admin.health.section", level: "warning" });
    return null;
  }
}

export async function checkHealth(options: {
  deep: boolean;
  timeoutMs?: number;
  now?: Date;
  probeDb?: () => Promise<{ recorded: number | null }>;
  /** Test seam: replace the cron-run read. */
  cronHealth?: typeof getCronHealth;
}): Promise<HealthReport> {
  const now = options.now ?? new Date();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const probe = options.probeDb ?? probeSchemaVersion;
  const cronHealth = options.cronHealth ?? getCronHealth;

  const started = Date.now();
  let recorded: number | null = null;
  let reason: HealthReason | null = null;
  let ahead = false;
  try {
    ({ recorded } = await withTimeout(probe(), timeoutMs));
    if (recorded === null || recorded < SCHEMA_VERSION) reason = "schema_mismatch";
    else if (recorded > SCHEMA_VERSION) ahead = true;
  } catch (err) {
    reportError(err, { where: "admin.health.db-probe", level: "warning" });
    reason = err instanceof TimeoutError ? "db_timeout" : "db_error";
  }
  const latencyMs = reason === "db_error" || reason === "db_timeout" ? null : Date.now() - started;

  const report: HealthReport = {
    status: reason ? "down" : ahead ? "degraded" : "ok",
    httpStatus: reason ? 503 : 200,
    checkedAt: now.toISOString(),
    sha: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
    deploymentId: process.env.VERCEL_DEPLOYMENT_ID ?? null,
    builtAt: process.env.BUILD_TIME ?? null,
    env: process.env.VERCEL_ENV ?? null,
    schema: { expected: SCHEMA_VERSION, recorded, ahead },
    db: { ok: !reason || reason === "schema_mismatch", latencyMs, reason },
  };

  if (!options.deep || report.status === "down") return report;

  const [nightly, sweep, webhooks, issues, alerts, slow, pgvector, statementTimeout] = await Promise.all([
    section(() => cronHealth("imports.process-stalled", now), timeoutMs),
    section(() => cronHealth("ops.sweep", now), timeoutMs),
    section(() => recentWebhookOutcomes(5, now), timeoutMs),
    section(() => getSystemIssues(now), timeoutMs),
    section(async () => {
      const db = await getDb();
      return db
        .select()
        .from(opsAlertState)
        .where(eq(opsAlertState.active, true))
        .orderBy(desc(opsAlertState.openedAt));
    }, timeoutMs),
    section(async () => {
      const db = await getDb();
      const [row] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(errorEvents)
        .where(
          and(
            eq(errorEvents.source, ERROR_SOURCES.perfSlow),
            gt(errorEvents.createdAt, new Date(now.getTime() - 60 * 60 * 1000))
          )
        );
      return row?.n ?? 0;
    }, timeoutMs),
    section(async () => isPgvectorAvailable(), timeoutMs),
    section(probeStatementTimeout, timeoutMs),
  ]);

  const envReport = getEnvReport();
  report.cron = {
    processStalled: {
      state: nightly?.lastRun?.state ?? null,
      startedAt: nightly?.lastRun?.startedAt.toISOString() ?? null,
      missed: nightly?.missed ?? true,
    },
    sweep: {
      state: sweep?.lastRun?.state ?? null,
      startedAt: sweep?.lastRun?.startedAt.toISOString() ?? null,
    },
  };
  report.webhooks = webhooks ?? {};
  report.issues = issues ?? { wedged: 0, overdue: 0, calendarErrors: 0, needsReauth: 0 };
  report.config = {
    missingRequired: envReport.missingRequired,
    warnings: envReport.warnings.length,
    sentry: Boolean(process.env.SENTRY_DSN),
    slack: Boolean(process.env.SLACK_OPS_WEBHOOK_URL),
    pgvector,
    statementTimeout,
  };
  report.alerts = (alerts ?? []).map((a) => ({
    id: a.id,
    severity: a.severity,
    openedAt: a.openedAt.toISOString(),
    title: typeof a.detail?.title === "string" ? a.detail.title : null,
  }));
  report.slowCallsLastHour = slow ?? 0;

  // The nightly job's 25 h window cannot see a dead scheduler; the thirty-minute sweep can.
  // A sweep section that timed out (null) is unknown, not quiet.
  const degraded =
    report.cron.processStalled.missed ||
    (sweep !== null && isSweepQuiet(sweep.lastRun, now)) ||
    envReport.missingRequired.length > 0 ||
    (report.alerts ?? []).some((a) => a.severity !== "info") ||
    Object.values(report.issues).some((n) => n > 0);
  if (degraded) report.status = "degraded";
  return report;
}

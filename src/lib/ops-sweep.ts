import { oldestDueAgeMs } from "@/lib/provider-connections";
import { probeStatementTimeout } from "@/lib/health";
import { and, desc, eq, gt, inArray, isNotNull, like, lt, or, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { contacts, cronRuns, errorEvents, imports, opsAlertState, dataPurgeRuns, rateLimitBuckets } from "@/db/schema";
import { RATE_LIMITS } from "@/lib/rate-limit";
import { aiErrorBreakdown } from "@/lib/admin-health";
import {
  OUR_ERROR_KINDS,
  getOutreachQueueHealth,
  getSystemIssues,
  recentWebhookOutcomes,
} from "@/lib/admin-system";
import { deriveCronRunState, finishCronRun, startCronRun, type CronRunStatus } from "@/lib/cron-runs";
import { getEnvReport } from "@/lib/env";
import { ERROR_SOURCES } from "@/lib/error-events";
import {
  PARTIAL_STREAK,
  evaluateOpsConditions,
  planTransitions,
  type OpsAlertRow,
  type OpsCondition,
  type OpsSnapshot,
} from "@/lib/ops-alerts";
import { loadManagedAiOpsFacts } from "@/lib/managed-ai-ops";
import { deliverToSlack, notifyOpsFailure, type OpsDelivery } from "@/lib/ops-notify";
import { shouldRecordThrottled } from "@/lib/throttle-latch";
import { prunePageViews } from "@/lib/page-views";
import { loadProductOpsFacts } from "@/lib/product-ops";
import { formatWeeklyCostReport, isoWeekKey, loadSpendOpsFacts, loadWeeklyCostReport, weeklyReportDue } from "@/lib/spend-ops";
import { reportAndContinue, reportError } from "@/lib/report-error";

export type { OpsDelivery } from "@/lib/ops-notify";

/**
 * The ten-minute known-condition sweep: load, evaluate, diff against what was already
 * said, deliver the difference, remember. Triggered by `POST /api/ops/sweep` from QStash
 * every ten minutes, from the GitHub drift run every thirty (Hobby crons are daily), and by the admin "Run sweep now"
 * button. Records itself in `cron_runs` as `ops.sweep`.
 *
 * If the database itself is unreachable this throws before recording anything, and the
 * route answers 503 without notifying: "the database is down" is owned by the external
 * uptime monitor, and a ten-minute cadence would otherwise repeat it six times an hour.
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export type DeployFacts = { mainSha: string; mainCommittedAt: Date } | null;

export async function loadOpsSnapshot(now: Date, deploy: DeployFacts): Promise<OpsSnapshot> {
  const db = await getDb();
  const hourAgo = new Date(now.getTime() - HOUR_MS);
  const dayAgo = new Date(now.getTime() - DAY_MS);

  const [
    lastNightly,
    lastSyncRun,
    lastJobFeedRun,
    lastRadarRun,
    lastRadarDigest,
    lastWorkHistoryRun,
    lastEmailIntelRun,
    webhooks,
    issues,
    outreach,
    aiGroups,
    errorsLastHour,
    failedImports,
    lastDrain,
    backfillAgg,
    unattributedAgg,
    backlogAgg,
    refusalRes,
    disarmedRes,
    budgetAgg,
    managedAi,
    [stuckPurgeRow],
    statementTimeout,
    syncOldestDueAgeMs,
    [aiSecurityRow],
    spend,
    product,
  ] = await Promise.all([
      db
        .select()
        .from(cronRuns)
        .where(eq(cronRuns.job, "imports.process-stalled"))
        .orderBy(desc(cronRuns.startedAt))
        .limit(PARTIAL_STREAK),
      db
        .select()
        .from(cronRuns)
        .where(eq(cronRuns.job, "sync.run"))
        .orderBy(desc(cronRuns.startedAt))
        .limit(1),
      db
        .select()
        .from(cronRuns)
        .where(eq(cronRuns.job, "jobs.feed-sweep"))
        .orderBy(desc(cronRuns.startedAt))
        .limit(1),
      db
        .select()
        .from(cronRuns)
        .where(eq(cronRuns.job, "radar.run"))
        .orderBy(desc(cronRuns.startedAt))
        .limit(1),
      db
        .select()
        .from(cronRuns)
        .where(eq(cronRuns.job, "radar.digest"))
        .orderBy(desc(cronRuns.startedAt))
        .limit(1),
      db
        .select()
        .from(cronRuns)
        .where(eq(cronRuns.job, "work-history.sweep"))
        .orderBy(desc(cronRuns.startedAt))
        .limit(1),
      db
        .select()
        .from(cronRuns)
        .where(eq(cronRuns.job, "email-intel.sweep"))
        .orderBy(desc(cronRuns.startedAt))
        .limit(1),
      recentWebhookOutcomes(5, now),
      getSystemIssues(now),
      getOutreachQueueHealth(now),
      aiErrorBreakdown(1, now),
      db
        .select({ source: errorEvents.source, n: sql<number>`count(*)::int` })
        .from(errorEvents)
        .where(gt(errorEvents.createdAt, hourAgo))
        .groupBy(errorEvents.source),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(imports)
        .where(and(eq(imports.status, "failed"), gt(imports.updatedAt, dayAgo))),
      db
        .select()
        .from(cronRuns)
        .where(eq(cronRuns.job, "webhooks.drain"))
        .orderBy(desc(cronRuns.startedAt))
        .limit(1),
      db
        .select({
          accounts: sql<number>`count(distinct ${errorEvents.userId})::int`,
          kinds: sql<string | null>`string_agg(distinct ${errorEvents.kind}, ',')`,
        })
        .from(errorEvents)
        .where(and(eq(errorEvents.source, ERROR_SOURCES.backfillFailed), gt(errorEvents.createdAt, dayAgo))),
      db
        .select({ kind: errorEvents.kind, n: sql<number>`count(*)::int` })
        .from(errorEvents)
        .where(and(eq(errorEvents.source, ERROR_SOURCES.stripeUnattributed), gt(errorEvents.createdAt, dayAgo)))
        .groupBy(errorEvents.kind),
      db
        .select({
          // Single-table select, so the unprefixed column in the template is unambiguous.
          accounts: sql<number>`(count(distinct ${contacts.userId}) filter (where ${contacts.embeddingStaleAt} < now() - interval '6 hours'))::int`,
          oldest: sql<string | Date | null>`min(${contacts.embeddingStaleAt})`,
        })
        .from(contacts)
        .where(isNotNull(contacts.embeddingStaleAt)),
      // One statement for both provider-refusal signals Phase 3a hands over.
      db.execute(sql`
        SELECT
          (SELECT count(*) FROM embedding_failures WHERE failed_at > now() - interval '24 hours')::int AS unembeddable,
          (SELECT count(DISTINCT user_id) FROM usage_events
            WHERE error_kind = 'quota' AND created_at > now() - interval '24 hours')::int AS quota_accounts
      `),
      db.execute(sql`
        SELECT count(*)::int AS n FROM gmail_connections
         WHERE status = 'active' AND next_sync_at IS NULL AND sync_error IS NOT NULL
           AND scopes LIKE '%calendar.readonly%'
      `),
      // `consumeBucket` increments before it refuses, so count > limit inside the window
      // means at least one request was refused. Thresholds come from RATE_LIMITS, never literals.
      db
        .select({ bucket: rateLimitBuckets.bucket, count: rateLimitBuckets.count })
        .from(rateLimitBuckets)
        .where(
          and(
            or(like(rateLimitBuckets.bucket, "avatarSource.shared:%"), like(rateLimitBuckets.bucket, "apollo.%")),
            gt(rateLimitBuckets.windowStartedAt, dayAgo)
          )
        ),
      loadManagedAiOpsFacts(now),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(dataPurgeRuns)
        // Also `running` with no attempt in two hours: the hourly resume (process-stalled)
        // retries anything idle for ten minutes, so such a run was stranded and nobody is on it.
        .where(
          or(
            eq(dataPurgeRuns.status, "failed"),
            and(eq(dataPurgeRuns.status, "running"), lt(dataPurgeRuns.lastAttemptAt, new Date(now.getTime() - 2 * HOUR_MS)))
          )
        ),
      // Production only: PGlite and preview branches report Postgres's default of 0, which
      // would open this condition in every local sweep and smoke run.
      process.env.VERCEL_ENV === "production" ? probeStatementTimeout().catch(reportAndContinue({ where: "ops.sweep.statement-timeout-probe" }, null)) : null,
      oldestDueAgeMs("google", now).catch(reportAndContinue({ where: "ops.sweep.oldest-due-age" }, null)),
      // `ai.security` events and the accounts they span — see AI_SECURITY_ALERT_EVENTS.
      db
        .select({
          events: sql<number>`count(*)::int`,
          accounts: sql<number>`count(distinct ${errorEvents.userId})::int`,
        })
        .from(errorEvents)
        .where(and(eq(errorEvents.source, ERROR_SOURCES.aiSecurity), gt(errorEvents.createdAt, hourAgo))),
      // Money facts are optional in the snapshot: a failed read costs the spend alerts for one
      // sweep, never the whole alerting run.
      loadSpendOpsFacts(now).catch((err) => {
        reportError(err, { where: "job.ops-sweep.spend", level: "warning" });
        return undefined;
      }),
      loadProductOpsFacts(now).catch((err) => {
        reportError(err, { where: "job.ops-sweep.product", level: "warning" });
        return undefined;
      }),
    ]);

  const bySource = new Map(errorsLastHour.map((r) => [r.source, r.n]));
  const perfSlow = bySource.get(ERROR_SOURCES.perfSlow) ?? 0;
  const stripeCheckout = bySource.get(ERROR_SOURCES.stripeCheckout) ?? 0;
  const resendRejected = bySource.get(ERROR_SOURCES.resendRejected) ?? 0;
  const otherErrors = [...bySource.entries()]
    // `ai.security` has a condition of its own (below); counting it here too would open the
    // generic error-rate alert for what is a guard doing its job.
    .filter(
      ([source]) =>
        source !== ERROR_SOURCES.perfSlow &&
        source !== ERROR_SOURCES.backfillFailed &&
        source !== ERROR_SOURCES.aiSecurity
    )
    .reduce((sum, [, n]) => sum + n, 0);

  const outages = new Map<string, { provider: string | null; errorKind: string; accounts: number }>();
  for (const g of aiGroups) {
    if (!OUR_ERROR_KINDS.has(g.errorKind)) continue;
    const key = g.provider ?? "unknown";
    const prev = outages.get(key);
    if (!prev || g.accounts > prev.accounts) {
      outages.set(key, { provider: g.provider, errorKind: g.errorKind, accounts: g.accounts });
    }
  }

  const refusals = rowsOf<{ unembeddable: number; quota_accounts: number }>(refusalRes)[0];

  const nightly = lastNightly[0];
  const syncRun = lastSyncRun[0];
  const drainRun = lastDrain[0];
  const jobFeedRun = lastJobFeedRun[0];
  const radarRun = lastRadarRun[0];
  const radarDigest = lastRadarDigest[0];
  const workHistoryRun = lastWorkHistoryRun[0];
  const emailIntelRun = lastEmailIntelRun[0];
  return {
    cron: {
      processStalled: {
        lastStartedAt: nightly?.startedAt ?? null,
        lastState: nightly ? deriveCronRunState(nightly, now) : null,
      },
      syncRun: {
        lastStartedAt: syncRun?.startedAt ?? null,
        lastState: syncRun ? deriveCronRunState(syncRun, now) : null,
      },
      drain: {
        lastStartedAt: drainRun?.startedAt ?? null,
        lastState: drainRun ? deriveCronRunState(drainRun, now) : null,
      },
      jobFeed: {
        lastStartedAt: jobFeedRun?.startedAt ?? null,
        lastState: jobFeedRun ? deriveCronRunState(jobFeedRun, now) : null,
      },
      radarRun: {
        lastStartedAt: radarRun?.startedAt ?? null,
        lastState: radarRun ? deriveCronRunState(radarRun, now) : null,
      },
      radarDigest: {
        lastStartedAt: radarDigest?.startedAt ?? null,
        lastState: radarDigest ? deriveCronRunState(radarDigest, now) : null,
      },
      workHistory: {
        lastStartedAt: workHistoryRun?.startedAt ?? null,
        lastState: workHistoryRun ? deriveCronRunState(workHistoryRun, now) : null,
      },
      emailIntel: {
        lastStartedAt: emailIntelRun?.startedAt ?? null,
        lastState: emailIntelRun ? deriveCronRunState(emailIntelRun, now) : null,
      },
    },
    processStalledRecent: lastNightly.map((r) => deriveCronRunState(r, now)),
    backfillFailures24h: {
      accounts: backfillAgg[0]?.accounts ?? 0,
      kinds: backfillAgg[0]?.kinds ? backfillAgg[0].kinds.split(",") : [],
    },
    embeddingBacklog: {
      accounts: backlogAgg[0]?.accounts ?? 0,
      oldestAt: backlogAgg[0]?.oldest ? new Date(backlogAgg[0].oldest) : null,
    },
    stripeUnattributed24h: {
      fulfilments: unattributedAgg.filter((r) => r.kind.startsWith("checkout.session.")).reduce((sum, r) => sum + r.n, 0),
      other: unattributedAgg.filter((r) => !r.kind.startsWith("checkout.session.")).reduce((sum, r) => sum + r.n, 0),
    },
    webhooks,
    stripeCheckoutErrorsLastHour: stripeCheckout,
    resendRejectedLastHour: resendRejected,
    aiSecurityLastHour: { events: aiSecurityRow?.events ?? 0, accounts: aiSecurityRow?.accounts ?? 0 },
    wedgedImports: issues.wedged,
    failedImportsLast24h: failedImports[0]?.n ?? 0,
    outreach: { overdue: outreach.overdue, oldestOverdueDays: outreach.oldestOverdueDays },
    aiOutages: [...outages.values()],
    errorEventsLastHour: otherErrors,
    perfSlowLastHour: perfSlow,
    missingRequiredEnv: getEnvReport().missingRequired,
    missingExpectedEnv: getEnvReport().missingExpected,
    statementTimeout,
    syncOldestDueAgeMs,
    calendarDisarmed: Number(rowsOf<{ n: number }>(disarmedRes)[0]?.n ?? 0),
    sharedBudgets: {
      avatarSourcesExhausted: budgetAgg
        .filter((r) => r.bucket.startsWith("avatarSource.shared:") && r.count > RATE_LIMITS.avatarSourceShared.limit)
        .map((r) => r.bucket.slice("avatarSource.shared:".length))
        .sort(),
      apolloCapHits: budgetAgg.filter(
        (r) =>
          (r.bucket.startsWith("apollo.search:") && r.count > RATE_LIMITS.apolloSearch.limit) ||
          (r.bucket.startsWith("apollo.enrich:") && r.count > RATE_LIMITS.apolloEnrich.limit)
      ).length,
    },
    aiRefusals24h: {
      unembeddable: Number(refusals?.unembeddable ?? 0),
      quotaAccounts: Number(refusals?.quota_accounts ?? 0),
    },
    deploy: deploy
      ? { prodSha: process.env.VERCEL_GIT_COMMIT_SHA ?? null, ...deploy }
      : null,
    reauthNeeded: issues.needsReauth,
    wedgedSyncs: issues.syncWedged,
    failingSyncs: issues.syncFailing,
    stuckPurges: stuckPurgeRow?.n ?? 0,
    managedAi,
    spend,
    product,
  };
}

export type OpsSweepDeps = {
  deliver: (d: OpsDelivery) => Promise<void>;
  now: () => Date;
  /** Tells the uptime monitor the sweep is alive. Only ever called after a completed sweep. */
  heartbeat: () => Promise<void>;
  /** Whether this sweep sends the Monday cost line. A seam so a test is not at the mercy of the weekday. */
  weeklyReportDue: (now: Date) => boolean;
  /** Tells a human the sweep itself failed. Throttled, and never throws. */
  notifyFailure: (text: string) => Promise<void>;
};

/**
 * Better Stack heartbeat: a GET the monitor expects every thirty minutes (set its period to
 * 30 min with a grace of 15 or more). When it stops arriving — a dead tick, a broken
 * deploy — the monitor pages. Best-effort;
 * a slow heartbeat endpoint must not fail the sweep that just succeeded.
 */
async function pingHeartbeat(): Promise<void> {
  const url = process.env.BETTERSTACK_HEARTBEAT_URL?.trim();
  if (!url) return;
  try {
    await fetch(url, { method: "GET", signal: AbortSignal.timeout(5_000) });
  } catch (err) {
    // The monitor will notice the gap if this keeps failing. Reported (throttled) so the
    // cause is on record when it does.
    reportError(err, { where: "job.ops-sweep.heartbeat", level: "warning" });
  }
}

export type OpsSweepResult = {
  status: CronRunStatus;
  evaluated: number;
  opened: string[];
  reminded: string[];
  recovered: string[];
  active: string[];
  deliveryFailures: number;
  /** Conditions whose Slack message failed this sweep. Their state is persisted regardless. */
  undelivered: string[];
};

async function loadPreviousRows(): Promise<OpsAlertRow[]> {
  const db = await getDb();
  const rows = await db.select().from(opsAlertState);
  return rows.map((r) => ({
    id: r.id,
    severity: r.severity,
    active: r.active,
    openedAt: r.openedAt,
    lastSeenAt: r.lastSeenAt,
    lastNotifiedAt: r.lastNotifiedAt,
    notifyCount: r.notifyCount,
    detail: r.detail,
  }));
}

/** A recovered row, re-shaped so the delivery can name what recovered. */
function conditionFromRow(row: OpsAlertRow): OpsCondition {
  const d = row.detail as { title?: unknown; detail?: unknown; href?: unknown };
  return {
    id: row.id,
    severity: row.severity,
    title: typeof d.title === "string" ? d.title : row.id,
    detail: typeof d.detail === "string" ? d.detail : "",
    href: typeof d.href === "string" ? d.href : undefined,
  };
}

export async function runOpsSweep(options: {
  trigger: "schedule" | "manual";
  deploy?: DeployFacts;
  deps?: Partial<OpsSweepDeps>;
  /** Test hook: reshape the loaded snapshot before evaluation. */
  snapshotOverride?: (snapshot: OpsSnapshot) => OpsSnapshot;
}): Promise<OpsSweepResult> {
  const deliver = options.deps?.deliver ?? deliverToSlack;
  const heartbeat = options.deps?.heartbeat ?? pingHeartbeat;
  const notifyFailure = options.deps?.notifyFailure ?? notifyOpsFailure;
  const reportDue = options.deps?.weeklyReportDue ?? weeklyReportDue;
  const now = (options.deps?.now ?? (() => new Date()))();

  // Fails loudly (throws) if the database is down — see the module note.
  const db = await getDb();
  const run = await startCronRun("ops.sweep", options.trigger);

  const result: OpsSweepResult = {
    status: "ok",
    evaluated: 0,
    opened: [],
    reminded: [],
    recovered: [],
    active: [],
    deliveryFailures: 0,
    undelivered: [],
  };

  try {
    // Independent reads: nothing between them writes `ops_alert_state`.
    const [loaded, previous] = await Promise.all([
      loadOpsSnapshot(now, options.deploy ?? null),
      loadPreviousRows(),
    ]);
    const snapshot = options.snapshotOverride ? options.snapshotOverride(loaded) : loaded;
    const conditions = evaluateOpsConditions(snapshot, now);
    result.evaluated = conditions.length;
    result.active = conditions.map((c) => c.id);

    const plan = planTransitions(previous, conditions, now);

    const prevById = new Map(previous.map((r) => [r.id, r]));
    const detailOf = (c: OpsCondition) => ({ title: c.title, detail: c.detail, href: c.href ?? null });
    const markNotified = (id: string) =>
      db
        .update(opsAlertState)
        .set({ lastNotifiedAt: now, notifyCount: sql`${opsAlertState.notifyCount} + 1`, updatedAt: now })
        .where(eq(opsAlertState.id, id));

    // State is written BEFORE delivery; delivery only stamps `last_notified_at`. The old order
    // (deliver, then persist) left `ops_alert_state` empty whenever Slack was unset or down —
    // so /admin/health showed nothing at exactly the moment nothing reached a phone either.
    for (const c of plan.open) {
      const prev = prevById.get(c.id);
      // A retry of an undelivered open keeps its opening time; a fresh open or an escalation
      // starts the clock again.
      const openedAt = prev && prev.active && prev.severity === c.severity ? prev.openedAt : now;
      await db
        .insert(opsAlertState)
        .values({
          id: c.id, severity: c.severity, active: true, openedAt, lastSeenAt: now,
          lastNotifiedAt: null, notifyCount: 0, detail: detailOf(c), updatedAt: now,
        })
        .onConflictDoUpdate({
          target: opsAlertState.id,
          set: {
            severity: c.severity, active: true, openedAt, lastSeenAt: now,
            lastNotifiedAt: null, detail: detailOf(c), updatedAt: now,
          },
        });
      try {
        await deliver({ kind: "open", condition: c });
      } catch (err) {
        // Reported, because a delivery that fails is the alerting path itself failing — the
        // one alert Slack can never carry.
        reportError(err, { where: "job.ops-sweep.deliver", extra: { kind: "open", condition: c.id } });
        result.deliveryFailures += 1;
        result.undelivered.push(c.id);
        continue;
      }
      await markNotified(c.id);
      result.opened.push(c.id);
    }

    for (const c of plan.remind) {
      await db
        .update(opsAlertState)
        .set({ lastSeenAt: now, detail: detailOf(c), updatedAt: now })
        .where(eq(opsAlertState.id, c.id));
      try {
        await deliver({ kind: "remind", condition: c });
      } catch (err) {
        // `last_notified_at` is untouched, so the reminder is due again next sweep.
        reportError(err, { where: "job.ops-sweep.deliver", extra: { kind: "remind", condition: c.id } });
        result.deliveryFailures += 1;
        result.undelivered.push(c.id);
        continue;
      }
      await markNotified(c.id);
      result.reminded.push(c.id);
    }

    if (plan.unchanged.length > 0) {
      await db
        .update(opsAlertState)
        .set({ lastSeenAt: now, updatedAt: now })
        .where(inArray(opsAlertState.id, plan.unchanged.map((c) => c.id)));
    }

    // Only the GitHub sweep says where `main` is; the QStash sweeps in between carry no deploy
    // facts, so they cannot judge drift. Without this they would close an open
    // `deploy.drift` that the next GitHub sweep reopens — a Slack open/recover pair per cycle.
    const recover = options.deploy ? plan.recover : plan.recover.filter((r) => r.id !== "deploy.drift");
    for (const row of recover) {
      // Closed first and unconditionally: the page must stop showing a condition that is gone.
      // A recovery message lost to a Slack outage is not retried — the open did reach Slack,
      // and /admin/health shows it closed.
      await db.update(opsAlertState).set({ active: false, updatedAt: now }).where(eq(opsAlertState.id, row.id));
      result.recovered.push(row.id);
      if (row.lastNotifiedAt === null) continue; // nobody was told it opened
      try {
        await deliver({ kind: "recover", condition: conditionFromRow(row) });
      } catch (err) {
        reportError(err, { where: "job.ops-sweep.deliver", extra: { kind: "recover", condition: row.id } });
        result.deliveryFailures += 1;
        result.undelivered.push(row.id);
      }
    }

    // The Monday cost line. Recorded in `ops_alert_state` as an INACTIVE row keyed by ISO
    // week, so it is said once per week, never shows as an open condition, and never
    // "recovers". A failed delivery writes nothing, so the next sweep tries again.
    if (reportDue(now)) {
      const id = `report.weekly:${isoWeekKey(now)}`;
      if (!prevById.has(id)) {
        try {
          const report = formatWeeklyCostReport(await loadWeeklyCostReport(now));
          const condition: OpsCondition = { id, severity: "info", href: "/admin/billing/costs", ...report };
          await deliver({ kind: "open", condition });
          await db.insert(opsAlertState).values({
            id, severity: "info", active: false, openedAt: now, lastSeenAt: now,
            lastNotifiedAt: now, notifyCount: 1, detail: detailOf(condition), updatedAt: now,
          }).onConflictDoNothing();
          result.opened.push(id);
        } catch (err) {
          reportError(err, { where: "job.ops-sweep.weekly-report", level: "warning" });
          result.deliveryFailures += 1;
          result.undelivered.push(id);
        }
      }
    }

    if (result.deliveryFailures > 0) result.status = "partial";

    // Retention for `page_views`, the one table that grows with traffic rather than with
    // the customer base. It rides along here because this is the only thing that already
    // runs on a schedule; a failed prune must not turn an alert sweep into a failed run,
    // so it is caught and reported as a count of zero.
    const prunedViews = await prunePageViews(now).catch(reportAndContinue({ where: "ops.sweep.prune-page-views" }, 0));

    await finishCronRun(run, {
      status: result.status,
      stats: {
        evaluated: result.evaluated,
        active: result.active.length,
        opened: result.opened.length,
        reminded: result.reminded.length,
        recovered: result.recovered.length,
        deliveryFailures: result.deliveryFailures,
        prunedPageViews: prunedViews,
      },
    });
    // The heartbeat means "the alerting path works". A sweep that finished but could not get a
    // single alert through to any channel has not shown that, so it stays silent and the
    // external monitor, which does not depend on Slack, pages instead.
    const nothingGotThrough =
      result.deliveryFailures > 0 && result.opened.length + result.reminded.length + result.recovered.length === 0;
    if (!nothingGotThrough) await heartbeat();
    return result;
  } catch (err) {
    await finishCronRun(run, { status: "failed", error: err });
    // A failed read used to stop every alert and tell nobody except the missing heartbeat,
    // half an hour later. Say so now (at most hourly per instance); the error itself, which
    // can carry SQL, goes to Sentry via the route, not to Slack.
    if (shouldRecordThrottled("ops.sweep.failed", HOUR_MS)) {
      await notifyFailure(
        `:rotating_light: *The ops sweep failed (${err instanceof Error ? err.name : "error"}).* No alert is being evaluated until it runs again. See Sentry (job.ops-sweep) and /admin/health.`
      );
    }
    throw err;
  }
}

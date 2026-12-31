/**
 * Asserts the ops sweep end to end against PGlite: it evaluates conditions, records its
 * own run in `cron_runs`, persists alert state, and delivers ONLY on transitions.
 *
 * Deliveries are injected, so no Slack is involved. The scenario is the one production
 * will actually hit first: no nightly run has ever been recorded, so `cron.missed` opens
 * on the first sweep, stays quiet on the second, and recovers once a run is recorded.
 *
 * Run: npx tsx scripts/smoke-ops-sweep.ts
 */
import "./smoke/_env";
// Off Vercel nothing is required, so `config.missing` cannot fire and muddy the scenario.
delete process.env.VERCEL_ENV;

import { eq, inArray, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import { cronRuns, errorEvents, opsAlertState, webhookDeliveries } from "../src/db/schema";
import { ERROR_SOURCES } from "../src/lib/error-events";
import { finishCronRun, startCronRun } from "../src/lib/cron-runs";
import { loadOpsSnapshot, runOpsSweep, type OpsDelivery } from "../src/lib/ops-sweep";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

async function reset() {
  const db = await getDb();
  await db
    .delete(cronRuns)
    .where(inArray(cronRuns.job, ["imports.process-stalled", "ops.sweep", "sync.run", "webhooks.drain", "jobs.feed-sweep", "radar.run", "radar.digest", "work-history.sweep"]));
  await db.delete(errorEvents).where(inArray(errorEvents.source, [ERROR_SOURCES.backfillFailed, ERROR_SOURCES.stripeUnattributed]));
  await db.execute(sql`UPDATE contacts SET embedding_stale_at = NULL WHERE embedding_stale_at < now() - interval '6 hours'`);
  await db.execute(sql`UPDATE gmail_connections SET next_sync_at = NULL WHERE next_sync_at < now() - interval '1 hour'`);
  // Shared with Phase 3a's embedding smokes.
  await db.execute(sql`DELETE FROM embedding_failures WHERE failed_at > now() - interval '24 hours'`);
  await db.execute(sql`DELETE FROM usage_events WHERE error_kind = 'quota'`);
  // Other scripts' disarmed rows would otherwise add up to a burst.
  await db.execute(sql`UPDATE gmail_connections SET sync_error = NULL WHERE next_sync_at IS NULL AND sync_error IS NOT NULL`);
  await db.execute(sql`DELETE FROM rate_limit_buckets WHERE bucket LIKE 'avatarSource.shared:%' OR bucket LIKE 'apollo.%'`);
  // Other scripts' Pro and Max accounts: with no managed key in the test environment they
  // would raise `ai.managed_unconfigured` (Pro and Max sell included AI) — a delivery this
  // script does not expect. Plan columns only; the throwaway database is shared per suite.
  await db.execute(sql`UPDATE user_settings SET comped_plan = NULL WHERE comped_plan IN ('orbit', 'max')`);
  await db.execute(sql`UPDATE user_settings SET subscription_plan = NULL, subscription_status = NULL WHERE subscription_plan IN ('orbit', 'max')`);
  // Product-health conditions read the whole shared database: the accounts other scripts just
  // created (and no saved capture) would open `product.funnel_break`, a delivery this script
  // does not expect. Age the accounts out of the 48-hour window and drop the telemetry.
  await db.execute(sql`UPDATE user_settings SET created_at = now() - interval '60 days' WHERE created_at > now() - interval '30 days'`);
  await db.execute(sql`DELETE FROM product_events`);
  await db.execute(sql`DELETE FROM page_views`);
  // A healthy run of every OTHER scheduled job, so their own "has stopped running"
  // conditions stay quiet.
  //
  // This scenario is about the alert STATE MACHINE — open, remind, recover — and asserts an
  // exact delivery count to pin it. Leaving any of these absent fires a second, unrelated
  // condition and turns every count here into a running tally of the catalogue's size. Each
  // new scheduled job needs a row here; that is the cost of asserting an exact count, and it
  // is worth paying.
  const recently = new Date(Date.now() - 5 * 60_000);
  await db.insert(cronRuns).values(
    (["sync.run", "jobs.feed-sweep", "radar.run", "radar.digest", "work-history.sweep"] as const).map((job) => ({
      job,
      status: "ok" as const,
      trigger: "manual" as const,
      startedAt: recently,
      finishedAt: recently,
    }))
  );
  // The whole table: it is local PGlite (DATABASE_URL deleted above) and every row is a
  // memory of what a previous sweep said, which is exactly what this scenario controls.
  await db.delete(opsAlertState);
  // Other smoke scripts leave rejected deliveries behind locally; a real streak would open
  // a second alert and muddy the "exactly one delivery" assertions below.
  await db.delete(webhookDeliveries).where(inArray(webhookDeliveries.outcome, ["invalid", "error"]));
}

async function main() {
  await reset();
  const db = await getDb();
  const sent: OpsDelivery[] = [];
  let heartbeats = 0;
  const deps = {
    deliver: async (d: OpsDelivery) => { sent.push(d); },
    heartbeat: async () => { heartbeats += 1; },
    // Pinned off: the Monday cost line has its own checks at the end.
    weeklyReportDue: () => false,
  };

  console.log("First sweep on a fresh database...");
  const first = await runOpsSweep({ trigger: "manual", deps });
  check("sweep reports ok", first.status === "ok", JSON.stringify(first));
  check("cron.missed opened", first.opened.includes("cron.missed"), JSON.stringify(first));
  check("one delivery, an 'open' for cron.missed",
    sent.length === 1 && sent[0].kind === "open" && sent[0].condition.id === "cron.missed", JSON.stringify(sent));
  check("the delivery is a warning", sent[0]?.condition.severity === "warning");
  const row = await db.query.opsAlertState.findFirst({ where: eq(opsAlertState.id, "cron.missed") });
  check("state row persisted as active with one notification", row?.active === true && row?.notifyCount === 1, JSON.stringify(row));
  const sweepRuns = await db.query.cronRuns.findMany({ where: eq(cronRuns.job, "ops.sweep") });
  check("the sweep recorded itself in cron_runs as ok", sweepRuns.length === 1 && sweepRuns[0].status === "ok", JSON.stringify(sweepRuns));
  check("a completed sweep pings the heartbeat once", heartbeats === 1, `heartbeats=${heartbeats}`);

  console.log("\nSecond sweep, nothing changed...");
  sent.length = 0;
  const second = await runOpsSweep({ trigger: "manual", deps });
  check("no delivery when nothing changed", sent.length === 0, JSON.stringify(sent));
  check("cron.missed is reported as still active", second.active.includes("cron.missed"));

  console.log("\nA nightly run is recorded, then a sweep...");
  const handle = await startCronRun("imports.process-stalled", "manual");
  await finishCronRun(handle, { status: "ok" });
  sent.length = 0;
  const third = await runOpsSweep({ trigger: "manual", deps });
  check("cron.missed recovered", third.recovered.includes("cron.missed"), JSON.stringify(third));
  check("one 'recover' delivery", sent.length === 1 && sent[0].kind === "recover" && sent[0].condition.id === "cron.missed", JSON.stringify(sent));
  const after = await db.query.opsAlertState.findFirst({ where: eq(opsAlertState.id, "cron.missed") });
  check("state row is now inactive", after?.active === false);

  console.log("\nA critical condition routes to the critical channel too...");
  sent.length = 0;
  const forced = await runOpsSweep({
    trigger: "manual",
    deps,
    snapshotOverride: (s) => ({ ...s, stripeCheckoutErrorsLastHour: 2 }),
  });
  check("stripe.checkout_error opened", forced.opened.includes("stripe.checkout_error"));
  check("delivered as critical", sent.some((d) => d.kind === "open" && d.condition.severity === "critical"));

  console.log("\nSlack is down: the condition is persisted anyway, and retried...");
  await reset();
  // Spread from `deps` so the weekly report stays pinned off: built bare, this run took the
  // real Monday check and counted the cost line as a second failed delivery every Monday.
  const failing = {
    ...deps,
    deliver: async () => { throw new Error("Slack webhook answered 500"); },
    heartbeat: async () => {},
    // As in `deps`: otherwise on a Monday the weekly report is due too and fails alongside.
    weeklyReportDue: () => false,
  };
  const down = await runOpsSweep({ trigger: "manual", deps: failing });
  check("a failed delivery marks the sweep partial", down.status === "partial" && down.deliveryFailures === 1, JSON.stringify(down));
  check("it is reported as undelivered, not opened",
    down.undelivered.includes("cron.missed") && !down.opened.includes("cron.missed"), JSON.stringify(down));
  const pending = await db.query.opsAlertState.findFirst({ where: eq(opsAlertState.id, "cron.missed") });
  check("the row exists, active, never notified",
    pending?.active === true && pending.lastNotifiedAt === null && pending.notifyCount === 0, JSON.stringify(pending));

  sent.length = 0;
  const retried = await runOpsSweep({ trigger: "manual", deps });
  check("the next sweep announces it as an open",
    sent.length === 1 && sent[0].kind === "open" && sent[0].condition.id === "cron.missed" && retried.opened.includes("cron.missed"),
    JSON.stringify(sent));
  const delivered = await db.query.opsAlertState.findFirst({ where: eq(opsAlertState.id, "cron.missed") });
  check("and stamps the notification without moving openedAt",
    delivered?.notifyCount === 1 && delivered.lastNotifiedAt !== null &&
      delivered.openedAt.getTime() === pending!.openedAt.getTime(), JSON.stringify(delivered));

  const nightly = await startCronRun("imports.process-stalled", "manual");
  await finishCronRun(nightly, { status: "ok" });
  const closedWhileDown = await runOpsSweep({ trigger: "manual", deps: failing });
  const closed = await db.query.opsAlertState.findFirst({ where: eq(opsAlertState.id, "cron.missed") });
  check("a recovery during a Slack outage still closes the row",
    closed?.active === false && closedWhileDown.recovered.includes("cron.missed"), JSON.stringify(closed));

  // The heartbeat says "the alerting path works". A sweep where every delivery failed has not
  // shown that, so it must stay silent and let the external monitor page.
  await reset();
  let beats = 0;
  const allFailing = { ...failing, heartbeat: async () => { beats += 1; } };
  await runOpsSweep({ trigger: "manual", deps: allFailing });
  check("a sweep in which no alert got through does not ping the heartbeat", beats === 0, `beats=${beats}`);
  await reset();
  beats = 0;
  await runOpsSweep({ trigger: "manual", deps: { ...deps, heartbeat: async () => { beats += 1; } } });
  check("a sweep that delivered does", beats === 1, `beats=${beats}`);

  // A sweep that cannot even read its snapshot tells a human directly, and still throws.
  const told: string[] = [];
  const broken = await runOpsSweep({
    trigger: "manual",
    deps: { ...deps, notifyFailure: async (t: string) => { told.push(t); } },
    snapshotOverride: () => { throw new Error("relation \"cron_runs\" does not exist"); },
  }).then(() => null, (e: Error) => e);
  check("a failed sweep still throws", broken instanceof Error);
  check("...and says so on Slack without leaking the SQL error",
    told.length === 1 && /ops sweep failed/i.test(told[0]!) && !/cron_runs/.test(told[0]!), JSON.stringify(told));
  await reset();
  sent.length = 0;

  console.log("\nAn alert nobody was told about recovers silently...");
  await reset();
  await runOpsSweep({ trigger: "manual", deps: failing });
  const again = await startCronRun("imports.process-stalled", "manual");
  await finishCronRun(again, { status: "ok" });
  sent.length = 0;
  const silent = await runOpsSweep({ trigger: "manual", deps });
  check("no recovery message for an open that never reached Slack",
    sent.length === 0 && silent.recovered.includes("cron.missed"), JSON.stringify(sent));

  await db.delete(opsAlertState).where(eq(opsAlertState.id, "stripe.checkout_error"));

  console.log("\nA sweep with no deploy facts keeps an open drift...");
  await reset();
  process.env.VERCEL_GIT_COMMIT_SHA = "a".repeat(40);
  const stale = { mainSha: "b".repeat(40), mainCommittedAt: new Date(Date.now() - 7 * 60 * 60 * 1000) };
  const drifted = await runOpsSweep({ trigger: "manual", deps, deploy: stale });
  check("the GitHub sweep opens deploy.drift", drifted.opened.includes("deploy.drift"), JSON.stringify(drifted));
  sent.length = 0;
  const blind = await runOpsSweep({ trigger: "manual", deps });
  check("a QStash sweep (no mainSha) does not recover it",
    !blind.recovered.includes("deploy.drift") && sent.length === 0, JSON.stringify(blind));
  const stillOpen = await db.query.opsAlertState.findFirst({ where: eq(opsAlertState.id, "deploy.drift") });
  check("  and the row stays active", stillOpen?.active === true, JSON.stringify(stillOpen));
  const caughtUp = await runOpsSweep({ trigger: "manual", deps, deploy: { ...stale, mainSha: "a".repeat(40) } });
  check("a GitHub sweep that sees main deployed recovers it", caughtUp.recovered.includes("deploy.drift"), JSON.stringify(caughtUp));
  delete process.env.VERCEL_GIT_COMMIT_SHA;

  await reset();
  console.log("\nA Resend rejection reaches the snapshot...");
  const [rejection] = await db
    .insert(errorEvents)
    .values({ source: ERROR_SOURCES.resendRejected, kind: "interest.welcome", message: "The gmail.com domain is not verified" })
    .returning();
  const snapshot = await loadOpsSnapshot(new Date(), null);
  check("resendRejectedLastHour counts it", snapshot.resendRejectedLastHour >= 1, String(snapshot.resendRejectedLastHour));
  await db.delete(errorEvents).where(eq(errorEvents.id, rejection.id));
  check("…and the spend facts load beside it", snapshot.spend !== undefined && snapshot.spend.creditCapMicros > 0, JSON.stringify(snapshot.spend));

  console.log("\nThe Monday cost line is sent once per week...");
  await reset();
  sent.length = 0;
  const monday = { ...deps, weeklyReportDue: () => true };
  const firstWeekly = await runOpsSweep({ trigger: "manual", deps: monday });
  const weekly = sent.filter((d) => d.condition.id.startsWith("report.weekly:"));
  check("one weekly report is delivered", weekly.length === 1 && weekly[0].condition.severity === "info", JSON.stringify(sent));
  check("…naming the spend and the cost per active account", /estimated spend/.test(weekly[0]?.condition.title ?? "") && /per active account/.test(weekly[0]?.condition.title ?? ""));
  check("…and recorded as opened", firstWeekly.opened.some((id) => id.startsWith("report.weekly:")));
  const weeklyRow = await db.query.opsAlertState.findFirst({ where: eq(opsAlertState.id, weekly[0]?.condition.id ?? "") });
  check("…as an inactive row, so it never shows as open or recovers", weeklyRow?.active === false);
  sent.length = 0;
  await runOpsSweep({ trigger: "manual", deps: monday });
  check("the next sweep that week says nothing more about it", !sent.some((d) => d.condition.id.startsWith("report.weekly:")), JSON.stringify(sent));
  await db.delete(opsAlertState);
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll ops-sweep checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

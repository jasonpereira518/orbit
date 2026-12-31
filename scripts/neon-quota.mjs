#!/usr/bin/env node
/**
 * Is the Neon Free project on course to run out this month? Reads the project JSON from
 * `GET https://console.neon.tech/api/v2/projects/{id}` on stdin (the ops workflow pipes it
 * in), prints one line per quota, and exits 1 when one is at risk so the run goes red.
 *
 * WHY: when a Free project spends its 100 CU-hours or 5 GB of transfer, Neon suspends the
 * compute and every query answers HTTP 402 until the next billing period. That happened
 * twice (Nov 16 and Dec ~17, 2026) and nothing said so until production was already down.
 * Reading this endpoint does not wake the compute.
 *
 * "At risk" = 70% already used, or the month's pace so far would pass 100% by the period's
 * end. The pace is measured over at least 3 days so the first hours of a month cannot cry
 * wolf. Prints percentages only: the repository and its Actions logs are public.
 *
 * `NEON_QUOTA_NOW` (ISO time) pins "now" for the test.
 */

export const LIMITS = { computeCuHours: 100, transferGb: 5 };
const WARN_USED = 0.7;
const MIN_PACE_MS = 3 * 24 * 3600 * 1000;

export function quotaVerdict(json, now = new Date()) {
  const p = json?.project ?? json;
  const start = new Date(p?.consumption_period_start);
  if (Number.isNaN(start.getTime())) throw new Error("no consumption_period_start in the response");
  const end = p.consumption_period_end
    ? new Date(p.consumption_period_end)
    : new Date(start.getTime() + 31 * 24 * 3600 * 1000);
  const scale = (end - start) / Math.max(now - start, MIN_PACE_MS);

  const rows = [
    { name: "compute", used: (p.compute_time_seconds ?? 0) / 3600, limit: LIMITS.computeCuHours },
    { name: "transfer", used: (p.data_transfer_bytes ?? 0) / 1e9, limit: LIMITS.transferGb },
  ].map((r) => {
    const usedPct = (100 * r.used) / r.limit;
    const projectedPct = usedPct * scale;
    return { name: r.name, usedPct, projectedPct, atRisk: usedPct >= WARN_USED * 100 || projectedPct >= 100 };
  });
  return { rows, atRisk: rows.some((r) => r.atRisk) };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const now = process.env.NEON_QUOTA_NOW ? new Date(process.env.NEON_QUOTA_NOW) : new Date();
  const { rows, atRisk } = quotaVerdict(JSON.parse(input), now);
  for (const r of rows) {
    const line = `neon ${r.name}: ${r.usedPct.toFixed(0)}% used, on pace for ${r.projectedPct.toFixed(0)}% by period end`;
    console.log(r.atRisk ? `::error::${line}` : line);
  }
  process.exit(atRisk ? 1 : 0);
}

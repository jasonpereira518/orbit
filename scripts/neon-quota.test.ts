import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";

const START = "2026-12-01T00:00:00Z";
const END = "2027-01-01T00:00:00Z";

function check(project: Record<string, unknown>, now: string) {
  const run = spawnSync("node", ["scripts/neon-quota.mjs"], {
    input: JSON.stringify({ project: { consumption_period_start: START, consumption_period_end: END, ...project } }),
    encoding: "utf8",
    env: { ...process.env, NEON_QUOTA_NOW: now },
  });
  return { status: run.status, out: run.stdout + run.stderr };
}

const cuHours = (h: number) => h * 3600;

describe("scripts/neon-quota.mjs", () => {
  it("passes a month on a sleeping compute", () => {
    // 20 CU-h by mid-month: on pace for ~41 of 100.
    const r = check({ compute_time_seconds: cuHours(20), data_transfer_bytes: 0.4e9 }, "2026-12-16T00:00:00Z");
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /neon compute: 20% used, on pace for 41%/);
  });

  it("goes red on pace before the quota is anywhere near spent", () => {
    // The Dec 2026 shape: 0.25 CU around the clock = 6 CU-h a day. Day 5: 30% used, pace 186%.
    const r = check({ compute_time_seconds: cuHours(30), data_transfer_bytes: 0 }, "2026-12-06T00:00:00Z");
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /::error::neon compute: 30% used, on pace for 186%/);
  });

  it("goes red at 70% used even on a slow pace", () => {
    const r = check({ compute_time_seconds: cuHours(70), data_transfer_bytes: 0 }, "2026-12-30T00:00:00Z");
    assert.equal(r.status, 1, r.out);
  });

  it("watches transfer too", () => {
    const r = check({ compute_time_seconds: 0, data_transfer_bytes: 4e9 }, "2026-12-20T00:00:00Z");
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /::error::neon transfer: 80% used/);
  });

  it("does not cry wolf in the first hours of a period", () => {
    // 1 CU-h in the first hour would extrapolate to 744%; the 3-day floor makes it ~10%.
    const r = check({ compute_time_seconds: cuHours(1), data_transfer_bytes: 0 }, "2026-12-01T01:00:00Z");
    assert.equal(r.status, 0, r.out);
  });
});

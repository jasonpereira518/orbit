import "../../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CORNER_MAX, CORNER_MAX_PHONE, cornerJobs } from "@/lib/jobs/job-lists";
import type { JobView } from "@/lib/jobs/job-view";

function job(n: number): JobView {
  return {
    id: `job-${n}`,
    kind: "client",
    title: `Job ${n}`,
    phase: "running",
    startedAt: new Date(Date.UTC(2026, 11, 21, 10, n)).toISOString(),
    canStop: false,
    canUndo: false,
    inCorner: true,
    inBell: true,
    attended: true,
  };
}

describe("cornerJobs", () => {
  const five = [1, 2, 3, 4, 5].map(job);

  it("shows three by default and counts the rest for the bell", () => {
    const { shown, more } = cornerJobs(five, "/");
    assert.equal(shown.length, CORNER_MAX);
    assert.equal(more, 2);
  });

  it("shows two on a phone", () => {
    assert.equal(CORNER_MAX_PHONE, 2);
    const { shown, more } = cornerJobs(five, "/", CORNER_MAX_PHONE);
    assert.equal(shown.length, 2);
    assert.equal(more, 3);
  });
});

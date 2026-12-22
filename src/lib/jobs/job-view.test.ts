import "../../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BackgroundJob } from "@/lib/background-jobs";
import { fromBackgroundJob } from "@/lib/jobs/job-view";

const base: BackgroundJob = {
  id: "j1",
  kind: "connections-import",
  label: "Importing contacts",
  status: "running",
  done: 3,
  total: 120,
  startedAt: Date.UTC(2026, 11, 20),
};

describe("fromBackgroundJob", () => {
  it("carries the store's kind as sourceKind, for the job's icon and color", () => {
    assert.equal(fromBackgroundJob({ ...base, kind: "calendar-import" }).sourceKind, "calendar-import");
  });

  it("maps identity fields", () => {
    const v = fromBackgroundJob(base);
    assert.equal(v.id, "j1");
    assert.equal(v.kind, "client");
    assert.equal(v.title, "Importing contacts");
    assert.equal(v.startedAt, "2026-12-20T00:00:00.000Z");
    assert.equal(v.canUndo, false);
    assert.equal(v.inBell, true);
    assert.equal(v.attended, true);
  });

  it("maps status to phase", () => {
    assert.equal(fromBackgroundJob(base).phase, "running");
    assert.equal(fromBackgroundJob({ ...base, status: "completed" }).phase, "done");
    assert.equal(
      fromBackgroundJob({ ...base, kind: "capture-extract", status: "completed", resultMessage: "3 people ready to review" }).phase,
      "needs-you"
    );
    assert.equal(fromBackgroundJob({ ...base, status: "failed" }).phase, "failed");
    assert.equal(fromBackgroundJob({ ...base, status: "cancelled" }).phase, "stopped");
  });

  it("builds the title through jobHeadline", () => {
    assert.equal(fromBackgroundJob({ ...base, cancelling: true }).title, "Stopping…");
    assert.equal(fromBackgroundJob({ ...base, cancelling: true }).stopping, true);
    assert.equal(fromBackgroundJob({ ...base, status: "completed", resultMessage: "All set" }).title, "All set");
    assert.equal(fromBackgroundJob({ ...base, status: "failed" }).title, "Couldn’t finish importing contacts");
    assert.equal(fromBackgroundJob({ ...base, status: "cancelled" }).title, "Stopped");
  });

  it("maps counts", () => {
    assert.deepEqual(fromBackgroundJob({ ...base, done: 0, total: 0 }).counts, undefined);
    assert.deepEqual(fromBackgroundJob({ ...base, done: 0, total: 50 }).counts, { done: 0, total: 50 });
    assert.deepEqual(fromBackgroundJob({ ...base, done: 4, total: 0 }).counts, { done: 4, total: null });
  });

  it("maps detail from imported", () => {
    assert.equal(fromBackgroundJob(base).detail, undefined);
    assert.equal(fromBackgroundJob({ ...base, imported: 1234 }).detail, "1,234 imported");
    assert.equal(fromBackgroundJob({ ...base, imported: 2, importedLabel: "contacts imported" }).detail, "2 contacts imported");
    assert.equal(fromBackgroundJob({ ...base, imported: 0 }).detail, "0 imported");
  });

  it("maps href, canStop and inCorner", () => {
    assert.equal(fromBackgroundJob({ ...base, href: "/capture?job=x" }).href, "/capture?job=x");
    assert.equal(fromBackgroundJob(base).canStop, false);
    assert.equal(fromBackgroundJob({ ...base, onCancel: () => {} }).canStop, true);
    assert.equal(fromBackgroundJob(base).inCorner, true);
    assert.equal(fromBackgroundJob({ ...base, ephemeral: true }).inCorner, false);
    assert.equal(fromBackgroundJob({ ...base, hiddenFromWidget: true }).inCorner, false);
  });

  it("a finished capture-extract card stays out of the bell: its server row is already there", () => {
    const extract: BackgroundJob = { ...base, kind: "capture-extract", label: "Reading your notes", done: 0, total: 0 };
    assert.equal(fromBackgroundJob(extract).inBell, true, "running: in the bell");
    assert.equal(fromBackgroundJob({ ...extract, status: "completed", resultMessage: "3 people ready to review" }).inBell, false);
    assert.equal(fromBackgroundJob({ ...extract, status: "failed" }).inBell, false);
    assert.equal(fromBackgroundJob({ ...extract, status: "cancelled" }).inBell, false);
    assert.equal(fromBackgroundJob({ ...base, kind: "capture-save", status: "completed" }).inBell, true, "a done save stays");
    assert.equal(fromBackgroundJob({ ...base, status: "failed" }).inBell, true);
  });
});

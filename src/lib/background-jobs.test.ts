import "../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import {
  dismissBackgroundJob,
  finishBackgroundJob,
  getBackgroundJob,
  hideBackgroundJobFromWidget,
  retireSettledJobs,
  startBackgroundJob,
  updateBackgroundJob,
  useActiveBackgroundJobCount,
  useBackgroundJobs,
  type BackgroundJob,
} from "@/lib/background-jobs";
import { captureStore } from "@/lib/test-support/external-store-harness";

const store = captureStore<BackgroundJob[]>(useBackgroundJobs);

describe("background-jobs store", () => {
  it("starts empty, with a stable empty server snapshot", () => {
    const initial = store.getSnapshot();
    assert.deepEqual(initial, []);
    assert.equal(store.getSnapshot(), initial);
    assert.deepEqual(store.getServerSnapshot(), []);
    assert.equal(store.getServerSnapshot(), store.getServerSnapshot());
  });

  it("returns the same reference between emits and a new one after each mutation", () => {
    let fired = 0;
    const off = store.subscribe(() => fired++);
    const before = store.getSnapshot();
    startBackgroundJob({ id: "a", kind: "k", label: "A", startedAt: 1 });
    const afterStart = store.getSnapshot();
    assert.notEqual(afterStart, before);
    assert.equal(store.getSnapshot(), afterStart);
    assert.equal(fired, 1);
    assert.equal(afterStart[0].status, "running");
    assert.equal(afterStart[0].done, 0);

    startBackgroundJob({ id: "b", kind: "k", label: "B", startedAt: 5, total: 10 });
    assert.equal(fired, 2);
    assert.deepEqual(store.getSnapshot().map((j) => j.id), ["b", "a"], "newest first");

    const snap = store.getSnapshot();
    updateBackgroundJob("a", { done: 3 });
    assert.equal(fired, 3);
    assert.notEqual(store.getSnapshot(), snap);
    assert.equal(getBackgroundJob("a")?.done, 3);

    // No-ops do not emit and keep the reference.
    const stable = store.getSnapshot();
    updateBackgroundJob("missing", { done: 1 });
    dismissBackgroundJob("missing");
    finishBackgroundJob("missing", { status: "completed" });
    assert.equal(fired, 3);
    assert.equal(store.getSnapshot(), stable);

    hideBackgroundJobFromWidget("a");
    assert.equal(fired, 4);
    assert.equal(getBackgroundJob("a")?.hiddenFromWidget, true);

    dismissBackgroundJob("a");
    dismissBackgroundJob("b");
    assert.equal(fired, 6);
    assert.deepEqual(store.getSnapshot(), []);
    off();
  });

  it("finish moves a job to a terminal state and the active count follows", () => {
    const count = captureStore<BackgroundJob[]>(useActiveBackgroundJobCount);
    assert.equal(count.getSnapshot(), store.getSnapshot());
    startBackgroundJob({ id: "f", kind: "k", label: "F", startedAt: 1 });
    assert.equal(store.getSnapshot().filter((j) => j.status === "running").length, 1);
    finishBackgroundJob("f", { status: "completed", resultMessage: "ok" });
    const job = getBackgroundJob("f");
    assert.equal(job?.status, "completed");
    assert.equal(job?.cancelling, false);
    assert.equal(store.getSnapshot().filter((j) => j.status === "running").length, 0);
    dismissBackgroundJob("f"); // also clears the auto-remove timer so the process can exit
    assert.equal(getBackgroundJob("f"), null);
  });

  it("a finished job stays after 10 s", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      startBackgroundJob({ id: "stay", kind: "k", label: "S", startedAt: 1 });
      finishBackgroundJob("stay", { status: "completed" });
      mock.timers.tick(10_000);
      assert.equal(getBackgroundJob("stay")?.status, "completed");
    } finally {
      mock.timers.reset();
      dismissBackgroundJob("stay");
    }
  });

  it("an ephemeral finished job is gone after 6 s", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      startBackgroundJob({ id: "eph", kind: "k", label: "E", startedAt: 1, ephemeral: true });
      finishBackgroundJob("eph", { status: "completed" });
      mock.timers.tick(5_999);
      assert.notEqual(getBackgroundJob("eph"), null);
      mock.timers.tick(1);
      assert.equal(getBackgroundJob("eph"), null);
    } finally {
      mock.timers.reset();
      dismissBackgroundJob("eph");
    }
  });

  describe("retireSettledJobs: a success stays until the person moves on", () => {
    function finishedAt(id: string, at: number, patch: Parameters<typeof finishBackgroundJob>[1], kind = "k") {
      mock.timers.enable({ apis: ["Date", "setTimeout"], now: at });
      try {
        startBackgroundJob({ id, kind, label: id, startedAt: 1 });
        finishBackgroundJob(id, patch);
      } finally {
        mock.timers.reset();
      }
    }
    const ids = ["done", "late", "bad", "stop", "extract", "run"];
    const clean = () => ids.forEach(dismissBackgroundJob);

    it("finishing stamps finishedAt", () => {
      finishedAt("done", 1_000, { status: "completed" });
      assert.equal(getBackgroundJob("done")?.finishedAt, 1_000);
      clean();
    });

    it("a completed job survives with no navigation", () => {
      finishedAt("done", 1_000, { status: "completed" });
      mock.timers.enable({ apis: ["setTimeout"] });
      try {
        mock.timers.tick(60_000);
      } finally {
        mock.timers.reset();
      }
      assert.equal(getBackgroundJob("done")?.status, "completed");
      clean();
    });

    it("is gone after a navigation that came later", () => {
      finishedAt("done", 1_000, { status: "completed" });
      retireSettledJobs(2_000);
      assert.equal(getBackgroundJob("done"), null);
      clean();
    });

    it("a job that finished after the navigation survives until the next one", () => {
      finishedAt("late", 3_000, { status: "completed" });
      retireSettledJobs(2_000);
      assert.equal(getBackgroundJob("late")?.status, "completed");
      retireSettledJobs(4_000);
      assert.equal(getBackgroundJob("late"), null);
      clean();
    });

    it("failed, cancelled, needs-you and running jobs survive", () => {
      finishedAt("bad", 1_000, { status: "failed", error: "Couldn’t refresh the constellation" });
      finishedAt("stop", 1_000, { status: "cancelled", resultMessage: "Stopped" });
      finishedAt("extract", 1_000, { status: "completed", resultMessage: "3 people ready to review" }, "capture-extract");
      startBackgroundJob({ id: "run", kind: "k", label: "Run", startedAt: 1 });
      retireSettledJobs(2_000);
      for (const id of ["bad", "stop", "extract", "run"]) assert.notEqual(getBackgroundJob(id), null, id);
      clean();
    });

    it("emits only when something left", () => {
      let fired = 0;
      const off = store.subscribe(() => fired++);
      finishedAt("bad", 1_000, { status: "failed" });
      const before = fired;
      retireSettledJobs(2_000);
      assert.equal(fired, before, "nothing retired, no emit");
      off();
      clean();
    });

    it("ephemeral jobs keep their own 6 s rule", () => {
      mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
      try {
        startBackgroundJob({ id: "eph2", kind: "avatar-backfill", label: "E", startedAt: 1, ephemeral: true });
        finishBackgroundJob("eph2", { status: "completed" });
        retireSettledJobs(2_000);
        assert.notEqual(getBackgroundJob("eph2"), null, "a navigation does not take it");
        mock.timers.tick(6_000);
        assert.equal(getBackgroundJob("eph2"), null, "its timer does");
      } finally {
        mock.timers.reset();
        dismissBackgroundJob("eph2");
      }
    });
  });

  it("unsubscribe stops notifications; each subscriber fires once per emit", () => {
    let a = 0;
    let b = 0;
    const offA = store.subscribe(() => a++);
    const offB = store.subscribe(() => b++);
    startBackgroundJob({ id: "u", kind: "k", label: "U", startedAt: 1 });
    assert.deepEqual([a, b], [1, 1]);
    offA();
    updateBackgroundJob("u", { done: 1 });
    assert.deepEqual([a, b], [1, 2]);
    offB();
    updateBackgroundJob("u", { done: 2 });
    assert.deepEqual([a, b], [1, 2]);
    dismissBackgroundJob("u");
  });
});

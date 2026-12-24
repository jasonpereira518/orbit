import "../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  dismissBackgroundJob,
  finishBackgroundJob,
  getBackgroundJob,
  startBackgroundJob,
} from "@/lib/background-jobs";
import { handOverQueuedStep, markQueuedImportJob } from "@/lib/import-job-runner";

/** What the runner does for one queued step: start it (the mirror hands over), mark it, end it. */
function runStep(jobId: string, index: number, total: number, status: "completed" | "failed") {
  handOverQueuedStep(jobId, { index, total });
  startBackgroundJob({ id: `import:${jobId}`, kind: "connections-import", label: "Importing", startedAt: 1 });
  markQueuedImportJob(jobId);
  finishBackgroundJob(`import:${jobId}`, status === "completed" ? { status, resultMessage: "Imported" } : { status, error: "Couldn’t finish the import" });
}

describe("a queued import: one card stands for the queue", () => {
  const ids = ["a1", "a2", "b1", "b2", "c1", "c2"];
  afterEach(() => ids.forEach((id) => dismissBackgroundJob(`import:${id}`)));

  it("the next step takes over a finished step's success card", () => {
    runStep("a1", 1, 2, "completed");
    handOverQueuedStep("a2", { index: 2, total: 2 });
    assert.equal(getBackgroundJob("import:a1"), null);
  });

  it("a failed step's card stays", () => {
    runStep("b1", 1, 2, "failed");
    handOverQueuedStep("b2", { index: 2, total: 2 });
    assert.equal(getBackgroundJob("import:b1")?.status, "failed");
  });

  it("a new queue's first step leaves the last queue's card alone", () => {
    runStep("c1", 2, 2, "completed");
    handOverQueuedStep("c2", { index: 1, total: 3 });
    assert.equal(getBackgroundJob("import:c1")?.status, "completed");
  });
});

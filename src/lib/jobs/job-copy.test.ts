import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { countsLine, couldnt, jobHeadline } from "./job-copy";

describe("jobHeadline", () => {
  it("words every phase the same way", () => {
    assert.equal(jobHeadline({ label: "Importing contacts", phase: "running" }), "Importing contacts");
    assert.equal(jobHeadline({ label: "Importing contacts", phase: "running", stopping: true }), "Stopping…");
    assert.equal(jobHeadline({ label: "Reading your notes", phase: "needs-you", resultMessage: "3 people ready to review" }), "3 people ready to review");
    assert.equal(jobHeadline({ label: "Importing contacts", phase: "failed" }), "Couldn’t finish importing contacts");
    assert.equal(jobHeadline({ label: "Importing contacts", phase: "failed", error: "Couldn’t reach LinkedIn" }), "Couldn’t reach LinkedIn");
    assert.equal(jobHeadline({ label: "Reading 3 pages", phase: "stopped" }), "Stopped");
  });

  it("never says failed or — done", () => {
    for (const phase of ["running", "needs-you", "done", "failed", "stopped"] as const) {
      const h = jobHeadline({ label: "Saving 2 contacts", phase });
      assert.ok(!/failed|— done/i.test(h), h);
    }
  });

  it("builds couldnt and countsLine", () => {
    assert.equal(couldnt("read your notes"), "Couldn’t read your notes");
    assert.equal(countsLine(3, 120), "3 of 120");
    assert.equal(countsLine(1200, 4000), "1,200 of 4,000");
    assert.equal(countsLine(0, null), null);
    assert.equal(countsLine(0, 0), null);
  });
});

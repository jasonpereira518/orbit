import "../../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { CaptureJobView } from "@/lib/capture-jobs";
import {
  applyCaptureCardOps,
  captureCardOps,
  captureCardStatuses,
  type CardOp,
} from "@/lib/capture/capture-job-cards";
import { dismissBackgroundJob, getBackgroundJob, type BackgroundJob } from "@/lib/background-jobs";
import { fromBackgroundJob } from "@/lib/jobs/job-view";

const job = (status: string, over: Record<string, unknown> = {}) =>
  ({
    id: "A",
    status,
    result: null,
    decisions: {},
    error: null,
    ...over,
  }) as unknown as CaptureJobView;

const three = { items: [{ key: "a" }, { key: "b" }, { key: "c" }] };
const savedResult = {
  ...three,
  saved: { batchId: "b", created: 2, updated: 1, remindersCreated: 0, contactIds: [], contactIdByKey: {} },
};

const ops = (input: Partial<Parameters<typeof captureCardOps>[0]>): CardOp[] =>
  captureCardOps({ previous: null, job: null, cards: {}, previousCards: {}, onCapturePage: false, ...input });

describe("captureCardOps", () => {
  it("does nothing when the status has not changed", () => {
    assert.deepEqual(ops({ previous: { id: "A", status: "extracting" }, job: job("extracting"), cards: { extract: "running" } }), []);
    assert.deepEqual(ops({}), []);
  });

  it("starts the extract card while the notes are read", () => {
    assert.deepEqual(ops({ job: job("queued") }), [
      { op: "start", id: "capture-extract-A", kind: "capture-extract", label: "Reading your notes", href: "/capture?job=A" },
    ]);
    assert.deepEqual(ops({ previous: { id: "A", status: "queued" }, job: job("extracting"), cards: { extract: "running" } }), []);
  });

  it("ready: a running extract card finishes as needs-you, with the count", () => {
    assert.deepEqual(ops({ previous: { id: "A", status: "extracting" }, job: job("ready", { result: three }), cards: { extract: "running" } }), [
      { op: "finish", id: "capture-extract-A", status: "completed", resultMessage: "3 people ready to review" },
    ]);
    assert.deepEqual(
      ops({ previous: { id: "A", status: "extracting" }, job: job("ready", { result: { items: [] } }), cards: { extract: "running" } }),
      [{ op: "finish", id: "capture-extract-A", status: "completed", resultMessage: "Nothing to review — just dates" }],
    );
    // No card, nothing to finish: the capture was never watched while it was read.
    assert.deepEqual(ops({ job: job("ready", { result: three }) }), []);
  });

  it("saving starts the save card, named for the people being saved", () => {
    const decisions = { people: { a: { decision: "accept" }, b: { decision: "accept" }, c: { decision: "reject" } } };
    assert.deepEqual(
      ops({ previous: { id: "A", status: "reviewing" }, job: job("saving", { result: three, decisions }), cards: { extract: "completed" } }),
      [{ op: "start", id: "capture-save-A", kind: "capture-save", label: "Saving 2 contacts", href: "/capture?job=A" }],
    );
  });

  describe("rule 1: saved", () => {
    const input = {
      previous: { id: "A", status: "saving" },
      job: job("saved", { result: savedResult }),
      cards: { extract: "completed", save: "running" } as const,
    };

    it("finishes the save card and dismisses the extract card", () => {
      assert.deepEqual(ops(input), [
        { op: "finish", id: "capture-save-A", status: "completed", resultMessage: "Saved: 2 created, 1 updated, 0 reminders" },
        { op: "dismiss", id: "capture-extract-A" },
      ]);
    });

    it("on /capture, the save card also leaves the corner (the page shows the result)", () => {
      assert.deepEqual(ops({ ...input, onCapturePage: true }), [
        { op: "finish", id: "capture-save-A", status: "completed", resultMessage: "Saved: 2 created, 1 updated, 0 reminders" },
        { op: "hide-from-corner", id: "capture-save-A" },
        { op: "dismiss", id: "capture-extract-A" },
      ]);
    });
  });

  describe("rule 2: the store was cleared, or the job changed", () => {
    it("Stop while reading: the running extract card reads Stopped", () => {
      assert.deepEqual(ops({ previous: { id: "A", status: "extracting" }, job: null, previousCards: { extract: "running" } }), [
        { op: "finish", id: "capture-extract-A", status: "cancelled", resultMessage: "Stopped" },
      ]);
    });

    it("a running save card reads Stopped", () => {
      assert.deepEqual(
        ops({ previous: { id: "A", status: "saving" }, job: null, previousCards: { extract: "completed", save: "running" } }),
        [
          { op: "dismiss", id: "capture-extract-A" },
          { op: "finish", id: "capture-save-A", status: "cancelled", resultMessage: "Stopped" },
        ],
      );
    });

    it("Start over on a capture waiting for review: its needs-you card goes", () => {
      assert.deepEqual(ops({ previous: { id: "A", status: "reviewing" }, job: null, previousCards: { extract: "completed" } }), [
        { op: "dismiss", id: "capture-extract-A" },
      ]);
    });

    it("finished cards that are not needs-you stay: a done save, a failure", () => {
      assert.deepEqual(ops({ previous: { id: "A", status: "saved" }, job: null, previousCards: { save: "completed" } }), []);
      assert.deepEqual(ops({ previous: { id: "A", status: "failed" }, job: null, previousCards: { extract: "failed" } }), []);
    });

    it("a new capture retires the previous one's cards, then starts its own", () => {
      assert.deepEqual(
        ops({ previous: { id: "A", status: "ready" }, job: job("queued", { id: "B" }), previousCards: { extract: "completed" } }),
        [
          { op: "dismiss", id: "capture-extract-A" },
          { op: "start", id: "capture-extract-B", kind: "capture-extract", label: "Reading your notes", href: "/capture?job=B" },
        ],
      );
    });
  });

  describe("rule 2: switching to another capture", () => {
    it("switching to another capture never calls the previous one Stopped", () => {
      const result = ops({
        previous: { id: "A", status: "extracting" },
        job: job("queued", { id: "B" }),
        previousCards: { extract: "running" },
      });
      assert.deepEqual(result, [
        { op: "dismiss", id: "capture-extract-A" },
        { op: "start", id: "capture-extract-B", kind: "capture-extract", label: "Reading your notes", href: "/capture?job=B" },
      ]);
      assert.equal(result.some((o) => o.op === "finish" && o.id.endsWith("-A")), false);
    });

    it("switching while the previous one is saving dismisses both its cards", () => {
      const result = ops({
        previous: { id: "A", status: "saving" },
        job: job("ready", { id: "B" }),
        previousCards: { extract: "completed", save: "running" },
      });
      assert.deepEqual(result, [
        { op: "dismiss", id: "capture-extract-A" },
        { op: "dismiss", id: "capture-save-A" },
      ]);
      assert.equal(result.some((o) => o.op === "finish"), false);
    });
  });

  describe("rule 3: Try again", () => {
    it("re-queued after a failure: the failed extract card starts again", () => {
      assert.deepEqual(ops({ previous: { id: "A", status: "failed" }, job: job("queued"), cards: { extract: "failed" } }), [
        { op: "start", id: "capture-extract-A", kind: "capture-extract", label: "Reading your notes", href: "/capture?job=A" },
      ]);
    });

    it("a save tried again: the failed save card starts again", () => {
      assert.deepEqual(
        ops({ previous: { id: "A", status: "failed" }, job: job("saving", { result: three }), cards: { extract: "completed", save: "failed" } }),
        [{ op: "start", id: "capture-save-A", kind: "capture-save", label: "Saving your capture", href: "/capture?job=A" }],
      );
    });
  });

  describe("rule 4: a failure", () => {
    it("only a running card fails; the fallback matches the page's banner", () => {
      assert.deepEqual(ops({ previous: { id: "A", status: "extracting" }, job: job("failed"), cards: { extract: "running" } }), [
        { op: "finish", id: "capture-extract-A", status: "failed", error: "Couldn’t read your notes" },
      ]);
      assert.deepEqual(
        ops({ previous: { id: "A", status: "saving" }, job: job("failed", { error: "Out of space" }), cards: { extract: "completed", save: "running" } }),
        [{ op: "finish", id: "capture-save-A", status: "failed", error: "Out of space" }],
      );
    });

    it("a needs-you extract card survives a later save failure", () => {
      const out = ops({ previous: { id: "A", status: "saving" }, job: job("failed"), cards: { extract: "completed", save: "running" } });
      assert.equal(out.some((o) => o.id === "capture-extract-A"), false);
    });
  });

  describe("rule 5: discarded", () => {
    it("a running extract card is cancelled as Capture cleared", () => {
      assert.deepEqual(ops({ previous: { id: "A", status: "extracting" }, job: job("discarded"), cards: { extract: "running" } }), [
        { op: "finish", id: "capture-extract-A", status: "cancelled", resultMessage: "Capture cleared" },
      ]);
    });

    it("a needs-you extract card is dismissed", () => {
      assert.deepEqual(ops({ previous: { id: "A", status: "ready" }, job: job("discarded"), cards: { extract: "completed" } }), [
        { op: "dismiss", id: "capture-extract-A" },
      ]);
    });
  });
});

describe("the watcher's flows, through the job store", () => {
  // Replays what CaptureJobWatcher does on each store change: read the cards, apply the ops.
  let seen: { id: string; status: string } | null = null;
  function step(next: CaptureJobView | null, onCapturePage = false) {
    applyCaptureCardOps(
      captureCardOps({
        previous: seen,
        job: next,
        cards: next ? captureCardStatuses(next.id) : {},
        previousCards: seen ? captureCardStatuses(seen.id) : {},
        onCapturePage,
      }),
    );
    seen = next ? { id: next.id, status: next.status } : null;
  }
  const card = (id: string) => getBackgroundJob(id);
  const view = (id: string) => fromBackgroundJob(card(id) as BackgroundJob);

  afterEach(() => {
    seen = null;
    for (const id of ["capture-extract-A", "capture-save-A", "capture-extract-B", "capture-save-B"]) dismissBackgroundJob(id);
  });

  it("extract, review, save off /capture: one done card, no stale needs-you", () => {
    step(job("queued"));
    step(job("extracting"));
    step(job("ready", { result: three }));
    assert.equal(view("capture-extract-A").phase, "needs-you");
    step(job("reviewing", { result: three }));
    step(job("saving", { result: three }));
    step(job("saved", { result: savedResult }));
    assert.equal(card("capture-extract-A"), null);
    assert.equal(view("capture-save-A").phase, "done");
    assert.equal(view("capture-save-A").inCorner, true);
  });

  it("saved on /capture: the save card leaves the corner and stays in the bell", () => {
    for (const s of ["queued", "extracting", "ready", "reviewing", "saving"]) step(job(s, { result: three }), true);
    step(job("saved", { result: savedResult }), true);
    assert.equal(view("capture-save-A").inCorner, false);
    assert.equal(view("capture-save-A").inBell, true);
  });

  it("Try again after a failure: the card runs again, with no old error", () => {
    step(job("queued"));
    step(job("extracting"));
    step(job("failed"));
    assert.equal(view("capture-extract-A").phase, "failed");
    step(job("queued"));
    step(job("extracting"));
    const v = view("capture-extract-A");
    assert.equal(v.phase, "running");
    assert.equal(v.title, "Reading your notes");
    assert.equal(card("capture-extract-A")?.error, undefined);
  });

  it("Stop while reading: the store is cleared and the card reads Stopped", () => {
    step(job("queued"));
    step(job("extracting"));
    step(null);
    assert.equal(view("capture-extract-A").phase, "stopped");
    assert.equal(view("capture-extract-A").title, "Stopped");
  });
});

import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { downloaded, runSettledPool, sleep, TimeoutError, withTimeout } from "./async";

describe("sleep", () => {
  it("resolves after the delay", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      let done = false;
      const p = sleep(500).then(() => (done = true));
      mock.timers.tick(499);
      await Promise.resolve();
      assert.equal(done, false);
      mock.timers.tick(1);
      await p;
      assert.equal(done, true);
    } finally {
      mock.timers.reset();
    }
  });

  it("wakes early on abort and resolves at once when already aborted", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const c = new AbortController();
      const p = sleep(60_000, c.signal);
      c.abort();
      await p; // resolves without ticking
      await sleep(60_000, c.signal);
    } finally {
      mock.timers.reset();
    }
  });
});

describe("runSettledPool", () => {
  it("visits every item when one worker rejects, and resolves", async () => {
    const seen: number[] = [];
    await runSettledPool([1, 2, 3, 4, 5], 2, async (n) => {
      seen.push(n);
      if (n === 2) throw new Error("boom");
    });
    assert.deepEqual(seen, [1, 2, 3, 4, 5]);
  });

  it("keeps `limit` items in flight, never more", async () => {
    let inFlight = 0;
    const depths: number[] = [];
    await runSettledPool(Array.from({ length: 9 }), 3, async () => {
      depths.push(++inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight--;
    });
    assert.equal(depths.length, 9);
    assert.equal(Math.max(...depths), 3);
  });

  it("resolves for an empty list, and treats a limit below one as one", async () => {
    await runSettledPool([], 4, async () => {});
    const seen: string[] = [];
    await runSettledPool(["a", "b"], 0, async (item) => void seen.push(item));
    assert.deepEqual(seen, ["a", "b"]);
  });
});

describe("withTimeout", () => {
  it("passes the value through and clears the timer", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      assert.equal(await withTimeout(Promise.resolve(7), 1000), 7);
      assert.equal(mock.timers.runAll(), undefined);
    } finally {
      mock.timers.reset();
    }
  });

  it("passes the original rejection through", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const boom = new Error("boom");
      await assert.rejects(withTimeout(Promise.reject(boom), 1000), (e) => e === boom);
    } finally {
      mock.timers.reset();
    }
  });

  it("rejects with TimeoutError(message) at exactly ms", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const never = new Promise<number>(() => {});
      const errs: unknown[] = [];
      const p = withTimeout(never, 12_000, "orbit:timed-out").catch((e) => errs.push(e));
      mock.timers.tick(11_999);
      await Promise.resolve();
      assert.equal(errs.length, 0);
      mock.timers.tick(1);
      await p;
      const err = errs[0];
      assert.ok(err instanceof TimeoutError);
      assert.ok(err instanceof Error);
      assert.equal(err.message, "orbit:timed-out");
    } finally {
      mock.timers.reset();
    }
  });

  it("defaults the message to 'timed out' (lib/health.ts)", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const p = withTimeout(new Promise(() => {}), 5);
      mock.timers.tick(5);
      await assert.rejects(p, { message: "timed out" });
    } finally {
      mock.timers.reset();
    }
  });
});

describe("downloaded", () => {
  it("gives up on code that hasn’t come in fifteen seconds", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const outcome: unknown[] = [];
      const p = downloaded(new Promise(() => {})).catch((e) => outcome.push(e));
      mock.timers.tick(14_999);
      await Promise.resolve();
      assert.equal(outcome.length, 0);
      mock.timers.tick(1);
      await p;
      assert.ok(outcome[0] instanceof TimeoutError);
      assert.equal(await downloaded(Promise.resolve(7)), 7);
    } finally {
      mock.timers.reset();
    }
  });
});

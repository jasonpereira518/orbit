import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { StrictMode, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

type QuietRetry = typeof import("@/lib/quiet-retry");
type Failure = Error & { digest?: string };

// Just enough of a DOM for react-dom to commit a tree of `null` (smoke-capture-fanout-hook.ts).
const g = globalThis as Record<string, unknown>;
const tab = new Map<string, string>();
const sessionStorage = {
  getItem: (k: string) => tab.get(k) ?? null,
  setItem: (k: string, v: string) => void tab.set(k, v),
  removeItem: (k: string) => void tab.delete(k),
};
const browserWindow = { event: undefined, HTMLIFrameElement: class {}, document: { activeElement: null }, sessionStorage };
g.window = browserWindow;
const noop = () => {};
function fakeContainer(): Element {
  const doc: Record<string, unknown> = { nodeType: 9, addEventListener: noop, removeEventListener: noop };
  const el = {
    nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: doc, addEventListener: noop, removeEventListener: noop,
  };
  doc.documentElement = el;
  return el as unknown as Element;
}

const nodeRequire = createRequire(__filename);
/** The module as a document that has just loaded has it: its memory is gone, the tab's is not. */
function newDocument(): QuietRetry {
  const path = nodeRequire.resolve("./quiet-retry");
  delete nodeRequire.cache[path];
  return nodeRequire(path) as QuietRetry;
}

const server = (digest = "517068523"): Failure =>
  Object.assign(new Error("An error occurred in the Server Components render."), { digest });
const chunk = (): Failure => Object.assign(new Error("Loading chunk 12 failed."), { name: "ChunkLoadError" });

/** React works in immediates, which the mocked clock leaves alone. */
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const pass = async (ms: number) => { mock.timers.tick(ms); await settle(); };

describe("one quiet retry a minute", () => {
  it("is due once per boundary and path", () => {
    const { quietRetryDue, markQuietRetry } = newDocument();
    assert.equal(quietRetryDue("boundary.app:/contacts", 0), true);
    markQuietRetry("boundary.app:/contacts", 0);
    assert.equal(quietRetryDue("boundary.app:/contacts", 59_999), false); // once, never a loop
    assert.equal(quietRetryDue("boundary.app:/reminders", 1), true);
    assert.equal(quietRetryDue("boundary.app:/contacts", 60_001), true);
  });
});

for (const strict of [false, true]) {
  describe(`useQuietRetry${strict ? ", with React's double effects" : ""}`, () => {
    let quiet: QuietRetry;
    let key: string;
    let retries: number;
    let root: Root;
    let seen: { waiting: boolean; tried: boolean };
    /** Everything drawn, so a flash of the error screen can't slip by between two looks. */
    let drawn: string[];
    let n = 0;

    beforeEach(() => {
      mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
      tab.clear();
      quiet = newDocument();
      key = `boundary.app:/page-${strict}-${n++}`;
      retries = 0;
      drawn = [];
      root = createRoot(fakeContainer());
    });
    afterEach(async () => {
      root.unmount();
      await settle();
      mock.timers.reset();
    });

    function Screen({ error, skip }: { error: Failure; skip: boolean }) {
      seen = quiet.useQuietRetry(error, () => { retries++; }, { key, skip });
      drawn.push(seen.waiting ? "waiting" : "screen");
      return null;
    }
    /** `instance` changes when the boundary puts up a new screen, which is what Next's does. */
    async function draw(error: Failure, { skip = false, instance = 1 } = {}) {
      const screen = createElement(Screen, { key: instance, error, skip });
      root.render(strict ? createElement(StrictMode, null, screen) : screen);
      await settle();
    }
    async function leave() {
      root.render(null);
      await settle();
    }

    it("waits a second, then retries once", async () => {
      await draw(server());
      assert.deepEqual(seen, { waiting: true, tried: false });
      await pass(999);
      assert.equal(retries, 0);
      assert.equal(quiet.quietRetryDue(key), true, "marked when it fires, not when it is set");
      await pass(1);
      assert.equal(retries, 1);
      assert.equal(quiet.quietRetryDue(key), false);
      await pass(5_000);
      assert.equal(retries, 1);
      assert.equal(seen.waiting, true);
      assert.ok(!drawn.includes("screen"), drawn.join());
    });

    it("retries a page whose code didn't download", async () => {
      await draw(chunk());
      await pass(1_000);
      assert.equal(retries, 1);
    });

    it("leaves an error that isn't a failed load alone", async () => {
      await draw(new Error("Cannot read properties of undefined"));
      assert.deepEqual(seen, { waiting: false, tried: false });
      await pass(60_000);
      assert.equal(retries, 0);
    });

    it("does nothing when skipped", async () => {
      await draw(server(), { skip: true });
      assert.deepEqual(seen, { waiting: false, tried: false });
      await pass(60_000);
      assert.equal(retries, 0);
      assert.ok(!drawn.includes("waiting"), drawn.join());
    });

    it("stops when the connection goes, and doesn't start again when it is back", async () => {
      const error = server();
      await draw(error);
      await pass(500);
      await draw(error, { skip: true });
      assert.equal(seen.waiting, false);
      await draw(error);
      assert.equal(seen.waiting, false, "the screen is up: it must not go blank again");
      await pass(20_000);
      assert.equal(retries, 0);
    });

    for (const kept of [false, true]) {
      it(`shows the screen when the retry fails, ${kept ? "on the same" : "in a new"} instance`, async () => {
        await draw(server());
        await pass(1_000);
        // The digest is made from the message, so the same fault comes back with the same one.
        await draw(server(), { instance: kept ? 1 : 2 });
        assert.deepEqual(seen, { waiting: false, tried: true });
        await pass(30_000);
        assert.deepEqual(seen, { waiting: false, tried: true }, "its words don't change while it is read");
        assert.equal(retries, 1);
      });
    }

    it("shows the screen when the very same error object is thrown again", async () => {
      const error = chunk();
      await draw(error);
      await pass(1_000);
      await draw(error, { instance: 2 });
      assert.deepEqual(seen, { waiting: false, tried: true });
      await pass(20_000);
      assert.equal(retries, 1);
    });

    it("shows the screen after ten seconds with no answer", async () => {
      await draw(server());
      await pass(9_999);
      assert.equal(seen.waiting, true);
      await pass(1);
      assert.deepEqual(seen, { waiting: false, tried: true });
      assert.equal(retries, 1);
      await pass(4_000);
      await draw(server(), { instance: 2 });
      assert.deepEqual(seen, { waiting: false, tried: true }, "a late answer is still the answer");
    });

    it("knows its answer after a loading skeleton stood in between", async () => {
      await draw(server());
      await pass(1_000);
      await leave();
      await pass(3_000);
      await draw(server(), { instance: 2 });
      assert.deepEqual(seen, { waiting: false, tried: true });
    });

    it("doesn't say it tried twice when the retry worked and the page failed again later", async () => {
      await draw(server());
      await pass(1_000);
      await leave();
      await pass(30_000);
      await draw(server(), { instance: 2 });
      assert.deepEqual(seen, { waiting: false, tried: false });
      await pass(20_000);
      assert.equal(retries, 1, "never twice within the minute");
      await leave();
      await pass(10_000);
      await draw(server(), { instance: 3 });
      assert.equal(seen.waiting, true, "a minute on, it has its turn again");
      await pass(1_000);
      assert.equal(retries, 2);
    });

    it("leaves no timer behind when the person goes elsewhere first", async () => {
      await draw(server());
      await pass(500);
      await leave();
      await pass(20_000);
      assert.equal(retries, 0);
      assert.equal(quiet.quietRetryDue(key), true);
    });

    // Next loads the document again when a retry's answer isn't the page's data: an error page from
    // in front of Orbit, or a dropped connection. Without a note that was a reload every 1.5 seconds.
    it("doesn't go round and round when Next answers the retry by loading the page again", async () => {
      await draw(server());
      await pass(1_000);
      assert.equal(retries, 1);
      quiet = newDocument();
      root = createRoot(fakeContainer());
      await draw(server(), { instance: 2 });
      assert.deepEqual(seen, { waiting: false, tried: true });
      assert.equal(quiet.isRepeatFailure(key, server()), true);
      await pass(20_000);
      assert.equal(retries, 1);

      await leave();
      quiet = newDocument();
      await draw(server(), { instance: 3 });
      assert.equal(seen.waiting, true, "a reload the person asks for starts fresh");
    });

    it("starts fresh on a reload once the retry was answered", async () => {
      await draw(server());
      await pass(1_000);
      await leave();
      quiet = newDocument();
      await draw(server(), { instance: 2 });
      assert.deepEqual(seen, { waiting: true, tried: false });
    });

    it("shows the screen instead when the browser won't keep the note", async () => {
      const setItem = sessionStorage.setItem;
      sessionStorage.setItem = () => { throw new Error("The operation is insecure."); };
      try {
        await draw(server());
        await pass(1_000);
        assert.deepEqual(seen, { waiting: false, tried: false });
        await pass(20_000);
        assert.equal(retries, 0);
      } finally {
        sessionStorage.setItem = setItem;
      }
    });

    it("tells the same failure from a new one", async () => {
      const first = server();
      await draw(first);
      assert.equal(quiet.isRepeatFailure(key, first), false, "the first is news");
      await pass(1_000);
      assert.equal(quiet.isRepeatFailure(key, server()), true);
      assert.equal(quiet.isRepeatFailure(key, server("99")), false);
      assert.equal(quiet.isRepeatFailure(key, chunk()), false);
      assert.equal(quiet.isRepeatFailure("boundary.app:/elsewhere", server()), false);
      await pass(60_000);
      assert.equal(quiet.isRepeatFailure(key, server()), false);
    });
  });
}

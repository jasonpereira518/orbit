import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { Activity, StrictMode, createElement, type ActivityProps } from "react";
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
const pass = async (ms: number) => {
  // In steps, so that what one timer starts gets to happen before the next goes off.
  for (; ms > 0; ms -= 1_000) { mock.timers.tick(Math.min(ms, 1_000)); await settle(); }
};

describe("one quiet retry a minute", () => {
  it("is due once a minute for each page", () => {
    const { quietRetryDue, markQuietRetry } = newDocument();
    assert.equal(quietRetryDue("boundary.app:/contacts", 0), true);
    markQuietRetry("boundary.app:/contacts", 0);
    assert.equal(quietRetryDue("boundary.app:/contacts", 59_999), false); // once, never a loop
    assert.equal(quietRetryDue("boundary.app:/reminders", 1), true);
    assert.equal(quietRetryDue("boundary.app:/contacts", 60_001), true);
  });

  it("forgets the pages that no longer matter", () => {
    const { markQuietRetry } = newDocument();
    const set = mock.method(Map.prototype, "set");
    for (let page = 0; page < 40; page++) markQuietRetry(`/page-${page}`, page * 60_000);
    const kept = set.mock.calls.filter((call) => call.arguments[0] === "/page-39").map((call) => (call.this as Map<string, unknown>).size);
    set.mock.restore();
    assert.equal(kept.length, 1, "one memory, not several");
    assert.ok(kept[0] <= 10, `${kept[0]} pages kept`);
  });
});

for (const strict of [false, true]) {
  describe(`useQuietRetry${strict ? ", with React's double effects" : ""}`, () => {
    let quiet: QuietRetry;
    let key: string;
    let retries: number;
    let root: Root;
    let seen: { waiting: boolean; tried: boolean };
    let rest: Omit<ReturnType<QuietRetry["useQuietRetry"]>, "waiting" | "tried">;
    /** The connection check, when a test has one. */
    let connected: (() => Promise<boolean>) | undefined;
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
      connected = undefined;
      root = createRoot(fakeContainer());
    });
    afterEach(async () => {
      root.unmount();
      await settle();
      mock.timers.reset();
    });

    function Screen({ error, skip, says }: { error: Failure; skip: boolean; says: string }) {
      const { waiting, tried, ...others } = quiet.useQuietRetry(error, () => { retries++; }, { key, skip, says, connected });
      seen = { waiting, tried };
      rest = others;
      drawn.push(waiting ? "waiting" : "screen");
      return null;
    }
    /** `instance` changes when the boundary puts up a new screen, which is what Next's does. */
    async function draw(error: Failure, { skip = false, instance = 1, says = "This page didn’t load" } = {}) {
      const screen = createElement(Screen, { key: instance, error, skip, says });
      root.render(strict ? createElement(StrictMode, null, screen) : screen);
      await settle();
    }
    /** What React does with a page kept for later: its effects stop, its state stays. */
    async function hide(error: Failure, hidden: boolean) {
      const screen = createElement(Screen, { error, skip: false, says: "" });
      const kept = createElement(Activity, { mode: hidden ? "hidden" : "visible" } as ActivityProps, screen);
      root.render(strict ? createElement(StrictMode, null, kept) : kept);
      await settle();
    }
    async function leave() {
      root.render(null);
      await settle();
    }
    /** What Next does when the retry's answer isn't the page's data. */
    function loadAgain() {
      quiet = newDocument();
      root = createRoot(fakeContainer());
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
      loadAgain();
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

    it("retries once in all when it is hidden and shown again", async () => {
      const error = server();
      await hide(error, false);
      await pass(500);
      await hide(error, true);
      await pass(5_000);
      assert.equal(retries, 0, "not while nobody can see it");
      await hide(error, false);
      await pass(1_000);
      assert.equal(retries, 1);
      await hide(error, true);
      await pass(2_000);
      await hide(error, false);
      await pass(70_000);
      assert.equal(retries, 1);
      assert.deepEqual(seen, { waiting: false, tried: true }, "and it still gives up");
    });

    it("takes no notice of a note left long ago", async () => {
      const at = Date.now();
      for (const [ago, tried] of [[299_000, true], [3_600_000, false]] as const) {
        tab.set("orbit:quiet-retry", JSON.stringify({ key, at: at - ago, failure: { digest: server().digest } }));
        quiet = newDocument();
        await draw(server(), { instance: ago });
        assert.deepEqual(seen, { waiting: !tried, tried }, `${ago / 1_000} seconds ago`);
        await leave();
      }
    });

    for (const [what, thrown] of [["null", null], ["undefined", undefined], ["a string", "boom"], ["an object with no message", { code: 7 }]] as const) {
      it(`copes with ${what} being thrown`, async () => {
        const odd = thrown as unknown as Failure;
        await draw(odd);
        assert.deepEqual(seen, { waiting: false, tried: false });
        await leave();
        await draw(server(), { instance: 2 });
        await pass(1_000);
        assert.equal(quiet.isRepeatFailure(key, odd), false);
        await draw(odd, { instance: 3 });
        assert.deepEqual(seen, { waiting: false, tried: true });
        assert.equal(retries, 1);
      });
    }

    // Waiting is for a retry that will be made or is running. These two are known to be the same
    // failure again, so none is, though the minute is over.
    it("doesn't wait when Try again fails the same way after a very slow quiet retry", async () => {
      await draw(server());
      await pass(1_000);
      await pass(65_000);
      await draw(server(), { instance: 2 });
      await pass(5_000);
      await draw(server(), { instance: 3 });
      assert.deepEqual(seen, { waiting: false, tried: true });
      await pass(20_000);
      assert.equal(retries, 1);
    });

    it("…nor after one that never answered, behind a loading skeleton", async () => {
      await draw(server());
      await pass(1_000);
      await pass(370_000);
      await leave();
      await pass(3_000);
      await draw(server(), { instance: 2 });
      assert.deepEqual(seen, { waiting: false, tried: true });
      await pass(20_000);
      assert.equal(retries, 1);
    });

    // A page may take five minutes to answer (`maxDuration`), long after the turn is over.
    for (const slow of [61_000, 299_000]) {
      it(`an answer after ${slow / 1_000} seconds doesn't start another retry`, async () => {
        await draw(server());
        await pass(1_000);
        await pass(slow);
        await draw(server("99"), { instance: 2 });
        assert.deepEqual(seen, { waiting: false, tried: true });
        await pass(20_000);
        assert.equal(retries, 1);
      });

      it(`…nor one after ${slow / 1_000} seconds behind a loading skeleton`, async () => {
        await draw(server());
        await pass(1_000);
        await leave();
        await pass(slow);
        // It may be a new failure of a page that came back, so it isn't said to be the second try.
        await draw(server("99"), { instance: 2 });
        assert.deepEqual(seen, { waiting: false, tried: false });
        await pass(20_000);
        assert.equal(retries, 1);
      });

      it(`…nor one after ${slow / 1_000} seconds that loads the page again`, async () => {
        await draw(server());
        await pass(1_000);
        await pass(slow);
        loadAgain();
        await draw(server(), { instance: 2 });
        assert.deepEqual(seen, { waiting: false, tried: true });
        assert.equal(rest.repeat, true, "and Sentry has had it");
        await pass(20_000);
        assert.equal(retries, 1);
      });
    }

    it("a page loaded again by a retry makes none of its own, wherever the error comes up", async () => {
      const page = key;
      for (let load = 0; load < 7; load++) {
        key = `boundary.${load % 2 ? "root" : "app"}:${page}`;
        await draw(server(), { instance: load });
        await pass(1_500);
        if (retries <= load) break; // Nothing asked for the page, so nothing loads it again.
        loadAgain();
      }
      assert.equal(retries, 1);
      await leave();
      await pass(120_000);
      key = "boundary.app:/somewhere-else";
      await draw(server(), { instance: 8 });
      assert.equal(seen.waiting, false, "for as long as it lives");
    });

    it("a page the person goes to while the retry is out has a turn of its own", async () => {
      await draw(server());
      await pass(1_000);
      key = `${key}-next`;
      await draw(server(), { instance: 2 });
      assert.deepEqual(seen, { waiting: true, tried: false });
      await pass(1_000);
      assert.equal(retries, 2);
    });

    it("once the retry's screen has gone, only the same failure is the second try", async () => {
      await draw(server());
      await pass(1_000);
      await leave();
      await pass(3_000);
      await draw(server("99"), { instance: 2 });
      assert.deepEqual(seen, { waiting: false, tried: false });
    });

    it("knows code that didn't download from the note, which stays short", async () => {
      const long = Object.assign(chunk(), { message: `Loading chunk ${"9".repeat(5_000)} failed.` });
      await draw(long);
      await pass(1_000);
      assert.ok([...tab.values()].join().length < 500, `${[...tab.values()].join().length} characters`);
      loadAgain();
      await draw(Object.assign(chunk(), { message: long.message }), { instance: 2 });
      assert.deepEqual(seen, { waiting: false, tried: true });
      assert.equal(rest.repeat, true);
      assert.equal(quiet.isRepeatFailure(key, chunk()), false);
    });

    it("keeps no message in the note when there is a digest to go by", async () => {
      await draw(Object.assign(server(), { message: "duplicate key ada@example.com" }));
      await pass(1_000);
      assert.equal(tab.size, 1);
      assert.ok(![...tab.values()].join().includes("ada"), [...tab.values()].join());
    });

    it("is late only when its screen is up already, saying the same", async () => {
      const first = server();
      await draw(first);
      const { showing } = rest;
      await pass(1_000);
      await pass(3_000);
      await draw(server(), { instance: 2 });
      assert.equal(rest.late, false, "nothing was up while it waited");
      assert.notEqual(rest.showing, showing);

      for (const [says, late] of [["This page didn’t load", true], ["Orbit is down right now", false]] as const) {
        key = `${key}-${late}`;
        await draw(server(), { instance: 3 });
        const { showing } = rest;
        await pass(1_000);
        await pass(9_000);
        assert.deepEqual(seen, { waiting: false, tried: true });
        assert.equal(rest.late, false, "the first time it is news");
        await pass(20_000);
        await draw(server("99"), { instance: 4, says });
        assert.equal(rest.late, late, says);
        assert.equal(rest.showing === showing, true, "still the one screen");
        await draw(server("99"), { instance: 5 });
        assert.equal(rest.late, false, "the retry has one answer: this is the person's own");
        assert.notEqual(rest.showing, showing);
        await leave();
      }
    });

    it("asks about the connection first, and doesn't retry without one", async () => {
      let asked = 0;
      connected = async () => { asked++; return false; };
      await draw(chunk());
      await pass(999);
      assert.equal(asked, 0);
      await pass(1);
      assert.equal(asked, 1);
      assert.deepEqual(seen, { waiting: false, tried: false });
      await pass(20_000);
      assert.equal(retries, 0);
      assert.equal(tab.size, 0, "no note");
      assert.equal(quiet.quietRetryDue(key), true, "and the turn is still there");
    });

    describe("while the connection is being checked", () => {
      let answer: (there: boolean) => void;
      let error: Failure;
      beforeEach(async () => {
        connected = () => new Promise((resolve) => { answer = resolve; });
        error = server();
        await draw(error);
        await pass(1_000);
        assert.equal(retries, 0);
        assert.equal(seen.waiting, true);
      });

      it("retries when it is there", async () => {
        await pass(4_000);
        answer(true);
        await settle();
        assert.equal(retries, 1);
        await pass(4_999);
        assert.equal(seen.waiting, true);
        await pass(1);
        assert.deepEqual(seen, { waiting: false, tried: true }, "ten seconds in all");
      });

      it("doesn't retry once the person has left", async () => {
        await leave();
        answer(true);
        await settle();
        assert.equal(retries, 0);
        assert.equal(tab.size, 0);
      });

      it("doesn't retry once a call has started", async () => {
        await draw(error, { skip: true });
        assert.deepEqual(seen, { waiting: false, tried: false });
        answer(true);
        await settle();
        assert.equal(retries, 0);
      });

      it("shows the screen after ten seconds all the same, and leaves it at that", async () => {
        await pass(9_000);
        assert.deepEqual(seen, { waiting: false, tried: false });
        answer(true);
        await settle();
        assert.equal(retries, 0);
        assert.deepEqual(seen, { waiting: false, tried: false });
      });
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
      await pass(61_000);
      assert.equal(quiet.isRepeatFailure(key, server()), true, "its answer is still to come");
      await draw(server(), { instance: 2 });
      assert.equal(rest.repeat, true);
      assert.equal(quiet.isRepeatFailure(key, server()), false, "the next one is news");
    });
  });
}

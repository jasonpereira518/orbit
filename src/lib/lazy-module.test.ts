import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { lazyModule, useHydrating } from "@/lib/lazy-module";
import { installBrowser } from "@/lib/test-support/external-store-harness";

const env = installBrowser();
after(() => env.restore());
const tick = () => new Promise((r) => setImmediate(r));

describe("lazyModule", () => {
  it("downloads once however often it is asked, and hands the module over", async () => {
    let calls = 0;
    const lazy = lazyModule(async () => ({ n: ++calls }));
    lazy.preload();
    lazy.preload();
    assert.equal(lazy.peek(), null);
    await tick();
    lazy.preload();
    assert.deepEqual(lazy.peek(), { n: 1 });
    assert.equal(calls, 1);
  });

  it("a preload that failed is not held against the visit: the next ask downloads again", async () => {
    let calls = 0;
    const lazy = lazyModule(async () => {
      if (++calls === 1) throw new Error("offline");
      return "code";
    });
    lazy.preload();
    await tick();
    assert.equal(lazy.peek(), null);
    lazy.preload();
    await tick();
    assert.equal(lazy.peek(), "code");
  });

  it("the server draws the placeholder even when the module is there, so hydration matches", async () => {
    const lazy = lazyModule(async () => "code");
    lazy.preload();
    await tick();
    const Page = () => createElement("p", null, `${lazy.useModule() ?? "skeleton"} ${useHydrating()}`);
    assert.equal(renderToString(createElement(Page)), "<p>skeleton true</p>");
  });

  it("does nothing on the server", async () => {
    const win = globalThis.window;
    // @ts-expect-error the server has none
    delete globalThis.window;
    let calls = 0;
    const lazy = lazyModule(async () => ++calls);
    lazy.preload();
    globalThis.window = win;
    await tick();
    assert.equal(calls, 0);
  });
});

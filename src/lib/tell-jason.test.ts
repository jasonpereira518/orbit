import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { tellJason } from "@/lib/tell-jason";

type Call = { url: string; init: RequestInit };

describe("tellJason", () => {
  const realFetch = globalThis.fetch;
  let calls: Call[] = [];

  function answer(respond: () => Response | Promise<Response>) {
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return respond();
    }) as typeof fetch;
  }
  const sentBody = () => JSON.parse(String(calls[0].init.body));

  beforeEach(() => {
    calls = [];
    (globalThis as { window?: unknown }).window = {
      location: { pathname: "/contacts/42", search: "?q=private" },
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete (globalThis as { window?: unknown }).window;
  });

  it("posts the words, the page without its query, and the code, once", async () => {
    answer(() => Response.json({ ok: true }));
    assert.deepEqual(await tellJason({ words: "Couldn’t save that", ref: "a1b2c3d4" }), { sent: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "/api/feedback/problem");
    assert.equal(calls[0].init.method, "POST");
    assert.ok(calls[0].init.signal instanceof AbortSignal);
    assert.deepEqual(sentBody(), { words: "Couldn’t save that", page: "/contacts/42", ref: "a1b2c3d4" });
  });

  it("leaves the code out when there is none", async () => {
    answer(() => Response.json({ ok: true }));
    await tellJason({ words: "Couldn’t save that", ref: null });
    assert.deepEqual(sentBody(), { words: "Couldn’t save that", page: "/contacts/42" });
  });

  for (const status of [429, 422]) {
    it(`passes on the words that come with a ${status}`, async () => {
      answer(() => Response.json({ message: "Too many just now — try again in a minute" }, { status }));
      assert.deepEqual(await tellJason({ words: "a" }), {
        sent: false,
        message: "Too many just now — try again in a minute",
      });
    });
  }

  it("says nothing of its own for any other failure", async () => {
    const failures: Array<() => Response | Promise<Response>> = [
      () => Response.json({ error: "Sign in to tell Jason" }, { status: 401 }),
      () => Response.json({ error: "Couldn’t send that to Jason" }, { status: 500 }),
      () => new Response("<html>", { status: 429 }),
      () => Promise.reject(new TypeError("Failed to fetch")),
    ];
    for (const failure of failures) {
      answer(failure);
      assert.deepEqual(await tellJason({ words: "a" }), { sent: false, message: null });
    }
  });

  it("cuts long words and a long page to what is accepted", async () => {
    (globalThis as { window?: unknown }).window = { location: { pathname: `/${"p".repeat(400)}` } };
    answer(() => Response.json({ ok: true }));
    await tellJason({ words: "w".repeat(900) });
    assert.equal(sentBody().words.length, 500);
    assert.equal(sentBody().page.length, 200);
  });
});

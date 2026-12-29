import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const SOURCE = readFileSync(join(process.cwd(), "public", "orbit-sw.js"), "utf8");

type Shown = { title: string; options: { body: string; tag: string; renotify?: boolean; data: { url: string; kind?: string } } };

/** The worker run against a stub `self`: deliver one push and return what it showed. */
function push(data: unknown): Shown {
  const listeners = new Map<string, (event: unknown) => void>();
  const shown: Shown[] = [];
  runInNewContext(SOURCE, {
    self: {
      addEventListener: (name: string, fn: (event: unknown) => void) => listeners.set(name, fn),
      registration: {
        showNotification: async (title: string, options: Shown["options"]) => void shown.push({ title, options }),
      },
    },
  });
  listeners.get("push")!({ data: { json: () => data }, waitUntil: () => {} });
  assert.equal(shown.length, 1);
  // Back into this realm, so deepEqual compares values and not the sandbox's prototypes.
  return JSON.parse(JSON.stringify(shown[0])) as Shown;
}

test("a morning push shows its words, opens its address and sounds again", () => {
  const { title, options } = push({ title: "1 thing for today", body: "Tap to see it.", url: "/dashboard?from=morning", kind: "morning" });
  assert.equal(title, "1 thing for today");
  assert.equal(options.body, "Tap to see it.");
  assert.deepEqual(options.data, { url: "/dashboard?from=morning", kind: "morning" });
  assert.equal(options.tag, "/dashboard?from=morning");
  assert.equal(options.renotify, true);
});

test("only the kinds Orbit sends are reported on click", () => {
  for (const kind of ["morning", "radar_moment", "test"]) assert.equal(push({ kind }).options.data.kind, kind);
  for (const kind of ["due", "anything", 7, undefined]) assert.equal(push({ kind }).options.data.kind, undefined);
});

test("a missing or off-site address falls back to the dashboard", () => {
  for (const url of [undefined, "", "https://evil.example/x", "//evil.example/x", 5]) {
    assert.equal(push({ url }).options.data.url, "/dashboard");
  }
});

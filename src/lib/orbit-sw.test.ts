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

type Tab = { path: string; controlled?: boolean; navigateFails?: boolean };

/** Tap a notification with these tabs open: what the worker then did, in order. */
async function tap(url: string | undefined, tabs: Tab[] = []): Promise<string[]> {
  const done: string[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const work: Promise<unknown>[] = [];
  const clients = tabs.map(({ path, controlled = true, navigateFails = false }) => ({
    controlled,
    url: `https://orbit.test${path}`,
    focus: async () => void done.push(`focus ${path}`),
    navigate: async (to: string) => {
      if (!controlled || navigateFails) throw new TypeError("not this worker's tab");
      done.push(`${path} -> ${to}`);
    },
  }));
  runInNewContext(SOURCE, {
    URL,
    self: {
      location: { origin: "https://orbit.test" },
      addEventListener: (name: string, fn: (event: unknown) => void) => listeners.set(name, fn),
      clients: {
        matchAll: async ({ includeUncontrolled = false } = {}) => clients.filter((c) => c.controlled || includeUncontrolled),
        openWindow: async (to: string) => void done.push(`new tab ${to}`),
      },
    },
  });
  listeners.get("notificationclick")!({
    notification: { close: () => {}, data: url && { url } },
    waitUntil: (promise: Promise<unknown>) => work.push(promise),
  });
  await Promise.all(work);
  return done;
}

const FROM_MORNING = "/dashboard?from=morning";

test("a tap opens a new tab and leaves the ones on other pages alone", async () => {
  assert.deepEqual(await tap(FROM_MORNING), [`new tab ${FROM_MORNING}`]);
  assert.deepEqual(await tap(FROM_MORNING, [{ path: "/capture" }, { path: "/dashboard/more" }]), [`new tab ${FROM_MORNING}`]);
  assert.deepEqual(await tap("/radar?focus=1", [{ path: "/dashboard" }]), ["new tab /radar?focus=1"]);
  assert.deepEqual(await tap(undefined, [{ path: "/reminders" }]), ["new tab /dashboard"]);
});

test("a tab already on that page is moved to the address and brought forward", async () => {
  const tabs = [{ path: "/capture" }, { path: "/dashboard?x=1" }, { path: "/dashboard" }];
  assert.deepEqual(await tap(FROM_MORNING, tabs), [`/dashboard?x=1 -> ${FROM_MORNING}`, "focus /dashboard?x=1"]);
});

test("a tab the worker does not control gets a new one instead", async () => {
  assert.deepEqual(await tap(FROM_MORNING, [{ path: "/dashboard", controlled: false }]), [`new tab ${FROM_MORNING}`]);
});

test("a tab on that page that will not move still comes forward, and no second window is asked for", async () => {
  assert.deepEqual(await tap(FROM_MORNING, [{ path: "/dashboard", navigateFails: true }]), ["focus /dashboard"]);
});

test("a missing or off-site address falls back to the dashboard", () => {
  for (const url of [undefined, "", "https://evil.example/x", "//evil.example/x", 5]) {
    assert.equal(push({ url }).options.data.url, "/dashboard");
  }
});

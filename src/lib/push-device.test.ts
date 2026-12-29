import assert from "node:assert/strict";
import { test } from "node:test";

import { readPushDevice } from "./push-device";

const SUB: PushSubscriptionJSON = { endpoint: "https://push.test/a", keys: { p256dh: "p", auth: "a" } };

/** A browser that supports push, was asked and said yes, and holds a subscription. */
const env = (over: Partial<Parameters<typeof readPushDevice>[0]> = {}) => ({
  key: "public-key",
  supported: true,
  permission: "granted" as NotificationPermission,
  subscription: async (): Promise<PushSubscriptionJSON | null> => SUB,
  ...over,
});

test("no key, no support, blocked and no subscription each have their own state", async () => {
  assert.equal(await readPushDevice(env({ key: "" })), "unset");
  assert.equal(await readPushDevice(env({ supported: false })), "unsupported");
  assert.equal(await readPushDevice(env({ permission: "denied" })), "denied");
  assert.equal(await readPushDevice(env({ subscription: async () => null })), "off");
});

test("a subscription is on, and is given back to the server to keep", async () => {
  const kept: PushSubscriptionJSON[] = [];
  const state = await readPushDevice(env({ keep: async (sub) => (kept.push(sub), { ok: true }) }));
  assert.equal(state, "on");
  assert.deepEqual(kept, [SUB]);
});

test("with nothing to keep it with, a subscription is on", async () => {
  assert.equal(await readPushDevice(env()), "on");
});

test("a refused or failed keep is off", async () => {
  assert.equal(await readPushDevice(env({ keep: async () => ({ ok: false }) })), "off");
  assert.equal(await readPushDevice(env({ keep: async () => Promise.reject(new Error("offline")) })), "off");
});

test("nothing is kept when there is no subscription, or push is blocked", async () => {
  let calls = 0;
  const keep = async () => (calls++, { ok: true });
  await readPushDevice(env({ keep, subscription: async () => null }));
  await readPushDevice(env({ keep, permission: "denied" }));
  assert.equal(calls, 0);
});

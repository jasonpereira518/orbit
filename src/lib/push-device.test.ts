import assert from "node:assert/strict";
import { test } from "node:test";

import { dropOutdated, keyBytes, madeWith, readPushDevice } from "./push-device";

const SUB: PushSubscriptionJSON = { endpoint: "https://push.test/a", keys: { p256dh: "p", auth: "a" } };
// Two server keys as they are written in the environment, one with both of base64url's own letters.
const KEY = "BPq-_w";
const OLD_KEY = "BPq-_g";

/** What a browser holds: the subscription, and the key it was made with where the browser says. */
const held = (key: string | null = KEY, over: Partial<PushSubscription> = {}) =>
  ({
    endpoint: SUB.endpoint!,
    options: { userVisibleOnly: true, applicationServerKey: key === null ? null : keyBytes(key).buffer },
    toJSON: () => SUB,
    unsubscribe: async () => true,
    ...over,
  }) as PushSubscription;

/** A browser that supports push, was asked and said yes, and holds a subscription. */
const env = (over: Partial<Parameters<typeof readPushDevice>[0]> = {}) => ({
  key: KEY,
  supported: true,
  permission: "granted" as NotificationPermission,
  subscription: async (): Promise<PushSubscription | null> => held(),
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

test("a subscription made with another key is off, and is not kept", async () => {
  let calls = 0;
  const keep = async () => (calls++, { ok: true });
  const outdated = { subscription: async () => held(OLD_KEY) };
  assert.equal(await readPushDevice(env({ ...outdated, keep })), "off");
  assert.equal(await readPushDevice(env(outdated)), "off");
  assert.equal(calls, 0);
});

test("the key matches byte for byte, or when the browser does not say", () => {
  assert.equal(madeWith(KEY, held()), true);
  assert.equal(madeWith(KEY, held(OLD_KEY)), false);
  assert.equal(madeWith(KEY, held("BPq-")), false);
  assert.equal(madeWith(KEY, held(null)), true);
  assert.equal(madeWith(KEY, held(null, { options: undefined })), true);
});

test("before turning on, one made with another key is removed from the server and the browser", async () => {
  const done: string[] = [];
  const remove = async (endpoint: string) => done.push(`remove ${endpoint}`);
  const unsubscribe = async () => (done.push("unsubscribe"), true);
  await dropOutdated(held(OLD_KEY, { unsubscribe }), KEY, remove);
  assert.deepEqual(done, ["remove https://push.test/a", "unsubscribe"]);

  done.length = 0;
  await dropOutdated(held(OLD_KEY, { unsubscribe }), KEY, async () => Promise.reject(new Error("offline")));
  assert.deepEqual(done, ["unsubscribe"], "the server failing does not stop the rest");

  done.length = 0;
  await dropOutdated(held(KEY, { unsubscribe }), KEY, remove);
  await dropOutdated(held(null, { unsubscribe }), KEY, remove);
  await dropOutdated(null, KEY, remove);
  assert.deepEqual(done, [], "one that still works is left alone");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { connectionName, connectionOrigin, connectionStatus } from "./connection-label";

// Local times, so the calendar days are the same in every time zone the test runs in.
const now = new Date(2026, 10, 20, 15);
const used = (day: Date, seen: Date = day, revoked = false) =>
  connectionStatus({ lastToolAt: day, lastSeenAt: seen, revoked }, now);

test("an assistant used today says so", () => {
  assert.equal(used(new Date(2026, 10, 20, 0, 5)), "Connected · last used today");
});

test("an earlier day is named", () => {
  assert.equal(used(new Date(2026, 10, 19, 23)), "Connected · last used Thu, Nov 19");
});

test("one unused for 30 days is no longer called connected", () => {
  assert.equal(used(new Date(2026, 9, 22)), "Connected · last used Thu, Oct 22");
  assert.equal(used(new Date(2026, 9, 21)), "Last used Wed, Oct 21");
});

test("the last tool call counts over a later listing, and the last request when there was none", () => {
  assert.equal(used(new Date(2026, 9, 1), now), "Last used Thu, Oct 1");
  assert.equal(connectionStatus({ lastToolAt: null, lastSeenAt: now, revoked: false }, now), "Connected · last used today");
});

test("a revoked key is never called connected, however recently it was used", () => {
  assert.equal(used(now, now, true), "Key revoked · last used today");
  assert.equal(used(new Date(2026, 10, 19), now, true), "Key revoked · last used Thu, Nov 19");
  assert.equal(used(new Date(2026, 8, 1), now, true), "Key revoked · last used Tue, Sep 1");
});

test("a key is told by its name", () => {
  const connection = { via: "api_key" as const, firstSeenAt: new Date(2026, 10, 2), keyName: "Work laptop" };
  assert.equal(connectionOrigin(connection, now), "API key “Work laptop” · first seen Mon, Nov 2");
});

test("how it signed in and the day first seen tell two of a kind apart", () => {
  const firstSeenAt = new Date(2026, 10, 2);
  assert.equal(connectionOrigin({ via: "oauth", firstSeenAt, keyName: null }, now), "Signed in · first seen Mon, Nov 2");
  assert.equal(connectionOrigin({ via: "api_key", firstSeenAt, keyName: null }, now), "API key · first seen Mon, Nov 2");
});

test("a client Orbit can't name is still listed as something", () => {
  assert.deepEqual(["claude", "chatgpt", "other"].map((c) => connectionName(c as "claude")), ["Claude", "ChatGPT", "Another assistant"]);
});

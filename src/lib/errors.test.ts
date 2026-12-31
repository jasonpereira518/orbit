import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { takeRef } from "@/lib/error-ref";
import {
  UserFacingError,
  asActionResult,
  friendlyError,
  isUserFacingError,
  splitWords,
  storedWords,
} from "@/lib/errors";
import { installBrowser } from "@/lib/test-support/external-store-harness";

describe("asActionResult", () => {
  it("wraps a returned value", async () => {
    assert.deepEqual(await asActionResult(async () => 42), { ok: true, value: 42 });
  });

  it("turns a UserFacingError into data, keeping the message", async () => {
    const result = await asActionResult(async () => {
      throw new UserFacingError("Give it a title first");
    });
    assert.deepEqual(result, { ok: false, error: "Give it a title first" });
  });

  it("turns a PaywallError (matched by name) into data", async () => {
    const paywall = Object.assign(new Error("Upgrade to add more"), { name: "PaywallError" });
    const result = await asActionResult(async () => {
      throw paywall;
    });
    assert.deepEqual(result, { ok: false, error: "Upgrade to add more" });
  });

  it("rethrows anything else untouched", async () => {
    const boom = new Error("db exploded");
    await assert.rejects(
      asActionResult(async () => {
        throw boom;
      }),
      (err) => err === boom
    );
  });
});

describe("isUserFacingError", () => {
  it("matches by name so a second module instance still counts", () => {
    const foreign = Object.assign(new Error("x"), { name: "UserFacingError" });
    assert.equal(isUserFacingError(foreign), true);
    assert.equal(isUserFacingError(new Error("x")), false);
    assert.equal(isUserFacingError("x"), false);
  });
});

describe("friendlyError", () => {
  it("shows a UserFacingError verbatim", () => {
    assert.equal(friendlyError(new UserFacingError("Connect Gmail first"), "fallback"), "Connect Gmail first");
  });

  it("never leaks a raw error message", () => {
    const text = friendlyError(new Error("ECONNRESET at 10.0.0.1:5432"), "Something went wrong");
    assert.equal(text.includes("10.0.0.1"), false);
  });
});

describe("codes stay out of the words", () => {
  let env: ReturnType<typeof installBrowser>;
  beforeEach(() => {
    env = installBrowser();
  });
  afterEach(() => env.restore());

  const digested = Object.assign(
    new Error("An error occurred in the Server Components render. The specific message is omitted in production builds"),
    { digest: "517068523" },
  );

  it("keeps a digest beside the words, not in them", () => {
    assert.equal(friendlyError(digested, "Couldn’t save that"), "Couldn’t save that");
    assert.equal(takeRef("Couldn’t save that"), "517068523");
  });

  it("does not lend one error’s code to the next one with the same words", () => {
    friendlyError(digested, "Couldn’t save that");
    friendlyError(new Error("boom"), "Couldn’t save that");
    assert.equal(takeRef("Couldn’t save that"), null);
  });

  it("holds a UserFacingError’s code under its own message", () => {
    friendlyError(new UserFacingError("Try later", { ref: "a1b2c3d4" }), "x");
    assert.equal(takeRef("Try later"), "a1b2c3d4");
  });

  it("strips the code from words stored with one", () => {
    assert.equal(storedWords("Couldn’t read that file (ref a1b2c3d4)"), "Couldn’t read that file");
    assert.equal(storedWords(null), null);
  });

  it("splits a title from its detail at the first connector", () => {
    assert.deepEqual(splitWords("Couldn’t save that — try again?"), { title: "Couldn’t save that", detail: "Try again?" });
    assert.deepEqual(splitWords("Up to 3 files"), { title: "Up to 3 files", detail: null });
    assert.deepEqual(splitWords("A — b — c"), { title: "A", detail: "B — c" });
  });

  it("keeps the cause of a UserFacingError", () => {
    const cause = new Error("401");
    assert.equal(new UserFacingError("Reconnect Google", { cause }).cause, cause);
  });

  it("returns the code with an action’s failure", async () => {
    assert.deepEqual(
      await asActionResult(async () => {
        throw new UserFacingError("Try later", { ref: "a1b2c3d4" });
      }),
      { ok: false, error: "Try later", ref: "a1b2c3d4" },
    );
  });
});

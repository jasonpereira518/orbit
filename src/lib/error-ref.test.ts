import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { rememberRef, takeRef } from "@/lib/error-ref";
import { installBrowser } from "@/lib/test-support/external-store-harness";

let env: ReturnType<typeof installBrowser>;
beforeEach(() => {
  env = installBrowser();
});
afterEach(() => env.restore());

describe("error-ref", () => {
  it("hands a code over once", () => {
    rememberRef("Couldn’t save that", "a1b2c3d4");
    assert.equal(takeRef("Couldn’t save that"), "a1b2c3d4");
    assert.equal(takeRef("Couldn’t save that"), null);
  });

  it("forgets a code nobody took within 5 seconds", () => {
    rememberRef("Couldn’t save that", "old", 0);
    assert.equal(takeRef("Couldn’t save that", 5_001), null);
  });

  it("keeps nothing on the server", () => {
    env.restore(); // no window
    rememberRef("Couldn’t save that", "a1b2c3d4");
    assert.equal(takeRef("Couldn’t save that"), null);
  });
});

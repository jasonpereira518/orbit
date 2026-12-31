import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import dnsPromises from "node:dns/promises";
import { createRequire } from "node:module";

/** Whether any file of the package has been evaluated in this process. */
const loaded = (pkg: string) =>
  Object.keys(createRequire(import.meta.url).cache).some((file) =>
    file.replaceAll("\\", "/").includes(`/node_modules/${pkg}/`)
  );

// One test, in this order: a package stays loaded once anything has asked for it.
describe("undici loads with the first pinned request, not with the guard", () => {
  it("loads for a host that needs pinning, and for nothing before that", async () => {
    // Nearly every signed-in page reaches this module, for the address checks alone.
    const { pinDeliverable } = await import("./net-guard");
    assert.equal(loaded("undici"), false, "importing the guard");

    const literal = await pinDeliverable("https://93.184.215.14/");
    assert.deepEqual(literal.init, {});
    assert.equal(loaded("undici"), false, "an IP literal has no lookup to pin");

    const lookup = mock.method(dnsPromises, "lookup", async () => [{ address: "93.184.215.14", family: 4 }]);
    try {
      const pinned = await pinDeliverable("https://feed.example.com/a.ics");
      const { Agent } = await import("undici");
      assert.ok(pinned.init.dispatcher instanceof Agent);
      assert.equal(loaded("undici"), true);
      await pinned.close();
    } finally {
      lookup.mock.restore();
    }
  });
});

import "../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isLocalDevelopment } from "@/lib/surface-visibility";

/**
 * Local development reveals every coming-soon page and lifts plan checks, so only the process
 * may decide it. It used to trust the request's `Host` header, which the client sets: a
 * production build answering `Host: localhost` opened everything.
 */
describe("isLocalDevelopment: the process decides, never the request", () => {
  const base = { vercel: undefined, previewAllLocal: undefined, nodeEnv: "development", inRequest: true };

  it("a dev server request is local", () => assert.equal(isLocalDevelopment(base), true));
  it("a production build is not, whatever the request says", () =>
    assert.equal(isLocalDevelopment({ ...base, nodeEnv: "production" }), false));
  it("a script or cron outside a request is not", () =>
    assert.equal(isLocalDevelopment({ ...base, inRequest: false }), false));
  it("ORBIT_PREVIEW_ALL_LOCAL=1 opts a non-dev process in", () =>
    assert.equal(isLocalDevelopment({ ...base, nodeEnv: "production", inRequest: false, previewAllLocal: "1" }), true));
  it("nothing counts on a Vercel deployment, not even the opt-in", () => {
    assert.equal(isLocalDevelopment({ ...base, vercel: "1" }), false);
    assert.equal(isLocalDevelopment({ ...base, vercel: "1", previewAllLocal: "1" }), false);
  });
});

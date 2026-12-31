import "../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { actionFailure } from "@/lib/action-failure";
import { UserFacingError } from "@/lib/errors";

describe("actionFailure", () => {
  it("hands back the words and, beside them, the code of the report", async () => {
    const out = await actionFailure(new Error("kaboom"), "Couldn’t load the meeting", "calendar.get-meeting-prep");
    assert.equal(out.error, "Couldn’t load the meeting");
    assert.match(out.ref ?? "", /^[0-9a-f]{8}$/);
  });

  it("has no code for words written for the person, unless they came with one", async () => {
    assert.deepEqual(await actionFailure(new UserFacingError("Pick a file first"), "x", "t"), {
      error: "Pick a file first",
      ref: null,
    });
    assert.deepEqual(await actionFailure(new UserFacingError("Try later", { ref: "a1b2c3d4" }), "x", "t"), {
      error: "Try later",
      ref: "a1b2c3d4",
    });
  });
});

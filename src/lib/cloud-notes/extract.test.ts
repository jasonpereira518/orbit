import "../../../scripts/smoke/_env";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cloudReadError } from "@/lib/cloud-notes/extract";
import { exportDriveFileText } from "@/lib/drive";
import { ReauthRequiredError, UserFacingError } from "@/lib/errors";
import { cleanCause } from "@/lib/user-errors/clean";

const NOTE = "Ada Lovelace is leaving her job";

/** What Orbit makes of Drive answering an export with this. */
async function refusedWith(status: number, reason: string): Promise<UserFacingError> {
  const body = JSON.stringify({ error: { code: status, message: NOTE, errors: [{ reason, message: NOTE }] } });
  const answer = (async () => new Response(body, { status })) as typeof fetch;
  return exportDriveFileText("token", "file", answer).then(
    () => assert.fail("nothing was thrown"),
    (err) => cloudReadError(err, "google")
  );
}

describe("a doc the drive refused", () => {
  it("keeps the status and the reason, never the sentence", async () => {
    const refusals: [status: number, reason: string, words: string, cause: string][] = [
      [403, "insufficientFilePermissions", "Google Drive didn’t let Orbit open that file", "DriveNotAuthorizedError: Drive file not authorized for this app: 403 insufficientFilePermissions"],
      [403, "cannotDownloadFile", "That file is gone or can’t be opened", "DriveFileUnavailableError: Drive file unavailable: 403 cannotDownloadFile"],
      [404, "notFound", "That file is gone or can’t be opened", "DriveFileUnavailableError: Drive file unavailable: 404 notFound"],
      [401, "authError", "Reconnect Google Drive so Orbit can read your notes", "ReauthRequiredError: Google Drive refused Orbit’s access — reconnect Google"],
    ];
    for (const [status, reason, words, cause] of refusals) {
      const err = await refusedWith(status, reason);
      assert.equal(err.message, words);
      assert.equal(cleanCause(err.cause), cause);
      assert.ok(!`${err.stack} ${(err.cause as Error).stack}`.includes("Lovelace"));
    }
  });

  it("says what ended a sign-in", () => {
    const err = new ReauthRequiredError("Gmail session expired", { cause: new Error("Token refresh rejected: 400 invalid_grant") });
    assert.equal(cloudReadError(err, "google").cause, err);
  });

  it("has no cause when waiting or a shorter doc is the answer, or Orbit worded it itself", async () => {
    assert.equal((await refusedWith(429, "rateLimitExceeded")).cause, undefined);
    assert.equal((await refusedWith(403, "userRateLimitExceeded")).cause, undefined);
    assert.equal((await refusedWith(403, "exportSizeLimitExceeded")).cause, undefined);
    const own = new UserFacingError("Pick at least one doc");
    assert.equal(cloudReadError(own, "google"), own);
  });
});

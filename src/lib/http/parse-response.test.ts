import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { refusal } from "@/lib/http/parse-response";

describe("refusal", () => {
  it("keeps the status and the codes of a Google error, never its message", () => {
    const body = JSON.stringify({
      error: {
        code: 403,
        message: "ada@example.com has not granted this",
        errors: [{ message: "Insufficient Permission", domain: "global", reason: "insufficientPermissions" }],
        status: "PERMISSION_DENIED",
        details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
      },
    });
    assert.equal(refusal(403, body), "403 PERMISSION_DENIED insufficientPermissions ACCESS_TOKEN_SCOPE_INSUFFICIENT");
  });

  it("reads an OAuth error, a Microsoft Graph error and a validation list", () => {
    assert.equal(refusal(400, '{"error":"invalid_grant","error_description":"Token for Ada expired."}'), "400 invalid_grant");
    assert.equal(refusal(404, '{"error":{"code":"ErrorItemNotFound","message":"No item Ada Lovelace"}}'), "404 ErrorItemNotFound");
    assert.equal(
      refusal(422, '{"detail":[{"type":"string_too_long","loc":["body","input"],"msg":"too long","input":{"type":"Ada"}}]}'),
      "422 string_too_long"
    );
  });

  it("leaves out a value that is a sentence, an address or not a code", () => {
    assert.equal(refusal(400, '{"error":"Ada Lovelace is not a contact"}'), "400");
    assert.equal(refusal(400, '{"error":"ada@example.com","status":400,"message":"Ada"}'), "400");
  });

  it("says only the status when the body is a page, cut short, empty or nested past reading", () => {
    assert.equal(refusal(502, "<html>Ada Lovelace</html>"), "502");
    assert.equal(refusal(500, '{"error":{"code":"Inter'), "500");
    assert.equal(refusal(500, ""), "500");
    assert.equal(refusal(500, `${'{"error":'.repeat(20_000)}1${"}".repeat(20_000)}`), "500");
  });

  it("keeps the first three codes, each once", () => {
    const errors = ["one_a", "one_a", "two_b", "three_c", "four_d"].map((reason) => ({ reason }));
    assert.equal(refusal(400, JSON.stringify({ errors })), "400 one_a two_b three_c");
  });
});

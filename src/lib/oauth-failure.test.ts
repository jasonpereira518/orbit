import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NO_ORGANIZATION_RULE, PROFILE_FETCH_RULE, classifyOAuthFailure, isOAuthFault, mailboxFailure } from "@/lib/oauth-failure";

// Rows were first run against the three pre-consolidation copies in the Gmail, Outlook
// and Eventbrite callback routes: [input, Gmail/Outlook kind, Eventbrite kind].
const TABLE: Array<[unknown, string, string]> = [
  [new Error("Missing authorization code"), "missing_code", "missing_code"],
  [new Error("Signed-in user does not match OAuth state"), "state_mismatch", "state_mismatch"],
  [new Error("Invalid OAuth state"), "state_mismatch", "state_mismatch"],
  [new Error("Token exchange failed: boom"), "token_exchange_failed", "token_exchange_failed"],
  [new Error("Could not fetch Google profile"), "profile_fetch_failed", "other"],
  [new Error("Google account has no email"), "profile_fetch_failed", "other"],
  [new Error("No Eventbrite organization found"), "other", "no_organization"],
  [new Error("something else"), "other", "other"],
  ["Token exchange string", "token_exchange_failed", "token_exchange_failed"],
  [null, "other", "other"],
  [new Error("authorization code profile"), "missing_code", "missing_code"],
];

it("isOAuthFault leaves out what the person did", () => {
  for (const kind of ["provider_denied", "missing_code", "state_mismatch", "no_organization"]) assert.equal(isOAuthFault(kind), false, kind);
  for (const kind of ["token_exchange_failed", "profile_fetch_failed", "other"]) assert.equal(isOAuthFault(kind), true, kind);
});

it("mailboxFailure has the words of the page it lands on, and says which page reads them", () => {
  const at = (provider: "google" | "microsoft", path: string) => {
    const { words, seen } = mailboxFailure(provider, new URL(path, "https://orbit.example.com"));
    return `${words.match(/connect (\w+)/)?.[1]}${seen ? " read" : ""}`;
  };
  assert.equal(at("google", "/recruiters"), "Gmail read");
  assert.equal(at("google", "/recruiters?tab=drafts"), "Gmail read");
  assert.equal(at("google", "/chat?thread=1"), "Gmail read");
  assert.equal(at("google", "/onboarding"), "Google read");
  assert.equal(at("microsoft", "/onboarding"), "Microsoft read");
  assert.equal(at("google", "/settings?integration=google"), "Google read");
  assert.equal(at("microsoft", "/settings?integration=microsoft"), "Microsoft read");
  // Nothing on these looks at how the sign-in went.
  for (const path of ["/imports", "/capture", "/recruiters/compose", "/settings#settings-email", "/settings?integration=outlook", "/contacts"]) {
    assert.equal(at("google", path), "Google", path);
    assert.equal(at("microsoft", path), "Microsoft", path);
  }
  // Only when another tab than the first is open.
  assert.equal(at("microsoft", "/recruiters"), "Microsoft");
  assert.equal(at("microsoft", "/chat"), "Microsoft");
});

describe("classifyOAuthFailure", () => {
  for (const [input, mail, eb] of TABLE) {
    it(`classifies ${String(input)}`, () => {
      assert.equal(classifyOAuthFailure(input, PROFILE_FETCH_RULE), mail);
      assert.equal(classifyOAuthFailure(input, NO_ORGANIZATION_RULE), eb);
    });
  }
});

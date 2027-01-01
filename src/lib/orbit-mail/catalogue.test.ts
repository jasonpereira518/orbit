import assert from "node:assert/strict";
import { test } from "node:test";
import { MAIL_IDS, MAILS } from "./catalogue";

test("the list holds the 19 emails, and Radar's two until later steps", () => {
  assert.equal(MAIL_IDS.filter((id) => !id.startsWith("radar_")).length, 19);
  assert.equal(MAIL_IDS.length, 21);
});

test("every live email can be turned off by the person who gets it", () => {
  for (const id of MAIL_IDS) if (MAILS[id].state === "live") assert.ok(MAILS[id].offSwitch, `${id} can be turned off`);
});

test("money, account and sign-in emails have no off switch", () => {
  for (const id of ["payment_failed", "receipt", "plan_ending", "account_deleted", "sign_in_code"] as const) {
    assert.equal(MAILS[id].offSwitch, null);
  }
});

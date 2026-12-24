import assert from "node:assert/strict";
import { beforeEach, describe, it, mock } from "node:test";
import { forgetContactCount, lastContactCount, rememberContactCount, rememberedContactCount } from "@/lib/contact-count-memo";

describe("contact count memo", () => {
  beforeEach(() => forgetContactCount());

  it("keeps an account's count for a minute", () => {
    mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    try {
      assert.equal(rememberedContactCount("ann"), undefined);
      rememberContactCount("ann", 340);
      mock.timers.tick(59_999);
      assert.equal(rememberedContactCount("ann"), 340);
      mock.timers.tick(1);
      assert.equal(rememberedContactCount("ann"), undefined);
      mock.timers.tick(3_600_000);
      assert.equal(lastContactCount("ann"), 340, "what it last was can still be asked");
    } finally {
      mock.timers.reset();
    }
  });

  it("never gives one account's count for another", () => {
    rememberContactCount("ann", 340);
    assert.equal(rememberedContactCount("bo"), undefined);
    assert.equal(lastContactCount("bo"), undefined);
    rememberContactCount("bo", 0);
    assert.equal(rememberedContactCount("ann"), 340);
    assert.equal(rememberedContactCount("bo"), 0);
    forgetContactCount("ann");
    assert.equal(rememberedContactCount("ann"), undefined);
    assert.equal(rememberedContactCount("bo"), 0);
  });

  it("holds 500 accounts, and lets the one counted longest ago go first", () => {
    for (let i = 0; i < 500; i++) rememberContactCount(`user-${i}`, i);
    rememberContactCount("user-0", 1);
    rememberContactCount("one more", 2);
    assert.equal(rememberedContactCount("user-0"), 1);
    assert.equal(rememberedContactCount("user-1"), undefined);
    assert.equal(lastContactCount("user-1"), undefined);
    assert.equal(rememberedContactCount("user-2"), 2);
    assert.equal(rememberedContactCount("one more"), 2);
  });
});

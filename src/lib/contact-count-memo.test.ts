import assert from "node:assert/strict";
import { beforeEach, describe, it, mock } from "node:test";
import {
  contactChanges, contactCountChanged, forgetContactCount, lastContactCount, rememberAtLeast, rememberContactCount, rememberedContactCount,
} from "@/lib/contact-count-memo";

/** A count that was asked for just now. */
const remember = (userId: string, count: number) => rememberContactCount(userId, count, contactChanges());

describe("contact count memo", () => {
  beforeEach(() => forgetContactCount());

  it("keeps an account's count for a minute", () => {
    mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    try {
      assert.equal(rememberedContactCount("ann"), undefined);
      remember("ann", 340);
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
    remember("ann", 340);
    assert.equal(rememberedContactCount("bo"), undefined);
    assert.equal(lastContactCount("bo"), undefined);
    remember("bo", 0);
    assert.equal(rememberedContactCount("ann"), 340);
    assert.equal(rememberedContactCount("bo"), 0);
  });

  it("does not count on it once contacts were added or removed, for that account alone", () => {
    remember("ann", 340);
    remember("bo", 20);
    contactCountChanged("ann");
    assert.equal(rememberedContactCount("ann"), undefined);
    assert.equal(lastContactCount("ann"), 340, "about how many there are is still known");
    assert.equal(rememberedContactCount("bo"), 20);
    remember("ann", 5000);
    assert.equal(rememberedContactCount("ann"), 5000);
  });

  it("does not keep a count that was asked for before a change and came after it", () => {
    const asked = contactChanges();
    contactCountChanged("ann");
    rememberContactCount("ann", 340, asked);
    assert.equal(rememberedContactCount("ann"), undefined);
    rememberContactCount("bo", 20, asked);
    assert.equal(rememberedContactCount("bo"), 20, "nothing changed for this one");
    remember("ann", 5000);
    rememberContactCount("ann", 340, asked);
    assert.equal(rememberedContactCount("ann"), 5000, "nor over one that was asked for later");
  });

  it("does not either when the account was let go in between", () => {
    const asked = contactChanges();
    contactCountChanged("ann");
    for (let i = 0; i < 500; i++) remember(`user-${i}`, i);
    rememberContactCount("ann", 340, asked);
    assert.equal(rememberedContactCount("ann"), undefined);
    remember("ann", 5000);
    assert.equal(rememberedContactCount("ann"), 5000);
  });

  it("takes a part of them for no count, but knows that there are as many", () => {
    remember("ann", 3);
    rememberAtLeast("ann", 401);
    assert.equal(rememberedContactCount("ann"), undefined);
    assert.equal(lastContactCount("ann"), 401);
  });

  it("holds 500 accounts, and lets the one heard of longest ago go first", () => {
    for (let i = 0; i < 500; i++) remember(`user-${i}`, i);
    remember("user-0", 1);
    remember("one more", 2);
    contactCountChanged("another");
    assert.equal(rememberedContactCount("user-0"), 1);
    assert.equal(lastContactCount("user-1"), undefined);
    assert.equal(lastContactCount("user-2"), undefined);
    assert.equal(rememberedContactCount("user-3"), 3);
    assert.equal(rememberedContactCount("one more"), 2);
  });
});

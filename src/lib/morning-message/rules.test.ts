import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MORNING_URL,
  inMorningWindow,
  morningPushText,
  pickMorningItems,
  type Mention,
  type MorningItem,
} from "./rules";

// A Monday.
const today = "2026-12-28";

function item(over: Partial<MorningItem> = {}): MorningItem {
  return {
    itemId: "a",
    contactId: null,
    tier: 1,
    at: new Date("2026-12-28T12:00:00Z"),
    dueDay: today,
    promisedDay: null,
    ...over,
  };
}

const ids = (items: readonly MorningItem[]) => items.map((i) => i.itemId);
const picked = (items: MorningItem[], mentions: Mention[] = []) => ids(pickMorningItems(items, mentions, today));
const inWindow = (iso: string, tz: string) => inMorningWindow(new Date(iso), tz);
const body = (...items: MorningItem[]) => morningPushText(items, today).body;

test("the window in New York runs from 8:00 up to 11:00", () => {
  assert.equal(inWindow("2026-12-28T12:59:00Z", "America/New_York"), false);
  assert.equal(inWindow("2026-12-28T13:00:00Z", "America/New_York"), true);
  assert.equal(inWindow("2026-12-28T15:59:00Z", "America/New_York"), true);
  assert.equal(inWindow("2026-12-28T16:00:00Z", "America/New_York"), false);
});

test("the window follows a half-hour zone", () => {
  assert.equal(inWindow("2026-12-28T02:00:00Z", "Asia/Kolkata"), false);
  assert.equal(inWindow("2026-12-28T03:00:00Z", "Asia/Kolkata"), true);
  assert.equal(inWindow("2026-12-28T05:30:00Z", "Asia/Kolkata"), false);
});

test("the window follows the clocks going forward", () => {
  assert.equal(inWindow("2027-03-14T12:00:00Z", "America/New_York"), true);
  assert.equal(inWindow("2027-03-14T11:59:00Z", "America/New_York"), false);
});

test("only important items are kept", () => {
  const items = [0, 1, 2].map((tier) => item({ itemId: `t${tier}`, tier }));
  assert.deepEqual(picked(items), ["t0", "t1"]);
});

test("an item is kept from its due day until 14 days after it", () => {
  assert.deepEqual(picked([item({ dueDay: "2026-12-14" })]), ["a"]);
  assert.deepEqual(picked([item({ dueDay: "2026-12-13" })]), []);
  assert.deepEqual(picked([item({ dueDay: "2026-12-29" })]), []);
});

test("an item is mentioned again three days later, and twice at most", () => {
  const mention = (over: Partial<Mention>): Mention => ({ itemId: "a", dueDay: today, times: 1, lastDay: "2026-12-25", ...over });
  assert.deepEqual(picked([item()], [mention({})]), ["a"]);
  assert.deepEqual(picked([item()], [mention({ lastDay: "2026-12-26" })]), []);
  assert.deepEqual(picked([item()], [mention({ times: 2, lastDay: "2026-12-20" })]), []);
  assert.deepEqual(picked([item()], [mention({ dueDay: "2026-12-20", times: 2, lastDay: "2026-12-27" })]), ["a"]);
});

test("three are picked, by tier, then time, then id", () => {
  const early = new Date("2026-12-28T09:00:00Z");
  const items = [
    item({ itemId: "e" }),
    item({ itemId: "d" }),
    item({ itemId: "c" }),
    item({ itemId: "b", at: early }),
    item({ itemId: "z", tier: 0 }),
  ];
  assert.deepEqual(picked(items), ["z", "b", "c"]);
});

test("a person has one item, and items with no person each stand alone", () => {
  assert.deepEqual(
    picked([item({ itemId: "worse", contactId: "p" }), item({ itemId: "better", contactId: "p", tier: 0 })]),
    ["better"],
  );
  assert.deepEqual(picked([item({ itemId: "a" }), item({ itemId: "b" })]), ["a", "b"]);
});

test("the title counts the items", () => {
  assert.equal(morningPushText([item()], today).title, "1 thing for today");
  assert.equal(morningPushText([item(), item(), item()], today).title, "3 things for today");
});

test("a promise is dated by how long ago it was made", () => {
  const cases = [
    ["2026-12-28", "One is a promise you made today."],
    ["2026-12-27", "One is a promise you made yesterday."],
    ["2026-12-26", "One is a promise you made on Saturday."], // 2 days
    ["2026-12-24", "One is a promise you made on Thursday."],
    ["2026-12-22", "One is a promise you made on Tuesday."], // 6
    ["2026-12-21", "One is a promise you made last week."], // 7
    ["2026-12-15", "One is a promise you made last week."], // 13
    ["2026-12-14", "One is a promise you made on December 14."],
  ];
  for (const [promisedDay, text] of cases) assert.equal(body(item({ promisedDay }), item()), text);
  assert.equal(body(item({ promisedDay: "2026-12-21" })), "It’s a promise you made last week.");
});

test("a late item says since when", () => {
  const cases = [
    ["2026-12-27", "One has been waiting since yesterday."],
    ["2026-12-24", "One has been waiting since Thursday."],
    ["2026-12-22", "One has been waiting since Tuesday."], // 6 days
    ["2026-12-21", "One has been waiting since December 21."], // 7
    ["2026-12-18", "One has been waiting since December 18."],
  ];
  for (const [dueDay, text] of cases) assert.equal(body(item({ dueDay }), item()), text);
  assert.equal(body(item({ dueDay: "2026-12-24" })), "It’s been waiting since Thursday.");
});

test("with no promise and nothing late, it asks for a tap", () => {
  assert.equal(body(item()), "Tap to see it.");
  assert.equal(body(item(), item()), "Tap to see them.");
});

test("a promise comes before lateness, and the oldest of each is named", () => {
  assert.equal(
    body(item({ dueDay: "2026-12-18" }), item({ promisedDay: "2026-12-27" })),
    "One is a promise you made yesterday.",
  );
  assert.equal(
    body(item({ dueDay: "2026-12-27" }), item({ dueDay: "2026-12-24" })),
    "One has been waiting since Thursday.",
  );
  assert.equal(
    body(item({ promisedDay: "2026-12-27" }), item({ promisedDay: "2026-12-24" })),
    "One is a promise you made on Thursday.",
  );
});

test("the push opens the dashboard and is marked as the morning message", () => {
  const payload = morningPushText([item()], today);
  assert.equal(MORNING_URL, "/dashboard?from=morning");
  assert.equal(payload.url, "/dashboard?from=morning");
  assert.equal(payload.kind, "morning");
});

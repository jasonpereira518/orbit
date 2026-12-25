/**
 * How the Reminders page arranges the rows it was given: which one goes on the card above the
 * list, how the rest are grouped, and the line under each title.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ReminderRow } from "@/lib/reminders-page";
import { belowCard, groupLabel, groupReminders, lateGone, leadStory, nextUp, rowStory, unnamed, type Dealt } from "@/lib/reminders-view";

const TODAY = "2026-12-22";
const base: ReminderRow = {
  id: "a", title: "Send the deck", description: null, dueDate: null, dueDay: null, status: "pending",
  reminderType: "manual", actionKind: "task", origin: "explicit", confidenceScore: null, priority: "normal",
  category: "action_item", timingRationale: null, importanceReason: null, listId: null, contactId: null,
  contactName: null, contactEmail: null, contactPhone: null, contactLastTouch: null, contactLastTouchAgo: null,
  contactPhoto: null, noteBatchId: null, sourceExcerpt: null, rawDatePhrase: null, createdAt: "2026-12-01T00:00:00.000Z",
};
const due = (id: string, day: string | null, extra: Partial<ReminderRow> = {}): ReminderRow => ({
  ...base, id, dueDay: day, dueDate: day && `${day}T12:00:00.000Z`, ...extra,
});
const tom = { contactId: "c", contactName: "Tom Bennett" };
const none = new Set<string>();

describe("nextUp: the card above the list", () => {
  const lead = due("lead", "2026-12-10");
  // Today lists what is due today first, so the most overdue is not simply the first row.
  const rows = [due("today", TODAY), lead, due("older", "2026-12-15"), due("newer", "2026-12-18"), due("later", "2027-01-09")];

  it("is the most overdue one", () => {
    assert.equal(nextUp([lead], rows, none, TODAY)?.id, "lead");
  });
  it("comes from the server when the view does not list it", () => {
    assert.equal(nextUp([lead], [due("later", "2027-01-09")], none, TODAY)?.id, "lead");
  });
  it("moves to the next most overdue the moment one is dealt with", () => {
    assert.equal(nextUp([lead], rows, new Set(["lead"]), TODAY)?.id, "older");
    assert.equal(nextUp([lead], rows, new Set(["lead", "older"]), TODAY)?.id, "newer");
  });
  it("moves on in a view that lists none of them, from the next few the server sent", () => {
    const sent = [lead, due("older", "2026-12-15")];
    assert.equal(nextUp(sent, [due("later", "2027-01-09")], new Set(["lead"]), TODAY)?.id, "older");
  });
  it("is nothing once nothing is overdue: due today is not late", () => {
    assert.equal(nextUp([lead], rows, new Set(["lead", "older", "newer"]), TODAY), null);
    assert.equal(nextUp([], [due("today", TODAY), due("undated", null)], none, TODAY), null);
  });
  it("never offers something already done", () => {
    assert.equal(nextUp([], [due("done", "2026-12-01", { status: "done" })], none, TODAY), null);
  });
});

describe("belowCard: what the list still shows", () => {
  const rows = [due("a", "2026-12-10"), due("b", "2026-12-15"), due("c", "2026-12-18")];
  const ids = (cardId: string | null, dealt: Array<[string, Dealt]> = []) => belowCard(rows, cardId, new Map(dealt)).map((i) => i.id);

  it("leaves out the one on the card", () => {
    assert.deepEqual(ids("a"), ["b", "c"]);
    assert.deepEqual(ids(null), ["a", "b", "c"]);
  });
  it("does not take back the one just dealt with there, at its old day", () => {
    assert.deepEqual(ids("b", [["a", { state: "running", hidden: true }]]), ["c"]);
    assert.deepEqual(ids("b", [["a", { state: "sent", hidden: true }]]), ["c"]);
  });
  it("keeps a row dealt with in the list, which folds away by itself", () => {
    assert.deepEqual(ids("a", [["b", { state: "running", hidden: false }]]), ["b", "c"]);
  });
});

describe("lateGone: how many the server still counts as late", () => {
  const rows = [due("a", "2026-12-10"), due("t", TODAY), due("d", "2026-12-01", { status: "done" })];
  const gone = (dealt: Array<[string, Dealt]>, loaded = rows) => lateGone(new Map(dealt), loaded, TODAY);

  it("counts what was dealt with until the server's own count drops", () => {
    assert.equal(gone([["a", { state: "running", hidden: true }]]), 1);
    // Folded away already, and the count is still the old one.
    assert.equal(gone([["b", { state: "settled", hidden: false }]]), 1);
  });
  it("counts a sent message's reminder only while the server still lists it as late", () => {
    assert.equal(gone([["a", { state: "sent", hidden: true }]]), 1);
    assert.equal(gone([["a", { state: "sent", hidden: true }]], []), 0);
    assert.equal(gone([["t", { state: "sent", hidden: true }]]), 0);
  });
});

describe("unnamed: who a reminder is about, when its title does not say", () => {
  it("is the person's name", () => {
    assert.equal(unnamed(due("a", TODAY, tom)), "Tom Bennett");
  });
  it("is nothing when the title says it, or nobody is linked", () => {
    assert.equal(unnamed(due("a", TODAY, { ...tom, title: "Send Tom the deck" })), null);
    assert.equal(unnamed(due("a", TODAY)), null);
  });
});

describe("groupReminders", () => {
  it("starts a group where the day bucket changes, in the order given", () => {
    const groups = groupReminders([due("t", TODAY), due("o1", "2026-12-15"), due("o2", "2026-12-18"), due("x", null)], TODAY);
    assert.deepEqual(groups.map((g) => [g.bucket, g.items.map((i) => i.id)]), [["today", ["t"]], ["overdue", ["o1", "o2"]], ["none", ["x"]]]);
  });
  it("is one group in Done, whatever the days", () => {
    const groups = groupReminders([due("a", TODAY), due("b", "2026-12-15")], TODAY, { flat: true });
    assert.deepEqual(groups.map((g) => [g.bucket, g.items.length]), [[null, 2]]);
  });
  it("is no groups at all when there is nothing", () => {
    assert.deepEqual(groupReminders([], TODAY), []);
    assert.deepEqual(groupReminders([], TODAY, { flat: true }), []);
  });
});

describe("groupLabel", () => {
  it("says also, because the first one is on the card above", () => {
    assert.equal(groupLabel("overdue", { leadShown: true }), "Also overdue");
    assert.equal(groupLabel("overdue", { leadShown: false }), "Overdue");
  });
  it("keeps the days' own names", () => {
    assert.equal(groupLabel("today", { leadShown: true }), "Due today");
    assert.equal(groupLabel("week", { leadShown: true }), "Next 7 days");
    assert.equal(groupLabel("none", { leadShown: false }), "No date");
  });
});

describe("rowStory: the line under a title", () => {
  it("is the description, with the person first when the title does not say who", () => {
    assert.equal(rowStory(due("a", TODAY, { ...tom, title: "Call Tom", description: "About API versioning" }), "Inbox"), "About API versioning");
    assert.equal(rowStory(due("a", TODAY, { ...tom, description: "About API versioning" }), "Inbox"), "Tom Bennett. About API versioning");
  });
  it("is who it is about, and when you last spoke, without one", () => {
    assert.equal(rowStory(due("a", TODAY, tom), "Inbox"), "Tom Bennett");
    assert.equal(rowStory(due("a", TODAY, { ...tom, contactLastTouchAgo: "3 months ago" }), "Inbox"), "Tom Bennett, last in touch 3 months ago");
  });
  it("is the list for something about nobody", () => {
    assert.equal(rowStory(due("a", TODAY), "Fundraising"), "Fundraising");
    assert.equal(rowStory(due("a", TODAY, { description: "  " }), "Fundraising"), "Fundraising");
    assert.equal(rowStory(due("a", TODAY), null), null);
  });
  it("says when the ball is in their court", () => {
    assert.equal(rowStory(due("a", TODAY, { ...tom, category: "waiting_on" }), "Inbox"), "Waiting on them. Tom Bennett");
  });
});

describe("leadStory: the line on the card", () => {
  it("puts the description and the last contact in two sentences", () => {
    const row = due("a", "2026-12-10", { ...tom, description: "She asked for a one-pager.", contactLastTouchAgo: "9 days ago" });
    assert.equal(leadStory(row, null), "She asked for a one-pager. Last in touch 9 days ago.");
    assert.equal(leadStory({ ...row, description: "She asked for a one-pager" }, null), "She asked for a one-pager. Last in touch 9 days ago.");
  });
  it("keeps the ending a description already has", () => {
    assert.equal(leadStory(due("a", "2026-12-10", { description: "Did they reply?" }), null), "Did they reply?");
  });
  it("falls back to the list, and then to nothing", () => {
    assert.equal(leadStory(due("a", "2026-12-10"), "Fundraising"), "In Fundraising.");
    assert.equal(leadStory(due("a", "2026-12-10"), null), null);
  });
});

/** The Reminders page's address: what it opens on, and the link to each view. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_REMINDER_VIEW, listsDue, remindersViewHref, reminderViewOf, REMINDER_VIEWS } from "@/lib/reminders-page";

describe("the view an address means", () => {
  it("is All when it names none, or one that is not there", () => {
    assert.equal(DEFAULT_REMINDER_VIEW, "all");
    assert.equal(reminderViewOf(undefined), "all");
    assert.equal(reminderViewOf(null), "all");
    assert.equal(reminderViewOf("overdue"), "all");
  });
  it("is the one it names", () => {
    for (const view of REMINDER_VIEWS) assert.equal(reminderViewOf(view), view);
  });
});

describe("remindersViewHref", () => {
  it("is the plain page for the view it opens on", () => {
    assert.equal(remindersViewHref("all"), "/reminders");
  });
  it("names every other view, so a link to Today still opens Today", () => {
    assert.equal(remindersViewHref("today"), "/reminders?view=today");
  });
  it("leads back to the same view", () => {
    for (const view of REMINDER_VIEWS) {
      const param = new URL(remindersViewHref(view), "https://orbit.test").searchParams.get("view");
      assert.equal(reminderViewOf(param), view);
    }
  });
});

describe("listsDue: the views with today and late ones in them", () => {
  it("is All and Today", () => {
    assert.equal(listsDue("all"), true);
    assert.equal(listsDue("today"), true);
  });
  it("is none of the views about something else", () => {
    for (const view of ["upcoming", "anytime", "done", "suggested"] as const) assert.equal(listsDue(view), false);
  });
});

/**
 * The one sentence the dashboard opens with. It has to agree with the Today list under it, stay
 * calm, and never claim a person is waiting when the thing due is about nobody.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dashboardHeadline, type DashboardDay } from "@/lib/page-headline";

const TODAY = "2026-12-22";
const quiet: DashboardDay = { today: TODAY, contacts: 85, people: 0, tasks: 0, due: 0, meetings: 0, first: null };
const sarah = { title: "Send Sarah the retrieval write-up", person: "Sarah", day: "2026-12-10" };
const title = (day: Partial<DashboardDay>) => dashboardHeadline({ ...quiet, ...day }).title;
const sub = (day: Partial<DashboardDay>) => dashboardHeadline({ ...quiet, ...day }).sub;

describe("dashboardHeadline: title", () => {
  it("counts the people behind important due things", () => {
    assert.equal(title({ people: 3, due: 12, first: sarah }), "Three people are waiting to hear from you");
  });
  it("names the person when there is only one", () => {
    assert.equal(title({ people: 1, due: 1, first: sarah }), "Sarah is waiting to hear from you");
  });
  it("still reads as a sentence when that one person has no name to use", () => {
    assert.equal(title({ people: 1, due: 1, first: { ...sarah, person: null } }), "One person is waiting to hear from you");
  });
  it("uses figures past ten", () => {
    assert.equal(title({ people: 10, due: 10, first: sarah }), "Ten people are waiting to hear from you");
    assert.equal(title({ people: 11, due: 11, first: sarah }), "11 people are waiting to hear from you");
  });
  it("says things, not people, as soon as one is about nobody", () => {
    assert.equal(title({ people: 2, tasks: 1, due: 3, first: sarah }), "Three things need you today");
    assert.equal(title({ tasks: 1, due: 1, first: { ...sarah, person: null } }), "One thing needs you today");
  });
  it("does not raise an alarm over things that can wait", () => {
    assert.equal(title({ due: 9, first: sarah }), "Nothing urgent today");
  });
  it("leads with meetings when nothing is due", () => {
    assert.equal(title({ meetings: 1 }), "You have one meeting today");
    assert.equal(title({ meetings: 2 }), "You have two meetings today");
  });
  it("says so when there is nothing at all", () => {
    assert.equal(title({}), "You’re all caught up");
  });
  it("invites a first person on an empty account", () => {
    assert.equal(title({ contacts: 0 }), "Your orbit starts with one person");
  });
  it("puts a due reminder before that invitation, even with no contacts yet", () => {
    assert.equal(title({ contacts: 0, tasks: 1, due: 1, first: { ...sarah, person: null } }), "One thing needs you today");
  });
});

describe("dashboardHeadline: the line under it", () => {
  it("says what is first and how late it is", () => {
    assert.equal(sub({ people: 3, due: 12, first: sarah }), "First up: Send Sarah the retrieval write-up, due 12 days ago.");
  });
  it("words the last two days the way people do", () => {
    assert.equal(sub({ people: 1, due: 1, first: { ...sarah, day: "2026-12-21" } }), "First up: Send Sarah the retrieval write-up, due yesterday.");
    assert.equal(sub({ people: 1, due: 1, first: { ...sarah, day: TODAY } }), "First up: Send Sarah the retrieval write-up, due today.");
  });
  it("does not double the full stop on a title that ends in one", () => {
    assert.equal(sub({ people: 1, due: 1, first: { ...sarah, title: "Call Sarah.", day: TODAY } }), "First up: Call Sarah, due today.");
  });
  it("counts what can wait", () => {
    assert.equal(sub({ due: 9, first: sarah }), "Nine smaller things are due when you have time.");
    assert.equal(sub({ due: 1, first: sarah }), "One smaller thing is due when you have time.");
  });
  it("has something to say on a quiet day and on an empty account", () => {
    assert.equal(sub({}), "Nothing is due today.");
    assert.equal(sub({ meetings: 2 }), "Nothing else is due today.");
    assert.equal(sub({ contacts: 0 }), "Add someone you met recently. Notes, a photo or your voice all work.");
  });
});

it("never raises its voice", () => {
  for (const people of [0, 1, 4]) for (const tasks of [0, 1]) for (const meetings of [0, 1]) for (const contacts of [0, 85]) {
    const h = dashboardHeadline({ ...quiet, people, tasks, meetings, contacts, due: people + tasks, first: people + tasks ? sarah : null });
    assert.doesNotMatch(`${h.title} ${h.sub}`, /!|undefined|null|NaN/);
    assert.doesNotMatch(h.title, /[.]$/);
  }
});

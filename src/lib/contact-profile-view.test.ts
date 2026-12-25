/**
 * What a person's page says about them, worked out from the rows. The page has to agree with the
 * Today list and the Reminders page about what is late, and never list one promise twice.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { finishedReminders, healthTrend, howMetParts, profileNextSteps, roleLine, timelineDay, yearRange } from "@/lib/contact-profile-view";

const TODAY = "2026-12-23";
const TZ = "America/New_York";

describe("roleLine", () => {
  it("joins the role and the company as a sentence would", () => {
    assert.equal(roleLine({ title: "Partnerships Lead", company: "OpenAI" }), "Partnerships Lead at OpenAI");
  });
  it("uses whichever half there is", () => {
    assert.equal(roleLine({ title: "Founder", company: " " }), "Founder");
    assert.equal(roleLine({ title: null, company: "OpenAI" }), "OpenAI");
  });
  it("is null when neither is known", () => {
    assert.equal(roleLine({ title: "", company: null }), null);
  });
  it("does not name the company twice when the title already does", () => {
    assert.equal(roleLine({ title: "Partnerships Lead at OpenAI", company: "OpenAI" }), "Partnerships Lead at OpenAI");
    assert.equal(roleLine({ title: "CEO @ Acme", company: "acme" }), "CEO @ Acme");
  });
  it("still names a company that is only part of a word in the title", () => {
    assert.equal(roleLine({ title: "Metadata Engineer", company: "Meta" }), "Metadata Engineer at Meta");
  });
});

describe("yearRange", () => {
  const years = (startYear: number | null, endYear: number | null, isCurrent = false) => yearRange({ startYear, endYear, isCurrent });
  it("says now for a job they still have", () => assert.equal(years(2024, null, true), "2024 to now"));
  it("gives both ends of one that is over", () => assert.equal(years(2020, 2024), "2020 to 2024"));
  it("gives one year once", () => assert.equal(years(2020, 2020), "2020"));
  it("uses the end it knows", () => {
    assert.equal(years(2020, null), "2020");
    assert.equal(years(null, 2019), "2019");
  });
  it("says so when only the present is known", () => assert.equal(years(null, null, true), "Now"));
  it("is empty when nothing is dated", () => assert.equal(years(null, null), ""));
});

describe("howMetParts", () => {
  const met = "2026-09-14T00:00:00.000Z";
  it("leads with the story and keeps the kind and the day under it", () => {
    assert.deepEqual(howMetParts({ metContext: "event", dateMet: met, howMet: " At the AWS Summit. " }, { today: TODAY }), {
      text: "At the AWS Summit.",
      meta: "Event · Mon, Sep 14",
    });
  });
  it("lets the kind stand in when there is no story, and does not repeat it", () => {
    assert.deepEqual(howMetParts({ metContext: "introduction", dateMet: null, howMet: null }, { today: TODAY }), { text: "Introduction", meta: null });
  });
  it("lets the day stand in when that is all there is", () => {
    assert.deepEqual(howMetParts({ metContext: null, dateMet: met, howMet: "" }, { today: TODAY }), { text: "Mon, Sep 14", meta: null });
  });
  it("adds the year when it was not this year", () => {
    assert.equal(howMetParts({ metContext: null, dateMet: "2023-09-14", howMet: "Class" }, { today: TODAY })?.meta, "Thu, Sep 14, 2023");
  });
  it("is null when nothing is known", () => {
    assert.equal(howMetParts({ metContext: null, dateMet: null, howMet: "  " }, { today: TODAY }), null);
  });
});

describe("healthTrend", () => {
  const half = Array<number>(25).fill(58);
  it("says how far it moved and since when", () => {
    assert.deepEqual(healthTrend([...half, 89], TODAY), { change: "Up 31 since July", from: "Jul", to: "Dec", start: 0 });
    assert.equal(healthTrend([...half, 40], TODAY).change, "Down 18 since July");
  });
  it("says when it has not moved", () => {
    assert.equal(healthTrend([...half, 58], TODAY).change, "The same as in July");
  });
  it("counts from the first touch, not from the empty weeks before it", () => {
    const points = [...Array<number>(20).fill(0), 100, 95, 90, 88, 86, 84];
    assert.deepEqual(healthTrend(points, TODAY), { change: "First in touch in November", from: "Jul", to: "Dec", start: 20 });
  });
});

describe("timelineDay", () => {
  const day = (at: string) => timelineDay(at, { today: TODAY, tz: TZ });
  it("is the month and day, short enough for its narrow column", () => {
    assert.deepEqual(day("2026-12-13T18:00:00.000Z"), { label: "Dec 13", full: "Sun, Dec 13", year: "2026" });
  });
  it("says Today for today, with the date still beside it", () => {
    const today = day(`${TODAY}T15:00:00.000Z`);
    assert.equal(today.label, "Today");
    assert.match(today.full, /Dec \d+$/);
  });
  it("is the viewer's day, not the server's", () => {
    assert.equal(day("2026-12-14T03:30:00.000Z").label, "Dec 13");
  });
  it("keeps a day that was saved without a time, which is stored at noon", () => {
    assert.equal(day("2026-12-13T12:00:00.000Z").label, "Dec 13");
  });
  it("puts a seven o'clock meeting on its own evening", () => {
    assert.equal(day("2026-12-14T00:00:00.000Z").label, "Dec 13");
  });
  it("puts the year in the full date once it is not this one", () => {
    assert.deepEqual(day("2024-02-29T18:00:00.000Z"), { label: "Feb 29", full: "Thu, Feb 29, 2024", year: "2024" });
  });
});

describe("finishedReminders", () => {
  const finished = (dueDate: string | null, status = "done") =>
    finishedReminders([{ id: "r", title: "Send the deck", description: null, dueDate, status }], { today: TODAY, tz: TZ });
  it("says the day it was due, the same day the open list said", () => {
    assert.deepEqual(finished("2026-12-22T00:00:00.000Z"), [{ id: "r", title: "Send the deck", when: "Was due Tue, Dec 22" }]);
  });
  it("says nothing about a day it never had", () => {
    assert.equal(finished(null)[0].when, null);
  });
  it("leaves out what is still open", () => {
    assert.deepEqual(finished("2026-12-22T00:00:00.000Z", "pending"), []);
  });
});

describe("profileNextSteps", () => {
  const item = (id: string, over: object = {}) => ({ id, text: `Item ${id}`, interactionId: `i-${id}`, interactionDate: "2026-12-07T15:00:00.000Z", reminderId: null, ...over });
  const reminder = (id: string, dueDate: string | null, over: object = {}) => ({ id, title: `Reminder ${id}`, description: null, dueDate, status: "pending", ...over });
  const steps = (items: ReturnType<typeof item>[], reminders: ReturnType<typeof reminder>[]) => profileNextSteps({ items, reminders, today: TODAY, tz: TZ });

  it("puts the longest overdue first, then what is coming, then the undated", () => {
    const got = steps([item("a")], [reminder("later", "2027-01-20"), reminder("none", null), reminder("late", "2026-12-20"), reminder("latest", "2026-12-11"), reminder("now", TODAY)]);
    assert.deepEqual(got.map((s) => s.id), ["latest", "late", "now", "later", "none", "a"]);
  });
  it("says how late something is, and marks only that as late", () => {
    const [late, yesterday, now, soon] = steps([], [reminder("1", "2026-12-11"), reminder("2", "2026-12-22"), reminder("3", TODAY), reminder("4", "2026-12-24")]);
    assert.deepEqual([late.when, late.overdue], ["Overdue 12 days", true]);
    assert.deepEqual([yesterday.when, yesterday.overdue], ["Overdue 1 day", true]);
    assert.deepEqual([now.when, now.overdue], ["Due today", false]);
    assert.deepEqual([soon.when, soon.overdue], ["Due tomorrow", false]);
  });
  it("names the day once it is further off", () => {
    assert.equal(steps([], [reminder("1", "2026-12-29")])[0].when, "Due Tue, Dec 29");
    assert.equal(steps([], [reminder("1", "2027-02-02")])[0].when, "Due Tue, Feb 2, 2027");
  });
  it("reads a due time in the viewer's zone", () => {
    // 11pm on the 22nd in New York, already the 23rd in UTC.
    assert.equal(steps([], [reminder("1", "2026-12-23T04:00:00.000Z")])[0].when, "Overdue 1 day");
  });
  it("says which day a step from the notes came from", () => {
    assert.deepEqual(steps([item("a")], []).map((s) => [s.title, s.when, s.overdue]), [["Item a", "From Mon, Dec 7", false]]);
  });
  it("lists a step and the reminder made from it once, keeping the way back to the note", () => {
    const got = steps([item("a", { reminderId: "r" }), item("b")], [reminder("r", "2026-12-11")]);
    assert.deepEqual(got.map((s) => [s.kind, s.id, s.interactionId]), [["reminder", "r", "i-a"], ["item", "b", "i-b"]]);
  });
  it("keeps a step whose reminder is not open, so it cannot vanish", () => {
    assert.deepEqual(steps([item("a", { reminderId: "r" })], [reminder("r", "2026-12-11", { status: "done" })]).map((s) => s.id), ["a"]);
  });
  it("leaves finished and dismissed reminders out", () => {
    assert.deepEqual(steps([], [reminder("1", null, { status: "done" }), reminder("2", null, { status: "dismissed" })]), []);
  });
});

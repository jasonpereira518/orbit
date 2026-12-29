/**
 * What the top of the dashboard says, does and lists. One result feeds the sentence, its
 * button, the ringed faces and the rows, so these check that they agree.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dashboardDay, type DayData } from "@/lib/dashboard-day";
import type { TodayDueItem } from "@/lib/due-counts";
import type { TodayMeeting } from "@/lib/today-meetings";

const NOW = new Date("2026-12-22T15:00:00Z");
const DAY = 86_400_000;
const contact = (id: string, fullName: string, preferredName: string | null = null) => ({ id, fullName, preferredName, avatarUrl: null, lastInteractionAt: new Date(NOW.getTime() - 212 * DAY) });
const sarah = contact("sarah", "Sarah Chen");
const olivia = contact("olivia", "Olivia Brooks", "Liv");
const tom = contact("tom", "Tom Bennett");

const item = (over: Partial<TodayDueItem>): TodayDueItem => ({
  kind: "reminder", id: "r1", contactId: "sarah", title: "Send Sarah the write-up", at: new Date("2026-12-10T12:00:00Z"),
  description: "Asked for a one-pager", actionKind: "email", listId: null, noteBatchId: null, waitingOnThem: false, priority: "normal", ...over,
});
const followUp = item({ kind: "follow-up", id: "olivia", contactId: "olivia", title: "Follow up with Liv", description: null, actionKind: null, priority: null });
const meeting = (over: Partial<TodayMeeting> = {}): TodayMeeting => ({
  id: "m1", contactId: "tom", reminderId: null, at: new Date("2026-12-22T19:00:00Z"), title: "Coffee with Tom", sub: "Google Meet, 30 minutes",
  time: "2:00 PM", person: { id: "tom", name: "Tom Bennett", first: "Tom", photo: null }, prep: "/chat?q=x", join: null, record: null, strangers: [], reminder: null, ...over,
});

function data(items: TodayDueItem[], over: Partial<DayData["today"]> = {}, contacts = 85): DayData {
  const people = new Set(items.map((i) => i.contactId).filter(Boolean)).size;
  return {
    stats: { totalContacts: contacts },
    today: { tz: "UTC", day: "2026-12-22", items, total: items.length, people, tasks: items.length - people, next: null, first: [], ...over },
    contactById: new Map([sarah, olivia, tom].map((c) => [c.id, c])),
    suggestions: [{ relatedContactIds: ["tom"] }],
    recentContacts: [sarah, tom],
  };
}
const day = (d: DayData, meetings: TodayMeeting[] = [], showDue = true) => dashboardDay({ data: d, meetings, showDue, now: NOW });

describe("dashboardDay", () => {
  it("opens with the first due row, and its button does what that row's does", () => {
    const d = day(data([item({}), followUp]));
    assert.equal(d.headline.title, "Two people are waiting to hear from you");
    assert.equal(d.headline.sub, "First up: Send Sarah the write-up, due 12 days ago.");
    assert.ok(d.lead.do === "due" && d.lead.row.id === "r1" && d.lead.row.action === "write" && d.lead.row.person?.first === "Sarah");
    assert.ok(d.rows[0]?.kind === "due" && d.rows[0].due.id === "r1");
  });

  it("lists what the morning message named ahead of today's meeting", () => {
    const d = day(data([followUp, item({})], { first: ["olivia"] }), [meeting()]);
    assert.deepEqual(d.rows.map((r) => (r.kind === "meeting" ? r.meeting.id : r.due.id)), ["olivia", "m1", "r1"]);
  });

  it("dates the list by the viewer's day, not the server's", () => {
    assert.equal(day(data([])).date, "Tuesday, December 22");
    assert.equal(day(data([], { tz: "Pacific/Auckland", day: "2026-12-23" })).date, "Wednesday, December 23");
  });

  it("still says so when that person's row is today's meeting", () => {
    const d = day(data([item({ contactId: "tom", title: "Send Tom the deck" })]), [meeting()]);
    assert.equal(d.headline.title, "Tom is waiting to hear from you");
    assert.ok(d.lead.do === "due" && d.lead.row.title === "Send Tom the deck");
    assert.equal(d.rows.length, 1);
    assert.ok(d.rows[0]?.kind === "meeting" && d.rows[0].also?.title === "Send Tom the deck");
  });

  it("rings exactly the people the sentence counts, not everyone with something due", () => {
    const d = day(data([item({}), followUp], { people: 1 }));
    assert.equal(d.headline.title, "Sarah is waiting to hear from you");
    assert.deepEqual(d.faces.map((f) => [f.person.first, f.waiting]), [["Sarah", true], ["Liv", false], ["Tom", false]]);
  });

  it("uses the name you call someone by", () => {
    const d = day(data([followUp]));
    assert.equal(d.headline.title, "Liv is waiting to hear from you");
  });

  it("calls a doctor by their name, not their title", () => {
    const d = data([item({ contactId: "elena", title: "Send the deck" })]);
    const contactById = new Map([["elena", contact("elena", "Dr. Elena Vasquez")]]);
    assert.equal(day({ ...d, contactById }).headline.title, "Elena is waiting to hear from you");
  });

  it("tells each row's story: what was asked, or when you last spoke", () => {
    const d = day(data([item({}), followUp, item({ id: "r3", contactId: null, title: "Renew passport", description: "  ", actionKind: "task" }), item({ id: "r4", contactId: "tom", waitingOnThem: true })]));
    const subs = d.rows.map((r) => (r.kind === "due" ? r.due.sub : null));
    assert.deepEqual(subs, ["Asked for a one-pager", "Last in touch 7 months ago", null, "Tom Bennett. Waiting on them. Asked for a one-pager"]);
    assert.deepEqual(d.rows.map((r) => (r.kind === "due" ? r.due.action : null)), ["write", "write", "done", "write"]);
  });

  it("names the person when the title does not", () => {
    const sub = (title: string) => {
      const row = day(data([item({ title })])).rows[0];
      return row?.kind === "due" ? row.due.sub : null;
    };
    assert.equal(sub("Send the deck"), "Sarah Chen. Asked for a one-pager");
    assert.equal(sub("Read Sarah’s essay"), "Asked for a one-pager");
    assert.equal(sub("Look into Sarahville"), "Sarah Chen. Asked for a one-pager");
  });

  it("carries how pressing a reminder is, for its chip", () => {
    const d = day(data([item({ priority: "high" }), followUp]));
    assert.deepEqual(d.rows.map((r) => (r.kind === "due" ? r.due.priority : null)), ["high", null]);
  });

  it("says how late each one is, and marks only the late ones", () => {
    const d = day(data([item({}), item({ id: "r2", contactId: "tom", at: new Date("2026-12-22T12:00:00Z") })]));
    assert.deepEqual(d.rows.map((r) => (r.kind === "due" ? [r.due.when, r.due.overdue] : null)), [["Overdue 12 days", true], ["Today", false]]);
  });

  it("puts everyone due first in the sky with a ring, and nobody twice", () => {
    const d = day(data([item({}), followUp]));
    assert.deepEqual(d.faces.map((f) => [f.person.id, f.waiting]), [["sarah", true], ["olivia", true], ["tom", false]]);
  });

  it("moves on to someone worth writing to when nothing is due", () => {
    const d = day(data([], { next: { title: "Check in with Leah", at: new Date("2026-12-25T12:00:00Z") } }));
    assert.equal(d.headline.title, "You’re all caught up");
    assert.ok(d.lead.do === "reach" && d.lead.person.id === "tom");
    assert.equal(d.next, "Next is Friday: Check in with Leah");
    assert.ok(d.faces.every((f) => !f.waiting));
  });

  it("words the next thing by how far off it is", () => {
    const next = (iso: string) => day(data([], { next: { title: "Call Ana", at: new Date(iso) } })).next;
    assert.equal(next("2026-12-22T20:00:00Z"), "Next is today: Call Ana");
    assert.equal(next("2026-12-23T12:00:00Z"), "Next is tomorrow: Call Ana");
    assert.equal(next("2027-01-15T12:00:00Z"), "Next is Jan 15, 2027: Call Ana");
  });

  it("offers to prepare when a meeting is all there is", () => {
    const d = day(data([]), [meeting()]);
    assert.ok(d.lead.do === "prepare" && d.lead.href === "/chat?q=x");
    assert.equal(d.headline.title, "You have one meeting today");
  });

  it("only offers to prepare for a meeting on the list that has not begun", () => {
    const now = meeting({ id: "m0", at: new Date("2026-12-22T14:50:00Z"), time: "Now" });
    const later = meeting({ id: "m2", at: new Date("2026-12-22T20:00:00Z"), prep: null });
    const third = meeting({ id: "m3", at: new Date("2026-12-22T21:00:00Z"), prep: "/chat?q=third" });
    assert.equal(day(data([]), [now, later, third]).lead.do, "reach");
    const next = day(data([]), [now, meeting({ prep: "/chat?q=next" })]);
    assert.ok(next.lead.do === "prepare" && next.lead.href === "/chat?q=next");
  });

  it("invites a new account to add someone", () => {
    const d = dashboardDay({ data: { ...data([], {}, 0), contactById: new Map(), suggestions: [], recentContacts: [] }, meetings: [], showDue: true, now: NOW });
    assert.equal(d.lead.do, "add");
    assert.equal(d.fresh, true);
    assert.deepEqual(d.faces, []);
  });

  it("keeps meetings and drops what's due when an operator has switched reminders off", () => {
    const d = day(data([item({})]), [meeting()], false);
    assert.equal(d.headline.title, "You have one meeting today");
    assert.equal(d.rows.length, 1);
    assert.ok(d.rows[0]?.kind === "meeting" && d.rows[0].also === null);
    assert.equal(d.more, 0);
    assert.ok(d.faces.every((f) => !f.waiting));
    assert.equal(d.next, null);
    assert.equal(d.headline.sub, "");
  });

  it("does not claim a clear day when what is due is switched off", () => {
    const d = day(data([item({})]), [], false);
    assert.deepEqual(d.headline, { title: "Reach out to someone today", sub: "" });
    assert.equal(d.lead.do, "reach");
  });
});

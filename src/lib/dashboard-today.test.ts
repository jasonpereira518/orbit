/**
 * The dashboard's one Today list: what goes first, what a row's button does, and that the
 * "N more" under it is the truth.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { rankToday, rowAction, TODAY_LIMIT } from "@/lib/dashboard-today";

const at = (iso: string) => new Date(iso);
const meeting = (id: string, contactId: string | null, iso: string, reminderId: string | null = null) => ({ id, contactId, reminderId, at: at(iso) });
const due = (id: string, contactId: string | null) => ({ kind: "reminder" as const, id, contactId });
const people = (n: number) => Array.from({ length: n }, (_, i) => due(`d${i}`, `p${i}`));
const keys = (r: ReturnType<typeof rankToday>) => r.rows.map((x) => (x.kind === "meeting" ? x.meeting.id : x.due.id)).join(",");

describe("rankToday", () => {
  it("puts meetings first, by time, then what's due in the order it came", () => {
    const r = rankToday({
      meetings: [meeting("late", "p8", "2026-12-22T19:00:00Z"), meeting("early", "p9", "2026-12-22T15:00:00Z")],
      due: [due("critical", "p1"), due("overdue", "p2")],
      dueTotal: 2,
    });
    assert.equal(keys(r), "early,late,critical,overdue");
    assert.equal(r.more, 0);
  });

  it("shows at most two meetings, and counts the rest", () => {
    const r = rankToday({
      meetings: [15, 16, 17].map((h) => meeting(`m${h}`, null, `2026-12-22T${h}:00:00Z`)),
      due: people(1),
      dueTotal: 1,
    });
    assert.equal(keys(r), "m15,m16,d0");
    assert.equal(r.more, 1);
  });

  it("stops at five rows", () => {
    const r = rankToday({ meetings: [meeting("m", null, "2026-12-22T15:00:00Z")], due: people(7), dueTotal: 7 });
    assert.equal(r.rows.length, TODAY_LIMIT);
    assert.equal(r.more, 3);
  });

  it("counts what the page never loaded, too", () => {
    assert.equal(rankToday({ meetings: [], due: people(7), dueTotal: 40 }).more, 35);
  });

  it("shows a person once: what's due with someone you meet today rides on the meeting", () => {
    const r = rankToday({
      meetings: [meeting("m", "p0", "2026-12-22T15:00:00Z")],
      due: people(2),
      dueTotal: 2,
    });
    assert.equal(keys(r), "m,d1");
    const first = r.rows[0];
    assert.equal(first.kind === "meeting" && first.also?.id, "d0");
    assert.equal(r.more, 0, "it is on the page, so it is not one of the ones left over");
  });

  it("puts it on the first meeting only, when both are with the same person", () => {
    const r = rankToday({
      meetings: [meeting("m1", "p0", "2026-12-22T15:00:00Z"), meeting("m2", "p0", "2026-12-22T17:00:00Z")],
      due: people(1),
      dueTotal: 1,
    });
    assert.deepEqual(r.rows.map((x) => (x.kind === "meeting" ? (x.also?.id ?? null) : "due")), ["d0", null]);
  });

  it("never lists a meeting Orbit keeps as a reminder a second time", () => {
    const r = rankToday({
      meetings: [meeting("m", "p0", "2026-12-22T15:00:00Z", "d0")],
      due: people(2),
      dueTotal: 2,
    });
    assert.equal(keys(r), "m,d1");
    const first = r.rows[0];
    assert.equal(first.kind === "meeting" && first.also, null);
    assert.equal(r.more, 0);
  });

  it("leads with what the morning message named, ahead of the meetings", () => {
    const r = rankToday({
      meetings: [meeting("m", "p8", "2026-12-22T15:00:00Z")],
      due: people(5),
      dueTotal: 5,
      first: new Set(["d3"]),
    });
    assert.equal(keys(r), "d3,m,d0,d1,d2");
    assert.equal(r.more, 1);
  });

  it("keeps a named item that the five rows would have cut", () => {
    const r = rankToday({ meetings: [], due: people(7), dueTotal: 7, first: new Set(["d6", "d5"]) });
    assert.equal(keys(r), "d5,d6,d0,d1,d2");
    assert.equal(r.more, 2);
  });

  it("leads with the meeting that carries a named item", () => {
    const r = rankToday({
      meetings: [meeting("early", "p9", "2026-12-22T15:00:00Z"), meeting("late", "p3", "2026-12-22T19:00:00Z")],
      due: people(5),
      dueTotal: 5,
      first: new Set(["d3", "d4"]),
    });
    assert.equal(keys(r), "late,d4,early,d0,d1");
    const lead = r.rows[0];
    assert.equal(lead.kind === "meeting" && lead.also?.id, "d3");
    assert.equal(r.more, 1);
  });

  it("is empty on a clear day", () => {
    assert.deepEqual(rankToday({ meetings: [], due: [], dueTotal: 0 }), { rows: [], more: 0 });
  });
});

describe("rowAction", () => {
  it("offers to write when the thing to do is write to someone", () => {
    assert.equal(rowAction({ kind: "follow-up", contactId: "p", actionKind: null }), "write");
    assert.equal(rowAction({ kind: "reminder", contactId: "p", actionKind: "email" }), "write");
    assert.equal(rowAction({ kind: "reminder", contactId: "p", actionKind: "follow_up" }), "write");
  });
  it("offers done for everything else, and for anything about nobody", () => {
    assert.equal(rowAction({ kind: "reminder", contactId: "p", actionKind: "call" }), "done");
    assert.equal(rowAction({ kind: "reminder", contactId: "p", actionKind: "task" }), "done");
    assert.equal(rowAction({ kind: "reminder", contactId: null, actionKind: "email" }), "done");
  });
});

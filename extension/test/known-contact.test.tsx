// @vitest-environment happy-dom
import { act } from "react";
import { expect, it } from "vitest";
import type { ResolveResponse } from "@contract";
import { AMARA, mountPanel, SERVER, typing, type TestApi, type TestPanel } from "./helpers/panel";

const NOTE = "What happened?";
const DUE = "2026-12-20T09:00:00.000Z";

const sent = (p: TestPanel, route: string) => p.requests.filter((request) => request.route === route);
const pressEnter = (p: TestPanel) =>
  act(async () => void p.field(NOTE).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })));
const noteBox = (p: TestPanel) => p.field(NOTE) as HTMLTextAreaElement;

/** The usual server, with Amara's follow-up overdue and these reminders still open. */
const overdue = (dueDates: string[]): TestApi => ({
  ...SERVER,
  "POST /resolve": (body) => {
    const answer = SERVER["POST /resolve"](body) as ResolveResponse;
    const contact = answer.contact && {
      ...answer.contact,
      nextFollowUpAt: DUE,
      isFollowUpOverdue: true,
      openReminders: dueDates.map((dueDate, i) => ({ id: `reminder-${i}`, title: `Reminder ${i}`, dueDate })),
    };
    return { ...answer, contact };
  },
});

it("Snooze moves the reminder that is due", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue(["2027-01-20T09:00:00.000Z", DUE]) });
  await p.click("Snooze");
  expect(sent(p, "POST /follow-ups").map((r) => r.body)).toEqual([
    { contactId: "contact-amara", inDays: 7, reminderId: "reminder-1" },
  ]);
});

it("with no reminder on that date, Snooze names none", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue(["2027-01-20T09:00:00.000Z"]) });
  await p.click("Snooze");
  expect(sent(p, "POST /follow-ups").map((r) => r.body)).toStrictEqual([{ contactId: "contact-amara", inDays: 7 }]);
});

it("Snooze can't be pressed twice while it runs", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue([DUE]) });
  const answer = p.hold("POST /follow-ups");
  await p.click("Snooze");
  expect(p.button("Snooze").disabled).toBe(true);
  await answer();
});

it("Cmd+Enter twice logs the note once", async () => {
  const p = await typing();
  const answer = p.hold("POST /interactions");
  await pressEnter(p);
  await pressEnter(p);
  expect(noteBox(p).readOnly).toBe(true);
  await answer();
  expect(sent(p, "POST /interactions")).toHaveLength(1);
});

it("the note box stays writable while something else is saving", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue([DUE]) });
  await p.click("Note");
  const answer = p.hold("POST /follow-ups");
  await p.click("Snooze");
  expect(noteBox(p).readOnly).toBe(false);
  await p.type(NOTE, "Owes me the RFC");
  await answer();
  expect(noteBox(p).value).toBe("Owes me the RFC");
});

it("with two reminders due at the same instant, Snooze names neither", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue([DUE, DUE]) });
  await p.click("Snooze");
  expect(sent(p, "POST /follow-ups").map((r) => r.body)).toStrictEqual([{ contactId: "contact-amara", inDays: 7 }]);
});

// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vitest";
import type { HomeResponse, ReminderActionRequest, ResolveResponse } from "@contract";
import { ApiError } from "@/lib/api";
import { AMARA, BEN, COMPLETION, mountPanel, NEWS, SERVER, typing, type TestApi, type TestPanel } from "./helpers/panel";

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

it("Snooze says so, and still does once they are no longer due", async () => {
  const api = overdue([DUE]);
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = SERVER["POST /resolve"]; // the server has moved it
  const answer = p.hold("POST /resolve");
  await p.click("Snooze");
  expect(p.text()).toContain("Follow-up in 7 days");
  await answer();
  expect(p.text()).not.toContain("You were due to follow up");
  expect(p.text()).toContain("Follow-up in 7 days");
});

it("with no reminder on that date, Snooze names none", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue(["2027-01-20T09:00:00.000Z"]) });
  await p.click("Snooze");
  expect(sent(p, "POST /follow-ups").map((r) => r.body)).toStrictEqual([{ contactId: "contact-amara", inDays: 7 }]);
});

it("Snooze can't be pressed twice while it runs", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue([DUE]) });
  const answer = p.hold("POST /follow-ups");
  p.button("Snooze").focus();
  await p.click("Snooze");
  expect(p.button("Snooze").getAttribute("aria-disabled")).toBe("true");
  expect(p.button("Snooze").disabled).toBe(false); // which would take the focus off it for good
  expect(p.button("Done").getAttribute("aria-disabled")).toBe("true");
  await p.click("Snooze");
  await p.click("Done"); // nor can the same reminder be finished meanwhile
  await answer();
  expect(sent(p, "POST /follow-ups")).toHaveLength(1);
  expect(sent(p, "POST /reminders")).toHaveLength(0);
});

it("a Snooze that failed is there to be pressed again, with the focus still on it", async () => {
  const p = await mountPanel({ tab: AMARA, api: { ...overdue([DUE]), "POST /follow-ups": offline } });
  p.button("Snooze").focus();
  await p.click("Snooze");
  expect(p.text()).toContain("Couldn't schedule that");
  expect(document.activeElement).toBe(p.button("Snooze"));
  expect(p.button("Snooze").getAttribute("aria-disabled")).toBe("false");
});

it("a message stays up its full time, whatever was said just before it", async () => {
  const api: TestApi = { ...overdue([DUE]), "POST /follow-ups": offline };
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Snooze");
  await pass(1000);
  api["POST /follow-ups"] = SERVER["POST /follow-ups"];
  await p.click("Snooze");
  expect(p.text()).toContain("Follow-up in 7 days");
  await pass(1000); // the first one's time is over
  expect(p.text()).toContain("Follow-up in 7 days");
  await pass(1000);
  expect(p.text()).not.toContain("Follow-up in 7 days");
});

it.each([
  ["beside the person", AMARA, "Note"],
  ["on Home", NEWS, "CPChloe Park"],
])("a note the plan doesn't include is refused in the server's words, %s, and kept", async (_, tab, open) => {
  const refuses = () => {
    throw new ApiError(402, "payment_required", "Notes need a paid plan.");
  };
  const p = await mountPanel({ tab, api: { ...SERVER, "POST /interactions": refuses } });
  await p.click(open);
  await p.type(NOTE, "Owes me the RFC");
  await p.click("Save note");
  expect(p.text()).toContain("Notes need a paid plan.");
  expect(p.text()).not.toContain("Couldn't save that");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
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

/** Amara's one overdue reminder, on a server that remembers whether it is done. */
const remembering = (): TestApi => {
  const due = overdue([DUE]);
  let open = true;
  return {
    ...due,
    "POST /resolve": (body) => (open ? due : SERVER)["POST /resolve"](body),
    "POST /reminders": (body) => {
      open = (body as ReminderActionRequest).action === "reopen";
      return SERVER["POST /reminders"](body);
    },
  };
};
const gone = () => {
  throw new ApiError(404, "not_found", "Reminder not found.");
};
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

it("Done finishes the reminder that is due", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue(["2027-01-20T09:00:00.000Z", DUE]) });
  await p.click("Done");
  expect(sent(p, "POST /reminders").map((r) => r.body)).toEqual([{ action: "complete", reminderId: "reminder-1" }]);
});

it("Done is offered only when exactly one reminder is on that date", async () => {
  const none = await mountPanel({ tab: AMARA, api: overdue(["2027-01-20T09:00:00.000Z"]) });
  expect(() => none.button("Done")).toThrow();
  const tie = await mountPanel({ tab: AMARA, api: overdue([DUE, DUE]) });
  expect(() => tie.button("Done")).toThrow();
});

it("Done says so where the person is, and Undo takes it back", async () => {
  const p = await mountPanel({ tab: AMARA, api: remembering() });
  await p.click("Done");
  expect(p.text()).toContain("Marked done");
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("You were due to follow up");
  await p.click("Undo");
  expect(sent(p, "POST /reminders").at(-1)?.body).toEqual({
    action: "reopen",
    completion: { ...COMPLETION, reminderId: "reminder-0" },
  });
  expect(p.text()).toContain("You were due to follow up");
  expect(() => p.button("Undo")).toThrow();
});

it("the person stays up while they are read again after Done, without what was just finished", async () => {
  const p = await mountPanel({ tab: AMARA, api: remembering() });
  const answer = p.hold("POST /resolve");
  await p.click("Done");
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("You were due to follow up");
  expect(p.button("Undo").disabled).toBe(false);
  await answer();
  expect(p.button("Undo").disabled).toBe(false);
});

it("Done and Snooze can't both run", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue([DUE]) });
  const answer = p.hold("POST /reminders");
  await p.click("Done");
  // Said, not `disabled`: Chrome takes the focus off a disabled button for good.
  expect(p.button("Done").getAttribute("aria-disabled")).toBe("true");
  expect(p.button("Done").disabled).toBe(false);
  expect(p.button("Snooze").getAttribute("aria-disabled")).toBe("true");
  await p.click("Snooze");
  await p.click("Done");
  await answer();
  expect(sent(p, "POST /reminders")).toHaveLength(1);
  expect(sent(p, "POST /follow-ups")).toHaveLength(0);
});

it("a re-read from before Done never brings the reminder back, nor takes the Undo or a note away", async () => {
  const p = await mountPanel({ tab: AMARA, api: remembering() });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  const older = p.hold("POST /resolve");
  await p.click("Refresh");
  await p.click("Done");
  expect(p.text()).not.toContain("You were due to follow up");
  await older();
  expect(p.text()).not.toContain("You were due to follow up");
  expect(p.button("Undo").disabled).toBe(false);
  await pass(10_000);
  expect(p.text()).not.toContain("You were due to follow up");
  expect(noteBox(p).value).toBe("Owes me the RFC");
});

it("the page finishing while it is marked done loses neither", async () => {
  const p = await mountPanel({ tab: { ...AMARA, status: "loading" }, api: remembering() });
  const answer = p.hold("POST /reminders");
  await p.click("Done");
  const read = p.hold("POST /resolve");
  await p.moveTo(AMARA); // read again, so the person is off the screen for a moment
  await answer();
  await read();
  expect(p.text()).toContain("Marked done");
  expect(p.text()).not.toContain("You were due to follow up");
  await p.click("Undo");
  expect(p.text()).toContain("You were due to follow up");
});

const offline = () => {
  throw new TypeError("Failed to fetch");
};

it("what was marked done stays gone when they can't be read again", async () => {
  const api = remembering();
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = offline;
  await p.click("Done");
  await pass(10_000);
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("You were due to follow up");
});

it("and Undo still shows it again", async () => {
  const api = remembering();
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = offline;
  await p.click("Done");
  await p.click("Undo");
  expect(p.text()).toContain("You were due to follow up");
});

it("nor does a read asked for before Done bring it back by arriving last", async () => {
  const api = overdue([DUE]);
  const p = await mountPanel({ tab: { ...AMARA, status: "loading" }, api });
  const answer = p.hold("POST /reminders");
  await p.click("Done");
  const older = p.hold("POST /resolve");
  await p.moveTo(AMARA); // it finishes loading, and is read again
  api["POST /resolve"] = offline;
  await answer();
  await older();
  await pass(10_000);
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("You were due to follow up");
});

it("the read that follows a Done counts as asked for after it", async () => {
  const api = overdue([DUE]); // and reopened at once: every answer lists it
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Done");
  expect(sent(p, "POST /resolve")).toHaveLength(2);
  expect(p.text()).toContain("You were due to follow up");
});

it("one reopened in the app since shows again once they are read again", async () => {
  const api = remembering();
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Done");
  api["POST /reminders"]({ action: "reopen", completion: { ...COMPLETION, reminderId: "reminder-0" } });
  await pass(10_000);
  expect(p.text()).not.toContain("You were due to follow up");
  await p.click("Refresh");
  expect(p.text()).toContain("You were due to follow up");
});

it.each([
  ["Marked done", remembering],
  ["Couldn't mark that done", () => ({ ...overdue([DUE]), "POST /reminders": gone })],
])('"%s" is only ever said beside the person it is about', async (message, server) => {
  const p = await mountPanel({ tab: AMARA, api: server() });
  const answer = p.hold("POST /reminders");
  await p.click("Done");
  await p.moveTo({ ...BEN, url: "", page: BEN.page });
  await p.clickIcon();
  expect(p.text()).toContain("Ben runs a data team.");
  await answer();
  expect(p.text()).not.toContain(message);
  expect(() => p.button("Undo")).toThrow();
  for (const label of ["Note", "Follow up", "Open", "Refresh"]) expect(p.button(label).disabled).toBe(false);
});

/** Home lists Amara's reminder, on a server that commits a Done or an Undo only as it answers. */
const fromHome = async () => {
  const api = remembering();
  const list = SERVER["GET /home"](undefined) as HomeResponse;
  const reminder = { ...list.dueReminders![0], id: "reminder-0", title: "Follow up with Amara" };
  api["GET /home"] = () => ({ ...list, dueReminders: [reminder] });
  const commit = api["POST /reminders"];
  let answer = () => {};
  api["POST /reminders"] = async (body) => {
    await new Promise<void>((resolve) => (answer = resolve));
    return commit(body);
  };
  const p = await mountPanel({ tab: NEWS, api });
  await p.click('Mark "Follow up with Amara" done');
  return { p, answer: () => act(async () => answer()) };
};

it("Done on Home that lands beside that person reads them again", async () => {
  const { p, answer } = await fromHome();
  await p.moveTo(AMARA);
  expect(p.text()).toContain("You were due to follow up");
  const before = sent(p, "POST /resolve").length;
  await answer();
  expect(sent(p, "POST /resolve")).toHaveLength(before + 1);
  expect(p.text()).not.toContain("Marked done"); // that was said about a row on Home
  await pass(10_000);
  expect(p.text()).not.toContain("You were due to follow up");
});

it("and so does an Undo", async () => {
  const { p, answer } = await fromHome();
  await answer();
  await p.click("Undo");
  await p.moveTo(AMARA);
  expect(p.text()).not.toContain("You were due to follow up");
  await answer();
  expect(p.text()).toContain("You were due to follow up");
});

it("a plan that changed meanwhile is told so in the server's words", async () => {
  const refuses = () => {
    throw new ApiError(402, "payment_required", "Reminders need a paid plan.");
  };
  const p = await mountPanel({ tab: AMARA, api: { ...overdue([DUE]), "POST /reminders": refuses } });
  await p.click("Done");
  expect(p.text()).toContain("Reminders need a paid plan.");
  expect(p.button("Done").getAttribute("aria-disabled")).toBe("false");
});

it.each([
  ["Snooze", "Couldn't schedule that"],
  ["Done", "Couldn't mark that done"],
])("%s on a reminder removed in Orbit since reads the person again", async (label, message) => {
  const api: TestApi = { ...overdue([DUE]), "POST /follow-ups": gone, "POST /reminders": gone };
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = SERVER["POST /resolve"];
  const answer = p.hold("POST /resolve");
  await p.click(label);
  expect(p.text()).toContain(message);
  await answer();
  expect(p.text()).toContain(message);
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("You were due to follow up");
});

it("if the person was removed too, a note about them stays until it is dealt with", async () => {
  const api: TestApi = { ...overdue([DUE]), "POST /follow-ups": gone };
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  api["POST /resolve"] = (body) => ({ ...(SERVER["POST /resolve"](body) as ResolveResponse), status: "none", contact: null });
  await p.click("Snooze");
  expect(noteBox(p).value).toBe("Owes me the RFC");
  await p.click("Cancel");
  expect(p.text()).toContain("Amara is new to your orbit");
});

it.each(["Note", "Follow up"])('a note hidden by "%s" is shown while it holds the panel', async (toggle) => {
  const p = await typing();
  await p.click(toggle);
  expect(() => p.field(NOTE)).toThrow();
  await p.moveTo(BEN);
  expect(p.text()).toContain("isn't saved yet");
  expect(noteBox(p).value).toBe("Owes me the RFC");
});

it("and while it holds up a sign-out", async () => {
  const p = await typing();
  await p.click("Note");
  await p.setSignedIn(false);
  expect(noteBox(p).value).toBe("Owes me the RFC");
});

it("and while it keeps them up after they were removed in Orbit, saying so", async () => {
  const api = { ...SERVER };
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await p.click("Note"); // put away
  api["POST /resolve"] = (body) => ({ ...(SERVER["POST /resolve"](body) as ResolveResponse), status: "none", contact: null });
  await p.click("Refresh");
  expect(p.text()).toContain("Changed in Orbit — this isn't saved yet");
  expect(noteBox(p).value).toBe("Owes me the RFC");
  await p.click("Discard");
  expect(p.text()).toContain("Amara is new to your orbit");
  expect(p.text()).not.toContain("Changed in Orbit");
});

it("or merged into someone else, whose note this isn't", async () => {
  const api = { ...SERVER };
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  api["POST /resolve"] = () => SERVER["POST /resolve"]({ page: BEN.page });
  await p.click("Refresh");
  expect(p.text()).toContain("Changed in Orbit — this isn't saved yet");
  expect(p.text()).not.toContain("Ben runs a data team.");
  expect(noteBox(p).value).toBe("Owes me the RFC");
});

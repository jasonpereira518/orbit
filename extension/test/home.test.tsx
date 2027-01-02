// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vitest";
import type { HomeResponse, ReminderActionRequest } from "@contract";
import { ApiError } from "@/lib/api";
import type { ExtractorBundle } from "@/lib/browser";
import { shortAgo } from "@/lib/format";
import {
  AMARA,
  BEN,
  CHLOE,
  COMPLETION,
  mountPanel,
  NEWS,
  ONLY_OTHERS_TEXT,
  seen,
  SERVER,
  type TestApi,
  type TestPanel,
  type TestTab,
} from "./helpers/panel";

const HINT = "Click the Orbit icon to read this tab";
const DONE = 'Mark "Send the deck" done';
const SEARCH = "Find anyone in your orbit";
const NOTE = "What happened?";
/** Tabs nobody clicked the icon on: Chrome hides the address. */
const UNCLICKED: TestTab = { ...NEWS, url: "" };
const ALSO_UNCLICKED: TestTab = { ...BEN, url: "" };

const fails = () => {
  throw new TypeError("Failed to fetch");
};
const home = SERVER["GET /home"](undefined) as HomeResponse;
const sent = (p: TestPanel, route: string) => p.requests.filter((request) => request.route === route);
const press = (p: TestPanel, key: string, metaKey = false) =>
  act(async () => void p.field(NOTE).dispatchEvent(new KeyboardEvent("keydown", { key, metaKey, bubbles: true })));
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** The usual server, but one that remembers whether "Send the deck" is done. */
const remembering = (): TestApi => {
  let open = true;
  return {
    ...SERVER,
    "GET /home": () => (open ? home : { ...home, dueReminders: [], dueReminderTotal: 0 }),
    "POST /reminders": (body) => {
      open = (body as ReminderActionRequest).action === "reopen";
      return SERVER["POST /reminders"](body);
    },
  };
};
/** On Home, half way through a note about Chloe. */
const noting = async (tab = NEWS, api = SERVER) => {
  const p = await mountPanel({ tab, api });
  await p.click("CPChloe Park");
  await p.type(NOTE, "Wants an intro");
  return p;
};

it("a page about nobody shows what is due, recent people and search", async () => {
  const p = await mountPanel({ tab: NEWS, api: SERVER });
  expect(p.text()).toContain("Send the deck");
  expect(p.text()).toContain("Chloe Park");
  expect(p.field(SEARCH).value).toBe("");
  expect(p.text()).toContain("1 thing due today");
  expect(p.text()).not.toContain("new to your orbit");
  expect(p.text()).not.toContain(HINT);
});

it("so does a tab nobody clicked, under the hint, with a way to the site switches", async () => {
  const p = await mountPanel({ tab: UNCLICKED, api: SERVER });
  expect(p.text()).toContain(HINT);
  expect(p.text()).toContain("Send the deck");
  expect(p.text()).toContain("Choose sites Orbit follows");
});

// Later pages on a clicked site are read with no new click, and so is every page of one switched on.
it("no promise about when a page is read leaves out the sites it follows", async () => {
  const WHEN = "Orbit reads a site once you click the icon there, or switch it on in Settings.";
  const home = await mountPanel({ tab: UNCLICKED, api: SERVER });
  expect(home.text()).toContain(WHEN);
  expect(home.text()).not.toMatch(/only when|only reads/);
  const signedOut = await mountPanel({ tab: AMARA, api: SERVER, signedIn: false });
  expect(signedOut.text()).toContain(WHEN);
  expect(signedOut.text()).not.toMatch(/only when|only reads/);
});

it("and a page Orbit can't read, saying why", async () => {
  const p = await mountPanel({ tab: { id: 9, url: "chrome://settings" }, api: SERVER });
  expect(p.text()).toContain("Orbit can't read browser pages.");
  expect(p.text()).toContain("Send the deck");
});

it("asks for the day in the browser's own time zone", async () => {
  const zone = vi
    .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
    .mockReturnValue({ timeZone: "America/New_York" } as Intl.ResolvedDateTimeFormatOptions);
  const p = await mountPanel({ tab: NEWS, api: SERVER });
  zone.mockRestore();
  expect(sent(p, "GET /home").map((r) => r.query)).toEqual(["tz=America%2FNew_York"]);
});

it("a failed load never says nothing is due", async () => {
  const p = await mountPanel({ tab: NEWS, api: { ...SERVER, "GET /home": fails } });
  expect(p.text()).toContain("Couldn't load your reminders");
  expect(p.text()).not.toContain("Nothing due");
});

it("and can be tried again", async () => {
  const api = { ...SERVER, "GET /home": fails as TestApi[string] };
  const p = await mountPanel({ tab: NEWS, api });
  api["GET /home"] = SERVER["GET /home"];
  await p.click("Try again");
  expect(p.text()).toContain("Send the deck");
  expect(p.text()).not.toContain("Couldn't load");
});

it("a null due list shows no due section", async () => {
  const locked: HomeResponse = { ...home, dueReminders: null, dueReminderTotal: 0 };
  const p = await mountPanel({ tab: NEWS, api: { ...SERVER, "GET /home": () => locked } });
  expect(p.text()).toContain("Chloe Park");
  expect(p.text()).not.toMatch(/due/i);
});

it("an empty one says nothing is due", async () => {
  const p = await mountPanel({
    tab: NEWS,
    api: { ...SERVER, "GET /home": () => ({ ...home, dueReminders: [], dueReminderTotal: 0 }) },
  });
  expect(p.text()).toContain("Nothing due today");
});

it("says how late a reminder is, and links to the ones that don't fit", async () => {
  const dueDate = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const late = { ...home.dueReminders![0], dueDate, overdue: true };
  const p = await mountPanel({
    tab: NEWS,
    api: { ...SERVER, "GET /home": () => ({ ...home, dueReminders: [late], dueReminderTotal: 12 }) },
  });
  expect(p.text()).toContain("3 d late");
  await p.click("All 12 on Reminders");
  expect(p.browser.log.at(-1)?.args[0]).toMatch(/\/reminders$/);
});

it("one just marked done is off both totals, before the list has been read back", async () => {
  const api = { ...SERVER, "GET /home": () => ({ ...home, dueReminderTotal: 12 }) };
  const p = await mountPanel({ tab: NEWS, api });
  p.hold("GET /home");
  await p.click(DONE);
  expect(p.text()).toContain("11 things due today");
  expect(p.text()).toContain("All 11 on Reminders");
});

it("last night is a day ago, not today", () => {
  const morning = new Date(2026, 11, 30, 8).getTime();
  expect(shortAgo(new Date(2026, 11, 29, 23).toISOString(), morning)).toBe("1 d");
  expect(shortAgo(new Date(2026, 11, 30, 7).toISOString(), morning)).toBe("today");
  expect(shortAgo(null)).toBe(null);
});

/* -------------------------------------------------------------------------- */
/* Done, and Undo                                                             */
/* -------------------------------------------------------------------------- */

it("Undo sends back exactly what Done returned", async () => {
  const p = await mountPanel({ tab: NEWS, api: SERVER });
  await p.click(DONE);
  await p.click("Undo");
  expect(sent(p, "POST /reminders").at(-1)?.body).toEqual({ action: "reopen", completion: COMPLETION });
});

it("Done takes the reminder off the list, and Undo puts it back, once", async () => {
  const p = await mountPanel({ tab: NEWS, api: remembering() });
  await p.click(DONE);
  expect(p.text()).toContain("Marked done");
  expect(p.text()).toContain("Nothing due today");
  await p.click("Undo");
  expect(p.text()).toContain("Send the deck");
  expect(() => p.button("Undo")).toThrow();
});

it("an undo that came too late says so", async () => {
  const server = remembering();
  const p = await mountPanel({
    tab: NEWS,
    api: {
      ...server,
      "POST /reminders": (body) =>
        (body as ReminderActionRequest).action === "complete"
          ? server["POST /reminders"](body)
          : { reminderId: COMPLETION.reminderId, completion: null, restored: false },
    },
  });
  await p.click(DONE);
  await p.click("Undo");
  expect(p.text()).toContain("That reminder has changed since, so it stays done");
  expect(p.text()).not.toContain("Send the deck");
  expect(() => p.button("Undo")).toThrow();
});

it("an undo that never reached Orbit can be tried again", async () => {
  const api = remembering();
  const p = await mountPanel({ tab: NEWS, api });
  await p.click(DONE);
  const reminders = api["POST /reminders"];
  api["POST /reminders"] = fails;
  await p.click("Undo");
  expect(p.text()).toContain("Couldn't undo that");
  api["POST /reminders"] = reminders;
  await p.click("Undo");
  expect(p.text()).toContain("Send the deck");
});

it("what one account marked done isn't said to the next, who can't undo it", async () => {
  for (const way of [["user-b"], [null, "user-b"]]) {
    const p = await mountPanel({ tab: NEWS, api: remembering() });
    await p.click(DONE);
    expect(p.text()).toContain("Marked done");
    for (const user of way) await p.signInAs(user);
    expect(p.text()).not.toContain("Marked done");
    expect(() => p.button("Undo")).toThrow();
  }
});

it("something already done elsewhere offers no Undo", async () => {
  const p = await mountPanel({
    tab: NEWS,
    api: {
      ...SERVER,
      "POST /reminders": () => ({ reminderId: COMPLETION.reminderId, completion: null, restored: false }),
    },
  });
  await p.click(DONE);
  expect(p.text()).toContain("Marked done");
  expect(() => p.button("Undo")).toThrow();
});

it("Done can't be pressed twice while it runs", async () => {
  const p = await mountPanel({ tab: NEWS, api: SERVER });
  const answer = p.hold("POST /reminders");
  await p.click(DONE);
  // Said, not `disabled`: Chrome takes the focus off a disabled button for good.
  expect(p.button(DONE).getAttribute("aria-disabled")).toBe("true");
  expect(p.button(DONE).disabled).toBe(false);
  await p.click(DONE);
  await answer();
  expect(sent(p, "POST /reminders")).toHaveLength(1);
});

it("nor again before the list has been read back, so Undo keeps what the first one returned", async () => {
  const p = await mountPanel({ tab: NEWS, api: remembering() });
  const answer = p.hold("GET /home");
  await p.click(DONE);
  expect(() => p.button(DONE)).toThrow();
  await answer();
  await p.click("Undo");
  expect(sent(p, "POST /reminders").at(-1)?.body).toEqual({ action: "reopen", completion: COMPLETION });
});

it("an older list that arrives late never brings a done reminder back, nor takes the Undo away", async () => {
  const p = await noting(NEWS, remembering());
  const older = p.hold("GET /home"); // the re-read after the note, from before Done
  await p.click("Save note");
  await p.click(DONE);
  expect(p.text()).not.toContain("Send the deck");
  await older();
  expect(p.text()).not.toContain("Send the deck");
  expect(p.button("Undo").disabled).toBe(false);
  await pass(10_000);
  expect(p.text()).toContain("Nothing due today");
});

/** Two reminders due, on a server that remembers which are done. */
const two = (): TestApi => {
  const deck = home.dueReminders![0];
  const all = [deck, { ...deck, id: "reminder-call", title: "Call Ben" }];
  const finished = new Set<string>();
  return {
    ...SERVER,
    "GET /home": () => {
      const dueReminders = all.filter((reminder) => !finished.has(reminder.id));
      return { ...home, dueReminders, dueReminderTotal: dueReminders.length };
    },
    "POST /reminders": (body) => {
      const asked = body as ReminderActionRequest;
      if (asked.action === "complete") finished.add(asked.reminderId);
      else finished.delete(asked.completion.reminderId);
      return SERVER["POST /reminders"](body);
    },
  };
};

it("two marked done in a row both stay gone, and Undo brings back only the last", async () => {
  const p = await mountPanel({ tab: NEWS, api: two() });
  const first = p.hold("GET /home");
  await p.click(DONE);
  const second = p.hold("GET /home");
  await p.click('Mark "Call Ben" done');
  expect(p.text()).not.toContain("Send the deck");
  expect(p.text()).not.toContain("Call Ben");
  await first();
  expect(p.text()).not.toContain("Send the deck");
  await second();
  expect(p.text()).toContain("Nothing due today");
  await p.click("Undo");
  expect(p.text()).toContain("Call Ben");
  expect(p.text()).not.toContain("Send the deck");
});

it("the second is read out like the first, in the same place", async () => {
  const p = await mountPanel({ tab: NEWS, api: two() });
  const region = [...document.querySelectorAll("[role=status]")].at(-1)!;
  await p.click(DONE);
  let changes = 0;
  new MutationObserver((seen) => (changes += seen.length)).observe(region, { childList: true, characterData: true, subtree: true });
  await p.click('Mark "Call Ben" done');
  expect(region.isConnected).toBe(true);
  expect(region.textContent).toBe("Marked done");
  expect(changes).toBeGreaterThan(0);
});

it("and its Undo has the focus, like the first one's", async () => {
  const p = await mountPanel({ tab: NEWS, api: two() });
  for (const label of [DONE, 'Mark "Call Ben" done']) {
    p.button(label).focus();
    await p.click(label);
    expect(document.activeElement).toBe(p.button("Undo"));
  }
});

it("one marked done stays gone however long the list takes to be read back", async () => {
  const p = await mountPanel({ tab: NEWS, api: two() });
  p.hold("GET /home");
  await p.click(DONE);
  await pass(60_000);
  expect(p.text()).not.toContain("Marked done");
  expect(p.text()).not.toContain("Send the deck");
  expect(p.text()).toContain("Call Ben");
});

it("the page being read again meanwhile loses neither", async () => {
  const p = await mountPanel({ tab: { ...NEWS, status: "loading" }, api: remembering() });
  const answer = p.hold("POST /reminders");
  await p.click(DONE);
  await p.moveTo(NEWS); // it finishes loading, and Home is drawn afresh
  await answer();
  expect(p.text()).toContain("Marked done");
  expect(p.text()).not.toContain("Send the deck");
  await pass(10_000);
  expect(p.text()).toContain("Nothing due today");
  expect(p.text()).not.toContain("Marked done");
});

it("a plan that changed meanwhile is told so in the server's words, and the reminder stays", async () => {
  const p = await mountPanel({
    tab: NEWS,
    api: {
      ...SERVER,
      "POST /reminders": () => {
        throw new ApiError(402, "payment_required", "Reminders need a paid plan.");
      },
    },
  });
  await p.click(DONE);
  expect(p.text()).toContain("Reminders need a paid plan.");
  expect(p.button(DONE).getAttribute("aria-disabled")).toBe("false");
});

it("a reminder removed in Orbit since leaves the list", async () => {
  const api: TestApi = {
    ...SERVER,
    "POST /reminders": () => {
      throw new ApiError(404, "not_found", "Reminder not found.");
    },
  };
  const p = await mountPanel({ tab: NEWS, api });
  api["GET /home"] = () => ({ ...home, dueReminders: [], dueReminderTotal: 0 });
  await p.click(DONE);
  expect(p.text()).toContain("Couldn't mark that done");
  expect(p.text()).toContain("Nothing due today");
});

/* -------------------------------------------------------------------------- */
/* A panel left open                                                          */
/* -------------------------------------------------------------------------- */

const nothingDue = () => ({ ...home, dueReminders: [], dueReminderTotal: 0 });

it("a panel left open overnight never says yesterday's nothing is due", async () => {
  const api: TestApi = { ...SERVER, "GET /home": nothingDue };
  const p = await mountPanel({ tab: UNCLICKED, api });
  expect(p.text()).toContain("Nothing due today");
  api["GET /home"] = SERVER["GET /home"];
  await pass(20 * 3_600_000);
  await p.moveTo(ALSO_UNCLICKED);
  expect(p.text()).toContain("Send the deck");
  expect(p.text()).not.toContain("Nothing due today");
});

it("moving between tabs asks again only after a few minutes, or on another day", async () => {
  const p = await mountPanel({ tab: UNCLICKED, api: SERVER });
  await p.moveTo(ALSO_UNCLICKED);
  await p.moveTo(UNCLICKED);
  expect(sent(p, "GET /home")).toHaveLength(1);

  vi.setSystemTime(new Date(2027, 0, 4, 23, 58));
  await p.moveTo(ALSO_UNCLICKED);
  expect(sent(p, "GET /home")).toHaveLength(2);
  await p.moveTo(UNCLICKED);
  expect(sent(p, "GET /home")).toHaveLength(2);
  await pass(3 * 60_000); // past midnight
  await p.moveTo(ALSO_UNCLICKED);
  expect(sent(p, "GET /home")).toHaveLength(3);
});

it("so does coming back to the panel, with the old list up until the new one is in", async () => {
  const api = { ...SERVER };
  const p = await mountPanel({ tab: UNCLICKED, api });
  const comeBack = () => act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  await comeBack();
  expect(sent(p, "GET /home")).toHaveLength(1);

  await pass(10 * 60_000);
  api["GET /home"] = nothingDue;
  const answer = p.hold("GET /home");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await comeBack(); // the same event says it has gone
  expect(sent(p, "GET /home")).toHaveLength(1);
  hidden.mockRestore();
  await comeBack();
  expect(sent(p, "GET /home")).toHaveLength(2);
  expect(p.text()).toContain("Send the deck");
  expect(p.text()).not.toContain("Loading");
  await answer();
  expect(p.text()).toContain("Nothing due today");
});

it("and none of it touches a note being typed", async () => {
  const p = await noting(UNCLICKED);
  const box = p.field(NOTE);
  await pass(20 * 3_600_000);
  await p.moveTo(ALSO_UNCLICKED);
  expect(sent(p, "GET /home")).toHaveLength(2);
  expect(p.field(NOTE)).toBe(box);
  expect(box.value).toBe("Wants an intro");
  expect(document.activeElement).toBe(box);
  expect(p.text()).toContain("Note about Chloe");
});

/** "Send the deck" marked done here and then reopened in the app, which keeps its id, and the list loaded again. */
const reopened = async () => {
  const api = two();
  const p = await mountPanel({ tab: UNCLICKED, api });
  await p.click(DONE);
  api["POST /reminders"]({ action: "reopen", completion: COMPLETION });
  expect(p.text()).not.toContain("Send the deck");
  await pass(10 * 60_000);
  await p.moveTo(ALSO_UNCLICKED);
  return p;
};

it("one reopened in the app since is back on the list, and can be marked done again", async () => {
  const p = await reopened();
  expect(p.text()).toContain("Send the deck");
  p.hold("GET /home");
  await p.click(DONE);
  expect(p.text()).toContain("Call Ben");
  expect(p.text()).not.toContain("Send the deck");
});

it("a list from between two Dones shows the first as it is now, and hides the second", async () => {
  const p = await reopened();
  const answer = p.hold("GET /home");
  await p.click('Mark "Call Ben" done');
  expect(p.text()).toContain("Send the deck");
  expect(p.text()).not.toContain("Call Ben");
  await pass(60_000);
  expect(p.text()).not.toContain("Call Ben");
  await answer();
  expect(p.text()).toContain("Send the deck");
  expect(p.text()).not.toContain("Call Ben");
});

/* -------------------------------------------------------------------------- */
/* No connection when the panel opens                                         */
/* -------------------------------------------------------------------------- */

it("opened with no connection, it says it couldn't load, never that you're signed out", async () => {
  const p = await mountPanel({ tab: UNCLICKED, api: SERVER, sessionLoaded: false });
  expect(p.text()).toContain("Loading");
  await pass(6000);
  expect(p.text()).toContain("Couldn't load your reminders");
  expect(p.text()).toContain("Orbit can't be reached.");
  for (const wrong of ["Loading", "Nothing due", "Sign in"]) expect(p.text()).not.toContain(wrong);
  await p.type(SEARCH, "ama");
  expect(p.text()).toContain("Couldn't search");
  expect(p.text()).not.toContain("Searching");

  // Clerk doesn't try again by itself, so the panel has to start over.
  const startOver = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  await p.click("Try again");
  expect(startOver).toHaveBeenCalledOnce();
  startOver.mockRestore();
});

it("and fills in by itself if the connection was only slow", async () => {
  const p = await mountPanel({ tab: UNCLICKED, api: SERVER, sessionLoaded: false });
  await pass(6000);
  await p.type(SEARCH, "ama");
  await p.loadSession();
  expect(p.text()).toContain("Send the deck");
  expect(p.text()).not.toContain("can't be reached");
});

/* -------------------------------------------------------------------------- */
/* Search                                                                     */
/* -------------------------------------------------------------------------- */

it("finds anyone by name", async () => {
  const p = await mountPanel({ tab: NEWS, api: SERVER });
  await p.type(SEARCH, "ama & co");
  expect(sent(p, "GET /contacts").at(-1)?.query).toBe("q=ama%20%26%20co");
  expect(p.text()).toContain("No one matches “ama & co”");
  await p.type(SEARCH, "ama");
  expect(p.text()).toContain("Amara Osei");
  expect(p.text()).not.toContain("No one matches");
});

it("a failed search never says no one matches", async () => {
  const p = await mountPanel({ tab: NEWS, api: { ...SERVER, "GET /contacts": fails } });
  await p.type(SEARCH, "ama");
  expect(p.text()).toContain("Couldn't search");
  expect(p.text()).not.toContain("No one matches");
});

it("nor does one still running", async () => {
  const p = await mountPanel({ tab: NEWS, api: SERVER });
  const answer = p.hold("GET /contacts");
  await p.type(SEARCH, "zz");
  expect(p.text()).not.toContain("No one matches");
  await answer();
  expect(p.text()).toContain("No one matches “zz”");
});

it("an older search that answers last never replaces a newer one", async () => {
  const p = await mountPanel({ tab: NEWS, api: SERVER });
  const older = p.hold("GET /contacts");
  await p.type(SEARCH, "ama");
  await p.type(SEARCH, "ben");
  expect(p.text()).toContain("Ben Adeyemi");
  await older();
  expect(p.text()).toContain("Ben Adeyemi");
  expect(p.text()).not.toContain("Amara Osei");
});

it("nor does it reappear once the box is empty", async () => {
  const p = await mountPanel({ tab: NEWS, api: SERVER });
  const older = p.hold("GET /contacts");
  await p.type(SEARCH, "ama");
  await p.type(SEARCH, "");
  await older();
  expect(p.text()).toContain("Chloe Park");
  expect(p.text()).not.toContain("Amara Osei");
});

/* -------------------------------------------------------------------------- */
/* A note about someone, from any page                                        */
/* -------------------------------------------------------------------------- */

it("a note being written about someone holds the panel on a page change", async () => {
  const p = await noting();
  await p.moveTo(BEN);
  expect(p.field(NOTE).value).toBe("Wants an intro");
  expect(p.text()).toContain("isn't saved yet");
  await p.click("Save note");
  expect(sent(p, "POST /interactions").map((r) => r.body)).toEqual([
    { contactId: CHLOE.id, rawNotes: "Wants an intro" },
  ]);
  expect(p.text()).toContain("Ben runs a data team.");
});

it("Discard drops it, even when the next tab is Home too", async () => {
  const p = await noting(UNCLICKED);
  await p.moveTo(ALSO_UNCLICKED);
  expect(p.text()).toContain("isn't saved yet");
  await p.click("Discard");
  expect(p.text()).toContain(HINT);
  expect(p.text()).not.toContain("isn't saved yet");
  expect(() => p.field(NOTE)).toThrow();
});

it("a note begun while the clicked page is still being read is kept", async () => {
  const p = await mountPanel({ tab: { ...BEN, url: "" }, api: SERVER });
  let finish = (_: ExtractorBundle) => {};
  const read = p.browser.runExtractor;
  p.browser.runExtractor = () => new Promise((resolve) => (finish = resolve));
  await p.clickIcon();
  await p.click("CPChloe Park");
  await p.type(NOTE, "Wants an intro");
  await act(async () => finish({ page: BEN.page }));
  expect(p.field(NOTE).value).toBe("Wants an intro");
  expect(p.text()).toContain("isn't saved yet");
  p.browser.runExtractor = read;
  await p.click("Save note");
  expect(p.text()).toContain("Ben runs a data team.");
});

it("it can't end up under someone else's name", async () => {
  const p = await noting();
  expect(p.button("CPChloe Park").disabled).toBe(true);
  await p.type(SEARCH, "ben");
  expect(p.button("BABen Adeyemi").disabled).toBe(true);
  expect(p.text()).toContain("Note about Chloe");
  await p.click("Cancel");
  expect(p.button("BABen Adeyemi").disabled).toBe(false);
});

it("Escape closes the note box only when it is empty", async () => {
  const p = await noting();
  await press(p, "Escape");
  expect(p.field(NOTE).value).toBe("Wants an intro");
  await p.type(NOTE, "");
  await press(p, "Escape");
  expect(() => p.field(NOTE)).toThrow();
});

it("Cmd+Enter twice logs it once, and nothing can be added while it saves", async () => {
  const p = await noting();
  const answer = p.hold("POST /interactions");
  await press(p, "Enter", true);
  await press(p, "Enter", true);
  expect((p.field(NOTE) as HTMLTextAreaElement).readOnly).toBe(true);
  await answer();
  expect(sent(p, "POST /interactions")).toHaveLength(1);
  expect(p.text()).toContain("Note added for Chloe");
});

it("a note that fails to save stays", async () => {
  const p = await noting(NEWS, { ...SERVER, "POST /interactions": fails });
  await p.click("Save note");
  expect(p.text()).toContain("Couldn't save that");
  expect(p.field(NOTE).value).toBe("Wants an intro");
});

/* -------------------------------------------------------------------------- */
/* Signed out                                                                 */
/* -------------------------------------------------------------------------- */

it("signed out, it offers to sign in, and leaves no one's list behind for the next account", async () => {
  const p = await mountPanel({ tab: UNCLICKED, api: SERVER });
  await p.type(SEARCH, "ama");
  await p.click("AOAmara Osei");
  await p.setSignedIn(false);
  expect(p.text()).toContain(HINT);
  expect(p.button("Sign in to Orbit").disabled).toBe(false);
  expect(p.text()).not.toContain("Send the deck");

  const answer = p.hold("GET /home");
  await p.setSignedIn(true);
  expect(p.text()).toContain("Loading");
  for (const name of ["Send the deck", "Chloe", "Amara"]) expect(p.text()).not.toContain(name);
  await answer();
  expect(p.text()).toContain("Send the deck");
});

it("nor when someone else signs in straight away, though a note being written stays, out of their sight", async () => {
  const p = await noting(UNCLICKED);
  expect(p.text()).toContain("Send the deck");
  const answer = p.hold("GET /home");
  await p.signInAs("user-b");
  expect(p.text()).not.toContain("Send the deck");
  expect(seen()).toBe(ONLY_OTHERS_TEXT);
  expect(p.field(NOTE).value).toBe("Wants an intro");
  expect(sent(p, "GET /home")).toHaveLength(1); // a list nobody can see isn't asked for
  await p.click("Discard");
  expect(p.text()).not.toMatch(/Send the deck|Chloe/);
  await answer();
  expect(p.text()).toContain("Send the deck");
  expect(() => p.field(NOTE)).toThrow();
});

it("a session that ends mid-note keeps the note", async () => {
  const p = await noting(UNCLICKED);
  await p.setSignedIn(false);
  expect(p.field(NOTE).value).toBe("Wants an intro");
  await p.click("Cancel");
  expect(p.button("Sign in to Orbit").disabled).toBe(false);
});

it("says how to go on, and it can be saved once they are back", async () => {
  const p = await noting();
  await p.setSignedIn(false);
  expect(p.text()).toContain("Signed out — sign in, then click the Orbit icon again to save this");
  p.elsewhere(() => "user-a");
  await p.clickIcon();
  expect(p.text()).not.toContain("Signed out");
  expect(p.field(NOTE).value).toBe("Wants an intro");
  await p.click("Save note");
  expect(sent(p, "POST /interactions")).toHaveLength(1);
  expect(p.text()).toContain("Note added for Chloe");
});

it("moving on to someone's page leaves Home for them", async () => {
  const p = await mountPanel({ tab: NEWS, api: SERVER });
  await p.moveTo(AMARA);
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("Send the deck");
});

// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vitest";
import type { MeResponse, PageContext } from "@contract";
import { ApiError } from "@/lib/api";
import type { UpdateCheck } from "@/lib/browser";
import { KNOWN_SITES } from "@/lib/permissions";
import {
  AMARA,
  BEN,
  mountPanel,
  NEWS,
  ONLY_OTHERS_TEXT,
  seen,
  SERVER,
  typing,
  type TestApi,
  type TestPanel,
  type TestTab,
} from "./helpers/panel";

const GEAR = "Panel settings";
const NOTE = "What happened?";
const NOTICE = "A newer Orbit extension is ready";
const HINT = "Click the Orbit icon to read this tab";
const UNCLICKED: TestTab = { ...NEWS, url: "" };
/** A made-up LinkedIn page, as the extractor hands it over. Nothing is opened. */
const linkedIn = (path: string, page: PageContext): TestTab & { page: PageContext } => {
  const url = `https://www.linkedin.com${path}`;
  return { id: 7, url, page: { ...page, site: "linkedin", url, sourceUrl: url } };
};
const FEED = linkedIn("/feed/", { ...NEWS.page!, kind: "list" });

const me = SERVER["GET /me"](undefined) as MeResponse;
const withMe = (over: Partial<MeResponse>): TestApi => ({ ...SERVER, "GET /me": () => ({ ...me, ...over }) });
const withContractVersion = (contractVersion: number) => withMe({ contractVersion });
const fails = () => {
  throw new TypeError("Failed to fetch");
};
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const asked = (p: TestPanel, route: string) => p.requests.filter((request) => request.route === route).length;

const isOn = (p: TestPanel, name: string) => {
  const button = p.button(name);
  expect(button.getAttribute("role")).toBe("switch");
  return button.getAttribute("aria-checked") === "true";
};

/* -------------------------------------------------------------------------- */
/* Over a screen that keeps living                                            */
/* -------------------------------------------------------------------------- */

it("opening Settings keeps a half-typed note", async () => {
  const p = await typing();
  await p.click("Panel settings");
  await p.click("Back");
  expect(p.field("What happened?").value).toBe("Owes me the RFC");
});

it("everything under Settings is out of sight and out of reach, and comes back", async () => {
  const p = await mountPanel({ tab: AMARA, api: withContractVersion(3) });
  const under = ["Amara Osei", "Mid orbit", NOTICE, "Amara rebuilds billing systems."];
  for (const part of under) expect(seen()).toContain(part);
  await p.click(GEAR);
  for (const part of under) expect(seen()).not.toContain(part);
  await expect(p.click("Note")).rejects.toThrow("can't be reached");
  await p.click("Back");
  for (const part of under) expect(seen()).toContain(part);
});

it("so is the scan card on the feed", async () => {
  const p = await mountPanel({ tab: FEED, api: SERVER });
  expect(seen()).toContain("to scan this page");
  await p.click(GEAR);
  expect(seen()).not.toContain("to scan this page");
});

it("opening it moves focus into it, and Back or the gear returns focus to the gear", async () => {
  const p = await mountPanel({ tab: UNCLICKED, api: SERVER });
  for (const [open, close] of [[GEAR, "Back"], ["Choose sites Orbit follows", "Back"], [GEAR, GEAR]]) {
    await p.click(open);
    expect(document.activeElement).toBe(p.button("Back"));
    await p.click(close);
    expect(document.activeElement).toBe(p.button(GEAR));
    expect(seen()).toContain(HINT);
  }
});

it("a page change goes on underneath", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER });
  await p.click(GEAR);
  await p.moveTo(BEN);
  expect(seen()).toContain("LinkedIn");
  expect(seen()).not.toContain("Ben");
  await p.click("Back");
  expect(seen()).toContain("Ben runs a data team.");
});

it("something typed survives a page change, a sign-out and another account while it is open", async () => {
  const p = await typing();
  await p.click(GEAR);
  await p.moveTo(BEN);
  await p.signInAs(null);
  await p.signInAs("user-b");
  await p.click("Back");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  expect(seen()).toBe(ONLY_OTHERS_TEXT);
  await p.click(GEAR);
  await p.signInAs("user-a");
  await p.click("Back");
  expect(seen()).toContain("Another page is waiting — this isn't saved yet");
  expect(seen()).toContain("Note on Amara");
});

/* -------------------------------------------------------------------------- */
/* Which sites Orbit follows                                                  */
/* -------------------------------------------------------------------------- */

it("lists every site Orbit can follow, including the event sites", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER });
  await p.click("Panel settings");
  for (const site of KNOWN_SITES) expect(p.text()).toContain(site.label);
});

it("asks Chrome for a site inside the click itself", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER, granted: [] });
  await p.click("Panel settings");
  await act(async () => {
    p.button("Turn on LinkedIn").click(); // no await: Chrome refuses a late request
    expect(p.browser.log.at(-1)?.verb).toBe("permissions.request");
  });
});

it("each is a switch that says whether it is on, and what pressing it does", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER, granted: ["https://x.com/*"] });
  await p.click(GEAR);
  expect(isOn(p, "Turn off X")).toBe(true);
  expect(isOn(p, "Turn on LinkedIn")).toBe(false);
  await p.click("Turn on LinkedIn");
  expect(isOn(p, "Turn off LinkedIn")).toBe(true);
  await p.click("Turn off X");
  expect(isOn(p, "Turn on X")).toBe(false);
  expect(p.browser.log.at(-1)).toEqual({ verb: "permissions.remove", args: [["https://x.com/*"]] });
});

it("one Chrome refuses stays off, and nothing is said", async () => {
  const p = await mountPanel({ tab: UNCLICKED, api: SERVER, granted: [] });
  p.browser.permissions.request = async () => false;
  await p.click(GEAR);
  const before = seen();
  await p.click("Turn on LinkedIn");
  expect(isOn(p, "Turn on LinkedIn")).toBe(false);
  expect(seen()).toBe(before);
});

it.each([
  ["comes back into view", () => document.dispatchEvent(new Event("visibilitychange"))],
  ["is clicked again after Chrome's own menu", () => window.dispatchEvent(new Event("focus"))],
])("access changed in Chrome shows once the panel %s", async (_, back) => {
  const p = await mountPanel({ tab: AMARA, api: SERVER, granted: ["https://x.com/*"] });
  await p.click(GEAR);
  p.browser.permissions.granted = async () => ["https://github.com/*"];
  await act(async () => void back());
  expect(isOn(p, "Turn on X")).toBe(false);
  expect(isOn(p, "Turn off GitHub")).toBe(true);
});

/** Beside Ben on LinkedIn, on a tab nobody clicked. Chrome shows its address once LinkedIn is on. */
const besideLinkedIn = async ({ sessionLoaded = true } = {}) => {
  const { url, ...hidden } = linkedIn("/in/ben-adeyemi", BEN.page!);
  const tab: TestTab = { ...hidden, url: "" };
  const resolve = SERVER["POST /resolve"];
  const api = { ...SERVER, "POST /resolve": () => resolve({ page: BEN.page }) };
  const p = await mountPanel({ tab, api, granted: [], sessionLoaded });
  const request = p.browser.permissions.request;
  p.browser.permissions.request = async (origins) => {
    if (origins.includes("https://*.linkedin.com/*")) tab.url = url;
    return request(origins);
  };
  return p;
};

it("turning on the site of an unread tab reads it, so Back shows the person", async () => {
  const p = await besideLinkedIn();
  await p.click("Choose sites Orbit follows");
  await p.click("Turn on GitHub");
  expect(asked(p, "POST /resolve")).toBe(0);
  await p.click("Turn on LinkedIn");
  await p.click("Back");
  expect(seen()).toContain("Ben runs a data team.");
  expect(seen()).not.toContain(HINT);
  expect(asked(p, "POST /resolve")).toBe(1);
});

it("beside a page already read, turning on a site changes nothing underneath", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER, granted: [] });
  await p.click(GEAR);
  await p.click("Turn on LinkedIn");
  expect(asked(p, "POST /resolve")).toBe(1);
});

it("nor does it touch a note begun on Home; the tab is read once that is saved", async () => {
  const p = await besideLinkedIn();
  await p.click("CPChloe Park");
  await p.type(NOTE, "Wants an intro");
  await p.click(GEAR);
  await p.click("Turn on LinkedIn");
  await p.click("Back");
  expect(p.field(NOTE).value).toBe("Wants an intro");
  expect(asked(p, "POST /resolve")).toBe(0);
  await p.click("Save note");
  expect(seen()).toContain("Ben runs a data team.");
});

it("a yes that comes after Settings closed and the session loaded still reads the tab", async () => {
  const p = await besideLinkedIn({ sessionLoaded: false });
  const request = p.browser.permissions.request;
  let sayYes = () => {};
  const answered = new Promise<void>((resolve) => (sayYes = resolve));
  p.browser.permissions.request = (origins) => answered.then(() => request(origins));
  await p.click(GEAR);
  await p.click("Turn on LinkedIn");
  await p.click("Back");
  await p.loadSession();
  sayYes();
  await pass(300);
  expect(seen()).toContain("Ben runs a data team.");
});

/* -------------------------------------------------------------------------- */
/* Who is signed in, and whether AI is on                                     */
/* -------------------------------------------------------------------------- */

const ADA = { name: "Ada Quill", email: "ada@example.com", imageUrl: null };

it("says who is signed in, on which plan", async () => {
  const plan = { id: "orbit", label: "Orbit Pro", paid: true } as const;
  const p = await mountPanel({ tab: AMARA, api: withMe({ user: ADA, plan }) });
  await p.click(GEAR);
  for (const part of ["Ada Quill", "ada@example.com", "Orbit Pro", "2 people in your orbit"]) {
    expect(seen()).toContain(part);
  }
});

it("an older server names no plan, and nothing stands in its place", async () => {
  const p = await mountPanel({ tab: AMARA, api: withMe({ user: ADA }) });
  await p.click(GEAR);
  expect(seen()).toContain("ada@example.com2 people in your orbit");
  expect(seen()).not.toMatch(/undefined|plan/i);
});

it("says so beside a tab Orbit hasn't read, too", async () => {
  const p = await mountPanel({ tab: UNCLICKED, api: withMe({ user: ADA, contractVersion: 3 }) });
  expect(seen()).toContain(NOTICE);
  await p.click("Choose sites Orbit follows");
  expect(seen()).toContain("Ada Quill");
  expect(asked(p, "GET /me")).toBe(1);
});

it("signed out, it says that and offers to sign in", async () => {
  const p = await mountPanel({ tab: AMARA, api: withMe({ user: ADA }) });
  await p.click(GEAR);
  await p.setSignedIn(false);
  expect(seen()).toContain("Not signed in");
  expect(seen()).not.toContain("Ada Quill");
  expect(seen()).not.toContain("Orbit still recognizes");
  await p.click("Sign in to Orbit");
  expect(p.browser.log.at(-1)?.args[0]).toMatch(/\/sign-in$/);
  // From here on like the screens underneath: it waits, then looks for them.
  expect(seen()).toContain("Waiting for you to finish signing in…");
  expect(seen()).not.toContain("Sign in to Orbit");
  p.elsewhere(() => "user-a");
  await p.click("I've signed in");
  expect(seen()).toContain("Ada Quill");
});

it("signing in from there leaves a half-typed note as it was", async () => {
  const p = await typing();
  await p.setSignedIn(false);
  await p.click(GEAR);
  await p.click("Sign in to Orbit");
  p.elsewhere(() => "user-a");
  await p.click("I've signed in");
  expect(seen()).toContain("Test Person");
  await p.click("Back");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  expect(asked(p, "POST /resolve")).toBe(1);
});

it("never calls someone signed out while the session loads, or when Orbit can't be reached", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER, sessionLoaded: false });
  await p.click(GEAR);
  expect(seen()).not.toMatch(/signed in|sign in/i);
  await pass(6000);
  expect(p.text()).toContain("Orbit can't be reached.");
  expect(seen()).not.toMatch(/signed in|sign in/i);
  await p.loadSession();
  expect(seen()).toContain("Test Person");
});

/** Someone is signed in, but the server won't have them, and says why. */
const refused = () => {
  throw new ApiError(401, "unauthorized", "This Orbit account is suspended.");
};
const REFUSED = "Orbit didn't accept your sign-in";
const ANSWERED = "Orbit answered: “This Orbit account is suspended.”";
const turnedAway = { "GET /me": refused, "GET /home": refused, "POST /resolve": refused };
/** What is on screen says who refused and why, and never that signing in is what's missing. */
const expectRefused = () => {
  expect(seen()).toContain(REFUSED);
  expect(seen()).toContain(ANSWERED);
  expect(seen()).toContain("Try again");
  expect(seen()).not.toMatch(/Not signed in|Sign in|signing in|Signed out|Ada Quill|once Orbit answers|Couldn't load/);
};

it.each([
  ["a page", AMARA, fails], // the lookup alone is refused, and the panel says so
  ["a tab Orbit hasn't read", UNCLICKED, refused],
])("beside %s, someone the server refuses is told what it said, there and in Settings", async (_, tab, answer) => {
  const api = withMe({ user: ADA });
  const p = await mountPanel({ tab, api });
  Object.assign(api, turnedAway, { "GET /me": answer });
  await p.clickIcon();
  expectRefused();
  await p.click(GEAR);
  expectRefused();
});

it.each([
  ["a page", AMARA, "Amara rebuilds billing systems."],
  ["a tab Orbit hasn't read", UNCLICKED, "Send the deck"],
])("and beside %s can try again, which says so until Orbit has answered", async (_, tab, working) => {
  const api: TestApi = { ...withMe({ user: ADA }), ...turnedAway };
  const p = await mountPanel({ tab, api });
  expectRefused();
  await p.click("Try again");
  expectRefused();
  Object.assign(api, withMe({ user: ADA }));
  const answer = p.hold("GET /me");
  await p.click("Try again");
  expect(seen()).toContain(REFUSED);
  expect(p.button("Trying again…").disabled).toBe(true);
  await answer();
  expect(seen()).toContain(working);
  expect(seen()).not.toMatch(/didn't accept|answered|Try/);
  await p.click(GEAR);
  expect(seen()).toContain("Ada Quill");
});

it("nor is it Home's list that failed, when the server refuses that first", async () => {
  const api = withMe({ user: ADA });
  const p = await mountPanel({ tab: UNCLICKED, api });
  Object.assign(api, turnedAway);
  await p.click('Mark "Send the deck" done'); // which loads the list again
  expectRefused();
});

it("a refusal in the middle of a note on Home leaves the note, and can be tried again there", async () => {
  const api = withMe({ user: ADA });
  const p = await mountPanel({ tab: UNCLICKED, api });
  await p.click("CPChloe Park");
  await p.type(NOTE, "Wants an intro");
  Object.assign(api, turnedAway);
  await p.click('Mark "Send the deck" done');
  expectRefused();
  expect(p.field(NOTE).value).toBe("Wants an intro");
  Object.assign(api, withMe({ user: ADA }));
  const list = p.hold("GET /home");
  await p.click("Try again");
  expect(seen()).toContain("Loading…");
  expect(seen()).not.toMatch(/didn't accept|answered|Couldn't load/);
  await list();
  expect(seen()).toContain("Send the deck");
  expect(p.field(NOTE).value).toBe("Wants an intro");
});

it("an account refused a while ago isn't called refused once Orbit can't be reached", async () => {
  const api: TestApi = { ...withMe({ user: ADA }), ...turnedAway };
  const p = await mountPanel({ tab: UNCLICKED, api });
  await p.click(GEAR);
  expectRefused();
  Object.assign(api, { "GET /me": fails, "GET /home": fails });
  await p.click("Try again");
  expect(seen()).toContain("Your account shows here once Orbit answers.");
  expect(seen()).not.toMatch(/didn't accept|answered:|signed in/i);
});

it("a refusal that comes in late isn't kept for five minutes over a good answer", async () => {
  const api: TestApi = { ...withMe({ user: ADA }), "GET /me": fails };
  const p = await mountPanel({ tab: UNCLICKED, api });
  let refuse = () => {};
  api["GET /me"] = () => new Promise((_, no) => (refuse = () => no(new ApiError(401, "unauthorized", "Not now."))));
  await p.click(GEAR);
  await p.click("Back");
  api["GET /me"] = withMe({ user: ADA })["GET /me"];
  await p.click(GEAR);
  expect(seen()).toContain("Ada Quill");
  await act(async () => refuse());
  expect(seen()).toContain("Orbit answered: “Not now.”");
  await p.click("Back");
  await p.click(GEAR);
  expect(seen()).toContain("Ada Quill");
});

it("asks who is signed in again when it opens, if Orbit didn't answer before", async () => {
  const api = { ...withMe({ user: ADA }), "GET /me": fails };
  const p = await mountPanel({ tab: UNCLICKED, api });
  await p.click(GEAR);
  expect(seen()).toContain("Your account shows here once Orbit answers.");
  await p.click("Back");
  api["GET /me"] = withMe({ user: ADA })["GET /me"] as typeof fails;
  await p.click(GEAR);
  expect(seen()).toContain("Ada Quill");
  const before = asked(p, "GET /me");
  await p.click("Back");
  await p.click(GEAR);
  expect(asked(p, "GET /me")).toBe(before); // still good
});

it("the next account never reads the last one's name, while something typed holds the screen", async () => {
  const api = withMe({ user: ADA });
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await p.click(GEAR);
  expect(seen()).toContain("Ada Quill");
  api["GET /me"] = () => ({ ...me, user: { ...ADA, name: "Bo Lind", email: "bo@example.com" } });
  const answer = p.hold("GET /me");
  await p.signInAs("user-b");
  expect(seen()).not.toMatch(/Ada Quill|ada@example\.com|Not signed in|Orbit still recognizes/);
  const under = document.querySelector("[hidden]")!.innerHTML;
  await answer();
  expect(seen()).toContain("Bo Lind");
  // Nothing else has moved: not the screen underneath, nor the read this account is still owed.
  expect(document.querySelector("[hidden]")!.innerHTML).toBe(under);
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  expect(asked(p, "POST /resolve")).toBe(1);
  await p.click("Back");
  await p.click("Discard");
  expect(asked(p, "POST /resolve")).toBe(2);
  await p.click(GEAR);
  expect(seen()).toContain("Bo Lind");
});

it("nor is the next one, refused by the server, called signed in or out, and the note stays", async () => {
  const api = withMe({ user: ADA });
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  api["GET /me"] = refused;
  await p.signInAs("user-b");
  await p.click(GEAR);
  expectRefused();
  await p.click("Try again");
  expectRefused();
  await p.click("Back");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  expect(seen()).toBe(ONLY_OTHERS_TEXT);
});

it("nor does the scan card go by the last one's setting", async () => {
  const activity = linkedIn("/in/ben-adeyemi/recent-activity/all/", BEN.page!);
  const scanning = (on: boolean) =>
    withMe({ capabilities: { ...me.capabilities, radarCaptureLinkedinActivity: on } })["GET /me"];
  const resolve = SERVER["POST /resolve"];
  const api: TestApi = {
    ...SERVER,
    "GET /me": scanning(true),
    "POST /resolve": () => resolve({ page: BEN.page }),
  };
  const p = await mountPanel({ tab: activity, api });
  await p.click("Note");
  await p.type(NOTE, "Wants an intro");
  expect(seen()).toContain("Scan this page");
  api["GET /me"] = scanning(false);
  for (const next of [null, "user-b"]) {
    await p.signInAs(next);
    expect(seen()).not.toMatch(/scan this page/i);
  }
  await p.click(GEAR);
  await p.click("Back");
  expect(seen()).toBe(ONLY_OTHERS_TEXT); // their own setting is known now, but the page is the last one's
  expect(p.field(NOTE).value).toBe("Wants an intro");
  await p.click("Discard");
  expect(seen()).toContain("to scan this page");
});

it.each([
  ["nobody", null, "Not signed in"],
  ["the next account, before Orbit has answered about it", "user-b", "Your account shows here once Orbit answers."],
])("nor once that is put away, with %s signed in", async (_, next, says) => {
  const api = withMe({ user: ADA });
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  api["GET /me"] = fails;
  await p.signInAs(next);
  await (next ? p.click("Discard") : p.type(NOTE, ""));
  await p.click(GEAR);
  expect(seen()).toContain(says);
  expect(seen()).not.toMatch(/Ada Quill|ada@example\.com/);
});

it("nor when that one's answer lands after the change", async () => {
  let answer = () => {};
  const late = new Promise<MeResponse>((resolve) => (answer = () => resolve({ ...me, user: ADA })));
  const api: TestApi = { ...SERVER, "GET /me": () => late };
  const p = await mountPanel({ tab: UNCLICKED, api });
  await p.click(GEAR);
  expect(seen()).not.toMatch(/signed in|sign in/i);
  api["GET /me"] = SERVER["GET /me"];
  await p.signInAs("user-b");
  answer();
  await pass(300);
  await p.moveTo(BEN);
  expect(seen()).toContain("Test Person");
  expect(seen()).not.toContain("Ada Quill");
});

it("says whether AI is on, and links to where it is turned on", async () => {
  const on = await mountPanel({
    tab: AMARA,
    api: {
      ...withMe({ capabilities: { ...me.capabilities, hasAiKey: true, aiProvider: "gemini" } }),
      "POST /starters": () => ({ starters: [], degraded: false }),
    },
  });
  await on.click(GEAR);
  expect(seen()).toContain("On. Orbit reads a page with AI only while this panel is open.");
  expect(seen()).not.toMatch(/gemini/i);

  const off = await mountPanel({ tab: AMARA, api: SERVER });
  await off.click(GEAR);
  expect(seen()).toContain("Off. Orbit still recognizes and saves people.");
  await off.click("Turn on AI in Orbit");
  expect(off.browser.log.at(-1)?.args[0]).toMatch(/\/settings$/);
});

/* -------------------------------------------------------------------------- */
/* The update notice                                                          */
/* -------------------------------------------------------------------------- */

/** Beside Amara on an old build, where Chrome answers "is there an update?" with `answer`. */
const outdated = async (answer: UpdateCheck | Promise<UpdateCheck>) => {
  const api = withContractVersion(3);
  const p = await mountPanel({ tab: AMARA, api });
  const check = vi.fn(async () => answer);
  p.browser.requestUpdateCheck = check;
  return { p, api, check, restarted: () => p.browser.log.some((entry) => entry.verb === "reloadExtension") };
};

it("a newer server shows the update notice", async () => {
  const p = await mountPanel({ tab: AMARA, api: withContractVersion(3) });
  expect(p.text()).toContain("A newer Orbit extension is ready");
});

it("a server this build was made for, or an older one, doesn't", async () => {
  for (const version of [1, 2]) {
    const p = await mountPanel({ tab: AMARA, api: withContractVersion(version) });
    expect(p.text()).not.toContain(NOTICE);
  }
});

it("it shows even when a newer server can't answer this build about the page", async () => {
  const p = await mountPanel({ tab: AMARA, api: { ...withContractVersion(3), "POST /resolve": fails } });
  expect(seen()).toContain(NOTICE);
  await p.click(GEAR);
  expect(seen()).toContain("Test Person");
});

it("nor does it go, with what Chrome said, when the server refuses the next account mid-note", async () => {
  let answer = (_: UpdateCheck) => {};
  const { p, api, check, restarted } = await outdated(new Promise((resolve) => (answer = resolve)));
  await p.click("Update");
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  api["GET /me"] = refused;
  await p.signInAs("user-b");
  await p.click(GEAR);
  expectRefused();
  expect(seen()).toContain("a newer version is ready");
  await act(async () => answer("update_available"));
  await p.click("Back");
  expect(seen()).toContain(NOTICE);
  await p.click("Discard");
  await p.click("Update");
  expect(check).toHaveBeenCalledTimes(1);
  expect(restarted()).toBe(true);
});

it("with nothing typed, Update restarts Orbit", async () => {
  const { p, restarted } = await outdated("update_available");
  await p.click("Update");
  expect(restarted()).toBe(true);
});

it("something typed holds Update until it is saved", async () => {
  const { p, check, restarted } = await outdated("update_available");
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  expect(p.button("Update").disabled).toBe(true);
  await p.click("Update");
  expect(check).not.toHaveBeenCalled();
  expect(seen()).toContain(NOTICE);
  await p.click("Save note");
  expect(p.button("Update").disabled).toBe(false);
  await p.click("Update");
  expect(restarted()).toBe(true);
});

it("or discarded, also for a page with nowhere to type", async () => {
  const { p } = await outdated("update_available");
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await p.moveTo(FEED);
  expect(p.button("Update").disabled).toBe(true);
  await p.click("Discard");
  expect(p.button("Update").disabled).toBe(false);
});

it("so does something typed before Chrome answers, and Chrome isn't asked twice", async () => {
  let answer = (_: UpdateCheck) => {};
  const { p, check, restarted } = await outdated(new Promise((resolve) => (answer = resolve)));
  await p.click("Update");
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await act(async () => answer("update_available"));
  expect(restarted()).toBe(false);
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  expect(seen()).toContain(NOTICE);
  expect(p.button("Update").disabled).toBe(true);

  await p.type(NOTE, "");
  // Asked again this soon, Chrome only says it was asked too often.
  check.mockResolvedValue("throttled");
  await p.click("Update");
  expect(restarted()).toBe(true);
});

it("nor is Orbit restarted over the next account's note, or at all once the notice has gone", async () => {
  for (const typed of ["Owes me the RFC", ""]) {
    let answer = (_: UpdateCheck) => {};
    const { p, restarted } = await outdated(new Promise((resolve) => (answer = resolve)));
    await p.click("Update");
    await p.signInAs("user-b");
    await p.click("Note");
    await p.type(NOTE, typed);
    await act(async () => answer("update_available"));
    expect(restarted()).toBe(false);
    expect(p.field(NOTE).value).toBe(typed);
    expect(seen()).toContain(NOTICE);
  }
});

it("a copy loaded from a folder says what to do instead", async () => {
  const { p, restarted } = await outdated("unsupported");
  await p.click("Update");
  expect(seen()).toContain("chrome://extensions");
  expect(() => p.button("Update")).toThrow();
  expect(restarted()).toBe(false);
});

// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import type { MeResponse, PageContext, ResolveResponse } from "@contract";
import { ApiError } from "@/lib/api";
import type { ExtractorBundle } from "@/lib/browser";
import { APP_URL } from "@/lib/env";
import {
  AMARA,
  AMARA_ID,
  BEN,
  mountPanel,
  ONLY_OTHERS_TEXT,
  seen,
  SERVER,
  type TestApi,
  type TestPanel,
  type TestTab,
  typing,
} from "./helpers/panel";

const HINT = "Click the Orbit icon to read this tab";
/** Ben's tab before anyone clicked the icon on it: Chrome hides the address. */
const UNCLICKED: TestTab = { ...BEN, url: "" };

const mount = (over: Partial<TestTab> = {}, api = SERVER) => mountPanel({ tab: { ...AMARA, ...over }, api });
const asked = (p: TestPanel, route: string) => p.requests.filter((request) => request.route === route).length;

it("a tab nobody clicked never keeps the last person", async () => {
  const p = await mount();
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  await p.moveTo(UNCLICKED);
  expect(p.text()).toContain(HINT);
  expect(p.text()).not.toContain("Amara");
});

it("leaving for another site drops the last person before that site has loaded", async () => {
  const p = await mount();
  await p.moveTo({ id: AMARA.id, url: "", status: "loading" });
  expect(p.text()).toContain(HINT);
  expect(p.text()).not.toContain("Amara");
});

it("a slow read of the last tab never lands on the next one", async () => {
  const p = await mount();
  let finish = (_: ExtractorBundle) => {};
  p.browser.runExtractor = () => new Promise((resolve) => (finish = resolve));
  await p.clickIcon();
  await p.moveTo(UNCLICKED);
  await act(async () => finish({ page: AMARA.page }));
  expect(p.text()).toContain(HINT);
  expect(p.text()).not.toContain("Amara");
});

it("a click reads the tab, and stops asking for one before the server answers", async () => {
  const p = await mount();
  await p.moveTo(UNCLICKED);
  p.hold("POST /resolve");
  await p.clickIcon();
  expect(p.text()).toContain("Ben Adeyemi");
  expect(p.text()).not.toContain(HINT);
});

it("a click on the same page reads it again", async () => {
  const p = await mount();
  await p.clickIcon();
  expect(asked(p, "POST /resolve")).toBe(2);
});

it("a page clicked while it was still loading is read once more when it finishes", async () => {
  const p = await mount();
  await p.moveTo({ ...AMARA, status: "loading" });
  await p.clickIcon();
  expect(asked(p, "POST /resolve")).toBe(2);
  await p.moveTo(AMARA);
  expect(asked(p, "POST /resolve")).toBe(3);
  await p.moveTo(AMARA);
  expect(asked(p, "POST /resolve")).toBe(3);
});

it("so is the page the panel opened on", async () => {
  const p = await mount({ status: "loading" });
  expect(asked(p, "POST /resolve")).toBe(1);
  await p.moveTo(AMARA);
  expect(asked(p, "POST /resolve")).toBe(2);
});

it("a page you browse to is read once, however slowly it loads", async () => {
  const p = await mount();
  const next = { ...BEN, id: AMARA.id };
  await p.moveTo({ ...next, status: "loading" });
  await p.moveTo(next);
  expect(asked(p, "POST /resolve")).toBe(2);
});

it("the page finishing leaves something half typed alone", async () => {
  const p = await mount();
  await p.moveTo({ ...AMARA, status: "loading" });
  await p.clickIcon();
  await p.click("Note");
  await p.type("What happened?", "Owes me the RFC");
  await p.moveTo(AMARA);
  expect(asked(p, "POST /resolve")).toBe(2);
  expect(p.field("What happened?").value).toBe("Owes me the RFC");
  expect(p.text()).not.toContain("isn't saved yet");
});

/** A made-up LinkedIn page, as the extractor hands it over. Nothing is opened. */
const linkedIn = (path: string, over: Partial<PageContext>): TestTab => {
  const url = `https://www.linkedin.com${path}`;
  return { id: 7, url, page: { ...BEN.page!, site: "linkedin", url, sourceUrl: url, ...over } };
};

it("a guest list is up before Orbit has answered about the page", async () => {
  const p = await mount();
  p.hold("POST /resolve");
  await p.moveTo({ ...BEN, page: { ...BEN.page!, site: "luma", kind: "unknown", roster: { title: "Demo night", guests: [] } } });
  expect(p.text()).toContain("Who's on the guest list");
  expect(p.text()).toContain("Open the guest list first");
});

it("so is the connections page", async () => {
  const p = await mount({}, { ...SERVER, "GET /events": () => ({ events: [] }) });
  p.hold("POST /resolve");
  await p.moveTo(linkedIn("/mynetwork/invite-connect/connections/", { kind: "list" }));
  expect(p.text()).toContain("Your connections");
  expect(p.text()).toContain("No connections showing");
});

/** An account with AI on, so a page with text on it is sent everywhere a page can be. */
const withAi = (over: TestApi): TestApi => {
  const me = SERVER["GET /me"](undefined) as MeResponse;
  return {
    ...SERVER,
    "GET /me": () => ({ ...me, capabilities: { ...me.capabilities, hasAiKey: true } }),
    "POST /parse": () => ({ fields: {}, degraded: true }),
    "POST /starters": () => ({ starters: [], degraded: true }),
    ...over,
  };
};
const TEXT = { blob: "Demo night", truncated: false, charCount: 10, fromSelection: false };
const sentOnRead = ["POST /resolve", "POST /parse", "POST /starters"];

it("a guest list stays in the browser until Save", async () => {
  const guests = [{ name: "Dana Novak", profileUrl: "https://luma.com/user/dana" }, { name: "Eli Park" }];
  const page: PageContext = { ...BEN.page!, site: "luma", kind: "list", roster: { title: "Demo night", guests }, text: TEXT };
  const saved = { eventId: "event-1", saved: 2, existingEvent: false };
  const p = await mount({ page }, withAi({ "POST /event-roster": () => saved }));
  expect(p.text()).toContain("Dana Novak");
  for (const route of sentOnRead) expect(asked(p, route)).toBe(1);
  expect(JSON.stringify(p.requests)).not.toMatch(/Dana|user\/dana|Eli/);
  await p.click("Save 2 guests to Orbit");
  expect(p.requests.at(-1)).toMatchObject({ route: "POST /event-roster", body: { page: { roster: { guests } } } });
});

it("so do your connections, until Log sends the ones you ticked", async () => {
  const dana = { name: "Dana Novak", profileUrl: "https://www.linkedin.com/in/dana-novak", subtitle: "Data lead" };
  const eli = { name: "Eli Park", profileUrl: "https://www.linkedin.com/in/eli-park" };
  const tab = linkedIn("/mynetwork/invite-connect/connections/", { kind: "list", candidates: [dana, eli], text: TEXT });
  const p = await mountPanel({
    tab,
    api: withAi({
      "GET /events": () => ({ events: [{ id: "event-1", title: "Demo night", startsAt: null }] }),
      "POST /log-connections": () => ({ eventId: "event-1", attendeeIds: ["guest-1"], added: 1 }),
    }),
  });
  for (const route of sentOnRead) expect(asked(p, route)).toBe(1);
  await act(async () => [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("Dana"))!.click());
  expect(JSON.stringify(p.requests)).not.toMatch(/Dana|dana-novak|Eli|eli-park/);
  await p.click("Log 1 at Demo night");
  expect(p.requests.at(-1)).toMatchObject({ route: "POST /log-connections", body: { eventId: "event-1", people: [dana] } });
});

it("the feed is the scan card and nothing else", async () => {
  const p = await mount();
  await p.moveTo(linkedIn("/feed/", { kind: "list" }));
  expect(p.text()).toContain("to scan this page for people you know");
  expect(p.text()).not.toContain("new to your orbit");
  expect(() => p.field("Find anyone in your orbit")).toThrow();
});

it("someone's activity page shows them, with the scan card below", async () => {
  const known = SERVER["POST /resolve"];
  const p = await mount({}, { ...SERVER, "POST /resolve": () => known({ page: BEN.page }) });
  await p.moveTo(linkedIn("/in/ben-adeyemi/recent-activity/all/", { kind: "person" }));
  expect(p.text()).toContain("Ben runs a data team.");
  expect(p.text()).toContain("to scan this page for people you know");
});

it("a click picks up a setting turned on since", async () => {
  const api = { ...SERVER };
  const post: PageContext = { ...AMARA.page!, kind: "post" };
  const p = await mount({ page: post }, api);
  expect(p.text()).not.toContain("Save post to Radar");
  const me = SERVER["GET /me"](undefined) as MeResponse;
  api["GET /me"] = () => ({ ...me, capabilities: { ...me.capabilities, radarCaptureLinkedinActivity: true } });
  await p.clickIcon();
  expect(p.text()).toContain("Save post to Radar");
});

it("asks who you are once while you browse, and again after a sign-out", async () => {
  const p = await mount();
  await p.moveTo(BEN);
  await p.moveTo(AMARA);
  expect(asked(p, "POST /resolve")).toBe(3);
  expect(asked(p, "GET /me")).toBe(1);

  await p.setSignedIn(false);
  expect(p.text()).toContain("Sign in to use Orbit here");
  await p.setSignedIn(true);
  expect(asked(p, "GET /me")).toBe(2);
});

const offline = () => {
  throw new TypeError("Failed to fetch");
};

it("names being offline by its code", async () => {
  const api = { ...SERVER };
  const p = await mount({}, api);
  api["POST /resolve"] = offline;
  await p.moveTo(BEN);
  expect(p.text()).toContain("You're offline");
  expect(p.text()).not.toContain("Offline — showing"); // it had nothing on Ben
});

it("offline, coming back to someone from a tab it can't read still shows what Orbit had", async () => {
  const api = { ...SERVER };
  const p = await mount({}, api);
  api["POST /resolve"] = offline;
  await p.moveTo(UNCLICKED);
  await p.moveTo(AMARA);
  expect(p.text()).toContain("Offline — showing what Orbit had");
  expect(p.text()).toContain("Amara rebuilds billing systems.");
});

it("signing out leaves no one's record behind for the next account", async () => {
  const api = { ...SERVER };
  const p = await mount({}, api);
  await p.setSignedIn(false);
  api["POST /resolve"] = offline;
  await p.setSignedIn(true);
  expect(p.text()).toContain("You're offline");
  expect(p.text()).not.toContain("Amara rebuilds billing systems.");
});

it("nor does going straight to another account", async () => {
  const api = { ...SERVER };
  const p = await mount({}, api);
  api["POST /resolve"] = offline;
  await p.signInAs("user-b");
  expect(asked(p, "GET /me")).toBe(2);
  expect(p.text()).toContain("You're offline");
  expect(p.text()).not.toContain("Amara rebuilds billing systems.");
});

it("whose events are then listed on the connections page", async () => {
  const tab = linkedIn("/mynetwork/invite-connect/connections/", { kind: "list" });
  const p = await mountPanel({ tab, api: { ...SERVER, "GET /events": () => ({ events: [] }) } });
  await p.signInAs("user-b");
  expect(asked(p, "GET /events")).toBe(2);
});

it('"add as new" on one page never carries to the next', async () => {
  const known = SERVER["POST /resolve"];
  const p = await mount(
    {},
    {
      ...SERVER,
      "POST /resolve": (body) => {
        const answer = known(body) as ResolveResponse;
        if (!answer.contact?.fullName.startsWith("Amara")) return answer;
        const { id, fullName } = answer.contact;
        const candidate = { id, fullName, company: null, title: null, reason: "Same name", confidence: 0.6 };
        return { ...answer, status: "ambiguous", contact: null, candidates: [candidate] };
      },
    }
  );
  await p.click("No — add as a new person");
  expect(p.text()).toContain("Add Amara to your orbit");
  await p.moveTo(BEN);
  expect(p.text()).toContain("Ben runs a data team.");
});

/* -------------------------------------------------------------------------- */
/* Signing in in another tab, which the panel only learns by looking          */
/* -------------------------------------------------------------------------- */

const ORBIT: TestTab = { id: 9, url: `${APP_URL}/sign-in` };
const NOTE = "What happened?";
const SIGNED_OUT = "Signed out — sign in, then click the Orbit icon again to save this";
/** Starting over would take whatever is typed with it. */
const spyOnReload = () => {
  const startOver = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  onTestFinished(() => startOver.mockRestore());
  return startOver;
};

it.each([
  ["the page you were on", AMARA, "Amara rebuilds billing systems."],
  ["the Orbit tab that Sign in opens", ORBIT, "Send the deck"],
])("beside %s it waits for you to sign in, then goes on from there", async (_, tab, shown) => {
  const startOver = spyOnReload();
  const p = await mountPanel({ tab: AMARA, api: SERVER, signedIn: false });
  expect(p.text()).toContain("Sign in once, then click the Orbit icon again.");
  await p.click("Sign in to Orbit");
  if (tab !== AMARA) await p.moveTo(tab);
  expect(p.text()).toContain("Waiting for you to finish signing in…");
  expect(p.text()).not.toContain("Sign in to Orbit");
  p.elsewhere(() => "user-a");
  await p.click("I've signed in");
  expect(p.text()).toContain(shown);
  expect(startOver).not.toHaveBeenCalled();
});

it("pressed too early, it offers the sign-in page again", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER, signedIn: false });
  await p.click("Sign in to Orbit");
  await p.click("I've signed in");
  expect(p.button("Sign in to Orbit").disabled).toBe(false);
});

it("a click on the icon looks too, but only with nobody signed in", async () => {
  const startOver = spyOnReload();
  const p = await mount();
  const who = vi.fn(() => "user-b");
  p.elsewhere(who);
  await p.clickIcon();
  expect(who).not.toHaveBeenCalled();
  await p.setSignedIn(false);
  await p.click("Sign in to Orbit");
  const before = asked(p, "POST /resolve");
  await p.clickIcon();
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(asked(p, "POST /resolve")).toBe(before + 1);
  expect(startOver).not.toHaveBeenCalled();

  // The next sign-out starts from the beginning.
  await p.setSignedIn(false);
  expect(p.button("Sign in to Orbit").disabled).toBe(false);
});

it("nor while the session is still loading", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER, sessionLoaded: false, signedIn: false });
  const who = vi.fn(() => "user-a");
  p.elsewhere(who);
  await p.clickIcon();
  expect(who).not.toHaveBeenCalled();
});

it("they are on their way, not signed out, while Orbit is asked about the page", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER, signedIn: false });
  p.elsewhere(() => "user-a");
  const answer = p.hold("POST /resolve");
  await p.clickIcon();
  expect(p.text()).not.toMatch(/sign in/i);
  await answer();
  expect(p.text()).toContain("Amara rebuilds billing systems.");
});

const noteSaved = (p: TestPanel) => p.requests.filter((r) => r.route === "POST /interactions").map((r) => r.body);

it.each([
  ["a click on the icon", (p: TestPanel) => p.clickIcon()],
  ["the strip's own buttons", (p: TestPanel) => p.click("Sign in").then(() => p.click("I've signed in"))],
])("a half-typed note is kept through a sign-out and, by %s, a sign-in, then saved", async (_, signIn) => {
  const startOver = spyOnReload();
  const p = await typing();
  await p.setSignedIn(false);
  expect(p.text()).toContain(SIGNED_OUT);
  const box = p.field(NOTE);
  p.elsewhere(() => "user-a");
  await signIn(p);
  expect(p.text()).not.toContain("Signed out");
  expect(p.field(NOTE)).toBe(box);
  expect(box.value).toBe("Owes me the RFC");
  await p.click("Save note");
  expect(noteSaved(p)).toEqual([expect.objectContaining({ contactId: AMARA_ID, rawNotes: "Owes me the RFC" })]);
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(() => p.field(NOTE)).toThrow();
  expect(startOver).not.toHaveBeenCalled();
});

it("so it is when another account signs in, who neither sees it nor can save it", async () => {
  const startOver = spyOnReload();
  const api = { ...SERVER };
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await p.setSignedIn(false);
  // The Amara Orbit knows is the first account's alone.
  api["POST /resolve"] = () => SERVER["POST /resolve"]({ page: { url: "" } });
  p.elsewhere(() => "user-b");
  await p.clickIcon();
  expect(seen()).toBe(ONLY_OTHERS_TEXT);
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  await expect(p.click("Save note")).rejects.toThrow("can't be reached");
  await p.click("Discard");
  expect(noteSaved(p)).toEqual([]);
  expect(p.text()).toContain("Amara is new to your orbit");
  expect(p.text()).not.toContain("Amara rebuilds billing systems.");
  expect(startOver).not.toHaveBeenCalled();
});

it("with nothing typed, nothing is said of saving it", async () => {
  for (const tab of [AMARA, UNCLICKED]) {
    const p = await mountPanel({ tab, api: SERVER });
    await p.setSignedIn(false);
    expect(p.text()).toContain("Sign in to use Orbit here");
    expect(p.text()).not.toContain("Signed out");
  }
});

it("a session the server refused, and a click then takes up, leaves nobody waiting at the next sign-out", async () => {
  const refused = () => {
    throw new ApiError(401, "unauthorized", "Sign in to Orbit.");
  };
  const api: TestApi = { ...SERVER, "GET /me": refused, "POST /resolve": refused };
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Sign in to Orbit");
  expect(p.text()).toContain("Waiting for you to finish signing in…");
  Object.assign(api, SERVER);
  await p.clickIcon();
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  await p.setSignedIn(false);
  expect(p.text()).not.toContain("Waiting for you to finish signing in…");
  expect(p.button("Sign in to Orbit").disabled).toBe(false);
});

it("a look that fails loses nothing typed, and the next one can still find them", async () => {
  const startOver = spyOnReload();
  const p = await typing();
  await p.setSignedIn(false);
  p.elsewhere(offline);
  await p.clickIcon();
  await p.click("Sign in");
  await p.click("I've signed in");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  expect(p.text()).toContain(SIGNED_OUT);
  expect(startOver).not.toHaveBeenCalled();
  p.elsewhere(() => "user-a");
  await p.clickIcon();
  await p.click("Save note");
  expect(noteSaved(p)).toHaveLength(1);
});

it("and the click still reads the tab", async () => {
  const p = await mountPanel({ tab: { ...AMARA, url: "" }, api: SERVER, signedIn: false });
  expect(p.text()).not.toContain("Amara");
  p.elsewhere(offline);
  await p.clickIcon();
  expect(p.text()).toContain("Then Orbit can tell you if you know Amara Osei.");
});

/* -------------------------------------------------------------------------- */
/* No connection when the panel opens                                         */
/* -------------------------------------------------------------------------- */

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const UNREACHABLE = "Orbit can't be reached.";

it("beside someone, opened with no connection, it says so and offers a fresh start", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER, sessionLoaded: false });
  expect(p.text()).not.toContain(UNREACHABLE);
  await pass(6000);
  expect(p.text()).toContain(UNREACHABLE);
  for (const wrong of ["signed in", "Sign in", "showing what Orbit had"]) expect(p.text()).not.toContain(wrong);

  // Clerk doesn't try again by itself, so the panel has to start over.
  const startOver = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  await p.click("Try again");
  expect(startOver).toHaveBeenCalledOnce();
  startOver.mockRestore();
});

it("and shows them by itself if the connection was only slow", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER, sessionLoaded: false });
  await pass(6000);
  await p.loadSession();
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain(UNREACHABLE);
});

it("a connection that is only a little slow is never called unreachable", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER, sessionLoaded: false });
  await pass(3000);
  expect(p.text()).not.toContain(UNREACHABLE);
  await p.loadSession();
  await pass(10_000);
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain(UNREACHABLE);
});

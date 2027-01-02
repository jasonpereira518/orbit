// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { HomeResponse, MeResponse, PageContext, ReminderActionRequest, ResolveResponse } from "@contract";
import { ApiError } from "@/lib/api";
import { SkyBand } from "@/panel/components/SkyBand";
import { Avatar } from "@/panel/components/ui";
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

/* -------------------------------------------------------------------------- */
/* The pieces                                                                 */
/* -------------------------------------------------------------------------- */

const sourceFiles = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.(tsx?|css)$/.test(path))
    .map((path) => ({ path, text: readFileSync(join(dir, path), "utf8") }));

let mounted: { el: HTMLElement; root: Root } | null = null;
afterEach(() => {
  if (!mounted) return;
  act(() => mounted!.root.unmount());
  mounted.el.remove();
  mounted = null;
});
/** A second call in the same test draws over the first, as React would. */
const render = async (ui: ReactNode) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (!mounted) {
    const el = document.body.appendChild(document.createElement("div"));
    mounted = { el, root: createRoot(el) };
  }
  const { el, root } = mounted;
  await act(async () => root.render(ui));
  return el;
};
const fire = (element: Element, type: string) => act(async () => void element.dispatchEvent(new Event(type)));

const LONG = "Maximiliana Featherstonehaugh-Oyelaran";
const person = { name: "Amara Osei", subtitle: "VP Engineering, Stripe", photoUrl: null, company: "Stripe", known: true };

it("no text in the panel is under 11px", () => {
  const small = sourceFiles("src").flatMap((f) =>
    [...f.text.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)].filter((m) => Number(m[1]) < 11)
  );
  expect(small).toEqual([]);
});

it("no class is glued to the one before it, which would lose them both", () => {
  const glued = sourceFiles("src").flatMap((f) =>
    [...f.text.matchAll(/-\[[^\]\s]*\][a-z][^\s"]*/gi)].map((m) => `${f.path}: ${m[0]}`)
  );
  expect(glued).toEqual([]);
});

it("a photo that fails to load becomes initials", async () => {
  const el = await render(<Avatar src="https://example.com/gone.jpg" name="Amara Osei" />);
  await fire(el.querySelector("img")!, "error");
  expect(el.textContent).toBe("AO");
});

it("and the next person's photo is tried afresh", async () => {
  const el = await render(<Avatar src="https://example.com/gone.jpg" name="Amara Osei" />);
  await fire(el.querySelector("img")!, "error");
  await render(<Avatar src="https://example.com/ben.jpg" name="Ben Adeyemi" />);
  expect(el.querySelector("img")?.getAttribute("src")).toBe("https://example.com/ben.jpg");
});

it("the band's drawing is hidden from screen readers and its buttons are named", async () => {
  const el = await render(<SkyBand person={null} onSettings={() => {}} />);
  expect(el.querySelector("svg.sky")?.getAttribute("aria-hidden")).toBe("true");
  expect([...el.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")))
    .toEqual(["Panel settings", "Open Orbit"]);
});

it("with no one to show, the band says Orbit, or what it is given", async () => {
  expect((await render(<SkyBand person={null} />)).textContent).toBe("Orbit");
  expect((await render(<SkyBand person={null} title="Demo night" />)).textContent).toBe("Demo night");
});

/** The ring's style, wherever the band is. */
const ring = (el: Element) => el.querySelector(".border-solid, .border-dashed")!.className;

it("a solid ring for someone known, a dashed one for someone new", async () => {
  expect(ring(await render(<SkyBand person={person} />))).toMatch(/border-solid.*--gold/);
  const stranger = ring(await render(<SkyBand person={{ ...person, known: false }} />));
  expect(stranger).toMatch(/border-dashed.*night-muted/);
  expect(stranger).not.toContain("gold");
});

it("and a plain one, as thick and in the same place, until Orbit has said which", async () => {
  const el = await render(<SkyBand person={{ ...person, known: null }} />);
  const drawn = el.querySelector(".border-solid, .border-dashed");
  expect(ring(el)).toMatch(/border-2.*border-solid/);
  expect(ring(el)).not.toMatch(/gold|dashed|night-muted/);
  await render(<SkyBand person={person} />);
  expect(el.querySelector(".border-solid, .border-dashed")).toBe(drawn);
  expect(ring(el)).toMatch(/border-2.*gold/);
});

it("the company's tile is its first letter, and is not read out: the line beside it names the company", async () => {
  const unread = (el: Element) => [...el.querySelectorAll("span[aria-hidden=true]")].map((part) => part.textContent);
  expect(unread(await render(<SkyBand person={person} />))).toEqual(["S"]);
  expect(unread(await render(<SkyBand person={{ ...person, company: null }} />))).toEqual([]);
});

it("a name too long for its two lines is whole on hover", async () => {
  const el = await render(<SkyBand person={{ ...person, name: LONG }} />);
  const name = el.querySelector(`[title="${LONG}"]`)!;
  expect(name.textContent).toBe(LONG);
  expect(name.className).toContain("line-clamp-2");
});

it("what Orbit had from before dims the photo, never the words", async () => {
  const el = await render(<SkyBand person={person} stale />);
  expect([...el.querySelectorAll("[class*=opacity-]")].map((part) => part.textContent)).toEqual(["AO"]);
});

/* -------------------------------------------------------------------------- */
/* The whole panel                                                            */
/* -------------------------------------------------------------------------- */

const NOTE = "What happened?";
const GEAR = "Panel settings";
const NOTICE = "A newer Orbit extension is ready";
const UNCLICKED: TestTab = { ...NEWS, url: "" };
const DUE = "2026-12-20T09:00:00.000Z";
const fails = () => {
  throw new TypeError("Failed to fetch");
};
const never = () => new Promise(() => {});
const me = SERVER["GET /me"](undefined) as MeResponse;
const home = SERVER["GET /home"](undefined) as HomeResponse;
const withMe = (over: Partial<MeResponse>): TestApi => ({ ...SERVER, "GET /me": () => ({ ...me, ...over }) });
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const answering = (over: Partial<ResolveResponse>): TestApi => ({
  ...SERVER,
  "POST /resolve": (body) => ({ ...(SERVER["POST /resolve"](body) as ResolveResponse), ...over }),
});
/** Amara's follow-up is overdue, on a server that remembers whether it is done. */
const overdue = (): TestApi => {
  let open = true;
  return {
    ...SERVER,
    "POST /resolve": (body) => {
      const answer = SERVER["POST /resolve"](body) as ResolveResponse;
      const due = { nextFollowUpAt: DUE, isFollowUpOverdue: true, openReminders: [{ id: "r1", title: "Call", dueDate: DUE }] };
      return open && answer.contact ? { ...answer, contact: { ...answer.contact, ...due } } : answer;
    },
    "POST /reminders": (body) => {
      open = (body as ReminderActionRequest).action === "reopen";
      return SERVER["POST /reminders"](body);
    },
  };
};
/** A made-up LinkedIn or event page, as the extractor hands it over. Nothing is opened. */
const pageAt = (url: string, over: Partial<PageContext>): TestTab => ({
  id: 7,
  url,
  page: { ...NEWS.page!, url, sourceUrl: url, kind: "list", ...over },
});

/** The headlines a screen reader finds. */
const headlines = () => [...document.querySelectorAll("h1")].filter((h) => !h.closest("[hidden]")).map((h) => h.textContent);
const band = () => document.querySelector("header")!;

it.each<[string, TestTab, TestApi, string]>([
  ["someone known", AMARA, SERVER, "You haven't spoken with Amara yet"],
  ["someone new", AMARA, answering({ status: "none", contact: null }), "Amara is new to your orbit"],
  [
    "a possible match",
    AMARA,
    answering({
      status: "ambiguous",
      contact: null,
      candidates: [{ id: "c1", fullName: "Amara O.", company: null, title: null, reason: "Same name", confidence: 0.6 }],
    }),
    "Is this someone you know?",
  ],
  ["a page about nobody", NEWS, SERVER, "1 thing due today"],
  ["a tab nobody clicked", UNCLICKED, SERVER, "1 thing due today"],
  ["a page Orbit can't read", { id: 9, url: "chrome://settings" }, SERVER, "1 thing due today"],
  [
    "a guest list",
    pageAt("https://lu.ma/demo", { site: "luma", roster: { title: "Demo night", guests: [] } }),
    SERVER,
    "Who's on the guest list",
  ],
  [
    "your connections",
    pageAt("https://www.linkedin.com/mynetwork/invite-connect/connections/", { site: "linkedin" }),
    { ...SERVER, "GET /events": () => ({ events: [] }) },
    "Your connections",
  ],
  ["the feed", pageAt("https://www.linkedin.com/feed/", { site: "linkedin" }), SERVER, "Who do you know here?"],
  ["no connection", AMARA, { ...SERVER, "POST /resolve": fails }, "Orbit can't be reached"],
])("beside %s there is one headline", async (_, tab, api, headline) => {
  await mountPanel({ tab, api });
  expect(headlines()).toEqual([headline]);
});

it("signed out there is one too, on a page and beside a tab nobody clicked", async () => {
  for (const tab of [AMARA, UNCLICKED]) {
    const p = await mountPanel({ tab, api: SERVER });
    await p.setSignedIn(false);
    expect(headlines()).toEqual(["Sign in to use Orbit here"]);
  }
});

it("Home counts everything due, not only what fits, and one less once it is done", async () => {
  const due = [...home.dueReminders!, { ...home.dueReminders![0], id: "r2", title: "Call Ben" }];
  const p = await mountPanel({
    tab: NEWS,
    api: { ...SERVER, "GET /home": () => ({ ...home, dueReminders: due, dueReminderTotal: 12 }) },
  });
  expect(headlines()).toEqual(["12 things due today"]);
  p.hold("GET /home");
  await p.click('Mark "Send the deck" done');
  expect(headlines()).toEqual(["11 things due today"]);
});

it("Home says when it couldn't load, or has no reminders to speak of", async () => {
  await mountPanel({ tab: NEWS, api: { ...SERVER, "GET /home": fails } });
  expect(headlines()).toEqual(["Couldn't load your reminders"]);
  await mountPanel({ tab: NEWS, api: { ...SERVER, "GET /home": () => ({ ...home, dueReminders: null, dueReminderTotal: 0 }) } });
  expect(headlines()).toEqual(["Find anyone in your orbit"]);
});

it("while Orbit looks someone up, or Home loads, there is none, and nothing says so out loud", async () => {
  for (const [tab, route] of [[AMARA, "POST /resolve"], [NEWS, "GET /home"]] as const) {
    await mountPanel({ tab, api: { ...SERVER, [route]: never } });
    expect(headlines()).toEqual([]);
    // Its place is held, by the first grey bar under the band.
    expect(document.querySelector("header ~ * .animate-pulse")?.closest("[aria-hidden=true]")).toBeTruthy();
  }
});

it("Settings has the only headline while it is open, and the band shows no one", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER });
  const gear = p.button(GEAR);
  expect(band().textContent).toContain("Amara Osei");
  await p.click(GEAR);
  expect(headlines()).toEqual(["Settings"]);
  expect(band().textContent).toBe("Orbit");
  expect(p.button(GEAR)).toBe(gear); // the same band, so Back has something to give focus to
  await p.click("Back");
  expect(headlines()).toEqual(["You haven't spoken with Amara yet"]);
  expect(band().textContent).toContain("Amara Osei");
});

it("the band is Orbit's own beside anything that isn't a person", async () => {
  await mountPanel({ tab: UNCLICKED, api: SERVER });
  expect(band().textContent).toBe("Orbit");
  await mountPanel({ tab: pageAt("https://lu.ma/demo", { site: "luma", roster: { title: "Demo night", guests: [] } }), api: SERVER });
  expect(band().textContent).toBe("Orbit");
});

const MATCH = { id: "c1", fullName: "A. O.", company: null, title: null, reason: "Same name", confidence: 0.6 };
const ambiguous = () => answering({ status: "ambiguous", contact: null, candidates: [MATCH] });
const refuses = (status: number, code: string) => () => {
  throw new ApiError(status, code, "Something broke.");
};
/** A server with a photo and a role for Amara, neither of which her page shows. */
const onFile = () => {
  const { contact } = SERVER["POST /resolve"]({ page: AMARA.page }) as ResolveResponse;
  const kept = { photoUrl: "https://example.com/amara.jpg", title: "VP Engineering", company: "Stripe" };
  return answering({ contact: { ...contact!, ...kept } });
};
const expectOnFile = () => {
  expect(band().querySelector("img")?.getAttribute("src")).toBe("https://example.com/amara.jpg");
  expect(band().textContent).toContain("VP Engineering, Stripe");
  expect(ring(band())).toContain("gold");
};
/** Her initials and her name, both from the page, and nothing Orbit has. */
const expectOnlyThePage = () => {
  expect(band().textContent).toBe("AOAmara Osei");
  expect(band().querySelector("img")).toBe(null);
  expect(ring(band())).not.toContain("gold");
};

it("Orbit's own photo and role stand in where the page shows none, and stay while someone known is read again", async () => {
  const p = await mountPanel({ tab: AMARA, api: onFile() });
  expectOnFile();
  p.hold("POST /resolve");
  await p.click("Refresh");
  expectOnFile();
  p.hold("POST /resolve");
  await p.clickIcon();
  expectOnFile();
});

it("so they do offline, for the account they belong to", async () => {
  const api = onFile();
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = fails;
  await p.clickIcon();
  expect(p.text()).toContain("Orbit can't be reached — showing what it had");
  expectOnFile();
});

it.each([
  ["the session is refused", refuses(401, "unauthorized"), "Orbit didn't accept your sign-in"],
  ["the server fails", refuses(500, "server_error"), "Orbit couldn't check this page"],
])("but not once %s, where the screen below shows no one", async (_, refusal, headline) => {
  const api = onFile();
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = refusal;
  await p.clickIcon();
  expect(headlines()).toEqual([headline]);
  expectOnlyThePage();
});

it.each(["Cancel", "Save note", "Discard"])(
  "nor for the next account, from the moment %s lets go of a note the last one was writing",
  async (letGo) => {
    // Discard is all another account can do with it.
    for (const next of letGo === "Discard" ? [null, "user-b"] : [null]) {
      for (const slow of ["activeTab", "runExtractor"] as const) {
        const p = await mountPanel({ tab: AMARA, api: onFile() });
        await p.click("Note");
        await p.type(NOTE, "Owes me the RFC");
        await p.signInAs(next);
        if (letGo === "Discard") await p.moveTo(BEN);
        // With nobody signed in, the screen it is typed on stays as it is.
        if (next) expect(band().textContent).toBe("Orbit");
        else expectOnFile();
        p.browser[slow] = () => new Promise(() => {});
        await p.click(letGo);
        // The page the text was typed beside was the first account's to see, and the tab has moved.
        if (letGo === "Discard") expect(band().textContent).toBe("Orbit");
        else expectOnlyThePage();
        expect(p.text()).not.toMatch(/Amara rebuilds billing systems|is waiting/);
      }
    }
  }
);

it("nor for someone being added as new, whoever Orbit then finds", async () => {
  const api = ambiguous();
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("No — add as a new person");
  api["POST /resolve"] = onFile()["POST /resolve"];
  await p.clickIcon();
  expect(headlines()).toEqual(["Amara is new to your orbit"]);
  expectOnlyThePage();
  expect(ring(band())).toContain("border-dashed");
});

it.each([
  ["a guest list", pageAt("https://lu.ma/demo", { site: "luma", roster: { title: "Demo night", guests: [] } })],
  ["your connections", pageAt("https://www.linkedin.com/mynetwork/invite-connect/connections/", { site: "linkedin" })],
  ["the feed", pageAt("https://www.linkedin.com/feed/", { site: "linkedin" })],
])("nor beside %s, if Orbit has someone at that address", async (_, tab) => {
  await mountPanel({ tab, api: { ...onFile(), "GET /events": () => ({ events: [] }) } });
  expect(band().textContent).toBe("Orbit");
});

it.each<[string, TestApi]>([
  ["they are being looked up", { ...SERVER, "POST /resolve": never }],
  ["the check failed", { ...SERVER, "POST /resolve": refuses(500, "server_error") }],
  ["it is offline with nothing saved", { ...SERVER, "POST /resolve": fails }],
  ["the session is refused", { ...SERVER, "POST /resolve": refuses(401, "unauthorized") }],
  ["it is asking if this is someone you know", ambiguous()],
])("the ring is plain while %s", async (_, api) => {
  await mountPanel({ tab: AMARA, api });
  expect(ring(band())).toContain("border-solid");
  expectOnlyThePage();
});

it("the ring of someone new stays dashed while they are read again", async () => {
  const p = await mountPanel({ tab: AMARA, api: answering({ status: "none", contact: null }) });
  expect(ring(band())).toContain("border-dashed");
  p.hold("POST /resolve");
  await p.clickIcon();
  expect(ring(band())).toContain("border-dashed");
});

it("a name the headline leaves out is in the text below it, so it is never only in the band", async () => {
  const outside = () => {
    const copy = document.body.cloneNode(true) as HTMLElement;
    copy.querySelector("header")!.remove();
    return copy.textContent;
  };
  await mountPanel({ tab: AMARA, api: ambiguous() });
  expect(outside()).toContain("Amara");
  await mountPanel({ tab: AMARA, api: { ...SERVER, "POST /resolve": fails } });
  expect(outside()).toContain("Amara");
  const p = await mountPanel({ tab: AMARA, api: SERVER });
  await p.setSignedIn(false);
  expect(outside()).toContain("Amara");
});

/* -------------------------------------------------------------------------- */
/* Strips                                                                     */
/* -------------------------------------------------------------------------- */

it("not saved, offline and update are strips in that order, above a headline still about the person", async () => {
  const api = withMe({ contractVersion: 3 });
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = fails;
  await p.clickIcon();
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await p.moveTo(BEN);
  const order = [
    "Another page is waiting — this isn't saved yet",
    "Orbit can't be reached — showing what it had",
    "A newer Orbit extension is ready. Save or discard what you typed first.",
    "You haven't spoken with Amara yet",
  ].map((line) => p.text().indexOf(line));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((a, b) => a - b));

  // The update is the only one of them that isn't about the first account's screen.
  await p.signInAs("user-b");
  expect(seen()).toBe(`${ONLY_OTHERS_TEXT}${NOTICE}. Save or discard what you typed first.Update`);
});

it("the update notice says why it waits in words, not on hover, and only while it does", async () => {
  const p = await mountPanel({ tab: AMARA, api: withMe({ contractVersion: 3 }) });
  expect(p.text()).toContain(NOTICE);
  expect(p.text()).not.toContain("Save or discard");
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  expect(p.text()).toContain(`${NOTICE}. Save or discard what you typed first.`);
  expect(p.button("Update").disabled).toBe(true);
  expect(p.button("Update").title).toBe("");
});

it("a site switched on over a note says a page is waiting, not that you moved", async () => {
  const p = await typing();
  await p.moveTo(BEN);
  expect(p.text()).toContain("Another page is waiting — this isn't saved yet");
  expect(p.text()).not.toContain("moved on");
});

/* -------------------------------------------------------------------------- */
/* What Done, and everything else, says afterwards                            */
/* -------------------------------------------------------------------------- */

const DONE_ON_HOME = 'Mark "Send the deck" done';
const said = () => [...document.querySelectorAll("[role=status]")].at(-1)!;
/** Chrome takes the focus off a button that is pressed and then removed. */
const press = async (p: TestPanel, label: string) => {
  p.button(label).focus();
  await p.click(label);
};

it.each([
  ["on Home", NEWS, DONE_ON_HOME],
  ["beside the person", AMARA, "Done"],
])("%s, a tick only when it worked, said out loud either way", async (_, tab, label) => {
  const worked = await mountPanel({ tab, api: overdue() });
  const region = said();
  expect(region.textContent).toBe(""); // there before it has anything to say, or it isn't read out
  await worked.click(label);
  expect(said()).toBe(region);
  expect(region.textContent).toBe("Marked done");
  expect(region.querySelector("svg")).not.toBe(null);

  const failed = await mountPanel({ tab, api: { ...overdue(), "POST /reminders": fails } });
  await failed.click(label);
  expect(said().textContent).toBe("Couldn't mark that done");
  expect(said().querySelector("svg")).toBe(null);
});

it("nor is a note that didn't save ticked", async () => {
  const p = await mountPanel({ tab: AMARA, api: { ...SERVER, "POST /interactions": fails } });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await p.click("Save note");
  expect(said().textContent).toBe("Couldn't save that");
  expect(said().querySelector("svg")).toBe(null);
});

it("it leaves the bottom bar where it is", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue() });
  await p.click("Done");
  expect(p.text()).toContain("Marked done");
  await p.click("Follow up");
  expect(p.text()).toContain("Remind me in");
});

it.each([
  ["on Home", NEWS, DONE_ON_HOME],
  ["beside the person", AMARA, "Done"],
])("%s, Done hands the focus to Undo, and Undo to the headline", async (_, tab, label) => {
  const p = await mountPanel({ tab, api: overdue() });
  await press(p, label);
  expect(document.activeElement).toBe(p.button("Undo"));
  await pass(6000);
  expect(() => p.button("Undo")).toThrow();
  expect(document.activeElement?.tagName).toBe("H1");
});

it("pressing Undo does the same", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue() });
  await press(p, "Done");
  await p.click("Undo");
  expect(document.activeElement?.textContent).toMatch(/^You were due to follow up with Amara/);
});

it("neither takes the focus from someone who has gone on to type", async () => {
  const p = await mountPanel({ tab: AMARA, api: overdue() });
  const answer = p.hold("POST /reminders");
  await press(p, "Done");
  await p.click("Note");
  p.field(NOTE).focus();
  await answer();
  expect(p.button("Undo").disabled).toBe(false);
  expect(document.activeElement).toBe(p.field(NOTE));
  await pass(6000);
  expect(document.activeElement).toBe(p.field(NOTE));
});

/* -------------------------------------------------------------------------- */
/* Whose settings                                                             */
/* -------------------------------------------------------------------------- */

it("a post isn't offered for Radar by the last account's setting while a note is held", async () => {
  const post: TestTab = { ...AMARA, page: { ...AMARA.page!, kind: "post" } };
  const capture = (on: boolean) =>
    withMe({ capabilities: { ...me.capabilities, radarCaptureLinkedinActivity: on } })["GET /me"];
  const api: TestApi = { ...SERVER, "GET /me": capture(true) };
  const p = await mountPanel({ tab: post, api });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  expect(p.text()).toContain("Save post to Radar");
  api["GET /me"] = capture(false);
  for (const next of [null, "user-b"]) {
    await p.signInAs(next);
    expect(p.text()).not.toContain("Save post to Radar");
    expect(p.field(NOTE).value).toBe("Owes me the RFC");
  }
  // Nor is it lost to the first one, once the next has looked at their own settings.
  await p.click(GEAR);
  await p.click("Back");
  expect(p.text()).not.toContain("Save post to Radar");
  api["GET /me"] = capture(true);
  await p.signInAs("user-a");
  expect(seen()).toContain("Save post to Radar");
});

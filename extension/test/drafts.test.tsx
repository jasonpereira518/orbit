// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vitest";
import type {
  MeResponse,
  ResolveRequest,
  ResolveResponse,
  SaveContactResponse,
  StartersRequest,
  StartersResponse,
} from "@contract";
import { ApiError } from "@/lib/api";
import { xAdapter } from "@/inject/adapters/x";
import type { ExtractorBundle } from "@/lib/browser";
import {
  AMARA,
  AMARA_ID,
  BEN,
  FAILURES,
  mountPanel,
  NEWS,
  ONLY_OTHERS_TEXT,
  seen,
  SERVER,
  typing,
  type TestApi,
  type TestPanel,
} from "./helpers/panel";

const NOTE = "What happened?";
const DESCRIPTION = "Who is this, and what should you remember about them?";
const HOW_MET = "Where does this person fit?";
const ADD_AS_NEW = "No — add as a new person";

const asked = (p: TestPanel, route: string) => p.requests.filter((request) => request.route === route).length;
const press = (p: TestPanel, placeholder: string, key: string) =>
  act(async () => void p.field(placeholder).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
const offline = () => {
  throw new TypeError("Failed to fetch");
};
/** The body fades while it is re-read after a save. */
const dimmed = (p: TestPanel) => p.button("Note").closest<HTMLElement>("[style]")!.style.opacity !== "1";
/** The same server, except that Amara isn't in Orbit until she is added and that save has `landed`. */
const beforeAdding = (landed?: Promise<void>): TestApi => {
  const known = SERVER["POST /resolve"];
  const amara = (known({ page: AMARA.page }) as ResolveResponse).contact!;
  let added = false;
  return {
    ...SERVER,
    "POST /resolve": (body) => {
      const answer = known(body) as ResolveResponse;
      return added || answer.contact?.id !== AMARA_ID ? answer : { ...answer, status: "none", contact: null };
    },
    "POST /contacts": async (): Promise<SaveContactResponse> => {
      await landed;
      added = true;
      return { contact: amara, created: true, warnings: [] };
    },
  };
};
/** Amara has just been added, and the server is still at it until `land()`. */
const adding = async (tab = AMARA, server = beforeAdding) => {
  let landed = () => {};
  const api = server(new Promise((resolve) => (landed = resolve)));
  const p = await mountPanel({ tab, api });
  if (p.text().includes(ADD_AS_NEW)) await p.click(ADD_AS_NEW);
  await p.click("Add Amara to your orbit");
  return { p, api, land: () => act(async () => landed()) };
};

it("a half-typed note survives a page change", async () => {
  const p = await typing();
  await p.moveTo(BEN);
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  expect(p.text()).toContain("isn't saved yet");
  expect(p.text()).not.toContain("Ben Adeyemi");
});

it("saving a held note files it under the right person, then moves on", async () => {
  const p = await typing();
  await p.moveTo(BEN);
  await p.click("Save note");
  expect(p.requests.find((r) => r.route === "POST /interactions")?.body).toMatchObject({
    contactId: AMARA_ID,
    rawNotes: "Owes me the RFC",
  });
  expect(p.text()).toContain("Ben Adeyemi");
  expect(p.text()).not.toContain("isn't saved yet");
});

it("coming back to the same tab drops the warning and keeps the text", async () => {
  const p = await typing();
  await p.moveTo(BEN);
  await p.moveTo(AMARA);
  expect(p.text()).not.toContain("isn't saved yet");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
});

it("discarding a held note moves on without it", async () => {
  const p = await typing();
  await p.moveTo(BEN);
  await p.click("Discard");
  expect(p.text()).toContain("Ben runs a data team.");
  expect(p.text()).not.toContain("isn't saved yet");
  await p.moveTo(AMARA);
  await p.click("Note");
  expect(p.field(NOTE).value).toBe("");
});

it("discarding drops the note even when the tab has only just come back", async () => {
  const p = await typing();
  await p.moveTo(BEN);
  // Back beside Amara, before the panel has heard about it.
  p.browser.activeTab = async () => ({ id: AMARA.id, url: AMARA.url, status: "complete" });
  p.browser.runExtractor = async () => ({ page: AMARA.page });
  const release = p.hold("POST /resolve");
  await p.click("Discard");
  await release();
  await p.click("Note");
  expect(p.field(NOTE).value).toBe("");
});

it("opening the description and changing nothing holds nothing up", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER });
  await p.click("Edit description");
  expect(p.field(DESCRIPTION).value).toBe("Amara rebuilds billing systems.");
  await p.moveTo(BEN);
  expect(p.text()).toContain("Ben runs a data team.");
  expect(p.text()).not.toContain("isn't saved yet");
});

it("a half-typed description survives a page change", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER });
  await p.click("Edit description");
  await p.type(DESCRIPTION, "Amara now runs payments.");
  await p.moveTo(BEN);
  expect(p.field(DESCRIPTION).value).toBe("Amara now runs payments.");
  expect(p.text()).toContain("isn't saved yet");
});

it("a name still being corrected survives a page change", async () => {
  const p = await mountPanel({ tab: AMARA, api: beforeAdding() });
  await p.click("Amara Osei");
  await p.type("Who is this?", "Amara Osei-Boateng"); // the cursor is still in the field
  await p.moveTo(BEN);
  expect(p.field("Who is this?").value).toBe("Amara Osei-Boateng");
  expect(p.text()).toContain("isn't saved yet");
});

it("nor is it lost when the page that was clicked finishes loading", async () => {
  const p = await mountPanel({ tab: { ...AMARA, status: "loading" }, api: beforeAdding() });
  await p.clickIcon();
  await p.click("Amara Osei");
  await p.type("Who is this?", "Amara Osei-Boateng");
  await p.moveTo(AMARA);
  expect(asked(p, "POST /resolve")).toBe(2); // opening the panel, and the click
  expect(p.field("Who is this?").value).toBe("Amara Osei-Boateng");
  expect(p.text()).not.toContain("isn't saved yet");
});

it("nothing can be typed on the add screen from the click until she is on screen", async () => {
  const { p, land } = await adding();
  await expect(p.type(HOW_MET, "Met at a conference")).rejects.toThrow("inert");
  const answer = p.hold("POST /resolve"); // saved, and being read again
  await land();
  await expect(p.type(HOW_MET, "Met at a conference")).rejects.toThrow("inert");
  expect(p.button("Adding Amara…").disabled).toBe(true);
  await answer();
  expect(p.text()).toContain("Amara rebuilds billing systems.");
});

it("a save that fails leaves the form as it was, ready to edit", async () => {
  const p = await mountPanel({ tab: AMARA, api: { ...beforeAdding(), "POST /contacts": offline } });
  await p.type(HOW_MET, "Met at a conference");
  await p.click("Add Amara to your orbit");
  expect(p.text()).toContain("Orbit is unreachable.");
  expect(p.field(HOW_MET).value).toBe("Met at a conference");
  await p.type(HOW_MET, "Met at a conference in May");
  expect(p.field(HOW_MET).value).toBe("Met at a conference in May");
  expect(p.button("Add Amara to your orbit").disabled).toBe(false);
});

it("someone added while their page finishes loading is not offered again", async () => {
  const { p, land } = await adding({ ...AMARA, status: "loading" });
  await p.moveTo(AMARA);
  expect(asked(p, "POST /resolve")).toBe(2); // read again before the save landed
  await land();
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("new to your orbit");
});

it("nor when the icon is clicked meanwhile", async () => {
  const { p, land } = await adding();
  await p.clickIcon();
  await land();
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("new to your orbit");
});

it("nor when that click's older answer arrives last", async () => {
  const { p, land } = await adding();
  const older = p.hold("POST /resolve"); // asked before she was saved
  await p.clickIcon();
  await land();
  await older();
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("new to your orbit");
});

it("but a form read again meanwhile and typed in stays", async () => {
  const { p, land } = await adding();
  const answer = p.hold("POST /resolve");
  await p.clickIcon();
  await answer(); // a new form, while she is still being saved
  await p.type(HOW_MET, "Met at a conference");
  await land();
  expect(p.field(HOW_MET).value).toBe("Met at a conference");
  await p.moveTo(BEN);
  expect(p.field(HOW_MET).value).toBe("Met at a conference");
  expect(p.text()).toContain("isn't saved yet");
});

it("a save that finishes after moving on leaves the next person alone", async () => {
  const { p, land } = await adding();
  await p.moveTo(BEN);
  const before = asked(p, "POST /resolve");
  await land();
  expect(asked(p, "POST /resolve")).toBe(before);
  expect(p.text()).toContain("Ben runs a data team.");
});

it("a follow-up saved while the page is read again still shows", async () => {
  const resolve = SERVER["POST /resolve"];
  let landed = () => {};
  const landing = new Promise<void>((done) => (landed = done));
  let overdue = true;
  const p = await mountPanel({
    tab: AMARA,
    api: {
      ...SERVER,
      "POST /resolve": (body) => {
        const answer = resolve(body) as ResolveResponse;
        return { ...answer, contact: { ...answer.contact!, isFollowUpOverdue: overdue } };
      },
      "POST /follow-ups": async (body) => {
        await landing;
        overdue = false;
        return SERVER["POST /follow-ups"](body);
      },
    },
  });
  await p.click("Snooze");
  await p.clickIcon();
  expect(p.text()).toContain("You were due to follow up");
  await act(async () => landed());
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("You were due to follow up");
});

it("saving someone new and then moving shows no warning", async () => {
  const p = await mountPanel({ tab: AMARA, api: beforeAdding() });
  await p.type(HOW_MET, "Met at a conference");
  const release = p.hold("POST /resolve"); // the re-read after the save waits
  await p.click("Add Amara to your orbit");
  await p.moveTo(BEN);
  expect(p.text()).toContain("Ben runs a data team.");
  expect(p.text()).not.toContain("isn't saved yet");
  expect(dimmed(p)).toBe(false);
  await release();
  expect(p.text()).not.toContain("Amara");
});

it("a save that finishes while the next page is being read never leaves it dimmed", async () => {
  const p = await mountPanel({ tab: AMARA, api: beforeAdding() });
  const release = p.hold("POST /contacts");
  await p.click("Add Amara to your orbit");
  let finish = (_: ExtractorBundle) => {};
  p.browser.runExtractor = () => new Promise((resolve) => (finish = resolve));
  await p.moveTo(BEN);
  const answer = p.hold("POST /resolve");
  await release();
  await act(async () => finish({ page: BEN.page }));
  await answer();
  expect(p.text()).toContain("Ben runs a data team.");
  expect(dimmed(p)).toBe(false);
});

it("a save that finishes late never lets go of what is typed on the next page", async () => {
  const p = await mountPanel({ tab: AMARA, api: beforeAdding() });
  const release = p.hold("POST /contacts");
  await p.click("Add Amara to your orbit");
  await p.moveTo(BEN);
  await p.click("Note");
  await p.type(NOTE, "Wants an intro");
  await release();
  await p.moveTo(NEWS);
  expect(p.field(NOTE).value).toBe("Wants an intro");
  expect(p.text()).toContain("isn't saved yet");
});

it("Cancel empties the note, and Escape closes the box only when it is empty", async () => {
  const p = await typing();
  await press(p, NOTE, "Escape");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  await p.click("Cancel");
  expect(() => p.field(NOTE)).toThrow();
  await p.click("Note");
  expect(p.field(NOTE).value).toBe("");
  await press(p, NOTE, "Escape");
  expect(() => p.field(NOTE)).toThrow();
});

it("Cancel is off while the note is being saved, since it would be saved anyway", async () => {
  const p = await typing();
  const answer = p.hold("POST /interactions");
  await p.click("Save note");
  expect(p.button("Cancel").disabled).toBe(true);
  await p.click("Cancel");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  await answer();
  expect(() => p.field(NOTE)).toThrow();
  expect(p.text()).toContain("Note added");
});

it("Escape closes the description only when nothing in it was changed, and Cancel drops the change", async () => {
  const p = await mountPanel({ tab: AMARA, api: { ...saves() } });
  await p.click("Edit description");
  await press(p, DESCRIPTION, "Escape");
  expect(() => p.field(DESCRIPTION)).toThrow();
  await p.click("Edit description");
  await p.type(DESCRIPTION, "Amara now runs payments.");
  await press(p, DESCRIPTION, "Escape");
  expect(p.field(DESCRIPTION).value).toBe("Amara now runs payments.");
  await p.click("Cancel");
  expect(() => p.field(DESCRIPTION)).toThrow();
  await p.click("Edit description");
  expect(p.field(DESCRIPTION).value).toBe(SUMMARY);

  await p.type(DESCRIPTION, "Amara now runs payments.");
  const answer = p.hold("POST /contacts");
  await p.click("Save");
  expect(p.button("Cancel").disabled).toBe(true);
  await press(p, DESCRIPTION, "Escape");
  expect(p.field(DESCRIPTION).value).toBe("Amara now runs payments.");
  await answer();
  expect(p.text()).toContain("Description saved");
});

/** The usual server, with something to say to whoever is on the page. */
const withStarter = (): TestApi => {
  const resolve = SERVER["POST /resolve"];
  const starter = { id: "s1", text: "How is the move going?", kind: "opener", basis: "They moved", source: "heuristic" };
  return { ...SERVER, "POST /resolve": (body) => ({ ...(resolve(body) as ResolveResponse), startersSeed: [starter] }) };
};

it('a suggestion is "Logged" once it is, and not when that failed', async () => {
  const api = withStarter();
  const p = await mountPanel({ tab: AMARA, api });
  const save = api["POST /interactions"];
  api["POST /interactions"] = offline;
  await p.click("Copy & log");
  expect(p.text()).toContain("Couldn't save that");
  expect(p.text()).not.toContain("Logged");
  api["POST /interactions"] = save;
  const answer = p.hold("POST /interactions");
  await p.click("Copy & log");
  expect(p.text()).not.toContain("Logged");
  await answer();
  expect(p.text()).toContain("Logged");
  expect(p.text()).toContain("Note added");
  expect(asked(p, "POST /interactions")).toBe(2);
  expect(asked(p, "POST /resolve")).toBe(2); // and they are read again
});

it("a suggestion pressed again while it is being logged is logged once, and can be pressed again if that failed", async () => {
  const api = withStarter();
  const save = api["POST /interactions"];
  let fail = () => {};
  api["POST /interactions"] = () => new Promise((_, reject) => (fail = () => reject(new TypeError("Failed to fetch"))));
  const p = await mountPanel({ tab: AMARA, api });
  const copied = vi.spyOn(navigator.clipboard, "writeText");
  p.button("Copy & log").focus();
  await p.click("Copy & log");
  await p.click("Copy & log");
  expect(asked(p, "POST /interactions")).toBe(1);
  expect(copied).toHaveBeenCalledTimes(1);
  // Said, not `disabled`, which would take the focus off it for good.
  expect(p.button("Copy & log").getAttribute("aria-disabled")).toBe("true");
  expect(p.button("Copy & log").disabled).toBe(false);
  await act(async () => fail());
  expect(document.activeElement).toBe(p.button("Copy & log"));
  expect(p.button("Copy & log").getAttribute("aria-disabled")).toBe("false");
  api["POST /interactions"] = save;
  await p.click("Copy & log");
  expect(asked(p, "POST /interactions")).toBe(2);
  expect(p.text()).toContain("Logged");
});

it("nothing else on the screen clears a half-typed note", async () => {
  const p = await mountPanel({ tab: AMARA, api: withStarter() });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");

  await p.click("Refresh");
  expect(asked(p, "POST /resolve")).toBe(2);
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  await p.click("Copy & log");
  expect(asked(p, "POST /interactions")).toBe(1);
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
});

it("trying again after being offline keeps the note", async () => {
  const api = { ...SERVER };
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = offline;
  await p.clickIcon();
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  api["POST /resolve"] = SERVER["POST /resolve"];
  await p.click("Try again");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  expect(p.text()).not.toContain("can't be reached");
});

it("and shows that it is trying", async () => {
  const api = { ...SERVER };
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = offline;
  await p.clickIcon();
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  api["POST /resolve"] = SERVER["POST /resolve"];
  const answer = p.hold("POST /resolve");
  await p.click("Try again");
  expect(p.button("Trying again…").disabled).toBe(true);
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  await answer();
  expect(p.text()).not.toContain("can't be reached");
  expect(p.text()).not.toContain("Trying again…");
});

it("and offers another go when Orbit is still out of reach", async () => {
  const api = { ...SERVER };
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = offline;
  await p.clickIcon();
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await p.click("Try again");
  expect(p.text()).toContain("Orbit can't be reached — showing what it had");
  expect(p.button("Try again").disabled).toBe(false);
});

it("nor does it go on saying offline once Orbit has answered that they were removed", async () => {
  const api = { ...SERVER };
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = offline;
  await p.clickIcon();
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  api["POST /resolve"] = beforeAdding()["POST /resolve"];
  await p.click("Try again");
  expect(p.text()).not.toContain("can't be reached");
  expect(p.text()).toContain("Changed in Orbit — this isn't saved yet");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
});

it("someone who turns out to be a possible match never replaces what is typed about them", async () => {
  const api = beforeAdding();
  const resolve = api["POST /resolve"];
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = offline;
  await p.clickIcon();
  await p.type(HOW_MET, "Met at a conference");
  const match = { id: "c1", fullName: "Amara O.", company: null, title: null, reason: "Same name", confidence: 0.6 };
  api["POST /resolve"] = (body) => {
    const answer = resolve(body) as ResolveResponse;
    return answer.contact ? answer : { ...answer, status: "ambiguous", candidates: [match] };
  };
  await p.click("Try again");
  expect(p.field(HOW_MET).value).toBe("Met at a conference");
  expect(p.text()).toContain("Changed in Orbit — this isn't saved yet");
  await p.click("Add Amara to your orbit");
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("isn't saved yet");
});

it("a session that ends mid-note keeps the note", async () => {
  const p = await typing();
  await p.setSignedIn(false);
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
});

it("so does one that goes straight to another account, until the note is dealt with", async () => {
  const api = { ...SERVER };
  const p = await mountPanel({ tab: AMARA, api });
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await p.signInAs("user-b");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  api["POST /resolve"] = offline;
  await p.click("Discard");
  expect(p.text()).toContain("wasn't looked up. Check your connection");
  expect(p.text()).not.toContain("Amara rebuilds billing systems.");
});

it("and signing in again never says the person changed", async () => {
  const p = await typing();
  await p.setSignedIn(false);
  await p.setSignedIn(true);
  await p.click("Refresh");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  expect(p.text()).not.toContain("Changed in Orbit");
});

it("nor that it is offline, when it was before", async () => {
  const api = { ...SERVER };
  const p = await mountPanel({ tab: AMARA, api });
  api["POST /resolve"] = offline;
  await p.clickIcon();
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await p.setSignedIn(false);
  await p.setSignedIn(true);
  api["POST /resolve"] = SERVER["POST /resolve"];
  await p.click("Try again");
  expect(p.text()).not.toContain("can't be reached");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
});

it("the signed-out screen waits until the note is dealt with", async () => {
  const p = await typing();
  await p.setSignedIn(false);
  expect(p.text()).not.toContain("Sign in to use Orbit here");
  await p.click("Cancel");
  expect(p.text()).toContain("Sign in to use Orbit here");
});

it("a held note can be saved after signing in again, and the panel still moves on", async () => {
  const p = await typing();
  await p.moveTo(BEN);
  await p.setSignedIn(false);
  await p.setSignedIn(true);
  await p.moveTo(BEN); // the tab finishes loading; that is not a way back to Amara
  expect(p.text()).toContain("isn't saved yet");
  await p.click("Save note");
  expect(p.requests.find((r) => r.route === "POST /interactions")?.body).toMatchObject({ contactId: AMARA_ID });
  expect(p.text()).toContain("Ben runs a data team.");
  expect(asked(p, "GET /me")).toBe(2);
});

it("a late answer about the last person never shows under the next", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER });
  const release = p.hold("POST /resolve"); // Amara's refresh waits
  await p.clickIcon();
  await p.moveTo(BEN);
  await release();
  expect(p.text()).toContain("Ben Adeyemi");
  expect(p.text()).not.toContain("Amara");
});

it("nor does a late answer to the Refresh button", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER });
  const release = p.hold("POST /resolve");
  await p.click("Refresh");
  await p.moveTo(BEN);
  await release();
  expect(p.text()).toContain("Ben runs a data team.");
  expect(p.text()).not.toContain("Amara");
});

it("nor a follow-up that is only saved once the panel has moved on", async () => {
  const p = await mountPanel({ tab: AMARA, api: SERVER });
  await p.click("Follow up");
  const release = p.hold("POST /follow-ups");
  await p.click("1 week");
  await p.moveTo(BEN);
  await release();
  expect(p.text()).toContain("Ben runs a data team.");
  expect(p.text()).not.toContain("Amara");
});

it("nor late suggestions", async () => {
  const me = SERVER["GET /me"](undefined) as MeResponse;
  const p = await mountPanel({
    tab: AMARA,
    api: {
      ...SERVER,
      "GET /me": () => ({ ...me, capabilities: { ...me.capabilities, hasAiKey: true } }),
      "POST /starters": (body): StartersResponse => {
        const text = (body as StartersRequest).contactId === AMARA_ID ? "Ask about the RFC" : "Ask about the data team";
        return {
          mode: "warm",
          starters: [{ id: text, text, kind: "question", basis: "Last note", source: "ai" }],
          degraded: false,
        };
      },
    },
  });
  const release = p.hold("POST /starters");
  await p.clickIcon();
  await p.moveTo(BEN);
  await release();
  expect(p.text()).toContain("Ask about the data team");
  expect(p.text()).not.toContain("Ask about the RFC");
});

/* -------------------------------------------------------------------------- */
/* Someone added from a page that shows only a name                           */
/* -------------------------------------------------------------------------- */

const SUMMARY = "Amara rebuilds billing systems.";
const ALREADY_ADDED = "Already added to Orbit — this isn't saved yet";

const guess = { id: AMARA_ID, fullName: "Amara Osei", company: null, title: null, reason: "Same name", confidence: 0.6 };
/** The same server, for a page like that: it only guesses at Amara unless told who she is. */
const nameOnly = (landed?: Promise<void>): TestApi => {
  const api = beforeAdding(landed);
  const resolve = api["POST /resolve"];
  return {
    ...api,
    "POST /resolve": (body) => {
      const { page, contactId } = body as ResolveRequest;
      const amara = resolve({ page: AMARA.page }) as ResolveResponse;
      if (!amara.contact || contactId === AMARA_ID) return amara;
      const sameName = page.identity.name?.value === "Amara Osei";
      return { ...amara, status: sameName ? "ambiguous" : "none", contact: null, candidates: sameName ? [guess] : [] };
    },
  };
};
/** And one that already had someone by that name to guess at, before Amara was added. */
const guessing = (server: typeof nameOnly) => (landed?: Promise<void>): TestApi => {
  const api = server(landed);
  return {
    ...api,
    "POST /resolve": (body) => {
      const answer = api["POST /resolve"](body) as ResolveResponse;
      const sameName = (body as ResolveRequest).page.identity.name?.value === "Amara Osei";
      return answer.contact || !sameName ? answer : { ...answer, status: "ambiguous", candidates: [guess] };
    },
  };
};
/** The same page, with its name written another way. */
const renamed = (name: string) => {
  const page = structuredClone(AMARA.page!);
  page.identity.name!.value = name;
  return { ...AMARA, page };
};
/** Another person where Amara was: a site that swaps them without changing the address. */
const BEN_THERE = { ...AMARA, page: { ...BEN.page!, url: AMARA.url, sourceUrl: AMARA.url } };

/** Who each lookup said the page is about. */
const named = (p: TestPanel) =>
  p.requests.filter((r) => r.route === "POST /resolve").map((r) => (r.body as ResolveRequest).contactId);
const sealed = () => document.querySelector("circle[stroke-dashoffset]")!.getAttribute("stroke-dashoffset") === "0";
const rising = () => document.querySelector(".reveal-stagger") !== null;

/** The next lookup is on its way until `fail()`, as a real one is before the network gives up. */
const failing = (api: TestApi) => {
  let fail = () => {};
  api["POST /resolve"] = () => new Promise((_, reject) => (fail = () => reject(new TypeError("Failed to fetch"))));
  return () => act(async () => fail());
};

const expectAmara = (p: TestPanel) => {
  expect(p.text()).toContain(SUMMARY);
  expect(p.text()).not.toContain("Is this someone you know?");
  expect(p.text()).not.toContain("to your orbit"); // "New to", or a live "Add Amara to"
};
const expectBen = (p: TestPanel) => {
  expect(p.button("Add Ben to your orbit").disabled).toBe(false);
  expect(p.text()).not.toContain("Amara");
};

it("someone added from a page with only a name is shown, not guessed at", async () => {
  const { p, land } = await adding(AMARA, nameOnly);
  await land();
  expectAmara(p);
  expect(named(p)).toEqual([undefined, AMARA_ID]);
});

it("and they are still shown after Refresh, after logging a note, and after a click on the icon", async () => {
  const { p, land } = await adding(AMARA, nameOnly);
  await land();
  await p.click("Refresh");
  expectAmara(p);
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await p.click("Save note");
  expectAmara(p);
  await p.clickIcon();
  expectAmara(p);
  expect(named(p)).toEqual([undefined, AMARA_ID, AMARA_ID, AMARA_ID, AMARA_ID]);
});

it("they arrive as before: dimmed, the seal closing, then rising in", async () => {
  const { p, land } = await adding(AMARA, nameOnly);
  expect(sealed()).toBe(false);
  const answer = p.hold("POST /resolve");
  await land();
  expect(sealed()).toBe(true);
  expect(p.button("Adding Amara…").closest<HTMLElement>("[style]")!.style.opacity).toBe("0.6");
  expect(p.text()).not.toContain(SUMMARY);
  await answer();
  expectAmara(p);
  expect(dimmed(p)).toBe(false);
  expect(rising()).toBe(true);
});

it("if the re-read after adding fails, the person just saved is shown", async () => {
  const { p, api, land } = await adding(AMARA, nameOnly);
  const back = api["POST /resolve"];
  const fail = failing(api);
  await land();
  expect(p.button("Adding Amara…").disabled).toBe(true);
  await fail();
  expectAmara(p);
  expect(dimmed(p)).toBe(false);
  expect(sealed() && rising()).toBe(true);
  // And from there on they are like anyone else on screen.
  api["POST /resolve"] = back;
  await p.click("Refresh");
  expectAmara(p);
  expect(named(p).at(-1)).toBe(AMARA_ID);
});

it("a reminder finished on someone shown that way stays gone", async () => {
  const DUE = "2026-12-20T09:00:00.000Z";
  const { p, api, land } = await adding(AMARA, (landed) => {
    const server = nameOnly(landed);
    return {
      ...server,
      "POST /contacts": async (body) => {
        const saved = (await server["POST /contacts"](body)) as SaveContactResponse;
        const openReminders = [{ id: "reminder-1", title: "Follow up with Amara", dueDate: DUE }];
        return { ...saved, contact: { ...saved.contact, nextFollowUpAt: DUE, isFollowUpOverdue: true, openReminders } };
      },
    };
  });
  api["POST /resolve"] = offline;
  await land();
  expect(p.text()).toContain("You were due to follow up");
  await p.click("Done");
  expect(p.text()).toContain("Marked done");
  expect(p.text()).not.toContain("You were due to follow up");
});

it("clicking the icon while they are looked up shows them too, even if Orbit is then out of reach", async () => {
  const { p, api, land } = await adding(AMARA, nameOnly);
  const answer = p.hold("POST /resolve");
  await land();
  api["POST /resolve"] = offline;
  await p.clickIcon();
  await answer();
  expect(p.text()).toContain(SUMMARY);
  expect(p.text()).toContain("Orbit can't be reached — showing what it had");
  expect(p.text()).not.toContain("to your orbit");
});

it("so does a save that lands while the page is being read again", async () => {
  const { p, land } = await adding(AMARA, nameOnly);
  let finish = (_: ExtractorBundle) => {};
  p.browser.runExtractor = () => new Promise((resolve) => (finish = resolve));
  await p.clickIcon();
  await land();
  await act(async () => finish({ page: structuredClone(AMARA.page) }));
  expectAmara(p);
});

it("but nothing typed on a form read again meanwhile is lost by asking again", async () => {
  const { p, api, land } = await adding(AMARA, nameOnly);
  const back = api["POST /resolve"];
  const fail = failing(api);
  await p.clickIcon();
  await fail(); // the form is a new one now, while she is still being saved
  await p.type(HOW_MET, "Met at a conference");
  api["POST /resolve"] = back;
  const answer = p.hold("POST /resolve");
  await p.click("Try again");
  await land();
  await answer();
  expect(p.field(HOW_MET).value).toBe("Met at a conference");
  expect(p.text()).toContain(ALREADY_ADDED);
});

it("a different person at the same address is looked up afresh", async () => {
  const { p, api, land } = await adding(AMARA, nameOnly);
  await land();
  await p.moveTo(BEN_THERE);
  await p.clickIcon();
  expectBen(p);
  expect(named(p).at(-1)).toBeUndefined();
  expect(sealed()).toBe(false); // that was drawn for Amara

  api["POST /resolve"] = offline;
  await p.moveTo(AMARA);
  await p.clickIcon();
  expect(p.text()).toContain("wasn't looked up. Check your connection");
  expect(p.text()).not.toContain("Ben");
});

it("and a save that lands beside them changes nothing", async () => {
  const { p, api, land } = await adding(AMARA, nameOnly);
  await p.moveTo(BEN_THERE);
  await p.clickIcon();
  const answer = p.hold("POST /resolve");
  await land();
  expectBen(p); // the button would be disabled if the form were dimmed
  expect(sealed()).toBe(false);
  await answer();
  expectBen(p);
  expect(named(p)).not.toContain(AMARA_ID);

  api["POST /resolve"] = offline;
  await p.clickIcon();
  expect(p.text()).not.toContain("Amara");
});

it("nor while they are still being looked up, there or at an address of their own", async () => {
  for (const next of [BEN_THERE, BEN]) {
    const { p, land } = await adding(AMARA, nameOnly);
    await p.moveTo(next);
    const answer = p.hold("POST /resolve");
    await p.clickIcon();
    await land();
    await answer();
    expectBen(p);
    expect(named(p)).not.toContain(AMARA_ID);
  }
});

it("nor does a follow-up saved about Amara then", async () => {
  const { p, land } = await adding(AMARA, nameOnly);
  await land();
  await p.click("Follow up");
  const release = p.hold("POST /follow-ups");
  await p.click("1 week");
  await p.moveTo(BEN_THERE);
  const answer = p.hold("POST /resolve");
  await p.clickIcon();
  await release();
  await answer();
  expectBen(p);
  expect(named(p).slice(2)).toEqual([undefined]); // Ben's own lookup, and none for Amara
});

it("nor when the panel can't look that person up", async () => {
  const { p, api, land } = await adding(AMARA, nameOnly);
  await p.moveTo(BEN_THERE);
  await p.clickIcon();
  api["POST /resolve"] = offline;
  await land();
  expectBen(p);
});

it("a page that names no one is still about whoever it was, when it is read again", async () => {
  const nameless = { ...AMARA, page: { ...AMARA.page!, identity: { ...AMARA.page!.identity, name: null } } };
  const p = await mountPanel({ tab: nameless, api: SERVER });
  await p.click("Refresh");
  await p.clickIcon();
  expect(named(p)).toEqual([undefined, AMARA_ID, AMARA_ID]);
});

it("so is one whose name is only written another way", async () => {
  const { p, api, land } = await adding(AMARA, nameOnly);
  await land();
  await p.moveTo(renamed("Amara  Osei"));
  await p.clickIcon();
  expectAmara(p);

  api["POST /resolve"] = offline;
  await p.moveTo(AMARA);
  await p.clickIcon();
  expect(p.text()).toContain("Orbit can't be reached — showing what it had");
  expect(p.text()).toContain(SUMMARY);
});

it("and a save that lands after such a read shows them, even if they can't be looked up", async () => {
  const { p, api, land } = await adding(AMARA, nameOnly);
  await p.moveTo(renamed("Amara  Osei"));
  await p.clickIcon();
  const fail = failing(api);
  await land();
  expect(p.button("Adding Amara…").disabled).toBe(true);
  await fail();
  expectAmara(p);
});

it("someone added from X is saved without the count of unread things in the tab's title", async () => {
  document.title = "(3) Amara Osei (@amara) / X";
  const url = "https://x.com/amara";
  const { p, land } = await adding({ id: 1, url, page: xAdapter.extract(new URL(url)) });
  await land();
  expect(p.requests.find((r) => r.route === "POST /contacts")?.body).toMatchObject({
    page: { identity: { name: { value: "Amara Osei" } } },
    fields: { fullName: "Amara Osei" },
  });
});

it("a save that lands after signing out leaves no one behind for the next account", async () => {
  const { p, api, land } = await adding(AMARA, nameOnly);
  api["POST /resolve"] = () => {
    throw new ApiError(401, "unauthorized", "Sign in to Orbit.");
  };
  await p.setSignedIn(false);
  await land();
  expect(p.text()).toContain("Sign in to use Orbit here");
  api["POST /resolve"] = offline;
  await p.setSignedIn(true);
  expect(p.text()).toContain("wasn't looked up. Check your connection");
  expect(p.text()).not.toContain(SUMMARY);
  expect(named(p)).not.toContain(AMARA_ID);
});

/* -------------------------------------------------------------------------- */
/* Someone else signs in while a save is on its way                           */
/* -------------------------------------------------------------------------- */

/** By way of the signed-out screen, and straight from one account to the other. */
const WAYS = [[null, "user-b"], ["user-b"]];
const expectNothingOfAmaras = (p: TestPanel) => {
  expect(p.text()).not.toContain(SUMMARY);
  expect(p.text()).not.toContain("Adding");
  expect(sealed()).toBe(false);
  expect(named(p)).not.toContain(AMARA_ID);
};

it("a save that lands once someone else has signed in shows them nothing", async () => {
  for (const way of WAYS) {
    const { p, api, land } = await adding(AMARA, nameOnly);
    for (const user of way) await p.signInAs(user);
    const fail = failing(api);
    await land();
    expectNothingOfAmaras(p);
    await fail();
    expectNothingOfAmaras(p);
    await p.clickIcon();
    await fail();
    expectNothingOfAmaras(p);
  }
});

it("nor while their own first lookup is still on its way", async () => {
  for (const way of WAYS) {
    const { p, land } = await adding(AMARA, nameOnly);
    const answer = p.hold("POST /resolve");
    for (const user of way) await p.signInAs(user);
    await land();
    expectNothingOfAmaras(p);
    await answer();
    expectNothingOfAmaras(p);
  }
});

it("but what was typed and is now saved no longer holds their own view up", async () => {
  const p = await mountPanel({ tab: AMARA, api: nameOnly() });
  await p.type(HOW_MET, "Met at a conference");
  const release = p.hold("POST /contacts");
  await p.click("Add Amara to your orbit");
  await p.signInAs("user-b");
  expect(p.field(HOW_MET).value).toBe("Met at a conference");
  await release();
  expect(p.text()).not.toContain("Met at a conference");
  expect(p.text()).toContain("Is this someone you know?"); // all this server ever says of a name
  expectNothingOfAmaras(p);
});

it("nor does an answer to the last account's Refresh, once the next one has discarded their note", async () => {
  for (const way of WAYS) {
    const api = { ...SERVER };
    const p = await mountPanel({ tab: AMARA, api });
    await p.click("Note");
    await p.type(NOTE, "Owes me the RFC");
    const answer = p.hold("POST /resolve");
    await p.click("Refresh");
    for (const user of way) await p.signInAs(user);
    const { activeTab } = p.browser;
    let findTab = () => {};
    p.browser.activeTab = () => new Promise((resolve) => (findTab = () => resolve(activeTab())));
    await p.click("Discard");
    await answer(); // before the panel has found the tab to read for them
    p.browser.activeTab = activeTab;
    api["POST /resolve"] = offline;
    await act(async () => findTab());
    expect(p.text()).toContain("wasn't looked up. Check your connection");
    expect(p.text()).not.toContain(SUMMARY);
  }
});

/** "Add as new" over a guess, something typed, and Add pressed. Saved, but the answer waits for `release`. */
const addingAsNew = async () => {
  const api = guessing(nameOnly)();
  const p = await mountPanel({ tab: AMARA, api });
  await p.click(ADD_AS_NEW);
  await p.type(HOW_MET, "Met at a conference");
  const release = p.hold("POST /contacts");
  await p.click("Add Amara to your orbit");
  return { p, api, release };
};

it('nor does "add as new" keep the form up over someone the next account already has', async () => {
  for (const way of WAYS) {
    const { p, api, release } = await addingAsNew();
    for (const user of way) await p.signInAs(user);
    api["POST /resolve"] = SERVER["POST /resolve"];
    await release();
    expectAmara(p); // their own record of her
    expect(sealed()).toBe(false);
  }
});

it("or over someone Orbit only guesses at for them", async () => {
  for (const way of WAYS) {
    const { p, release } = await addingAsNew();
    for (const user of way) await p.signInAs(user);
    expect(p.field(HOW_MET).value).toBe("Met at a conference"); // not saved yet, as far as anyone knows
    await release();
    expect(p.button(ADD_AS_NEW).disabled).toBe(false);
    expect(p.text()).not.toContain("to your orbit");
    expectNothingOfAmaras(p);
  }
});

it("or over the person just added, when the same account signs in again", async () => {
  const { p, api, release } = await addingAsNew();
  const back = api["POST /resolve"];
  api["POST /resolve"] = () => {
    throw new ApiError(401, "unauthorized", "Sign in to Orbit.");
  };
  await p.setSignedIn(false);
  await release();
  expect(p.text()).toContain("Sign in to use Orbit here");
  api["POST /resolve"] = back;
  await p.setSignedIn(true);
  expect(p.button(ADD_AS_NEW).disabled).toBe(false);
  expect(p.text()).not.toContain("to your orbit");
});

it('but "add as new" chosen by the next account stays, with what they typed', async () => {
  for (const way of WAYS) {
    const { p, land } = await adding(AMARA, guessing(nameOnly));
    for (const user of way) await p.signInAs(user);
    await p.click(ADD_AS_NEW);
    await p.type(HOW_MET, "Sat next to me");
    await land();
    expect(p.field(HOW_MET).value).toBe("Sat next to me");
    expect(p.button("Add Amara to your orbit").disabled).toBe(false);
    expect(p.text()).not.toContain("isn't saved yet");
    expectNothingOfAmaras(p);
  }
});

it("a note that outlives an account leaves the seal open for the next one", async () => {
  for (const way of WAYS) {
    const { p, api, land } = await adding(AMARA, nameOnly);
    await land();
    await p.click("Note");
    await p.type(NOTE, "Owes me the RFC");
    for (const user of way) await p.signInAs(user);
    const fail = failing(api);
    await p.click("Discard");
    expect(p.text()).toContain("Amara Osei"); // the page is read, and the lookup is on its way
    expect(sealed()).toBe(false);
    await fail();
    expect(p.text()).toContain("wasn't looked up. Check your connection");
    expect(sealed()).toBe(false);
  }
});

it("a seal is open again for the next account, and once the person is no longer in Orbit", async () => {
  for (const way of [...WAYS, []]) {
    const { p, api, land } = await adding(AMARA, nameOnly);
    await land();
    expect(sealed()).toBe(true);
    api["POST /resolve"] = beforeAdding()["POST /resolve"]; // it knows no Amara
    for (const user of way) await p.signInAs(user);
    if (way.length === 0) await p.click("Refresh");
    expect(p.text()).toContain("Amara is new to your orbit");
    expect(sealed()).toBe(false);
  }
});

/* -------------------------------------------------------------------------- */
/* A save that lands on an add form being typed in again                      */
/* -------------------------------------------------------------------------- */

/** Added, then read again while that is saved, and something typed in the form that came back. */
const typedAgain = async (server = nameOnly) => {
  const panel = await adding(AMARA, server);
  const answer = panel.p.hold("POST /resolve");
  await panel.p.clickIcon();
  await answer(); // a new form, while she is still being saved
  await panel.p.type(HOW_MET, "Met at a conference");
  return panel;
};
const expectHeld = (p: TestPanel) => {
  expect(p.field(HOW_MET).value).toBe("Met at a conference");
  expect(p.text()).toContain(ALREADY_ADDED);
  expect(p.text()).not.toContain("new to your orbit");
  expect(p.button("Add Amara to your orbit").disabled).toBe(true);
  expect(sealed()).toBe(false);
  expect(document.querySelector("header .border-solid")?.className).toContain("gold");
};

it.each([
  ["on a page that shows no one Orbit knows", nameOnly],
  ['on one where "add as new" was chosen over a guess', guessing(nameOnly)],
])("%s, the text stays, says they are already added, and can't add them twice", async (_, server) => {
  const { p, land } = await typedAgain(server);
  await land();
  expectHeld(p);
  await p.click("Add Amara to your orbit");
  expect(asked(p, "POST /contacts")).toBe(1);

  await p.click("Discard");
  expectAmara(p);
  await p.moveTo(BEN);
  expectBen(p); // nothing holds the panel back
});

it("so does text on a form that \"add as new\" keeps up over the person themselves", async () => {
  const p = await mountPanel({ tab: AMARA, api: guessing(beforeAdding)() });
  await p.click(ADD_AS_NEW);
  const release = p.hold("POST /contacts"); // saved, but the answer is slow
  await p.click("Add Amara to your orbit");
  const answer = p.hold("POST /resolve");
  await p.clickIcon();
  await answer();
  await p.type(HOW_MET, "Met at a conference");
  await release();
  expectHeld(p);
  await p.click("Discard");
  expectAmara(p);
});

it("nor does the ring, on the way from there to them, ever say they are new", async () => {
  const { p, land } = await typedAgain();
  await land();
  const { activeTab } = p.browser;
  let found = () => {};
  p.browser.activeTab = () => new Promise((resolve) => (found = () => resolve(activeTab())));
  await p.click("Discard");
  expect(document.querySelector("header .border-dashed")).toBe(null);
  p.browser.activeTab = activeTab;
  await act(async () => found());
  expectAmara(p);
});

it('someone just added over a guess is on screen at once, with no guess and no second "Add"', async () => {
  const { p, land } = await adding(AMARA, guessing(nameOnly));
  const answer = p.hold("POST /resolve");
  await land();
  expect(p.text()).toContain(SUMMARY);
  expect(() => p.button(ADD_AS_NEW)).toThrow();
  expect(p.text()).not.toMatch(/Is this someone you know|new to your orbit/);
  await answer();
  expectAmara(p);
});

it("discarding it shows them even when they can't be looked up", async () => {
  const { p, api, land } = await typedAgain();
  await land();
  api["POST /resolve"] = offline;
  await p.click("Discard");
  expect(p.text()).toContain(SUMMARY);
  expect(p.text()).not.toContain("to your orbit");
});

it("nor can they be added twice once the panel is beside another tab", async () => {
  const { p, land } = await typedAgain();
  await p.moveTo(BEN);
  await land();
  expectHeld(p);
  await p.click("Discard");
  expectBen(p);
});

it("nor by adding anyway, when a second try was refused before the first one landed", async () => {
  const { p, api, land } = await typedAgain();
  api["POST /contacts"] = () => {
    throw new ApiError(409, "duplicate", "Orbit already has someone like this.");
  };
  await p.click("Add Amara to your orbit");
  expect(p.button("Add anyway").disabled).toBe(false);
  await land();
  expectHeld(p);
  expect(p.button("Add anyway").disabled).toBe(true);
});

it("nor is anything of it left for someone else who signs in", async () => {
  const { p, api, land } = await typedAgain();
  await land();
  await p.signInAs("user-b");
  expect(p.field(HOW_MET).value).toBe("Met at a conference");
  expect(p.text()).not.toContain(ALREADY_ADDED);
  api["POST /resolve"] = offline;
  await p.moveTo(BEN);
  await p.moveTo(AMARA);
  await p.moveTo(BEN);
  await p.click("Discard");
  await p.moveTo(AMARA);
  expect(p.text()).toContain("wasn't looked up. Check your connection");
  expect(p.text()).not.toContain(SUMMARY);
});

it("a note on the person themselves is not a form to warn about", async () => {
  const api = beforeAdding();
  const p = await mountPanel({ tab: AMARA, api });
  const release = p.hold("POST /contacts"); // saved, but the answer is slow
  await p.click("Add Amara to your orbit");
  await p.clickIcon();
  await p.click("Note");
  await p.type(NOTE, "Owes me the RFC");
  await release();
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
  expect(p.text()).not.toContain("isn't saved yet");
  await p.click("Save note");
  expect(p.text()).toContain(SUMMARY);

  // Nor later on, when they are removed in Orbit and can be added again.
  api["POST /resolve"] = beforeAdding()["POST /resolve"];
  await p.click("Refresh");
  expect(p.button("Add Amara to your orbit").disabled).toBe(false);
  expect(p.text()).not.toContain("isn't saved yet");
});

it("a second try that lands too shows them, and warns of nothing", async () => {
  const { p, land } = await typedAgain();
  const second = p.hold("POST /contacts");
  await p.click("Add Amara to your orbit");
  await land();
  const answer = p.hold("POST /resolve");
  await second();
  expect(p.button("Adding Amara…").disabled).toBe(true);
  expect(p.text()).not.toContain("isn't saved yet");
  await answer();
  expectAmara(p);
});

it("discarding never shows the guess again on the way", async () => {
  const { p, land } = await typedAgain(guessing(nameOnly));
  await land();
  p.browser.activeTab = () => new Promise(() => {}); // Chrome hasn't said which tab this is yet
  await p.click("Discard");
  expect(p.text()).not.toContain("Is this someone you know?");
});

/* -------------------------------------------------------------------------- */
/* Something typed, and another account signed in                             */
/* -------------------------------------------------------------------------- */

const GEAR = "Panel settings";
const WORDS = "Words of the first account";
/** A tab nobody clicked the icon on: Chrome hides the address. */
const UNCLICKED = { ...NEWS, url: "" };
const saves = (): TestApi => {
  const contact = (SERVER["POST /resolve"]({ page: AMARA.page }) as ResolveResponse).contact!;
  return { ...SERVER, "POST /contacts": (): SaveContactResponse => ({ contact, created: false, warnings: [] }) };
};
/** Everything that counts as unsaved: where it is typed, and how it is saved. */
const HELD = [
  { what: "a note about someone", tab: AMARA, server: saves, open: "Note", field: NOTE, save: "Save note", route: "POST /interactions" },
  { what: "their description", tab: AMARA, server: saves, open: "Edit description", field: DESCRIPTION, save: "Save", route: "POST /contacts" },
  { what: "an add form", tab: AMARA, server: beforeAdding, open: null, field: HOW_MET, save: "Add Amara to your orbit", route: "POST /contacts" },
  { what: "a note on Home", tab: NEWS, server: saves, open: "CPChloe Park", field: NOTE, save: "Save note", route: "POST /interactions" },
  { what: "one beside a tab nobody clicked", tab: UNCLICKED, server: saves, open: "CPChloe Park", field: NOTE, save: "Save note", route: "POST /interactions" },
];
type Held = (typeof HELD)[number];
const holding = async ({ tab, server, open, field }: Held) => {
  const api = server();
  const p = await mountPanel({ tab, api });
  if (open) await p.click(open);
  await p.type(field, WORDS);
  return { p, api };
};
/** The same, begun beside what Orbit had when it could no longer be reached. It can be again after `back()`. */
const heldUnreached = async ({ tab, server, open, field }: Held) => {
  const api = server();
  const p = await mountPanel({ tab, api });
  const resolve = api["POST /resolve"];
  api["POST /resolve"] = offline;
  await p.clickIcon();
  if (open) await p.click(open);
  await p.type(field, WORDS);
  return { p, api, back: () => void (api["POST /resolve"] = resolve) };
};
/** The second account's Orbit, which knows no Amara. What the first one sees comes back with the returned function. */
const asSecond = (api: TestApi) => {
  const first = api["POST /resolve"];
  api["POST /resolve"] = () => SERVER["POST /resolve"]({ page: { url: "" } });
  return () => void (api["POST /resolve"] = first);
};
const values = () => [...document.querySelectorAll<HTMLTextAreaElement>("input, textarea")].map((field) => field.value);
/** Their own answer for the tab, and nothing of what the first account had or did. */
const expectTheirOwn = (tab: Held["tab"]) => {
  expect(seen()).toContain(tab === AMARA ? "Amara is new to your orbit" : "1 thing due today");
  expect(seen()).not.toMatch(/rebuilds billing|Unsaved text|Note added|Note about|Description saved|Adding/);
  expect(values()).not.toContain(WORDS);
};

it.each(HELD)("$what is out of the next account's sight and reach, and just as it was for the first one", async (held) => {
  for (const way of WAYS) {
    const { p, api } = await holding(held);
    const before = seen();
    const box = p.field(held.field);
    const asFirst = asSecond(api);
    for (const user of way) await p.signInAs(user);
    const expectOutOfReach = async () => {
      expect(seen()).toBe(ONLY_OTHERS_TEXT);
      await expect(p.click(held.save)).rejects.toThrow("can't be reached");
      await expect(p.type(held.field, "Words of the second")).rejects.toThrow("can't be reached");
    };
    await expectOutOfReach();
    await p.clickIcon();
    await expectOutOfReach();
    await p.moveTo(BEN);
    await expectOutOfReach();
    await p.click(GEAR);
    expect(seen()).toContain("Test Person");
    expect(seen()).not.toMatch(/Amara|Chloe/);
    await p.click("Back");
    await expectOutOfReach();

    await p.moveTo(held.tab);
    asFirst();
    for (const user of [...way.slice(0, -1), "user-a"]) await p.signInAs(user);
    expect(seen()).toBe(before);
    expect(p.field(held.field)).toBe(box);
    expect(box.value).toBe(WORDS);
    expect(asked(p, held.route)).toBe(0);
    await p.click(held.save);
    expect(asked(p, held.route)).toBe(1);
    expect(JSON.stringify(p.requests.find((r) => r.route === held.route)?.body)).toContain(WORDS);
    expect(values()).not.toContain(WORDS);
  }
});

it("that it is there is said out loud, since it takes the whole screen's place", async () => {
  const { p } = await holding(HELD[0]);
  await p.signInAs("user-b");
  expect(document.querySelector("[role=status]")?.textContent).toContain("Unsaved text from another Orbit account");
});

it.each(HELD)("discarding $what shows the next account an answer of its own", async (held) => {
  for (const way of WAYS) {
    const { p, api } = await holding(held);
    asSecond(api);
    for (const user of way) await p.signInAs(user);
    await p.click("Discard");
    expectTheirOwn(held.tab);
    expect(asked(p, held.route)).toBe(0);
  }
});

it.each(HELD)("$what that was already being saved leaves nothing behind for the next account", async (held) => {
  for (const way of WAYS) {
    const { p, api } = await holding(held);
    const release = p.hold(held.route);
    await p.click(held.save);
    asSecond(api);
    for (const user of way) await p.signInAs(user);
    expect(seen()).toBe(ONLY_OTHERS_TEXT);
    const tab = p.browser.activeTab;
    let found = () => {};
    p.browser.activeTab = () => new Promise((resolve) => (found = () => resolve(tab())));
    await release(); // saved, and Chrome hasn't said yet which tab this is
    expect(seen()).not.toMatch(/rebuilds billing|Unsaved text|Note added|Note about|Description saved|Adding|Words/);
    p.browser.activeTab = tab;
    await act(async () => found());
    expectTheirOwn(held.tab);
  }
});

it("but if that save fails, the text waits for the first one", async () => {
  const { p, api } = await holding(HELD[0]);
  const before = seen();
  let fail = () => {};
  api["POST /interactions"] = () => new Promise((_, reject) => (fail = () => reject(new TypeError("Failed to fetch"))));
  await p.click("Save note");
  await p.signInAs("user-b");
  await act(async () => fail());
  expect(seen()).toBe(ONLY_OTHERS_TEXT);
  await act(async () => void (await vi.advanceTimersByTimeAsync(2000))); // "Couldn't save that" has gone
  await p.signInAs("user-a");
  expect(seen()).toBe(before);
  expect(p.field(NOTE).value).toBe(WORDS);
  expect(p.button("Save note").disabled).toBe(false);
});

it.each<[string, () => Promise<TestPanel>]>([
  [
    "Another page is waiting",
    async () => {
      const p = await typing();
      await p.moveTo(BEN);
      return p;
    },
  ],
  [
    "Already added to Orbit",
    async () => {
      const { p, land } = await typedAgain();
      await land();
      return p;
    },
  ],
  [
    "Changed in Orbit",
    async () => {
      const { p, api } = await holding(HELD[0]);
      api["POST /resolve"] = beforeAdding()["POST /resolve"];
      await p.click("Refresh");
      return p;
    },
  ],
  [
    "Orbit can't be reached — showing what it had",
    async () => {
      const api = { ...SERVER };
      const p = await mountPanel({ tab: AMARA, api });
      api["POST /resolve"] = offline;
      await p.clickIcon();
      await p.click("Note");
      await p.type(NOTE, WORDS);
      return p;
    },
  ],
  [
    "Orbit didn't accept your sign-in. Orbit answered: “This Orbit account is suspended.”",
    async () => {
      const { p, api, back } = await heldUnreached(HELD[0]);
      api["POST /resolve"] = FAILURES[0].answer;
      await p.click("Try again");
      back();
      return p;
    },
  ],
])('"%s" is about the first account\'s screen, and goes and comes back with it', async (strip, open) => {
  for (const way of WAYS) {
    const p = await open();
    const before = seen();
    expect(before).toContain(strip);
    for (const user of way) await p.signInAs(user);
    expect(seen()).toBe(ONLY_OTHERS_TEXT);
    for (const user of [...way.slice(0, -1), "user-a"]) await p.signInAs(user);
    expect(seen()).toBe(before);
  }
});

it.each(
  HELD.filter(({ tab }) => tab !== UNCLICKED).flatMap((held) => FAILURES.map((failure) => ({ ...held, ...failure })))
)("$what stays when trying again finds that Orbit $does, which is said, and is saved once it answers", async (held) => {
  const { p, api, back } = await heldUnreached(held);
  const box = p.field(held.field);
  const strip = `${held.says}. ${held.words}`;
  const tryAgain = async () => {
    await p.click("Try again");
    expect(p.field(held.field)).toBe(box);
    expect(box.value).toBe(WORDS);
  };
  api["POST /resolve"] = held.answer;
  for (let press = 0; press < 2; press++) {
    await tryAgain();
    expect(p.text()).toContain(strip);
    expect(p.text()).not.toContain("can't be reached");
  }
  api["POST /resolve"] = offline;
  await tryAgain();
  expect(p.text()).toContain("Orbit can't be reached — showing what it had");
  expect(p.text()).not.toContain(strip);
  api["POST /resolve"] = held.answer;
  await tryAgain();
  expect(p.text()).toContain(strip);
  back();
  await tryAgain();
  expect(p.text()).not.toMatch(/Try again|didn't accept|couldn't check|can't be reached/);
  await p.click(held.save);
  expect(JSON.stringify(p.requests.find((r) => r.route === held.route)?.body)).toContain(WORDS);
  expect(values()).not.toContain(WORDS);
});

it.each(FAILURES)("and once it is cancelled the panel ends where it would have without it, when Orbit $does", async (failure) => {
  const { p, api } = await heldUnreached(HELD[0]);
  api["POST /resolve"] = failure.answer;
  await p.click("Try again");
  const tab = p.browser.activeTab;
  let found = () => {};
  p.browser.activeTab = () => new Promise((resolve) => (found = () => resolve(tab())));
  await p.click("Cancel"); // and Chrome hasn't said yet which tab this is
  expect(p.text()).not.toMatch(/didn't accept|couldn't check|can't be reached/);
  p.browser.activeTab = tab;
  await act(async () => found());
  expect(p.text()).toContain(failure.says);
  expect(p.text()).toContain(failure.words);
  expect(p.text()).not.toMatch(/rebuilds billing|showing what it had/);
});

it("nor does Settings say someone is signed in whom Orbit has just refused, before it has asked again", async () => {
  const { p, api } = await heldUnreached(HELD[0]);
  api["POST /resolve"] = FAILURES[0].answer;
  await p.click("Try again");
  p.hold("GET /me");
  await p.click(GEAR);
  expect(seen()).toContain(FAILURES[0].words);
  expect(seen()).not.toContain("Test Person");
});

it("a note saved once Orbit has answered again leaves them on screen, like any other", async () => {
  const { p, api, back } = await heldUnreached(HELD[0]);
  api["POST /resolve"] = FAILURES[1].answer;
  await p.click("Try again");
  back();
  await p.click("Try again");
  const read = asked(p, "POST /resolve");
  await p.click("Save note");
  expect(p.text()).toContain("Note added");
  expect(p.text()).toContain(SUMMARY);
  expect(asked(p, "POST /resolve")).toBe(read + 1); // for the note, and no other
});

it.each(FAILURES)("a read after a save says nothing when Orbit $does, whatever was wrong when the save began", async ({ answer }) => {
  const { p, api, back } = await heldUnreached(HELD[0]);
  const release = p.hold("POST /interactions");
  await p.click("Save note");
  back();
  await p.click("Try again");
  api["POST /resolve"] = answer;
  await release();
  expect(p.text()).toContain("Note added");
  expect(p.text()).toContain(SUMMARY);
  expect(p.text()).not.toMatch(/Try again|didn't accept|couldn't check|can't be reached/);
});

it.each([
  ["", holding],
  [", even after a read that failed", heldUnreached],
])("trying again in Settings asks who the next account is, and nothing about the first one's page%s", async (_, begin) => {
  const { p, api } = await begin(HELD[0]);
  const before = seen();
  api["GET /me"] = FAILURES[0].answer;
  await p.signInAs("user-b");
  await p.click(GEAR);
  expect(seen()).toContain(FAILURES[0].words);
  const sent = p.requests.length;
  api["GET /me"] = SERVER["GET /me"];
  await p.click("Try again");
  expect(p.requests.slice(sent).map(({ route, by }) => [route, by])).toEqual([["GET /me", "user-b"]]);
  expect(seen()).toContain("Test Person");
  await p.click("Back");
  expect(seen()).toBe(ONLY_OTHERS_TEXT);

  await p.signInAs("user-a");
  expect(seen()).toBe(before);
  api["POST /resolve"] = SERVER["POST /resolve"];
  const read = asked(p, "POST /resolve");
  await p.click("Cancel");
  expect(asked(p, "POST /resolve")).toBe(read + 1); // the read still owed
  expect(p.text()).toContain(SUMMARY);
  expect(p.requests.filter(({ route, by }) => route === "POST /resolve" && by !== "user-a")).toEqual([]);
});

it("someone already added is still shown when the first account discards the form they were added with", async () => {
  const { p, land } = await typedAgain();
  await land();
  for (const user of [null, "user-b", null, "user-a"]) await p.signInAs(user);
  expectHeld(p);
  await p.click("Discard");
  expectAmara(p);
});

it("while Clerk doesn't know who is signed in, the text stays up and nothing is said", async () => {
  const p = await typing();
  const before = seen();
  await p.signInAs(undefined);
  expect(seen()).toBe(before);
  await p.signInAs("user-a");
  expect(seen()).toBe(before);
});

it("with nobody signed in after the second account, the first one's text is up again, waiting for a sign-in", async () => {
  const p = await typing();
  for (const user of ["user-b", null]) await p.signInAs(user);
  expect(seen()).toContain("Signed out — sign in, then click the Orbit icon again to save this");
  expect(seen()).toContain("Note on Amara");
  expect(seen()).not.toContain("Unsaved text");
});

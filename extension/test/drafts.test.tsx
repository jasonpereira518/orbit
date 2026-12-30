// @vitest-environment happy-dom
import { act } from "react";
import { expect, it } from "vitest";
import type { MeResponse, ResolveResponse, SaveContactResponse, StartersRequest, StartersResponse } from "@contract";
import type { ExtractorBundle } from "@/lib/browser";
import { AMARA, AMARA_ID, BEN, mountPanel, NEWS, SERVER, typing, type TestApi, type TestPanel } from "./helpers/panel";

const NOTE = "What happened?";
const DESCRIPTION = "Who is this, and what should you remember about them?";
const HOW_MET = "Where does this person fit?";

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
const adding = async (tab = AMARA) => {
  let landed = () => {};
  const p = await mountPanel({ tab, api: beforeAdding(new Promise((resolve) => (landed = resolve))) });
  await p.click("Add Amara to your orbit");
  return { p, land: () => act(async () => landed()) };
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
  expect(p.text()).not.toContain("New to your orbit");
});

it("nor when the icon is clicked meanwhile", async () => {
  const { p, land } = await adding();
  await p.clickIcon();
  await land();
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("New to your orbit");
});

it("nor when that click's older answer arrives last", async () => {
  const { p, land } = await adding();
  const older = p.hold("POST /resolve"); // asked before she was saved
  await p.clickIcon();
  await land();
  await older();
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("New to your orbit");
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
  expect(p.text()).toContain("Follow-up was due");
  await act(async () => landed());
  expect(p.text()).toContain("Amara rebuilds billing systems.");
  expect(p.text()).not.toContain("Follow-up was due");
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

it("nothing else on the screen clears a half-typed note", async () => {
  const api = { ...SERVER };
  const resolve = SERVER["POST /resolve"];
  const starter = { id: "s1", text: "How is the move going?", kind: "opener", basis: "They moved", source: "heuristic" };
  api["POST /resolve"] = (body) => ({ ...(resolve(body) as ResolveResponse), startersSeed: [starter] });
  const p = await mountPanel({ tab: AMARA, api });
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
  expect(p.text()).not.toContain("Offline");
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
  expect(p.text()).not.toContain("Offline");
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
  expect(p.text()).toContain("Offline — showing what Orbit had");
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
  expect(p.text()).not.toContain("Offline");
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
  expect(p.text()).not.toContain("Offline");
  expect(p.field(NOTE).value).toBe("Owes me the RFC");
});

it("the signed-out screen waits until the note is dealt with", async () => {
  const p = await typing();
  await p.setSignedIn(false);
  expect(p.text()).not.toContain("Orbit isn't signed in");
  await p.click("Cancel");
  expect(p.text()).toContain("Orbit isn't signed in");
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

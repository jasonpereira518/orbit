/**
 * Which screen the panel shows. Each case is a rung of the old if-ladder whose
 * position mattered, now written down.
 */
import { describe, expect, it } from "vitest";
import { deriveRoute, type RouteInput } from "@/panel/state/route";

const ready: RouteInput = {
  phase: "ready",
  pageError: null,
  pageErrorReason: null,
  resolving: false,
  hasPage: true,
  pageIsPerson: true,
  pageKind: null,
  status: "none",
  hasContact: false,
  candidateCount: 0,
  forceCreate: false,
  staleOffline: false,
};
const route = (over: Partial<RouteInput>) => deriveRoute({ ...ready, ...over });

describe("deriveRoute", () => {
  it("a stranger's profile is a capture", () => {
    expect(route({}).name).toBe("new");
  });

  it("someone you know is the known view", () => {
    expect(route({ status: "confident", hasContact: true }).name).toBe("known");
  });

  it('"add as new" outranks a known match', () => {
    expect(route({ status: "confident", hasContact: true, forceCreate: true }).name).toBe("new");
  });

  it("an ambiguous match asks, unless the user already chose 'add as new'", () => {
    expect(route({ status: "ambiguous", candidateCount: 2 }).name).toBe("ambiguous");
    expect(route({ status: "ambiguous", candidateCount: 2, forceCreate: true }).name).toBe("new");
  });

  it("an ambiguous status with no candidates falls back to capture", () => {
    expect(route({ status: "ambiguous", candidateCount: 0 }).name).toBe("new");
  });

  describe("the three old dead ends are all Home", () => {
    it("an unclicked tab", () => {
      expect(route({ phase: "needs-permission", hasPage: false, status: null })).toEqual({
        name: "home",
        reason: "no-grant",
        detail: null,
        lostAccess: false,
      });
    });

    it("an unreadable page, carrying why", () => {
      const r = route({
        phase: "unsupported",
        pageError: "Orbit can't read browser pages.",
        pageErrorReason: "restricted",
        hasPage: false,
        status: null,
      });
      expect(r).toEqual({
        name: "home",
        reason: "unreadable",
        detail: "Orbit can't read browser pages.",
        lostAccess: false,
      });
    });

    it("a page that reloaded under the extension says so", () => {
      const r = route({ phase: "unsupported", pageErrorReason: "injection-failed", hasPage: false });
      expect(r.name === "home" && r.lostAccess).toBe(true);
    });

    it("a page about nobody", () => {
      expect(route({ pageIsPerson: false, status: "none" })).toMatchObject({ name: "home", reason: "no-person" });
    });
  });

  it("a non-person page that DOES match someone is still that person", () => {
    // A company page can resolve (e.g. via a link); only a miss becomes Home.
    expect(route({ pageIsPerson: false, status: "confident", hasContact: true }).name).toBe("known");
  });

  it("signed-out outranks everything", () => {
    expect(route({ phase: "signed-out", hasContact: true, status: "confident" }).name).toBe("signed-out");
    expect(route({ phase: "signed-out", pageKind: "roster" }).name).toBe("signed-out");
  });

  it("a real failure with no data is the error view…", () => {
    expect(route({ phase: "error", status: null }).name).toBe("error");
  });

  it("…but offline with this page's last record shows that record", () => {
    expect(
      route({ phase: "error", staleOffline: true, status: "confident", hasContact: true }).name
    ).toBe("known");
  });

  it("is loading until there is both a page and an answer", () => {
    expect(route({ resolving: true }).name).toBe("loading");
    expect(route({ status: null }).name).toBe("loading");
    expect(route({ hasPage: false }).name).toBe("loading");
  });

  it("a guest list shows before the lookup finishes", () =>
    expect(route({ pageKind: "roster", resolving: true, status: null }).name).toBe("roster"));

  it("so does the connections page", () =>
    expect(route({ pageKind: "connections", resolving: true, status: null }).name).toBe("connections"));

  it("a feed is the scan screen, not Home", () =>
    expect(route({ pageKind: "scan", pageIsPerson: false }).name).toBe("scan"));

  it("and loads like any other page first", () =>
    expect(route({ pageKind: "scan", pageIsPerson: false, resolving: true }).name).toBe("loading"));

  it("someone's activity page is still that person", () =>
    expect(route({ pageKind: "scan", pageIsPerson: true, status: "confident", hasContact: true }).name).toBe("known"));

  it("a real failure outranks a guest list", () =>
    expect(route({ phase: "error", pageKind: "roster" }).name).toBe("error"));
});

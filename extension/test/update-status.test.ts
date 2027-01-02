import { afterEach, describe, expect, it, vi } from "vitest";
import { chromeBrowser } from "@/lib/browser";
import { isOutdated, updateOutcomeCopy } from "@/panel/state/update-status";

describe("isOutdated", () => {
  it("is false when the server speaks the version this build was made for", () => {
    expect(isOutdated(1, 1)).toBe(false);
  });

  it("is true when the server has moved ahead", () => {
    expect(isOutdated(2, 1)).toBe(true);
  });

  it("is false when this build is AHEAD of the server", () => {
    // Happens during a deploy: the Web Store shipped the new panel before the
    // server rolled out. Nagging the user to "update" would be wrong — they
    // already have the newest thing there is.
    expect(isOutdated(1, 2)).toBe(false);
  });

  it("does not guess from a missing version", () => {
    expect(isOutdated(undefined, 1)).toBe(false);
    expect(isOutdated(null, 1)).toBe(false);
  });
});

describe("updateOutcomeCopy", () => {
  it("reloads only when Chrome has an update ready", () => {
    expect(updateOutcomeCopy("update_available").reload).toBe(true);
    for (const outcome of ["no_update", "throttled", "unsupported"] as const) {
      expect(updateOutcomeCopy(outcome).reload).toBe(false);
    }
  });

  it("tells someone who loaded Orbit from a folder what to do, in plain words", () => {
    const { message } = updateOutcomeCopy("unsupported");
    for (const part of ["newer version", "chrome://extensions", "reload arrow", "folder"]) {
      expect(message).toContain(part);
    }
    expect(message).not.toMatch(/unpacked|build/i);
  });
});

describe("asking Chrome for the update", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** Chrome 159 says "no_update" about a copy loaded from a folder too. It doesn't refuse to check. */
  const asked = (manifest: { update_url?: string }, requestUpdateCheck = async () => ({ status: "no_update" })) => {
    vi.stubGlobal("chrome", { runtime: { getManifest: () => manifest, requestUpdateCheck } });
    return chromeBrowser.requestUpdateCheck();
  };

  it("a copy from a folder has no store to update from, whatever Chrome answers", async () => {
    expect(await asked({})).toBe("unsupported");
  });

  const FROM_STORE = { update_url: "https://clients2.google.com/service/update2/crx" };
  it("a copy from the Web Store gets Chrome's answer", async () => {
    expect(await asked(FROM_STORE, async () => ({ status: "update_available" }))).toBe("update_available");
  });

  it("and is never told about a folder, even when Chrome can't check", async () => {
    expect(await asked(FROM_STORE, () => Promise.reject(new Error("no")))).toBe("no_update");
  });
});

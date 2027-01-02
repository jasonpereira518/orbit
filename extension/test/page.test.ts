import { afterEach, expect, it, vi } from "vitest";
import type { PageContext } from "@contract";
import { chromeBrowser, installBrowser, type Browser } from "@/lib/browser";
import { readActivePage } from "@/lib/page";
import { createFakeBrowser } from "../dev/fake-browser";

vi.mock("@/lib/env", () => ({ APP_URL: "https://orbit.test" }));

const PAGE = { url: "https://example.com/avery" } as PageContext;
const at = (url: string, over: Partial<Browser> = {}) =>
  installBrowser(createFakeBrowser({ activeTab: async () => ({ id: 1, url }), ...over }));

afterEach(() => installBrowser(chromeBrowser));

it("returns the page and the photos found on it", async () => {
  const avatars = [{ slug: "avery", photoUrl: "https://example.com/a.jpg" }];
  at(PAGE.url, { runExtractor: async () => ({ page: PAGE, linkedinAvatars: avatars }) });
  expect(await readActivePage()).toEqual({ ok: true, page: PAGE, linkedinAvatars: avatars });
});

it("a tab with no visible address was never given to Orbit", async () => {
  at("");
  expect(await readActivePage()).toMatchObject({ ok: false, reason: "no-permission" });
});

it.each(["chrome://extensions", "chrome-extension://abcdef/options.html"])("says why %s can't be read", async (url) => {
  at(url);
  expect(await readActivePage()).toMatchObject({
    ok: false,
    reason: "restricted",
    message: "Orbit can't read browser pages.",
  });
});

it("never reads Orbit's own pages", async () => {
  const runExtractor = vi.fn(async () => ({ page: PAGE }));
  at("https://orbit.test/contacts/1", { runExtractor });
  expect(await readActivePage()).toEqual({
    ok: false,
    reason: "restricted",
    message: "Orbit doesn't read its own pages.",
  });
  expect(runExtractor).not.toHaveBeenCalled();
});

it("an address that only starts like Orbit's is read like any other", async () => {
  at("https://orbit.test.example.com/avery", { runExtractor: async () => ({ page: PAGE }) });
  expect(await readActivePage()).toMatchObject({ ok: true, page: PAGE });
});

it("an extractor that returns nothing asks for another click", async () => {
  at(PAGE.url, { runExtractor: async () => undefined });
  expect(await readActivePage()).toMatchObject({ ok: false, reason: "injection-failed" });
});

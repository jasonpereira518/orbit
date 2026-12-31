// @vitest-environment happy-dom
/**
 * The panel opened with no network, with the real Clerk rather than the pretend
 * session of the other tests: what Clerk makes of it, and where it looks for
 * someone's session, are the things in question.
 */
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createFakeBrowser } from "../dev/fake-browser";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  document.body.innerHTML = "";
});

async function openPanel({ key = "pk_test_", onLine = true }) {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_ORBIT_APP_URL", "https://example.com");
  vi.stubEnv("VITE_CLERK_FRONTEND_API", "https://clerk.example.com");
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", `${key}${btoa("clerk.example.com$")}`);
  // Clerk counts an automated browser as an offline one, and happy-dom says it is one.
  vi.stubGlobal("navigator", { onLine, webdriver: false, userAgent: "Chrome/143.0.0.0", language: "en" });
  const event = { addListener() {}, removeListener() {} };
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
  const cookie = vi.fn(async (_: { name: string; url: string }) => null);
  const extension = {
    runtime: { id: "test", getManifest: () => ({ permissions: ["cookies", "storage"], host_permissions: ["https://example.com/*"] }) },
    storage: { local: area, sync: area, onChanged: event },
    cookies: { get: cookie, onChanged: event },
  };
  vi.stubGlobal("chrome", extension);
  vi.stubGlobal("browser", extension);
  const failed = vi.fn(async () => {
    throw new TypeError("Failed to fetch");
  });
  vi.stubGlobal("fetch", failed);
  for (const level of ["error", "warn"] as const) vi.spyOn(console, level).mockImplementation(() => {});

  document.body.innerHTML = '<div id="root"></div>';
  const { installBrowser } = await import("@/lib/browser");
  installBrowser(createFakeBrowser({ activeTab: async () => ({ id: 1, url: "", status: "complete" }) }));
  await act(async () => void (await import("@/panel/main")));
  for (let minute = 0; minute < 3; minute++) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
  }
  return { failed, cookie };
}

it.each([
  ["Clerk's own address on the live site", "pk_live_", { name: "__client", url: "https://clerk.example.com" }],
  ["the app's in development", "pk_test_", { name: "__clerk_db_jwt", url: "https://example.com" }],
])("it looks for your session at %s", async (_, key, asked) => {
  const { cookie } = await openPanel({ key });
  expect(cookie).toHaveBeenCalled();
  for (const [details] of cookie.mock.calls) expect(details).toEqual(asked);
});

// Told by the browser that it is offline, Clerk drops its errors and reports a loaded session
// with nobody in it, about forty seconds in. Told nothing, it never loads.
it.each([
  ["the browser knows", false],
  ["the browser doesn't know", true],
])("offline, and %s: it never says you're signed out", async (_, onLine) => {
  const { failed } = await openPanel({ onLine });
  expect(failed).toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("Sign in");
  expect(document.body.textContent).toContain("Orbit can't be reached.");
});

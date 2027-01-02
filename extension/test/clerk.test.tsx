// @vitest-environment happy-dom
/**
 * The panel with the real Clerk rather than the pretend session of the other
 * tests: what Clerk makes of having no network, where it looks for someone's
 * session, and how it takes up one that began after the panel opened.
 */
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ContactSnapshot, MeResponse, PageContext, ResolveResponse } from "@contract";
import type { Intent } from "@/lib/intents";
import { createFakeBrowser } from "../dev/fake-browser";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  document.body.innerHTML = "";
});

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

type Cookie = { name: string; value: string; domain: string };

async function openPanel({
  key = "pk_test_",
  onLine = true,
  session = () => null,
  fetch = async () => {
    throw new TypeError("Failed to fetch");
  },
  page,
}: {
  key?: string;
  onLine?: boolean;
  /** What the icon was clicked beside. Without it, a tab Orbit can't read. */
  page?: PageContext;
  /** The value of the session cookie in this browser. */
  session?: () => string | null;
  /** Without it, there is no network. */
  fetch?: (url: URL, init: RequestInit) => Promise<Response>;
}) {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_ORBIT_APP_URL", "https://example.com");
  vi.stubEnv("VITE_CLERK_FRONTEND_API", "https://clerk.example.com");
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", `${key}${btoa("clerk.example.com$")}`);
  // Clerk counts an automated browser as an offline one, and happy-dom says it is one.
  vi.stubGlobal("navigator", { onLine, webdriver: false, userAgent: "Chrome/143.0.0.0", language: "en" });
  const event = { addListener() {}, removeListener() {} };
  const heard: ((change: { removed: boolean; cookie: Cookie }) => void)[] = [];
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
  const cookie = vi.fn(async ({ name }: { name: string; url: string }) => {
    const value = session();
    return value && { name, value };
  });
  const extension = {
    runtime: { id: "test", getManifest: () => ({ permissions: ["cookies", "storage"], host_permissions: ["https://example.com/*"] }) },
    storage: { local: area, sync: area, onChanged: event },
    cookies: { get: cookie, onChanged: { ...event, addListener: (listener: (typeof heard)[number]) => void heard.push(listener) } },
  };
  vi.stubGlobal("chrome", extension);
  vi.stubGlobal("browser", extension);
  const asked = vi.fn((url: string | URL, init: RequestInit = {}) => fetch(new URL(url), init));
  vi.stubGlobal("fetch", asked);
  const startOver = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  for (const level of ["error", "warn"] as const) vi.spyOn(console, level).mockImplementation(() => {});

  document.body.innerHTML = '<div id="root"></div>';
  let iconClicked: (intent: Intent) => void = () => {};
  const { installBrowser } = await import("@/lib/browser");
  installBrowser(
    createFakeBrowser({
      activeTab: async () => ({ id: 1, url: page?.url ?? "", status: "complete" }),
      runExtractor: async () => ({ page: structuredClone(page) }),
      onIntent: (listener) => {
        iconClicked = listener;
        return () => {};
      },
    })
  );
  await act(async () => void (await import("@/panel/main")));
  for (let minute = 0; minute < 3; minute++) await pass(60_000);
  return {
    asked,
    cookie,
    startOver,
    cookieChanged: async (value: string) => {
      heard.forEach((hear) => hear({ removed: false, cookie: { name: "__client", value, domain: "clerk.example.com" } }));
      await pass(5000);
    },
    clickIcon: async () => {
      iconClicked({ id: crypto.randomUUID(), at: Date.now(), kind: "action", tabId: 1, windowId: 1 });
      await pass(5000);
    },
  };
}

it.each([
  ["Clerk's own address on the live site", "pk_live_", { name: "__client", url: "https://clerk.example.com" }],
  ["the app's in development", "pk_test_", { name: "__clerk_db_jwt", url: "https://example.com" }],
])("it looks for your session at %s", async (_, key, where) => {
  const { cookie } = await openPanel({ key });
  expect(cookie).toHaveBeenCalled();
  for (const [details] of cookie.mock.calls) expect(details).toEqual(where);
});

// Told by the browser that it is offline, Clerk drops its errors and reports a loaded session
// with nobody in it, about forty seconds in. Told nothing, it never loads.
it.each([
  ["the browser knows", false],
  ["the browser doesn't know", true],
])("offline, and %s: it never says you're signed out", async (_, onLine) => {
  const { asked } = await openPanel({ onLine });
  expect(asked).toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("Sign in");
  expect(document.body.textContent).toContain("Orbit can't be reached.");
});

// The pass a call goes out with lasts a minute. After that Clerk has to be asked for another.
it.each([
  ["the browser knows", true],
  ["the browser doesn't know", false],
])("offline since a good read two minutes ago, and %s: a click still ends on what Orbit had", async (_, browserKnows) => {
  const p = await openLive("user-a", AMARA);
  expect(document.body.textContent).toContain("Amara rebuilds billing systems.");
  p.loseNetwork(browserKnows);
  await pass(120_000);
  await p.clickIcon();
  await pass(6000);
  expect(document.body.textContent).toContain("Orbit can't be reached — showing what it had");
  expect(document.body.textContent).toContain("Amara rebuilds billing systems.");
  await pass(180_000); // and however Clerk gives up in the end
  expect(document.body.textContent).toContain("Amara rebuilds billing systems.");
  expect(document.body.textContent).not.toMatch(/clerk/i);
});

// Every call goes the same way, so this holds for the ones a page never makes too.
it.each([
  ["it fails", () => Promise.reject(new Error("Clerk: Network request failed while offline."))],
  ["it never answers", () => new Promise<never>(() => {})],
])("asked for a pass, if %s, a call is an offline one in our own words", async (_, getToken) => {
  vi.useFakeTimers();
  const { createApi } = await import("@/lib/api");
  const api = createApi(getToken);
  const calls = [api.home("UTC"), api.logInteraction({ contactId: "c", rawNotes: "n" }), api.searchContacts("am")];
  const failures = Promise.all(calls.map((call) => call.then(() => null, (error: unknown) => error)));
  await vi.advanceTimersByTimeAsync(10_000);
  for (const failure of await failures) {
    expect(failure).toMatchObject({ code: "offline", message: "Orbit is unreachable." });
  }
  expect(vi.getTimerCount()).toBe(0);
});

it("a call nobody is waiting for any more ends as one, not as being offline", async () => {
  const { createApi } = await import("@/lib/api");
  const gone = new AbortController();
  const call = createApi(async () => {
    gone.abort();
    throw new Error("Clerk: Network request failed while offline.");
  }).searchContacts("am", gone.signal);
  await expect(call).rejects.toMatchObject({ name: "AbortError" });
});

/* -------------------------------------------------------------------------- */
/* Signing in and out in another tab, on the live site                        */
/* -------------------------------------------------------------------------- */

const base64 = (value: unknown) => btoa(JSON.stringify(value));
/** Good for a minute, like Clerk's own. */
const token = (who: string) => {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: who, sid: `sess_${who}`, iat: now, exp: now + 60 };
  return { object: "token", jwt: [base64({ alg: "RS256", typ: "JWT" }), base64(claims), "signature"].join(".") };
};
const sessionOf = (who: string) => ({
  object: "session",
  id: `sess_${who}`,
  status: "active",
  user: { object: "user", id: who, email_addresses: [], phone_numbers: [], web3_wallets: [], external_accounts: [], organization_memberships: [] },
  last_active_token: token(who),
});
const clientOf = (who: string | null) =>
  who && { object: "client", id: `client_${who}`, sessions: [sessionOf(who)], last_active_session_id: `sess_${who}` };
const ENVIRONMENT = {
  object: "environment",
  auth_config: { single_session_mode: true },
  display_config: { instance_environment_type: "production" },
  user_settings: { attributes: {}, social: {}, sign_in: {}, sign_up: {}, password_settings: {}, actions: {} },
};

const CHLOE = { id: "contact-chloe", fullName: "Chloe Park", company: null, title: null, photoUrl: null };
const ME: MeResponse = {
  contractVersion: 1,
  user: { name: "Test Person", email: null, imageUrl: null },
  capabilities: { hasAiKey: false, hasApolloKey: false, aiProvider: "none", radarCaptureLinkedinActivity: false },
  stats: { contactCount: 1, dueFollowUpCount: 0 },
};
const AMARA: PageContext = {
  schemaVersion: 1,
  site: "generic",
  adapterVersion: "test-1",
  kind: "person",
  url: "https://example.org/amara-osei",
  sourceUrl: "https://example.org/amara-osei",
  capturedAt: "2026-12-31T09:00:00.000Z",
  identity: {
    name: { value: "Amara Osei", source: "h1", confidence: "high" },
    headline: null,
    title: null,
    company: null,
    location: null,
    school: null,
    email: null,
    handle: null,
    profileUrl: null,
    photoUrl: null,
  },
  text: { blob: "", truncated: false, charCount: 0, fromSelection: false },
  warnings: [],
};
const KNOWN: Partial<ResolveResponse> = {
  status: "confident",
  contact: {
    id: "contact-amara",
    fullName: "Amara Osei",
    closenessTier: "mid",
    aiSummary: "Amara rebuilds billing systems.",
    keyFacts: [],
    sharedInterests: [],
    opportunities: [],
    openActionItems: [],
    recentInteractions: [],
    openReminders: [],
  } as Partial<ContactSnapshot> as ContactSnapshot,
  candidates: [],
  changes: [],
  startersSeed: [],
};
const ORBIT: Record<string, unknown> = {
  "GET /home": { today: "2026-12-31", dueReminders: [], dueReminderTotal: 0, recentContacts: [CHLOE] },
  "GET /me": ME,
  "POST /resolve": KNOWN,
  "POST /interactions": {},
};

/**
 * The panel beside a tab it can't read, or `page`, with Clerk's servers and Orbit's. `signIn` is
 * what happens in another tab.
 */
async function openLive(who: string | null, page?: PageContext) {
  const orbit: { route: string; who: string | null; body: unknown }[] = [];
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  let network = true;
  let named = true;
  const panel = await openPanel({
    key: "pk_live_",
    page,
    session: () => who && `cookie-${who}`,
    fetch: async (url, init) => {
      if (!network) throw new TypeError("Failed to fetch");
      const bearer = new Headers(init.headers).get("authorization")?.replace("Bearer ", "");
      if (url.hostname === "example.com") {
        const route = `${init.method} ${url.pathname.replace("/api/extension", "")}`;
        const sub = bearer ? JSON.parse(atob(bearer.split(".")[1])).sub : null;
        orbit.push({ route, who: sub, body: init.body ? JSON.parse(String(init.body)) : undefined });
        // Chloe is the first account's, so Orbit refuses her to any other.
        const data = route === "POST /interactions" && sub !== "user-a" ? null : ORBIT[route];
        return data ? answer(200, { ok: true, data }) : answer(500, { ok: false, error: { code: "server_error", message: "" } });
      }
      if (url.pathname.endsWith("/environment")) return answer(200, ENVIRONMENT);
      const known = who && bearer === `cookie-${who}` ? who : null;
      if (url.pathname.endsWith("/client")) {
        const client = clientOf(known);
        return answer(200, { response: client && !named ? { ...client, last_active_session_id: null } : client, client: null });
      }
      if (!known || !url.pathname.includes(`/sess_${known}/`)) return answer(401, { errors: [{ code: "authentication_invalid" }] });
      return url.pathname.endsWith("/tokens")
        ? answer(200, token(known))
        : answer(200, { response: sessionOf(known), client: clientOf(known) });
    },
  });
  const press = async (label: string) => {
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent === label);
    if (!button) throw new Error(`No button "${label}" in: ${document.body.textContent}`);
    button.click();
    await pass(5000);
  };
  return {
    ...panel,
    orbit,
    press,
    signIn: (next: string | null) => void (who = next),
    nameNoSession: () => void (named = false),
    /** The browser doesn't always know it. */
    loseNetwork: (browserKnows: boolean) => {
      network = false;
      vi.stubGlobal("navigator", { ...navigator, onLine: !browserKnows });
    },
  };
}

it.each([
  ["a click on the icon", (p: Awaited<ReturnType<typeof openLive>>) => p.clickIcon()],
  ["I've signed in", (p: Awaited<ReturnType<typeof openLive>>) => p.press("I've signed in")],
])("%s takes up a session that began after the panel opened, without starting over", async (_, look) => {
  const p = await openLive(null);
  await p.press("Sign in to Orbit");
  p.signIn("user-a");
  await look(p);
  expect(document.body.textContent).toContain("Chloe Park");
  expect(document.body.textContent).not.toMatch(/sign in/i);
  expect(p.orbit.filter(({ route }) => route === "GET /home").map(({ who }) => who)).toEqual(["user-a"]);
  expect(p.startOver).not.toHaveBeenCalled();
});

// As Clerk itself does when a panel opens.
it("a session Clerk's server doesn't name as the last active one is found by a click too", async () => {
  const p = await openLive(null);
  p.signIn("user-a");
  p.nameNoSession();
  await p.clickIcon();
  expect(document.body.textContent).toContain("Chloe Park");
  expect(p.startOver).not.toHaveBeenCalled();
});

// Such as the one the sign-in page itself writes, before anyone has signed in there.
it("a change of the session's cookie starts nothing over", async () => {
  const p = await openLive(null);
  await p.press("Sign in to Orbit");
  await p.cookieChanged("cookie-nobody");
  expect(p.startOver).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("I've signed in");
});

it.each([
  ["the same person", "user-a"],
  ["someone else, who never sees it", "user-b"],
])("a half-typed note outlives a sign-out and a sign-in as %s, for its own writer to save", async (_, next) => {
  const p = await openLive("user-a");
  await p.press("CPChloe Park");
  const note = document.querySelector("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "Wants an intro");
  await act(async () => void note.dispatchEvent(new Event("input", { bubbles: true })));

  p.signIn(null);
  await p.cookieChanged("cookie-nobody");
  await pass(60_000); // the pass it holds runs out
  expect(document.body.textContent).toContain("Signed out");
  p.signIn(next);
  await p.cookieChanged(`cookie-${next}`);
  await p.clickIcon();
  expect(document.body.textContent).not.toContain("Signed out");
  expect(document.querySelector("textarea")).toBe(note);
  expect(note.value).toBe("Wants an intro");
  expect(document.body.textContent?.includes("Unsaved text from another Orbit account")).toBe(next !== "user-a");
  expect(note.closest("[hidden]") !== null).toBe(next !== "user-a");
  if (next !== "user-a") {
    p.signIn("user-a");
    await pass(60_000); // as above
    await p.clickIcon();
    expect(document.querySelector("textarea")).toBe(note);
    expect(note.closest("[hidden]")).toBe(null);
  }

  const save = [...document.querySelectorAll("button")].find((b) => b.textContent === "Save note")!;
  await act(async () => save.click());
  expect(document.body.textContent).toContain("Note added for Chloe");
  const saves = p.orbit.filter(({ route }) => route === "POST /interactions");
  expect(saves).toEqual([
    { route: "POST /interactions", who: "user-a", body: { contactId: CHLOE.id, rawNotes: "Wants an intro" } },
  ]);
  expect(document.contains(note)).toBe(false);
  expect(p.startOver).not.toHaveBeenCalled();
});

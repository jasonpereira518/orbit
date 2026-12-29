// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PageContext } from "@contract";
import { chromeBrowser, installBrowser, type ActiveTab, type ExtractorBundle } from "@/lib/browser";
import type { Intent } from "@/lib/intents";
import { usePanel } from "@/panel/state/usePanel";
import { createFakeBrowser } from "../dev/fake-browser";

const session = { isLoaded: true, isSignedIn: true, getToken: async () => null };
vi.mock("@/panel/state/useSession", () => ({ useSession: () => session }));

const AVERY = { id: 1, url: "https://example.com/avery" };
const BLAKE = { id: 2, url: "https://example.com/blake" };
/** Blake's tab before anyone clicked the icon on it: Chrome hides the address. */
const UNCLICKED = { id: 2, url: "" };

const pageAt = (url: string) => ({ url, text: { blob: "" } }) as PageContext;

let tab: ActiveTab;
let readTab: (tabId: number) => Promise<ExtractorBundle>;
let answer: (path: string) => unknown;
let requests: string[];
let onTabChange: () => void;
let onClick: (intent: Intent) => void;
let panel: ReturnType<typeof usePanel>;
let root: Root;

function Probe() {
  panel = usePanel();
  return null;
}
const render = () => act(async () => root.render(<Probe />));

/** Past the quarter second the panel waits for a navigation to settle. */
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(300)));
const moveTo = async (next: ActiveTab) => {
  tab = next;
  onTabChange();
  await settle();
};
const clickIcon = async (next: ActiveTab) => {
  tab = next;
  onClick({ id: crypto.randomUUID(), at: Date.now(), kind: "action", tabId: next.id!, windowId: 1 });
  await settle();
};
const asked = (path: string) => requests.filter((request) => request === path).length;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  session.isSignedIn = true;
  tab = AVERY;
  requests = [];
  readTab = async () => ({ page: pageAt(tab.url!) });
  answer = (path) =>
    path === "/me"
      ? { capabilities: { hasAiKey: false } }
      : { status: "none", contact: null, candidates: [], startersSeed: [] };
  vi.stubGlobal("fetch", async (url: string) => {
    const path = url.split("/api/extension")[1];
    requests.push(path);
    return { json: async () => ({ ok: true, data: await answer(path) }) };
  });
  installBrowser(
    createFakeBrowser({
      activeTab: async () => tab,
      runExtractor: (tabId) => readTab(tabId),
      onTabChange: (listener) => {
        onTabChange = listener;
        return () => {};
      },
      onIntent: (listener) => {
        onClick = listener;
        return () => {};
      },
    })
  );
  root = createRoot(document.createElement("div"));
  await render();
  await settle();
});

afterEach(async () => {
  await act(async () => root.unmount());
  installBrowser(chromeBrowser);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("a tab nobody clicked never keeps the last person", async () => {
  expect(panel.state).toMatchObject({ phase: "ready", page: { url: AVERY.url } });
  await moveTo(UNCLICKED);
  expect(panel.state).toMatchObject({ phase: "needs-permission", page: null, resolved: null });
});

it("a slow read of the last tab never lands on the next one", async () => {
  let finish = (_: ExtractorBundle) => {};
  readTab = () => new Promise((resolve) => (finish = resolve));
  await clickIcon(AVERY);
  await moveTo(UNCLICKED);
  await act(async () => finish({ page: pageAt(AVERY.url) }));
  expect(panel.state).toMatchObject({ phase: "needs-permission", page: null });
});

it("a click reads the tab, and stops asking for one before the server answers", async () => {
  await moveTo(UNCLICKED);
  answer = () => new Promise(() => {});
  await clickIcon(BLAKE);
  expect(panel.state).toMatchObject({ phase: "loading", page: { url: BLAKE.url } });
});

it("a click on the same page reads it again", async () => {
  await clickIcon(AVERY);
  expect(asked("/resolve")).toBe(2);
});

it("asks who you are once while you browse, and again after a sign-out", async () => {
  await moveTo(BLAKE);
  await moveTo(AVERY);
  expect(asked("/resolve")).toBe(3);
  expect(asked("/me")).toBe(1);

  session.isSignedIn = false;
  await render();
  session.isSignedIn = true;
  await render();
  expect(asked("/me")).toBe(2);
});

it("names being offline by its code", async () => {
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("Failed to fetch");
  });
  await moveTo(BLAKE);
  expect(panel.state).toMatchObject({ phase: "error", errorCode: "offline" });
});

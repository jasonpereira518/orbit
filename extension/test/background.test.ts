import { beforeEach, expect, it, vi } from "vitest";
import { INTENT_KEY } from "@/lib/intents";

/** A Chrome event the test can fire, heard by the worker loaded last. */
function event<T>() {
  let heard: (value: T) => unknown = () => {};
  return {
    addListener: (listener: (value: T) => unknown) => void (heard = listener),
    fire: (value: T) => heard(value),
  };
}

/** What a toolbar click did, in order. */
const calls: string[] = [];
const openedUrls: string[] = [];
const localStorageArea: Record<string, unknown> = {};
const sessionArea: Record<string, unknown> = {};
let uninstallUrl = "";

const chromeStub = {
  action: { onClicked: event<{ id?: number; windowId?: number }>() },
  sidePanel: {
    setPanelBehavior: vi.fn(async () => {}),
    open: vi.fn(async () => void calls.push("sidePanel.open")),
  },
  storage: {
    session: {
      set: async (items: Record<string, unknown>) => {
        calls.push("storage.session.set");
        Object.assign(sessionArea, items);
      },
    },
    local: { set: async (items: Record<string, unknown>) => void Object.assign(localStorageArea, items) },
  },
  runtime: {
    getManifest: () => ({ version: "1.2.0" }),
    setUninstallURL: (url: string) => void (uninstallUrl = url),
    onInstalled: event<{ reason: string }>(),
  },
  tabs: { create: ({ url }: { url: string }) => void openedUrls.push(url) },
};

beforeEach(async () => {
  calls.length = 0;
  vi.stubGlobal("chrome", chromeStub);
  // The worker does its setup as it loads, and Vitest forgets recorded calls between tests.
  vi.resetModules();
  await import("@/background/index");
});

it("opens the panel before anything asynchronous", () => {
  chromeStub.action.onClicked.fire({ id: 7, windowId: 3 });
  // Checked with no await: Chrome refuses to open the panel once the click has ended.
  expect(calls).toEqual(["sidePanel.open", "storage.session.set"]);
  expect(chromeStub.sidePanel.setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: false });
});

it("hands the click to the panel in the window it came from", () => {
  chromeStub.action.onClicked.fire({ id: 7, windowId: 3 });
  expect(chromeStub.sidePanel.open).toHaveBeenLastCalledWith({ windowId: 3 });
  expect(sessionArea[INTENT_KEY]).toMatchObject({ kind: "action", tabId: 7, windowId: 3 });
});

it("installing still opens the welcome tab, sets the install marker and the uninstall page", async () => {
  await chromeStub.runtime.onInstalled.fire({ reason: "install" });
  expect(openedUrls[0]).toContain("utm_");
  expect(localStorageArea.orbitInstallPending).toBe(true);
  expect(uninstallUrl).toContain("/api/extension/uninstalled?v=");
});

/**
 * Service worker — deliberately small.
 *
 * MV3 tears these down after ~30s idle, so it holds no state. Clerk runs in the
 * panel (it needs React and the DOM), which means network calls happen there
 * too; the panel is an extension page, so it shares the same trust boundary.
 * There is no alarm, no polling, and no background fetching of anything.
 */
import { INTENT_KEY, type Intent } from "@/lib/intents";

const APP_URL = import.meta.env.VITE_ORBIT_APP_URL ?? "http://localhost:3000";

/**
 * The toolbar click (and its keyboard shortcut, `_execute_action`) is handled
 * HERE rather than by Chrome's built-in "open the panel on click".
 *
 * That built-in is what made every site start behind a grant wall. Measured on
 * Chrome 153 (extension/docs/permission-spike.md): with
 * `openPanelOnActionClick: true` Chrome opens the panel and grants the tab
 * nothing. With it off, the same click fires `onClicked`, Chrome grants
 * `activeTab` for that tab, and `sidePanel.open()` called inside the handler
 * still counts as the user's gesture. So one click opens the panel AND lets it
 * read the page — on any site, with no permission prompt.
 */
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: false })
  .catch((error) => console.error("[orbit] side panel setup failed", error));

chrome.action.onClicked.addListener((tab) => {
  if (tab.windowId === undefined || tab.id === undefined) return;

  // FIRST, and with no await before it: an await ends the user gesture, and
  // Chrome refuses `sidePanel.open()` outside one.
  chrome.sidePanel
    .open({ windowId: tab.windowId })
    .catch((error) => console.error("[orbit] could not open the panel", error));

  // Then tell the panel. If it is already open, this click granted it a tab it
  // has no other way to notice — same tab, often the same URL, no event.
  const intent: Intent = {
    id: crypto.randomUUID(),
    at: Date.now(),
    kind: "action",
    tabId: tab.id,
    windowId: tab.windowId,
  };
  chrome.storage.session
    .set({ [INTENT_KEY]: intent })
    .catch((error) => console.error("[orbit] could not hand off the click", error));
});

const VERSION = chrome.runtime.getManifest().version;

/**
 * Where the browser sends someone who removes the extension: an unauthenticated GET that
 * counts the uninstall by version and nothing else (`/api/extension/uninstalled`, always 204).
 * Registered on every worker start rather than only on install, so an update moves the version
 * in the URL and the registration survives anything that cleared it. Chrome ignores the call
 * for a non-http(s) URL, hence the guard for a malformed dev URL.
 */
function registerUninstallUrl() {
  try {
    const base = APP_URL.replace(/\/$/, "");
    chrome.runtime.setUninstallURL(`${base}/api/extension/uninstalled?v=${encodeURIComponent(VERSION)}`);
  } catch (error) {
    console.error("[orbit] uninstall url setup failed", error);
  }
}
registerUninstallUrl();

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    // The welcome tab is tagged so the install shows up as a channel: the app's first-touch
    // capture reads utm_* from this URL, and the campaign is the build that was installed.
    const params = new URLSearchParams({
      utm_source: "extension",
      utm_medium: "install",
      utm_campaign: VERSION,
    });
    chrome.tabs.create({ url: `${APP_URL.replace(/\/$/, "")}/dashboard?${params}` });
    // The panel's first /me after this carries the install header, then clears the marker.
    // The service worker holds no state, so the marker lives in extension storage.
    chrome.storage.local
      .set({ orbitInstallPending: true })
      .catch((error) => console.error("[orbit] install marker failed", error));
  }
});

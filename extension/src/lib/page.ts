import type { PageContext } from "@contract";
import { browser } from "./browser";
import { APP_URL } from "./env";

export type PageReadReason =
  | "restricted"
  | "no-tab"
  | "no-permission"
  | "injection-failed";

export type HarvestedLinkedInAvatar = { slug: string; photoUrl: string };

export type PageReadResult =
  | { ok: true; page: PageContext; linkedinAvatars?: HarvestedLinkedInAvatar[] }
  | { ok: false; reason: PageReadReason; message: string };

/** What to do about a tab Orbit holds no grant for. */
const NEEDS_CLICK = "Click the Orbit icon to read this tab.";

/** Pages Chrome refuses to inject into, and Orbit's own. Worth naming so the panel can say why. */
function restrictedReason(url: string): string | null {
  if (/^(chrome|chrome-extension|edge|about|devtools|view-source):/i.test(url)) {
    return "Orbit can't read browser pages.";
  }
  if (/^https:\/\/chromewebstore\.google\.com/i.test(url)) {
    return "Orbit can't read the Chrome Web Store.";
  }
  if (/^file:/i.test(url)) return "Orbit can't read local files.";
  // Chrome would allow this one, with no click: the app's address is a standing host permission.
  if (new URL(url).origin === new URL(APP_URL).origin) return "Orbit doesn't read its own pages.";
  return null;
}

/**
 * Read the current tab.
 *
 * Injection happens on demand under `activeTab` — there is no declared content
 * script, so nothing runs on any page until the user clicks the toolbar icon.
 */
export async function readActivePage(): Promise<PageReadResult> {
  const tab = await browser().activeTab();
  if (!tab?.id) {
    return { ok: false, reason: "no-tab", message: "No active tab." };
  }

  // An empty `url` on a real tab means Orbit holds no grant for it: the user
  // hasn't clicked the icon on this tab (or has since left the site it was
  // clicked on), and it isn't a site they've let Orbit follow them on.
  if (!tab.url) {
    return { ok: false, reason: "no-permission", message: NEEDS_CLICK };
  }

  const restricted = restrictedReason(tab.url);
  if (restricted) {
    return { ok: false, reason: "restricted", message: restricted };
  }

  try {
    const bundle = await browser().runExtractor(tab.id);
    const value = bundle?.page;
    if (!value) {
      return {
        ok: false,
        reason: "injection-failed",
        message: "Click the Orbit icon again to read this page.",
      };
    }
    if ("error" in value) {
      return { ok: false, reason: "injection-failed", message: value.error };
    }
    return {
      ok: true,
      page: value,
      linkedinAvatars: bundle?.linkedinAvatars ?? [],
    };
  } catch {
    // We could see the URL but not run on it — a grant was revoked, or this is
    // a page Chrome protects. Another click on the icon is the way back in.
    return { ok: false, reason: "no-permission", message: NEEDS_CLICK };
  }
}

export type ScannedPost = { authorProfileUrl: string; authorName: string | null; excerpt: string; url: string | null };

/**
 * "Scan this page for people I know": the one time the extractor reads a feed, because the
 * person clicked. A timestamped flag is set, the same extractor file is injected (it reads the
 * flag, clears it and parks the posts on `__orbitScan`), and a third call reads them back.
 */
export async function scanActivePage(): Promise<{ ok: true; posts: ScannedPost[] } | { ok: false; message: string }> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url) return { ok: false, message: NEEDS_CLICK };
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const w = window as unknown as { __orbitScanAt?: number; __orbitScan?: unknown };
        w.__orbitScan = undefined;
        w.__orbitScanAt = Date.now();
      },
    });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["inject/extract.js"] });
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const w = window as unknown as { __orbitScanAt?: number; __orbitScan?: unknown };
        const value = w.__orbitScan;
        w.__orbitScan = undefined;
        w.__orbitScanAt = undefined;
        return value;
      },
    });
    const value = result?.result as { posts: ScannedPost[] } | { error: string } | undefined;
    if (!value) return { ok: false, message: "Couldn't read this page. Try again." };
    if ("error" in value) return { ok: false, message: value.error };
    return { ok: true, posts: value.posts };
  } catch {
    return { ok: false, message: NEEDS_CLICK };
  }
}

export type HarvestConnectionsResult =
  | { ok: true; avatars: HarvestedLinkedInAvatar[]; clickedMore: boolean; scrollHeight: number }
  | { ok: false; message: string };

/**
 * One step of the Connections Photo Harvester: sets a short-lived flag, injects `extract.js`
 * (which reads visible avatars, clicks "Show more results" if present, and scrolls down), and
 * reads back the batch.
 */
export async function harvestConnectionsStep(): Promise<HarvestConnectionsResult> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url) return { ok: false, message: NEEDS_CLICK };
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const w = window as unknown as { __orbitHarvestAvatarsAt?: number; __orbitHarvestAvatars?: unknown };
        w.__orbitHarvestAvatars = undefined;
        w.__orbitHarvestAvatarsAt = Date.now();
      },
    });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["inject/extract.js"] });
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const w = window as unknown as { __orbitHarvestAvatarsAt?: number; __orbitHarvestAvatars?: unknown };
        const value = w.__orbitHarvestAvatars;
        w.__orbitHarvestAvatars = undefined;
        w.__orbitHarvestAvatarsAt = undefined;
        return value;
      },
    });
    const value = result?.result as
      | { avatars: HarvestedLinkedInAvatar[]; clickedMore: boolean; scrollHeight: number }
      | { error: string }
      | undefined;
    if (!value) return { ok: false, message: "Couldn't read connections on this page." };
    if ("error" in value) return { ok: false, message: value.error };
    return {
      ok: true,
      avatars: value.avatars,
      clickedMore: value.clickedMore,
      scrollHeight: value.scrollHeight,
    };
  } catch {
    return { ok: false, message: NEEDS_CLICK };
  }
}

/** Where "Scan this page" is offered: the LinkedIn feed and a person's activity pages. */
export function isScanPage(page: PageContext): boolean {
  if (page.site !== "linkedin") return false;
  try {
    const path = new URL(page.sourceUrl).pathname;
    return /^\/feed\/?$/i.test(path) || /^\/in\/[^/]+\/recent-activity(\/|$)/i.test(path);
  } catch {
    return false;
  }
}

/** Best display name for whoever the page is about. */
export function pageDisplayName(page: PageContext): string | null {
  // An event page names the event, not a person.
  return page.identity.name?.value ?? page.roster?.title ?? null;
}

export function pageSubtitle(page: PageContext): string | null {
  const id = page.identity;
  const headline = id.headline?.value;
  if (headline) return headline;
  const title = id.title?.value;
  const company = id.company?.value;
  if (title && company) return `${title} at ${company}`;
  return title ?? company ?? null;
}

/** True when the page isn't about a specific person we can act on. */
export function isPersonPage(page: PageContext): boolean {
  return page.kind === "person" || page.kind === "thread" || page.kind === "post";
}

/**
 * LinkedIn's list of the user's own connections, where "Log at an event" is offered. Same
 * path rule as the LinkedIn adapter's `isConnectionsPath`, which reads 25 people there.
 */
export function isConnectionsPage(page: PageContext): boolean {
  if (page.site !== "linkedin" || page.kind !== "list") return false;
  try {
    return /^\/mynetwork\/invite-connect\/connections/i.test(new URL(page.url).pathname);
  } catch {
    return false;
  }
}

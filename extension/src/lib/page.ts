import type { PageContext } from "@contract";

export type PageReadReason =
  | "restricted"
  | "no-tab"
  | "no-permission"
  | "injection-failed";

export type HarvestedLinkedInAvatar = { slug: string; photoUrl: string };

export type PageReadResult =
  | { ok: true; page: PageContext; linkedinAvatars?: HarvestedLinkedInAvatar[] }
  | { ok: false; reason: PageReadReason; message: string; origin?: string };

/** Pages Chrome refuses to inject into. Worth naming so the panel can say why. */
function restrictedReason(url: string): string | null {
  if (/^(chrome|edge|about|devtools|view-source):/i.test(url)) {
    return "Orbit can't read browser pages.";
  }
  if (/^https:\/\/chromewebstore\.google\.com/i.test(url)) {
    return "Orbit can't read the Chrome Web Store.";
  }
  if (/^file:/i.test(url)) return "Orbit can't read local files.";
  return null;
}

function originOf(url: string): string | undefined {
  try {
    const { protocol, hostname } = new URL(url);
    if (!/^https?:$/.test(protocol)) return undefined;
    return `${protocol}//${hostname}/*`;
  } catch {
    return undefined;
  }
}

/**
 * Read the current tab.
 *
 * Two injections rather than one: the extractor is a bundled IIFE, and a
 * bundled IIFE's completion value is not reliably what `executeScript` reports.
 * So the file parks its result on a global and a second trivial call reads it.
 * Both are milliseconds, and it removes a whole class of "works in dev, returns
 * undefined in prod" bundler dependence.
 *
 * Injection happens on demand under `activeTab` — there is no declared content
 * script, so nothing runs on any page until the user clicks the toolbar icon.
 */
export async function readActivePage(): Promise<PageReadResult> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    return { ok: false, reason: "no-tab", message: "No active tab." };
  }

  // An empty `url` on a real tab means we hold no permission for it.
  //
  // This is the side panel's central difference from a popup. `activeTab` is
  // granted by "executing an action" — but when the action's job is to open the
  // side panel, Chrome does not fire the action and does not grant it. So a
  // panel opened from the toolbar can see that a tab exists and nothing more,
  // and the only way through is an explicit host permission for the site.
  if (!tab.url) {
    return {
      ok: false,
      reason: "no-permission",
      message: "Orbit needs your go-ahead to read this site.",
    };
  }

  const restricted = restrictedReason(tab.url);
  if (restricted) {
    return { ok: false, reason: "restricted", message: restricted };
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["inject/extract.js"],
    });

    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const w = window as unknown as {
          __orbitPageContext?: unknown;
          __orbitLinkedinAvatars?: HarvestedLinkedInAvatar[];
        };
        return {
          page: w.__orbitPageContext,
          linkedinAvatars: Array.isArray(w.__orbitLinkedinAvatars)
            ? w.__orbitLinkedinAvatars
            : [],
        };
      },
    });

    const bundle = result?.result as
      | { page?: PageContext | { error: string }; linkedinAvatars?: HarvestedLinkedInAvatar[] }
      | undefined;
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
    // We could see the URL but not run on it — a host permission was revoked,
    // or this is a page Chrome protects. Offer the grant for its origin.
    return {
      ok: false,
      reason: "no-permission",
      message: "Orbit needs your go-ahead to read this site.",
      origin: originOf(tab.url),
    };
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
  if (!tab?.id || !tab.url) return { ok: false, message: "Orbit needs your go-ahead to read this site." };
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
    return { ok: false, message: "Orbit needs your go-ahead to read this site." };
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
  if (!tab?.id || !tab.url) return { ok: false, message: "Orbit needs your go-ahead to read this site." };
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
    return { ok: false, message: "Orbit needs your go-ahead to read this site." };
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

const SITE_LABELS: Record<PageContext["site"], string> = {
  linkedin: "LinkedIn",
  x: "X",
  gmail: "Gmail",
  luma: "Luma",
  partiful: "Partiful",
  generic: "Web",
};

export function siteLabel(page: PageContext): string {
  return SITE_LABELS[page.site];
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

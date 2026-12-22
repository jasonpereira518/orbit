/**
 * Entry point for the injected extractor.
 *
 * Built as a standalone IIFE with no runtime dependencies — this is code
 * running inside someone else's page, and `chrome.scripting.executeScript`
 * cannot load ES modules from a file anyway.
 *
 * The result is parked on a well-known global rather than returned, because a
 * bundled IIFE's completion value is not reliably what executeScript reports.
 * The caller injects this file, then makes a second trivial call to read it.
 */

import { adapterFor } from "./adapters/registry";
import { harvestLinkedInAvatars, type HarvestedLinkedInAvatar } from "./adapters/linkedin-avatars";
import { scanLinkedinPosts, type ScannedPost } from "./adapters/linkedin-scan";
import type { PageContext } from "./adapters/types";

declare global {
  interface Window {
    __orbitPageContext?: PageContext | { error: string };
    __orbitLinkedinAvatars?: HarvestedLinkedInAvatar[];
    /**
     * Set by the panel for one click on "Scan this page" (`scanActivePage`), and cleared right
     * after. Without it this script never reads a feed.
     */
    /** When the panel asked for a scan (ms). Honoured for a few seconds only, so a scan whose
     *  injection failed can never turn the next ordinary read into a scan. */
    __orbitScanAt?: number;
    __orbitScan?: { posts: ScannedPost[] } | { error: string };
    /** Timestamped one-shot flag for the Connections Photo Harvester. */
    __orbitHarvestAvatarsAt?: number;
    __orbitHarvestAvatars?:
      | { avatars: HarvestedLinkedInAvatar[]; clickedMore: boolean; scrollHeight: number }
      | { error: string };
  }
}

function run(): PageContext | { error: string } {
  try {
    const url = new URL(window.location.href);
    return adapterFor(url).extract(url);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function scan(): { posts: ScannedPost[] } | { error: string } {
  try {
    const url = new URL(window.location.href);
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return { posts: [] };
    return { posts: scanLinkedinPosts(document, url) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function harvestAndScroll():
  | { avatars: HarvestedLinkedInAvatar[]; clickedMore: boolean; scrollHeight: number }
  | { error: string } {
  try {
    const url = new URL(window.location.href);
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) {
      return { avatars: [], clickedMore: false, scrollHeight: 0 };
    }
    const avatars = harvestLinkedInAvatars(document, url, { maxItems: 2_000 });
    let clickedMore = false;
    const buttons = document.querySelectorAll<HTMLButtonElement>("button");
    for (const btn of buttons) {
      const label = (btn.innerText || btn.textContent || "").trim();
      if (/^show more results$/i.test(label) && !btn.disabled) {
        btn.click();
        clickedMore = true;
        break;
      }
    }
    const scroller = document.scrollingElement || document.documentElement;
    if (scroller) {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior: "auto" });
    }
    return {
      avatars,
      clickedMore,
      scrollHeight: scroller ? scroller.scrollHeight : 0,
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

const harvestAsked = window.__orbitHarvestAvatarsAt;
window.__orbitHarvestAvatarsAt = undefined;
const scanAsked = window.__orbitScanAt;
window.__orbitScanAt = undefined;
if (typeof harvestAsked === "number" && Date.now() - harvestAsked < 5_000) {
  window.__orbitHarvestAvatars = harvestAndScroll();
} else if (typeof scanAsked === "number" && Date.now() - scanAsked < 5_000) {
  window.__orbitScan = scan();
} else {
  window.__orbitPageContext = run();
  try {
    const url = new URL(window.location.href);
    window.__orbitLinkedinAvatars = harvestLinkedInAvatars(document, url);
  } catch {
    window.__orbitLinkedinAvatars = [];
  }
}

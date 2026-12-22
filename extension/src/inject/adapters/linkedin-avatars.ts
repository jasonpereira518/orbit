/**
 * Passive LinkedIn avatar harvesting from already-rendered DOM elements.
 *
 * Zero extra requests, zero broad host permissions — only inspects `<img>` and `<a href="/in/...">`
 * nodes already on the LinkedIn page the user opened with the Orbit side panel.
 */
export type HarvestedLinkedInAvatar = {
  slug: string;
  photoUrl: string;
};

const MAX_HARVESTED = 50;

function isProfilePhotoUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      u.protocol === "https:" &&
      u.hostname === "media.licdn.com" &&
      u.pathname
        .split("/")
        .some((seg) => seg.startsWith("profile-displayphoto") || seg.startsWith("profile-framedphoto"))
    );
  } catch {
    return false;
  }
}

function slugFromHref(raw: string): string | null {
  try {
    const u = new URL(raw, "https://www.linkedin.com");
    if (u.hostname !== "linkedin.com" && !u.hostname.endsWith(".linkedin.com")) return null;
    const afterIn = u.pathname.split("/in/")[1];
    if (!afterIn) return null;
    const slug = afterIn.split("/")[0]?.trim().toLowerCase();
    return slug && !/[\s/?#]/.test(slug) ? slug : null;
  } catch {
    return null;
  }
}

export function harvestLinkedInAvatars(
  doc: Document,
  pageUrl: URL,
  opts?: { maxItems?: number }
): HarvestedLinkedInAvatar[] {
  if (!/(^|\.)linkedin\.com$/i.test(pageUrl.hostname)) return [];

  const maxItems = Math.max(1, Math.min(opts?.maxItems ?? MAX_HARVESTED, 2_000));
  const found = new Map<string, string>();
  const add = (slug: string | null, src: string | null | undefined) => {
    if (!slug || !src || found.has(slug) || found.size >= maxItems) return;
    const trimmed = src.trim();
    if (isProfilePhotoUrl(trimmed)) found.set(slug, trimmed);
  };
  const imgUrl = (img: HTMLImageElement | null) => img?.currentSrc || img?.src || null;

  // 1. Pair profile cards/links containing an avatar image directly inside `a[href*="/in/"]`.
  const links = doc.querySelectorAll<HTMLAnchorElement>('a[href*="/in/"]');
  for (const link of links) {
    if (found.size >= maxItems) break;
    const slug = slugFromHref(link.href);
    if (!slug || found.has(slug)) continue;

    const innerImg = link.querySelector<HTMLImageElement>('img[src*="media.licdn.com"]');
    const innerSrc = imgUrl(innerImg);
    if (innerSrc) {
      add(slug, innerSrc);
      continue;
    }

    // Connections list & search rows often place the avatar <img> in the immediate card sibling.
    const card = link.closest(
      "li, .mn-connection-card, .reusable-search__result-container, .entity-result, article"
    );
    if (!card) continue;
    // Only associate a card's image when the card references a single unique /in/ slug.
    const cardSlugs = new Set<string>();
    for (const a of card.querySelectorAll<HTMLAnchorElement>('a[href*="/in/"]')) {
      const s = slugFromHref(a.href);
      if (s) cardSlugs.add(s);
    }
    if (cardSlugs.size !== 1) continue;
    const cardImg = card.querySelector<HTMLImageElement>('img[src*="media.licdn.com"]');
    const cardSrc = imgUrl(cardImg);
    if (cardSrc) add(slug, cardSrc);
  }

  // 2. On a profile page itself, fall back to the active URL slug + top-card / meta photo.
  const pageSlug = slugFromHref(pageUrl.href);
  if (pageSlug && !found.has(pageSlug)) {
    const ogImg = doc.querySelector<HTMLMetaElement>('meta[property="og:image"]')?.content;
    if (ogImg) add(pageSlug, ogImg);
    if (!found.has(pageSlug)) {
      const topImg = doc.querySelector<HTMLImageElement>(
        'main section:first-of-type img[src*="media.licdn.com"]'
      );
      const topSrc = imgUrl(topImg);
      if (topSrc) add(pageSlug, topSrc);
    }
  }

  return [...found.entries()].map(([slug, photoUrl]) => ({ slug, photoUrl }));
}

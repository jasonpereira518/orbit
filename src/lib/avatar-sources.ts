/**
 * Zero-cost public avatar resolvers for non-LinkedIn contact identifiers.
 *
 * Every external request goes through `guardedFetch` (SSRF protection on every redirect hop),
 * strict timeouts, and bounded body reads. Images are never stored as raw external URLs —
 * callers persist the resolved bytes through `downloadAndPersistAvatar` or
 * `downloadAndPersistSharedAvatar` (SVG/placeholder/truncation guards + sharp resize).
 */
import { readBodyCapped, guardedFetch } from "@/lib/net-guard";

const API_TIMEOUT_MS = 5_000;
const SITE_TIMEOUT_MS = 4_000;
const MAX_JSON_BYTES = 128_000;
const MAX_HTML_BYTES = 512_000;

export type AvatarSourceFetch = (
  url: string,
  init: Omit<RequestInit, "redirect">
) => Promise<Response | null>;

const defaultFetch: AvatarSourceFetch = (url, init) => guardedFetch(url, init);

const USER_AGENT =
  "OrbitContactsBot/1.0 (+https://myorbitnetwork.com; avatar lookup)";

const GITHUB_RESERVED_PATHS = new Set([
  "about",
  "apps",
  "collections",
  "contact",
  "customer-stories",
  "enterprise",
  "events",
  "explore",
  "features",
  "gist",
  "issues",
  "join",
  "login",
  "marketplace",
  "new",
  "notifications",
  "orgs",
  "pricing",
  "pulls",
  "readme",
  "search",
  "security",
  "settings",
  "site",
  "sponsors",
  "stars",
  "team",
  "topics",
  "trending",
]);

/** Hosts whose generic site pages should never be scanned for a personal avatar. */
const SKIP_PERSONAL_SITE_HOSTS = [
  "linkedin.com",
  "twitter.com",
  "x.com",
  "facebook.com",
  "instagram.com",
  "youtube.com",
  "youtu.be",
  "tiktok.com",
  "reddit.com",
  "github.com",
  "gitlab.com",
  "bitbucket.org",
  "google.com",
  "docs.google.com",
  "drive.google.com",
  "notion.so",
  "notion.site",
  "medium.com",
  "substack.com",
  "linktr.ee",
  "calendly.com",
  "zoom.us",
  "microsoft.com",
  "apple.com",
  "amazon.com",
  "wikipedia.org",
  "crunchbase.com",
  "angel.co",
  "wellfound.com",
  "bsky.app",
];

/** Federated Gravatar-compatible URL keyed by SHA-256 hex of lowercased trimmed email. */
export function libravatarAvatarUrl(sha256Hex: string): string {
  return `https://seccdn.libravatar.org/avatar/${sha256Hex}?s=256&d=404`;
}

/** Normalize a Bluesky handle (`@name.bsky.social` -> `name.bsky.social`). */
export function normalizeBlueskyHandle(raw: string | null | undefined): string | null {
  const cleaned = raw?.trim().replace(/^@+/, "").toLowerCase() ?? "";
  if (!cleaned || cleaned.length > 253 || !cleaned.includes(".")) return null;
  if (!/^[a-z0-9.-]+$/.test(cleaned)) return null;
  return cleaned;
}

/** Free, unmetered Bluesky public profile API (`app.bsky.actor.getProfile`). */
export async function fetchBlueskyAvatarUrl(
  rawHandle: string,
  fetchFn: AvatarSourceFetch = defaultFetch
): Promise<string | null> {
  const handle = normalizeBlueskyHandle(rawHandle);
  if (!handle) return null;

  try {
    const endpoint = `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(handle)}`;
    const res = await fetchFn(endpoint, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (!res || !res.ok) return null;
    const buf = await readBodyCapped(res, MAX_JSON_BYTES);
    if (!buf) return null;
    const json = JSON.parse(buf.toString("utf8")) as { avatar?: unknown };
    const avatar = typeof json.avatar === "string" ? json.avatar.trim() : "";
    return avatar.startsWith("https://") ? avatar : null;
  } catch {
    return null;
  }
}

/** Parse a Mastodon acct (`@user@host` or `user@host`). */
export function parseMastodonAcct(
  raw: string | null | undefined
): { acct: string; host: string } | null {
  const cleaned = raw?.trim().replace(/^@+/, "").toLowerCase() ?? "";
  if (!cleaned || cleaned.length > 320) return null;
  const parts = cleaned.split("@");
  if (parts.length !== 2) return null;
  const [user, host] = parts;
  if (!user || !host || !/^[a-z0-9._-]+$/.test(user)) return null;
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host)) return null;
  return { acct: `${user}@${host}`, host };
}

/** Free, unmetered Mastodon public account lookup (`/api/v1/accounts/lookup`). */
export async function fetchMastodonAvatarUrl(
  rawAcct: string,
  fetchFn: AvatarSourceFetch = defaultFetch
): Promise<string | null> {
  const parsed = parseMastodonAcct(rawAcct);
  if (!parsed) return null;

  try {
    const endpoint = `https://${parsed.host}/api/v1/accounts/lookup?acct=${encodeURIComponent(parsed.acct)}`;
    const res = await fetchFn(endpoint, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (!res || !res.ok) return null;
    const buf = await readBodyCapped(res, MAX_JSON_BYTES);
    if (!buf) return null;
    const json = JSON.parse(buf.toString("utf8")) as {
      avatar_static?: unknown;
      avatar?: unknown;
    };
    const raw =
      typeof json.avatar_static === "string"
        ? json.avatar_static.trim()
        : typeof json.avatar === "string"
          ? json.avatar.trim()
          : "";
    if (!raw.startsWith("https://")) return null;
    // Skip Mastodon's default missing-avatar silhouette.
    if (/\/avatars\/original\/missing\.png(?:$|\?)/i.test(raw)) return null;
    return raw;
  } catch {
    return null;
  }
}

/** Extract a GitHub username from a `github.com/<user>` profile URL (never org/repo pages). */
export function extractGitHubUsername(rawWebsite: string | null | undefined): string | null {
  const raw = rawWebsite?.trim();
  if (!raw) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const u = new URL(withScheme);
    const host = u.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") return null;
    const segments = u.pathname.split("/").filter(Boolean);
    if (segments.length !== 1) return null;
    const user = segments[0].toLowerCase();
    if (GITHUB_RESERVED_PATHS.has(user)) return null;
    if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(user)) return null;
    return user;
  } catch {
    return null;
  }
}

/** Direct free GitHub avatar PNG URL for a profile URL (no API key or rate limit). */
export function githubAvatarUrlFromWebsite(rawWebsite: string | null | undefined): string | null {
  const user = extractGitHubUsername(rawWebsite);
  return user ? `https://github.com/${encodeURIComponent(user)}.png?size=400` : null;
}

function isSkippedPersonalSiteHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return SKIP_PERSONAL_SITE_HOSTS.some((blocked) => h === blocked || h.endsWith(`.${blocked}`));
}

/**
 * Extract an image URL ONLY from JSON-LD `@type: "Person"` blocks.
 * Deliberately ignores generic `og:image`, banners, and favicons so company logos
 * never masquerade as a person's face.
 */
export function extractPersonImageFromJsonLd(html: string, baseUrl: string): string | null {
  if (!html) return null;
  const blocks = html.match(
    /<script\s+[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  );
  if (!blocks) return null;

  const findPerson = (node: unknown): Record<string, unknown> | null => {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = findPerson(item);
        if (hit) return hit;
      }
      return null;
    }
    const rec = node as Record<string, unknown>;
    const type = rec["@type"];
    const types = Array.isArray(type) ? type : [type];
    if (types.includes("Person")) return rec;
    if ("@graph" in rec) {
      const hit = findPerson(rec["@graph"]);
      if (hit) return hit;
    }
    return null;
  };

  for (const tag of blocks) {
    try {
      const content = tag.replace(/<\/?script[^>]*>/gi, "").trim();
      if (!content) continue;
      const person = findPerson(JSON.parse(content));
      if (!person) continue;
      const img = person.image;
      const rawUrl =
        typeof img === "string"
          ? img
          : img && typeof img === "object"
            ? (img as { contentUrl?: unknown; url?: unknown }).contentUrl ??
              (img as { url?: unknown }).url
            : null;
      if (typeof rawUrl !== "string" || !rawUrl.trim()) continue;
      const resolved = new URL(rawUrl.trim(), baseUrl);
      if (resolved.protocol === "https:") return resolved.toString();
    } catch {
      // Ignore malformed JSON-LD blocks or invalid URLs
    }
  }
  return null;
}

/**
 * Fetch a personal website's JSON-LD `Person.image`, skipping known social/corporate hosts.
 */
export async function fetchPersonalSitePersonImageUrl(
  rawWebsite: string,
  fetchFn: AvatarSourceFetch = defaultFetch
): Promise<string | null> {
  const trimmed = rawWebsite?.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let target: URL;
  try {
    target = new URL(withScheme);
  } catch {
    return null;
  }
  if (target.protocol === "http:") target.protocol = "https:";
  if (target.protocol !== "https:") return null;
  if (isSkippedPersonalSiteHost(target.hostname)) return null;

  try {
    const res = await fetchFn(target.toString(), {
      headers: {
        Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
        "User-Agent": USER_AGENT,
      },
      signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
    });
    if (!res || !res.ok) return null;
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (!ct.includes("text/html") && !ct.includes("application/xhtml+xml")) return null;
    const buf = await readBodyCapped(res, MAX_HTML_BYTES);
    if (!buf) return null;
    return extractPersonImageFromJsonLd(buf.toString("utf8"), res.url || target.toString());
  } catch {
    return null;
  }
}

/** Normalize a bare X/Twitter handle (`@jack` -> `jack`). */
export function normalizeXHandleForAvatar(raw: string | null | undefined): string | null {
  const cleaned = raw?.trim().replace(/^@+/, "").toLowerCase() ?? "";
  if (!cleaned || !/^[a-z0-9_]{1,15}$/.test(cleaned)) return null;
  return cleaned;
}

/** Unavatar X/Twitter endpoint (Tier 3: uses Unavatar daily quota). */
export function unavatarXUrl(rawHandle: string | null | undefined): string | null {
  const handle = normalizeXHandleForAvatar(rawHandle);
  return handle ? `https://unavatar.io/x/${encodeURIComponent(handle)}?fallback=false` : null;
}

/** Resolve the first matching free, unmetered Tier 2 social/website avatar URL. */
export async function resolveFreeSocialAvatarCandidateUrl(
  contact: {
    blueskyHandle?: string | null;
    mastodonAcct?: string | null;
    website?: string | null;
  },
  fetchFn: AvatarSourceFetch = defaultFetch
): Promise<string | null> {
  if (contact.blueskyHandle) {
    const bsky = await fetchBlueskyAvatarUrl(contact.blueskyHandle, fetchFn);
    if (bsky) return bsky;
  }
  if (contact.mastodonAcct) {
    const masto = await fetchMastodonAvatarUrl(contact.mastodonAcct, fetchFn);
    if (masto) return masto;
  }
  if (contact.website) {
    const gh = githubAvatarUrlFromWebsite(contact.website);
    if (gh) return gh;
    const siteImg = await fetchPersonalSitePersonImageUrl(contact.website, fetchFn);
    if (siteImg) return siteImg;
  }
  return null;
}

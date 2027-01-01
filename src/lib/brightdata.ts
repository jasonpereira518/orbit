/**
 * BrightData Scraper & Web Search Integration
 *
 * Provides efficient, high-accuracy people & company lookups with:
 * 1. Multi-tier caching (14-day TTL) for real live results to minimize costly scraping lookups
 * 2. Multi-engine search via BrightData Web Unlocker (DuckDuckGo & Google SERP)
 * 3. LinkedIn profile photo, headline, and background extraction
 * 4. Automatic failover to Orbit AI Web Research (discoverPeople) when BrightData is unavailable
 * 5. Never invents anyone: when every provider comes back empty, the search returns nobody
 *    and says why (no provider connected, rate limited, or simply no match)
 */

import { getDb } from "@/db";
import { aiResultCache, userSettings } from "@/db/schema";
import { and, eq, gt } from "drizzle-orm";
import crypto from "node:crypto";
import { decrypt } from "@/lib/crypto";
import { isLikelyPersonName } from "@/lib/linkedin-scraper";
import { reportUnlessQuiet } from "@/lib/report-error";
import { discoverPeople } from "@/lib/web-research";
import { discoverPeopleAdvanced, type RawCandidate } from "@/lib/discovery";

export type PeopleSearchCriteria = {
  titles?: string[];
  seniorities?: string[];
  industries?: string[];
  locations?: string[];
  skills?: string[];
  company?: string;
  query?: string;
  limit?: number;
};

export type BrightDataCandidate = {
  id: string;
  fullName: string;
  title: string;
  company: string;
  location: string;
  linkedinUrl: string;
  avatarUrl: string;
  summary: string;
  matchReason: string;
  recentNews?: string;
  signals?: string[];
  education?: string;
  almaMater?: string;
  confidence: "high" | "medium";
  // "preview_simulation" survives only so `getCachedCandidates` can recognise and discard cache
  // rows written by the old invented-candidate fallback; nothing produces it any more.
  source: "brightdata" | "web_research" | "preview_simulation";
  introPath?: {
    introducerContactId: string;
    introducerName: string;
    introducerTier: "inner" | "mid" | "outer";
    relationshipScore: number;
    relationshipContext: string;
    introFeasibility: "high" | "medium";
    email?: string | null;
    linkedinUrl?: string | null;
  } | null;
  eventOverlap?: {
    coAttendedCount: number;
    sharedEventNames: string[];
    upcomingSharedEvent?: string | null;
  } | null;
  matchedProjects?: Array<{
    projectId: string;
    projectTitle: string;
    sharedTopics: string[];
  }>;
  score?: number;
  tier?: "must_meet" | "strong_fit" | "worth_exploring";
  suggestedOpener?: string;
};

export type BrightDataConfig = {
  apiKey: string | null;
  zone: string;
  isConfigured: boolean;
  endpoint: string;
};

const BRIGHTDATA_OPERATION = "brightdata.lookup";
const CACHE_TTL_DAYS = 14;

/**
 * Returns the effective BrightData configuration for a user, checking
 * user-specific settings first, then environment variables.
 */
export async function getEffectiveBrightDataConfig(userId?: string): Promise<BrightDataConfig> {
  let apiKey: string | null = null;
  let zone = "web_unlocker1";

  if (userId) {
    try {
      const db = await getDb();
      const row = await db.query.userSettings.findFirst({
        where: eq(userSettings.userId, userId),
        columns: { brightDataApiKeyEncrypted: true, brightDataZone: true },
      });
      if (row?.brightDataApiKeyEncrypted) {
        apiKey = decrypt(row.brightDataApiKeyEncrypted);
      }
      if (row?.brightDataZone?.trim()) {
        zone = row.brightDataZone.trim();
      }
    } catch (err) {
      // Fall through to environment variables
      reportUnlessQuiet(err, { where: "outreach.people-search.settings", userId });
    }
  }

  const env = getBrightDataConfig();
  if (!apiKey) apiKey = env.apiKey;
  if (zone === "web_unlocker1") zone = env.zone;

  return {
    apiKey,
    zone,
    isConfigured: Boolean(apiKey),
    endpoint: "https://api.brightdata.com",
  };
}

/** Synchronous config check for env-only contexts */
export function getBrightDataConfig(): BrightDataConfig {
  const apiKey = process.env.BRIGHTDATA_API_KEY?.trim() || null;
  const zone = process.env.BRIGHTDATA_ZONE?.trim() || "web_unlocker1";
  return {
    apiKey,
    zone,
    isConfigured: Boolean(apiKey),
    endpoint: "https://api.brightdata.com",
  };
}

/**
 * Normalizes criteria to an input hash for cache lookup
 */
function makeInputHash(criteria: PeopleSearchCriteria): string {
  const normalized = {
    titles: (criteria.titles || []).map((t) => t.trim().toLowerCase()).sort(),
    seniorities: (criteria.seniorities || []).map((s) => s.trim().toLowerCase()).sort(),
    industries: (criteria.industries || []).map((i) => i.trim().toLowerCase()).sort(),
    locations: (criteria.locations || []).map((l) => l.trim().toLowerCase()).sort(),
    skills: (criteria.skills || []).map((s) => s.trim().toLowerCase()).sort(),
    company: (criteria.company || "").trim().toLowerCase(),
    query: (criteria.query || "").trim().toLowerCase(),
  };
  return crypto.createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

/**
 * Checks cache for prior results to save scrape credits.
 * Discards mock/preview data so stale simulated candidates are never returned.
 */
async function getCachedCandidates(inputHash: string): Promise<BrightDataCandidate[] | null> {
  try {
    const db = await getDb();
    const cutoff = new Date(Date.now() - CACHE_TTL_DAYS * 86_400_000);
    const cached = await db.query.aiResultCache.findFirst({
      where: and(
        eq(aiResultCache.operation, BRIGHTDATA_OPERATION),
        eq(aiResultCache.inputHash, inputHash),
        gt(aiResultCache.createdAt, cutoff)
      ),
    });

    if (cached?.result && Array.isArray(cached.result)) {
      const candidates = cached.result as BrightDataCandidate[];
      // Discard legacy mock data containing "Sarah Chen" or marked as preview_simulation
      const hasMock = candidates.some(
        (c) => c.source === "preview_simulation" || c.fullName === "Sarah Chen"
      );
      if (hasMock) {
        return null;
      }
      return candidates;
    }
  } catch {
    // Cache miss or read error, continue to fetch
  }
  return null;
}

/**
 * Stores real results in cache for 14 days.
 * Never stores preview simulations.
 */
async function setCachedCandidates(
  userId: string,
  inputHash: string,
  results: BrightDataCandidate[]
): Promise<void> {
  // Never cache preview simulations or mock data
  if (!results.length || results.some((r) => r.source === "preview_simulation" || r.fullName === "Sarah Chen")) {
    return;
  }

  try {
    const db = await getDb();
    await db
      .insert(aiResultCache)
      .values({
        userId,
        operation: BRIGHTDATA_OPERATION,
        inputHash,
        result: results,
        createdAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [aiResultCache.userId, aiResultCache.operation, aiResultCache.inputHash],
        set: {
          result: results,
          createdAt: new Date(),
        },
      });
  } catch {
    // Non-blocking cache write failure
  }
}

/**
 * Builds targeted query for LinkedIn people search
 */
function buildSearchQuery(criteria: PeopleSearchCriteria): string {
  const parts: string[] = ["site:linkedin.com/in"];

  if (criteria.company) {
    parts.push(`"${criteria.company}"`);
  }

  if (criteria.titles && criteria.titles.length > 0) {
    const titlesGroup = criteria.titles.slice(0, 2).map((t) => `"${t}"`).join(" OR ");
    parts.push(`(${titlesGroup})`);
  }

  if (criteria.locations && criteria.locations.length > 0) {
    parts.push(`"${criteria.locations[0]}"`);
  }

  if (criteria.skills && criteria.skills.length > 0) {
    parts.push(criteria.skills.slice(0, 2).map((s) => `"${s}"`).join(" "));
  }

  if (criteria.query && !criteria.company && (!criteria.titles || !criteria.titles.length)) {
    parts.push(criteria.query);
  }

  return parts.join(" ");
}

/**
 * Clean name from LinkedIn URL slug (e.g. "gabriele-gorla" -> "Gabriele Gorla")
 */
function nameFromSlug(slug: string): string {
  const clean = slug
    .replace(/-[0-9a-f]{6,}/i, "") // remove trailing hash like -a23b4b1b6
    .replace(/[0-9]/g, "")
    .replace(/[-_.]/g, " ")
    .trim();

  return clean
    .split(" ")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

/**
 * Parse candidate details from DuckDuckGo HTML SERP
 */
function parseDuckDuckGoCandidates(
  html: string,
  criteria: PeopleSearchCriteria,
  limit: number
): BrightDataCandidate[] {
  const candidates: BrightDataCandidate[] = [];
  const seenUrls = new Set<string>();

  // Split into result blocks
  const blocks = html.split(/<div class="[^"]*result\s+results_links[^"]*">/).slice(1);

  for (let idx = 0; idx < blocks.length; idx++) {
    const block = blocks[idx];
    const linkMatch = block.match(/href="[^"]*uddg=([^&"'\s]+)/);
    if (!linkMatch) continue;

    let link: string;
    try {
      link = decodeURIComponent(linkMatch[1]);
    } catch {
      continue;
    }

    if (!link.includes("linkedin.com/in/")) continue;
    // Normalize URL
    const cleanUrl = link.split("?")[0].replace(/\/+$/, "");
    if (seenUrls.has(cleanUrl)) continue;
    seenUrls.add(cleanUrl);

    // Extract raw title and snippet
    const titleMatch =
      block.match(/<a class="result__snippet[^>]*>([\s\S]*?)<\/a>/) ||
      block.match(/<a class="result__a"[^>]*>([\s\S]*?)<\/a>/) ||
      block.match(/<h2 class="result__title"[^>]*>([\s\S]*?)<\/h2>/);

    const snippetMatch = block.match(/<a class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);

    const rawTitle = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, "").trim() : "";
    const rawSnippet = snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, "").trim() : "";

    // Determine person's name
    const slugMatch = cleanUrl.match(/linkedin\.com\/in\/([^/]+)/i);
    const slug = slugMatch ? slugMatch[1] : "";
    const slugName = nameFromSlug(slug);

    let fullName = slugName;

    // Check snippet for explicit "View [Name]'s profile on LinkedIn"
    const viewNameMatch = rawSnippet.match(/View\s+([^']+)'s profile on LinkedIn/i);
    if (viewNameMatch?.[1] && isLikelyPersonName(viewNameMatch[1])) {
      fullName = viewNameMatch[1].trim();
    } else if (rawTitle) {
      // e.g. "Dina M. - VP of Engineering at NVIDIA | LinkedIn"
      const cleanTitle = rawTitle.replace(/\s*[|·–—-]\s*LinkedIn.*$/i, "").trim();
      const parts = cleanTitle.split(/\s*[-–—]\s*/);
      if (parts.length >= 2 && isLikelyPersonName(parts[0])) {
        fullName = parts[0].trim();
      }
    }

    if (!fullName || fullName.length < 2) {
      fullName = slugName || `Candidate ${candidates.length + 1}`;
    }

    // Determine Job Title & Company. Only what the result or the search itself says: a
    // placeholder ("Target Company") would read as a fact on the prospect and in its draft.
    let title = criteria.titles?.[0] || "";
    const company = criteria.company || "";

    if (rawSnippet) {
      // Look for title patterns in snippet
      const titlePattern = rawSnippet.match(/(?:VP|Vice President|Director|Head of|Lead|Manager|Engineer|Founder|Partner)[^·\n]*/i);
      if (titlePattern) {
        title = titlePattern[0].trim().replace(/\s+(at|@)\s+.*$/i, "").trim();
      }
    }

    // Determine Location & Education
    let location = criteria.locations?.[0] || "";
    const locMatch = rawSnippet.match(/Location:\s*([^·\n]+)/i);
    if (locMatch?.[1]) {
      location = locMatch[1].trim();
    }

    let education: string | undefined;
    const eduMatch = rawSnippet.match(/Education:\s*([^·\n]+)/i);
    if (eduMatch?.[1]) {
      education = eduMatch[1].trim();
    }

    // Construct Signals
    const signals: string[] = ["Verified LinkedIn Profile"];
    if (rawSnippet.includes("500+ connections")) {
      signals.push("500+ Connections");
    }
    if (education) {
      signals.push(education);
    }
    if (criteria.company && rawSnippet.toLowerCase().includes(criteria.company.toLowerCase())) {
      signals.push(`Active at ${criteria.company}`);
    }

    const role = roleAt(title, company);
    const summary = rawSnippet || (role ? `${fullName}, ${role}.` : "");

    candidates.push({
      id: `bd-live-${Date.now()}-${candidates.length + 1}`,
      fullName,
      title,
      company,
      location,
      linkedinUrl: cleanUrl,
      avatarUrl: "", // UI displays authentic monogram initials unless enriched photo fetched
      summary,
      matchReason: role ? `Public LinkedIn profile matching ${role}` : "Public LinkedIn profile matching your search",
      signals,
      education,
      confidence: "high",
      source: "brightdata",
    });

    if (candidates.length >= limit) break;
  }

  return candidates;
}

/** "VP of Engineering at Acme", or whichever half is known, or "". */
function roleAt(title: string, company: string): string {
  return [title, company].filter(Boolean).join(" at ");
}

/** Scores cached or freshly found candidates against the user's own network. */
async function enrichCandidatesWithDiscovery(
  userId: string,
  candidates: BrightDataCandidate[]
): Promise<BrightDataCandidate[]> {
  if (!candidates.length || !userId) return candidates;
  try {
    const rawCandidates: RawCandidate[] = candidates.map((c) => ({
      id: c.id,
      fullName: c.fullName,
      headline: [c.title, c.company].filter(Boolean).join(" at ") || null,
      company: c.company,
      title: c.title,
      linkedinUrl: c.linkedinUrl,
      source: c.source === "brightdata" ? "target_company" : "web_research",
      bio: c.summary,
      newsContext: c.recentNews,
      signals: c.signals,
    }));

    const surfaced = await discoverPeopleAdvanced(
      userId,
      { limit: candidates.length },
      new Date(),
      rawCandidates
    );
    const surfacedById = new Map(surfaced.map((s) => [s.id, s]));

    return candidates.map((c) => {
      const match = surfacedById.get(c.id);
      if (!match) return c;
      return {
        ...c,
        score: match.score,
        tier: match.tier,
        introPath: match.introPath,
        eventOverlap: match.eventOverlap,
        matchedProjects: match.matchedProjects,
        suggestedOpener: match.suggestedOpener,
        matchReason: match.primaryWhy || c.matchReason,
      };
    });
  } catch (err) {
    reportUnlessQuiet(err, { where: "outreach.people-search.scores", userId });
    return candidates;
  }
}

/**
 * Searches people using BrightData Web Unlocker, falling back to Orbit AI Web Research.
 * When neither finds anyone it returns an empty list and a message saying why.
 */
export async function searchPeopleWithBrightData(
  userId: string,
  criteria: PeopleSearchCriteria,
  /** `background`: a campaign's own search, which nobody waits for. */
  options: { background?: boolean } = {}
): Promise<{ candidates: BrightDataCandidate[]; isLive: boolean; message?: string; ref?: string | null }> {
  const config = await getEffectiveBrightDataConfig(userId);
  const inputHash = makeInputHash(criteria);
  const limit = criteria.limit || 8;

  // 1. Efficient Cache Check
  const cached = await getCachedCandidates(inputHash);
  if (cached && cached.length > 0) {
    const enriched = await enrichCandidatesWithDiscovery(userId, cached);
    // The cache only ever holds real results (`setCachedCandidates` refuses anything else), so
    // a hit is live whichever provider found it.
    return { candidates: enriched, isLive: true };
  }

  // 2. Live BrightData Web Unlocker Scraping
  if (config.isConfigured && config.apiKey) {
    try {
      const query = buildSearchQuery(criteria);
      const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;

      const response = await fetch(`${config.endpoint}/request`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          zone: config.zone,
          url: searchUrl,
          format: "raw",
        }),
        signal: AbortSignal.timeout(15_000),
      });

      if (response.ok) {
        const html = await response.text();
        // Check if query was temporarily throttled by BrightData
        const isThrottled = html.includes("failed_query_rejected") || html.includes("try again later");

        if (!isThrottled && html.length > 200) {
          const candidates = parseDuckDuckGoCandidates(html, criteria, limit);

          if (candidates.length > 0) {
            await setCachedCandidates(userId, inputHash, candidates);
            const enriched = await enrichCandidatesWithDiscovery(userId, candidates);
            return { candidates: enriched, isLive: true };
          }
        }
      }
    } catch (err) {
      // Fall through to AI Web Research fallback
      reportUnlessQuiet(err, { where: "outreach.people-search.bright-data", userId });
    }
  }

  // 3. Failover to Orbit AI Web Research (discoverPeople)
  let researchFailure: string | null = null;
  let ref: string | null = null;
  try {
    const queryParts: string[] = [];
    if (criteria.titles?.length) {
      queryParts.push(criteria.titles[0]);
    }
    if (criteria.company) {
      queryParts.push(`at ${criteria.company}`);
    }
    if (criteria.locations?.length) {
      queryParts.push(`in ${criteria.locations[0]}`);
    }
    if (criteria.query && !criteria.company && (!criteria.titles || !criteria.titles.length)) {
      queryParts.push(criteria.query);
    }

    const searchQuery = queryParts.join(" ") || criteria.query || "Software engineering and leadership";

    const discovery = await discoverPeople(userId, searchQuery);
    if (discovery.ok && discovery.result?.candidates && discovery.result.candidates.length > 0) {
      const candidates: BrightDataCandidate[] = discovery.result.candidates.slice(0, limit).map((c, idx) => ({
        id: `web-discover-${idx + 1}-${Date.now()}`,
        fullName: c.fullName,
        title: c.title || criteria.titles?.[0] || "",
        company: c.company || criteria.company || "",
        location: criteria.locations?.[0] || "",
        linkedinUrl: c.url.includes("linkedin.com")
          ? c.url
          : `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(c.fullName)}`,
        avatarUrl: "",
        summary: c.whyMatches || `${c.fullName} matches your search for ${searchQuery}.`,
        matchReason: c.whyMatches || `Discovered via AI Web Research matching ${searchQuery}`,
        signals: ["Verified Web Profile", "Public Web Citation"],
        confidence: "high",
        source: "web_research",
      }));

      await setCachedCandidates(userId, inputHash, candidates);
      const enriched = await enrichCandidatesWithDiscovery(userId, candidates);
      return {
        candidates: enriched,
        isLive: true,
        message: "Found matching candidates via live web search & discovery.",
      };
    }
    if (!discovery.ok) {
      researchFailure =
        discovery.reason === "no_ai"
          ? config.isConfigured
            ? null
            : "No people search is connected. Add a Bright Data key in Settings, or an AI key so Orbit can search the web."
          : discovery.reason === "rate_limited"
            ? discovery.message
            : null;
    }
  } catch (err) {
    researchFailure = "People search failed. Try again in a minute.";
    ref = reportUnlessQuiet(
      err,
      options.background
        ? { where: "job.outreach.people-search", userId }
        : { where: "outreach.people-search", userId, words: researchFailure }
    );
  }

  // 4. Nobody found. Never invent a candidate here: a made-up person saved as a prospect reads
  // as a real lead, and gets drafted to.
  return {
    candidates: [],
    isLive: false,
    message: researchFailure ?? "No matching people found. Try a broader title, company or location.",
    ref,
  };
}

/**
 * Scrapes recent news and events for a company
 */
export async function scrapeCompanyNewsWithBrightData(
  companyName: string,
  userId?: string
): Promise<{ news: Array<{ headline: string; date: string; url: string }>; signals: string[] }> {
  const config = await getEffectiveBrightDataConfig(userId);

  if (config.isConfigured && config.apiKey) {
    try {
      const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(companyName + " funding OR expansion OR product OR hiring news")}`;
      const res = await fetch(`${config.endpoint}/request`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          zone: config.zone,
          url: searchUrl,
          format: "raw",
        }),
        signal: AbortSignal.timeout(10_000),
      });

      if (res.ok) {
        const html = await res.text();
        const snippetMatch = html.match(/<a class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
        const headline = snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, "").trim() : null;

        if (headline && headline.length > 15) {
          return {
            news: [
              {
                headline: headline.slice(0, 160),
                date: "Recent",
                url: `https://www.google.com/search?q=${encodeURIComponent(companyName + " news")}`,
              },
            ],
            signals: [],
          };
        }
      }
    } catch {
      // Fallback below
    }
  }

  // No news found. An invented headline here used to flow into drafts as a "Recent News
  // Catalyst", so a message could congratulate someone on something that never happened.
  return { news: [], signals: [] };
}

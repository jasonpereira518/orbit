import { createHash } from "node:crypto";
import { z } from "zod";
import { getVercelOidcTokenSync } from "@vercel/oidc";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { rateLimitBuckets } from "@/db/schema";
import { putAvatarBlob, putSharedAvatarBlob } from "@/lib/avatar-blob";
import { ERROR_SOURCES, recordErrorEvent } from "@/lib/error-events";
import { linkedinSlug } from "@/lib/duplicates";
import { internalFetch } from "@/lib/internal-auth";
import { guardedFetch, readBodyCapped } from "@/lib/net-guard";
import { reportError } from "@/lib/report-error";
import { RATE_LIMITS, consumeBucket, isRateLimitedError } from "@/lib/rate-limit";
import {
  fetchLinkedInOgImageDirect,
  isLinkedInDirectRateLimited,
  LinkedInDirectRateLimitError,
} from "@/lib/linkedin-scraper";
import {
  isDurableAvatarUrl,
  isUnfetchableImageUrl,
} from "@/lib/contact-avatar-url";
import { libravatarAvatarUrl } from "@/lib/avatar-sources";

export {
  hasFreshNoPhotoMarker,
  isDurableAvatarUrl,
  isUnfetchableImageUrl,
  isUnusableAvatarUrl,
  noPhotoMarker,
  resolveContactPhotoUrl,
} from "@/lib/contact-avatar-url";

/**
 * Max raw download we'll attempt before giving up. Must not exceed the encoder's own input
 * limit (`AVATAR_ENCODE_MAX_INPUT_BYTES` in `avatar-encode.ts`, which this file may not
 * import), or the route would 413 a photo we chose to fetch.
 */
const MAX_DOWNLOAD_BYTES = 5_000_000;
/** Target max for the sharp-decode fallback path (raw bytes, unresized). */
const MAX_PERSIST_BYTES = 220_000;
/** Max encoded bytes we'll inline when Blob storage isn't configured. */
const MAX_INLINE_BYTES = 120_000;

/** How many LinkedIn photos to resolve per backfill tick. */
export const AVATAR_BACKFILL_BATCH_SIZE = 5;
/**
 * The action boundary for `backfillContactAvatars` (`parseInput` in `@/lib/action`). The
 * avatar-backfill route forwards up to 5,000 ids the client already gave up on; the batch
 * size is still clamped to `AVATAR_BACKFILL_BATCH_SIZE` by the action.
 */
export const avatarBackfillOptionsSchema = z
  .object({
    limit: z.number().optional(),
    skipIds: z.array(z.string().max(100)).max(5_000).optional(),
  })
  .strict();

/**
 * Wall-clock budget for one backfill tick. The tick runs as a server action on whatever
 * page is open, so it must return well inside the function ceiling whatever the network
 * does; anything unattempted is simply pending for the next tick.
 */
export const AVATAR_BACKFILL_BUDGET_MS = 15_000;

/**
 * Thrown when the photo store itself fails, as opposed to a contact simply
 * having no findable photo. Callers stop the whole run on this — retrying
 * every contact against a broken store just burns quota and shows no progress.
 */
export class AvatarStorageError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AvatarStorageError";
  }
}

/**
 * True when Vercel Blob has credentials to talk to a store: a read-write token, or a store
 * connected through OIDC (`BLOB_STORE_ID`) plus an OIDC token to sign in with.
 *
 * On Vercel the OIDC token is NOT an env var at runtime: it arrives on each request as the
 * `x-vercel-oidc-token` header. `getVercelOidcTokenSync` reads that header (then the env var,
 * which is what `vercel env pull` gives local dev), the same lookup the Blob SDK makes. Reading
 * only `process.env.VERCEL_OIDC_TOKEN` made production report "no storage" for an OIDC store,
 * so every photo went inline and the shared photo pool never filled.
 */
export function hasBlobStorage(): boolean {
  if (process.env.BLOB_READ_WRITE_TOKEN?.trim()) return true;
  if (!process.env.BLOB_STORE_ID?.trim()) return false;
  try {
    return Boolean(getVercelOidcTokenSync().trim());
  } catch {
    return false;
  }
}

/**
 * The pre-OIDC check, env vars only. Email attachments are written `access: "private"`, and
 * Orbit's one store is public, where private writes fail; they stay off in production (as
 * before) until a private store is connected. Use {@link hasBlobStorage} everywhere else.
 * ponytail: drop this once a private store exists and attachments get their own credentials.
 */
export function hasBlobTokenInEnv(): boolean {
  return Boolean(
    process.env.BLOB_READ_WRITE_TOKEN?.trim() ||
      (process.env.VERCEL_OIDC_TOKEN?.trim() && process.env.BLOB_STORE_ID?.trim())
  );
}

let warnedMissingBlob = false;

function warnMissingBlobOnce() {
  if (warnedMissingBlob) return;
  warnedMissingBlob = true;
  console.warn(
    "[avatars] BLOB_READ_WRITE_TOKEN is not set - storing photos inline instead. " +
      "Provision a Vercel Blob store to keep them out of Postgres."
  );
}

/**
 * A photo source refused us for quota. This is a DEFERRAL, never a "no photo".
 *
 * Both free tiers are quota'd too, not just Microlink: unavatar.io's anonymous limit is
 * 25 lookups a day (`x-rate-limit-limit: 25`, `retry-after` ~86,400s). Before this class
 * existed, a 429 from Unavatar came back from `downloadImageBytes` as a plain null, the
 * backfill recorded the contact as having no photo, and `profile_image_checked_at` then
 * muted it for 30 days — so after the first 25 lookups of a day, the rest of the network
 * was written off for a month, even though ~70% of LinkedIn profiles DO resolve there.
 */
export class AvatarSourceRateLimitError extends Error {
  readonly resetAt: number;
  readonly source: string;

  constructor(resetAt: number, source: string, message = `${source} rate limit hit`) {
    super(message);
    this.name = "AvatarSourceRateLimitError";
    this.resetAt = resetAt;
    this.source = source;
  }
}

/** Thrown when Microlink quota is exhausted. */
export class MicrolinkRateLimitError extends AvatarSourceRateLimitError {
  constructor(resetAt: number) {
    super(resetAt, "microlink", "LinkedIn photo lookup rate limit hit");
    this.name = "MicrolinkRateLimitError";
  }
}

export type AvatarQuotaSource = "linkedin_direct" | "unavatar" | "microlink" | "extension";

/**
 * Takes one lookup from the user's daily slice and from the app-wide allowance for this
 * source. Returns the deferral to throw when either is spent, or null to go ahead.
 * `userId: null` is for tests and scripts only. Direct scraping and extension captures
 * are free and unmetered (concurrency-managed, not vendor-capped).
 */
function unavatarApiKey(): string | null {
  const key = process.env.UNAVATAR_API_KEY?.trim();
  return key || null;
}

export function hasMicrolinkApiKey(): boolean {
  return Boolean(process.env.MICROLINK_API_KEY?.trim());
}

export function avatarSourceDailyLimit(source: "unavatar" | "microlink"): number {
  if (source === "unavatar" && unavatarApiKey()) {
    return 50;
  }
  return RATE_LIMITS.avatarSourceShared.limit;
}

/**
 * Takes one lookup from the user's daily slice and from the app-wide allowance for this
 * source. Returns the deferral to throw when either is spent, or null to go ahead.
 * `userId: null` is for tests and scripts only. Direct scraping and extension captures
 * are free and unmetered (concurrency-managed, not vendor-capped).
 */
export async function claimAvatarSourceLookup(
  source: AvatarQuotaSource,
  userId: string | null
): Promise<AvatarSourceRateLimitError | null> {
  if (userId === null || source === "linkedin_direct" || source === "extension") return null;
  const label = source === "unavatar" ? "unavatar.io" : "microlink";
  try {
    await consumeBucket("avatarSource.user", `${source}:${userId}`, RATE_LIMITS.avatarSourceUser);
    if (!(source === "microlink" && hasMicrolinkApiKey())) {
      await consumeBucket("avatarSource.shared", source, {
        limit: avatarSourceDailyLimit(source),
        windowSec: RATE_LIMITS.avatarSourceShared.windowSec,
      });
    }
    return null;
  } catch (err) {
    const retryAfterMs = isRateLimitedError(err) ? err.retryAfterSec * 1000 : 60_000;
    return new AvatarSourceRateLimitError(Date.now() + retryAfterMs, label);
  }
}

/** Process-local Unavatar cooldown (ms since epoch). Same shape as Microlink's. */
let unavatarCooldownUntil = 0;

function noteUnavatarRateLimit(resetAtMs: number) {
  unavatarCooldownUntil = Math.max(unavatarCooldownUntil, resetAtMs, Date.now() + 60_000);
}

/** Process-local Microlink cooldown (ms since epoch). */
let microlinkCooldownUntil = 0;

export function getMicrolinkCooldownUntil(): number {
  return microlinkCooldownUntil;
}

export function isMicrolinkRateLimited(now = Date.now()): boolean {
  return now < microlinkCooldownUntil;
}

function noteMicrolinkRateLimit(resetAtMs: number) {
  const until = Math.max(resetAtMs, Date.now() + 60_000);
  if (until > microlinkCooldownUntil) {
    microlinkCooldownUntil = until;
    // The cooldown itself is per-lambda module state and invisible to any dashboard;
    // this is the only durable trace that Microlink quota was hit. Bounded by the
    // cooldown, so it cannot spam.
    void recordErrorEvent({
      source: ERROR_SOURCES.avatarMicrolink,
      kind: "rate_limited",
      context: { cooldownUntil: new Date(until).toISOString() },
    });
  }
}

function parseRateLimitReset(res: Response): number {
  const resetHeader = res.headers.get("x-rate-limit-reset");
  if (resetHeader) {
    const asNum = Number(resetHeader);
    if (Number.isFinite(asNum) && asNum > 0) {
      // Microlink uses UTC epoch seconds.
      return asNum > 1e12 ? asNum : asNum * 1000;
    }
  }
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Date.now() + seconds * 1000;
    }
  }
  return Date.now() + 60_000;
}

function noteMicrolinkHeaders(res: Response) {
  // An absent header is not "zero remaining": `Number(null)` is 0, which used to trip a
  // cooldown on every Microlink response that simply omitted the header.
  const raw = res.headers.get("x-rate-limit-remaining");
  if (raw === null || raw.trim() === "") return;
  const remaining = Number(raw);
  if (Number.isFinite(remaining) && remaining <= 0) {
    noteMicrolinkRateLimit(parseRateLimitReset(res));
  }
}

const RASTER_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

/** Parse a `data:image/...;base64,...` URL into bytes. */
export function parseImageDataUrl(
  dataUrl: string
): { buf: Buffer; contentType: string } | null {
  if (!dataUrl.startsWith("data:image/")) return null;
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  const meta = dataUrl.slice(5, comma);
  const contentType = (meta.split(";")[0] || "image/jpeg").toLowerCase();
  // `/api/avatars/[contactId]` serves this type verbatim from Orbit's own origin, so only
  // raster formats pass: an `image/svg+xml` data URL there is script on the app's origin.
  if (!RASTER_IMAGE_TYPES.has(contentType)) return null;
  const b64 = dataUrl.slice(comma + 1);
  if (!b64) return null;
  return { buf: Buffer.from(b64, "base64"), contentType };
}

/**
 * Resolve a LinkedIn profile photo and return a durable URL.
 *
 * Unavatar runs first: it costs nothing and, measured against 25 real LinkedIn
 * profiles, returned a genuine headshot for 18 of them (a generated SVG silhouette for
 * the rest, which `downloadImageBytes` rejects). It is NOT unmetered — the anonymous
 * limit is 25 lookups a day — so both tiers are quota'd, and together they give roughly
 * 50 lookups a day rather than 25.
 *
 * Throws {@link AvatarSourceRateLimitError} whenever a quota'd tier refused us and no
 * photo was found, so callers defer the contact instead of recording it as photoless.
 *
 * `userId` pays for the lookup from its daily share; null only in tests.
 */
export async function fetchLinkedInPhotoUrl(
  contactId: string,
  linkedinUrl: string,
  userId: string | null
): Promise<string | null> {
  return (await fetchLinkedInPhoto(linkedinUrl, userId, { contactId }))?.url ?? null;
}

/** An https `media.licdn.com` URL with a `/profile-displayphoto…` or `/profile-framedphoto…` path segment: a LinkedIn profile photo. */
export function isLinkedInProfilePhoto(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === "media.licdn.com" &&
      parsed.pathname.split("/").some((seg) => seg.startsWith("profile-displayphoto") || seg.startsWith("profile-framedphoto"))
    );
  } catch {
    return false;
  }
}

/** Where a resolved photo is stored: the contact's own object, or the shared pool's. */
export type AvatarTarget = { contactId: string } | { sharedSlug: string };

const LINKEDIN_DIRECT_COOLDOWN_BUCKET = "avatarSource.cooldown:linkedin_direct";
const LINKEDIN_DIRECT_COOLDOWN_WINDOW_SEC = 1800; // 30 minutes across cold lambdas

async function isLinkedInDirectCooldownActive(now = Date.now()): Promise<boolean> {
  if (isLinkedInDirectRateLimited(now)) return true;
  try {
    const db = await getDb();
    const [row] = await db
      .select({ windowStartedAt: rateLimitBuckets.windowStartedAt })
      .from(rateLimitBuckets)
      .where(eq(rateLimitBuckets.bucket, LINKEDIN_DIRECT_COOLDOWN_BUCKET))
      .limit(1);
    if (!row) return false;
    return now - row.windowStartedAt.getTime() < LINKEDIN_DIRECT_COOLDOWN_WINDOW_SEC * 1000;
  } catch {
    return false;
  }
}

async function recordLinkedInDirectCooldown(): Promise<void> {
  try {
    await consumeBucket("avatarSource.cooldown", "linkedin_direct", {
      limit: 1,
      windowSec: LINKEDIN_DIRECT_COOLDOWN_WINDOW_SEC,
    });
  } catch {
    // Already latched or DB unavailable; in-memory cooldown still applies.
  }
}

/** {@link fetchLinkedInPhotoUrl}, also saying which tier found the photo, stored at `target`. */
export async function fetchLinkedInPhoto(
  linkedinUrl: string,
  userId: string | null,
  target: AvatarTarget,
  /** `skipDirect` / `skipUnavatar` / `skipMicrolink`: let callers skip an already-tried or exhausted tier. */
  opts?: { skipDirect?: boolean; skipUnavatar?: boolean; skipMicrolink?: boolean }
): Promise<{ url: string; source: AvatarQuotaSource } | null> {
  // A shared-pool photo is stored under `sharedSlug`, so it must be looked up by exactly that
  // slug too. Re-deriving it from the URL can name a different person (`/IN/a/in/b`).
  const slug = "sharedSlug" in target ? target.sharedSlug : linkedinSlug(linkedinUrl);
  if (!slug) return null;

  let deferred: AvatarSourceRateLimitError | null = null;

  // Tier 1: Direct LinkedIn public profile scrape (100% free, zero third-party quota)
  const skipDirectCheck = opts?.skipDirect || (userId !== null && (await isLinkedInDirectCooldownActive()));
  if (!skipDirectCheck && !isLinkedInDirectRateLimited()) {
    try {
      const directImageUrl = await fetchLinkedInOgImageDirect(slug);
      if (directImageUrl && ("contactId" in target || isLinkedInProfilePhoto(directImageUrl))) {
        const photoUrl = await downloadAndPersist(target, directImageUrl);
        if (photoUrl) return { url: photoUrl, source: "linkedin_direct" };
      }
    } catch (err) {
      if (err instanceof LinkedInDirectRateLimitError) {
        if (userId !== null) await recordLinkedInDirectCooldown();
        deferred = new AvatarSourceRateLimitError(err.resetAt, "linkedin_direct");
      } else if (err instanceof AvatarStorageError) {
        throw err;
      }
    }
  }

  // Tier 2: Free tier Unavatar (25 anonymous lookups a day, or 50 with UNAVATAR_API_KEY)
  if (!opts?.skipUnavatar) {
    if (Date.now() < unavatarCooldownUntil) {
      deferred = new AvatarSourceRateLimitError(unavatarCooldownUntil, "unavatar.io");
    } else {
      const budget = await claimAvatarSourceLookup("unavatar", userId);
      if (budget) {
        deferred = budget;
      } else {
        const unavatarUrl = `https://unavatar.io/linkedin/${encodeURIComponent(slug)}?fallback=false`;
        try {
          const fromUnavatar = await downloadAndPersistUnavatar(target, unavatarUrl);
          if (fromUnavatar) return { url: fromUnavatar, source: "unavatar" };
        } catch (err) {
          if (!(err instanceof AvatarSourceRateLimitError)) throw err;
          noteUnavatarRateLimit(err.resetAt);
          deferred = err;
        }
      }
    }
  }

  // Tier 3: Microlink fallback (metered tier)
  if (opts?.skipMicrolink) {
    if (deferred) throw deferred;
    return null;
  }
  if (isMicrolinkRateLimited()) {
    throw new MicrolinkRateLimitError(getMicrolinkCooldownUntil());
  }
  const microlinkBudget = await claimAvatarSourceLookup("microlink", userId);
  if (microlinkBudget) throw deferred ?? microlinkBudget;

  // Rebuilt from the slug, never passed through: a free-text field only has to CONTAIN
  // "linkedin.com/in/" (`https://attacker.tld/?linkedin.com/in/x`), and Microlink would then
  // hand back the attacker page's og:image for us to download.
  const normalized = `https://www.linkedin.com/in/${slug}`;

  try {
    const imageUrl = await resolveLinkedInOgImage(normalized);
    // The pool is shared across accounts: only a LinkedIn profile photo goes in, never a
    // banner, post image or logo the og:image happened to be.
    if (imageUrl && ("contactId" in target || isLinkedInProfilePhoto(imageUrl))) {
      const photoUrl = await downloadAndPersist(target, imageUrl);
      if (photoUrl) return { url: photoUrl, source: "microlink" };
    }
  } catch (err) {
    // A broken photo store, or exhausted quota, are both worth surfacing.
    if (err instanceof AvatarStorageError) throw err;
    if (err instanceof AvatarSourceRateLimitError) throw err;
  }

  // If higher tiers hit a rate limit and subsequent tiers found nothing, defer rather than failing.
  if (deferred) throw deferred;
  return null;
}

/**
 * Resolve a photo from Gravatar by email address. Free and unmetered, so it runs
 * alongside Unavatar ahead of Microlink's quota.
 *
 * `d=404` is load-bearing. Without it Gravatar happily serves a generated identicon
 * for every address on earth, so we would persist a placeholder for every contact
 * and — because that placeholder is a perfectly valid JPEG — never look again.
 */
export async function fetchGravatarPhotoUrl(
  contactId: string,
  email: string
): Promise<string | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized.includes("@")) return null;
  const hash = createHash("sha256").update(normalized, "utf8").digest("hex");
  return (
    (await downloadAndPersistAvatar(contactId, gravatarAvatarUrl(hash))) ??
    (await downloadAndPersistAvatar(contactId, libravatarAvatarUrl(hash)))
  );
}

/**
 * Fetch an X/Twitter avatar via Unavatar (Tier 3: consumes Unavatar quota, kept per-contact).
 */
export async function fetchUnavatarXPhoto(
  contactId: string,
  xHandle: string,
  userId: string | null
): Promise<string | null> {
  const handle = xHandle.trim().replace(/^@+/, "").toLowerCase();
  if (!handle || !/^[a-z0-9_]{1,15}$/.test(handle)) return null;
  if (Date.now() < unavatarCooldownUntil) {
    throw new AvatarSourceRateLimitError(unavatarCooldownUntil, "unavatar.io");
  }
  const budget = await claimAvatarSourceLookup("unavatar", userId);
  if (budget) throw budget;
  const unavatarUrl = `https://unavatar.io/x/${encodeURIComponent(handle)}?fallback=false`;
  try {
    return await downloadAndPersistUnavatar({ contactId }, unavatarUrl);
  } catch (err) {
    if (err instanceof AvatarSourceRateLimitError) noteUnavatarRateLimit(err.resetAt);
    throw err;
  }
}

/**
 * Fetch from `unavatar.io`, attaching `UNAVATAR_API_KEY` strictly on the `unavatar.io` hop.
 * Any redirect returned by Unavatar is followed via `downloadImageBytes` (guardedFetch) with
 * NO API key header so the credential can never leak to third-party CDNs.
 */
async function downloadAndPersistUnavatar(
  target: AvatarTarget,
  unavatarUrl: string,
  deps?: ImageFetchDeps
): Promise<string | null> {
  const apiKey = unavatarApiKey();
  if (!apiKey) return downloadAndPersist(target, unavatarUrl, deps);

  try {
    const parsed = new URL(unavatarUrl);
    if (parsed.protocol !== "https:" || parsed.hostname !== "unavatar.io") {
      return null;
    }
    const res = await fetch(parsed.toString(), {
      headers: {
        "x-api-key": apiKey,
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
    });
    if (res.status === 429) {
      throw new AvatarSourceRateLimitError(parseRateLimitReset(res), "unavatar.io");
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      const location = res.headers.get("location");
      if (!location) return null;
      const nextUrl = new URL(location, parsed).href;
      return downloadAndPersist(target, nextUrl, deps);
    }
    if (!res.ok) return null;

    const contentType = (res.headers.get("content-type") || "image/jpeg")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!contentType.startsWith("image/") || isVectorContentType(contentType)) return null;
    const buf = await readBodyCapped(res, MAX_DOWNLOAD_BYTES);
    if (!buf || buf.byteLength === 0 || looksLikeSvg(buf)) return null;
    return persistAvatar(target, buf, contentType, unavatarUrl);
  } catch (err) {
    if (err instanceof AvatarSourceRateLimitError || err instanceof AvatarStorageError) throw err;
    return null;
  }
}

/** Gravatar's image URL for an address's sha256 (lowercased, trimmed); `d=404`, see above. */
export function gravatarAvatarUrl(sha256Hex: string): string {
  return `https://gravatar.com/avatar/${sha256Hex}?s=256&d=404`;
}

/**
 * Download an external image and store it durably, or null when the image
 * can't be fetched or decoded. Throws {@link AvatarStorageError} when the
 * photo store itself is broken.
 */
export async function downloadAndPersistAvatar(
  contactId: string,
  imageUrl: string,
  deps?: ImageFetchDeps
): Promise<string | null> {
  return downloadAndPersist({ contactId }, imageUrl, deps);
}

/** {@link downloadAndPersistAvatar} into the shared LinkedIn photo pool (Blob only). */
export async function downloadAndPersistSharedAvatar(
  slug: string,
  imageUrl: string
): Promise<string | null> {
  return downloadAndPersist({ sharedSlug: slug }, imageUrl);
}

async function downloadAndPersist(
  target: AvatarTarget,
  imageUrl: string,
  deps?: ImageFetchDeps
): Promise<string | null> {
  // A durable URL is some contact's own object: never adopt it into the shared pool.
  if (isDurableAvatarUrl(imageUrl)) return "contactId" in target ? imageUrl : null;
  if (isUnfetchableImageUrl(imageUrl)) return null;

  // The bigger LinkedIn size first, the URL we were given if that is refused (the signed
  // query string may not allow a size it was not issued for). A quota error from the first
  // try is not swallowed: the second would only repeat it.
  const larger = largerLinkedInPhotoUrl(imageUrl);
  const downloaded =
    (larger && (await downloadImageBytes(larger, deps))) || (await downloadImageBytes(imageUrl, deps));
  if (!downloaded) return null;
  return persistAvatar(target, downloaded.buf, downloaded.contentType, imageUrl);
}

/**
 * A photograph is never a vector.
 *
 * Unavatar answers LinkedIn lookups with HTTP 200 and a GENERATED PERSON SILHOUETTE
 * in SVG — it ignores `fallback=false` for that provider. sharp decodes SVG happily,
 * so without this guard the placeholder is stored as though it were a real headshot
 * and `isDurableAvatarUrl` then reports it as done, meaning the contact is never
 * looked at again. Every LinkedIn contact would end up with a permanent fake face.
 *
 * A silhouette that admits it is a silhouette is strictly better than one that lies:
 * the honest one is retryable and reads as "no photo yet".
 */
function isVectorContentType(contentType: string): boolean {
  const type = contentType.toLowerCase();
  return type === "image/svg+xml" || type === "image/svg";
}

/**
 * Magic-byte check, for placeholders whose content-type does not admit to being SVG. Any
 * markup-looking head counts (a leading comment or doctype hides `<svg` from a prefix
 * test): SVG is script-capable, so it must never be stored as a photo.
 */
function looksLikeSvg(buf: Buffer): boolean {
  const head = buf.subarray(0, 1024).toString("utf8").trimStart().toLowerCase();
  return head.startsWith("<") || head.includes("<svg");
}

/**
 * A JPEG starts FFD8 and ends FFD9. One with the first and not the last was cut short. Looks
 * at the final few bytes rather than the very last two: some encoders pad after the marker.
 */
export function isTruncatedJpeg(buf: Buffer): boolean {
  if (buf.byteLength < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return false;
  return !buf.subarray(-16).includes(Buffer.from([0xff, 0xd9]));
}

/**
 * LinkedIn serves each photo at the size named in its URL (`profile-displayphoto-shrink_100_100`
 * is a 100px thumbnail). A capture from a feed or list holds the small one, which is what made
 * some photos so soft. Ask for the 800px one instead; null when the URL is not a LinkedIn photo
 * or is already big enough. The caller falls back to the original if LinkedIn refuses.
 */
export function largerLinkedInPhotoUrl(url: string): string | null {
  if (!isLinkedInProfilePhoto(url)) return null;
  const bigger = url.replace(
    /(profile-(?:display|framed)photo-shrink_)(\d+)_(\d+)/g,
    (m, prefix: string, w: string) => (Number(w) >= 800 ? m : `${prefix}800_800`)
  );
  return bigger === url ? null : bigger;
}

/**
 * How a download reaches the network. `guardedFetch` by default: the URL can be anything a
 * user or a scraped page supplied (the extension's `photoUrl`, an `og:image`), so the SSRF
 * guard runs on every redirect hop. A test serving from a local port passes plain `fetch`.
 */
export type ImageFetchDeps = {
  fetch: (url: string, init: Omit<RequestInit, "redirect">) => Promise<Response | null>;
};

const guardedImageDeps: ImageFetchDeps = { fetch: (url, init) => guardedFetch(url, init) };

export async function downloadImageBytes(
  imageUrl: string,
  deps: ImageFetchDeps = guardedImageDeps
): Promise<{ buf: Buffer; contentType: string } | null> {
  const fromDataUrl = parseImageDataUrl(imageUrl);
  if (fromDataUrl) return fromDataUrl;
  if (isUnfetchableImageUrl(imageUrl)) return null;

  try {
    const res = await deps.fetch(imageUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        Referer: "https://www.linkedin.com/",
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res) return null;
    if (res.status === 429) {
      throw new AvatarSourceRateLimitError(parseRateLimitReset(res), new URL(res.url || imageUrl).host);
    }
    if (!res.ok) return null;

    const contentType = (res.headers.get("content-type") || "image/jpeg")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!contentType.startsWith("image/")) return null;
    if (isVectorContentType(contentType)) return null;

    const buf = await readBodyCapped(res, MAX_DOWNLOAD_BYTES);
    if (!buf || buf.byteLength === 0) return null;
    // Sniff too: a placeholder served as image/png that is really SVG still counts.
    if (looksLikeSvg(buf)) return null;
    return { buf, contentType };
  } catch (err) {
    // Quota is not a missing image — let callers defer instead of writing the contact off.
    if (err instanceof AvatarSourceRateLimitError) throw err;
    return null;
  }
}

/**
 * How long one encode round trip may take. It resizes a photo of at most 5MB, but it can
 * land on a cold function, and its caller is a backfill tick with a 15s budget.
 */
const AVATAR_ENCODE_TIMEOUT_MS = 8_000;

/**
 * The bytes are not an image the encoder can decode — the caller keeps them as they are.
 * Matched by name: off Vercel it is `avatar-encode.ts`'s own class that is thrown.
 */
class UndecodableImageError extends Error {
  name = "UndecodableImageError";
}

/** The encoder route itself failed — not the same thing as an image it cannot decode. */
class AvatarEncoderUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AvatarEncoderUnavailableError";
  }
}

/**
 * Encode through `/api/avatars/encode`, the one function that carries `sharp`.
 *
 * On Vercel `next.config.ts` strips `sharp` from every other function's bundle (it was
 * over a gigabyte of Functions Storage per deployment), so this is the only way to reach
 * it from there. Targets `getAppBaseUrl()` via `internalFetch`, like every other internal
 * kick — which means a preview deployment encodes on production.
 */
async function encodeViaRoute(buf: Buffer): Promise<Buffer> {
  let res: Response;
  try {
    res = await internalFetch("/api/avatars/encode", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Uint8Array(buf),
      signal: AbortSignal.timeout(AVATAR_ENCODE_TIMEOUT_MS),
    });
  } catch (err) {
    throw new AvatarEncoderUnavailableError("The photo encoder could not be reached", {
      cause: err,
    });
  }
  if (res.status === 422) throw new UndecodableImageError();
  if (!res.ok) {
    throw new AvatarEncoderUnavailableError(`The photo encoder answered ${res.status}`);
  }
  const out = Buffer.from(await res.arrayBuffer());
  if (out.byteLength === 0) throw new AvatarEncoderUnavailableError("The photo encoder sent no bytes");
  return out;
}

/**
 * Resize/compress to a small square JPEG.
 * LinkedIn CDN photos are often >180KB — we used to drop those entirely.
 */
async function encodeAvatar(
  buf: Buffer,
  contentType: string
): Promise<{ buf: Buffer; contentType: string } | null> {
  try {
    // `VERCEL` is exactly what gates the trace exclusion in next.config.ts: where `sharp` is
    // missing from this function's bundle we go over HTTP, everywhere else (dev, local
    // builds, tsx scripts) it is called directly.
    let out: Buffer;
    if (process.env.VERCEL) {
      out = await encodeViaRoute(buf);
    } else {
      const { encodeAvatarJpeg } = await import("@/lib/avatar-encode");
      out = await encodeAvatarJpeg(buf);
    }
    return { buf: out, contentType: "image/jpeg" };
  } catch (err) {
    // Anything but an undecodable image is a broken encoder: a fault that would otherwise
    // store full-size photos everywhere with nothing to say so. Report it, then degrade.
    if (!(err instanceof Error && err.name === "UndecodableImageError")) {
      reportError(err, { where: "avatar.encode", level: "warning" });
    }
    // Fall back to raw bytes when the image can't be encoded (rare formats).
    if (
      !contentType.startsWith("image/") ||
      buf.byteLength === 0 ||
      buf.byteLength > MAX_PERSIST_BYTES
    ) {
      return null;
    }
    // A JPEG cut off mid-download is the one image the encoder is RIGHT to refuse. Stored
    // raw, browsers still draw it: sharp where the data ran out, a coarse blocky band
    // across the face where the last scan was half-sent, and it stays that way forever
    // because a stored photo is never looked at again. Refuse it, so the caller tries the
    // next source instead.
    if (isTruncatedJpeg(buf)) return null;
    return { buf, contentType };
  }
}

/**
 * Store a photo durably and return the URL to keep on the contact.
 *
 * Blob storage is the preferred home, at a stable per-contact path so
 * re-fetches overwrite instead of orphaning. When no Blob store is configured
 * we inline the (already tiny) JPEG as a data URL — still durable as far as
 * the rest of the app is concerned, and served via `/api/avatars/[contactId]`.
 * A Blob store that *is* configured but rejects the upload is a real failure
 * and throws, so callers stop instead of silently reporting "no photo".
 */
async function persistAvatar(
  target: AvatarTarget,
  buf: Buffer,
  contentType: string,
  rawImageUrl?: string
): Promise<string | null> {
  const encoded = await encodeAvatar(buf, contentType);
  if (!encoded) return null;

  if (!hasBlobStorage()) {
    // When no Blob store is configured, the contact stores inline data URL.
    if ("contactId" in target) {
      warnMissingBlobOnce();
      if (encoded.buf.byteLength > MAX_INLINE_BYTES) return null;
      return `data:${encoded.contentType};base64,${encoded.buf.toString("base64")}`;
    }
    // For sharedSlug, if Blob is unconfigured but we have a valid https media.licdn.com image,
    // return it so linkedin_avatars can store the https URL for other accounts to share.
    if (rawImageUrl && rawImageUrl.startsWith("https://") && isLinkedInProfilePhoto(rawImageUrl)) {
      return rawImageUrl;
    }
    return null;
  }

  try {
    return "sharedSlug" in target
      ? await putSharedAvatarBlob(target.sharedSlug, encoded.buf, encoded.contentType)
      : await putAvatarBlob(target.contactId, encoded.buf, encoded.contentType);
  } catch (err) {
    throw new AvatarStorageError(
      `Couldn't save the photo to Blob storage: ${
        err instanceof Error ? err.message : String(err)
      }`,
      { cause: err }
    );
  }
}

async function resolveLinkedInOgImage(
  linkedinUrl: string
): Promise<string | null> {
  if (isMicrolinkRateLimited()) {
    throw new MicrolinkRateLimitError(getMicrolinkCooldownUntil());
  }

  try {
    const endpoint = new URL("https://api.microlink.io/");
    endpoint.searchParams.set("url", linkedinUrl);
    endpoint.searchParams.set("palette", "false");

    const headers: Record<string, string> = { Accept: "application/json" };
    const apiKey = process.env.MICROLINK_API_KEY?.trim();
    if (apiKey) {
      headers["x-api-key"] = apiKey;
    }

    const res = await fetch(endpoint, {
      headers,
      signal: AbortSignal.timeout(8_000),
    });

    noteMicrolinkHeaders(res);

    if (res.status === 429) {
      const resetAt = parseRateLimitReset(res);
      noteMicrolinkRateLimit(resetAt);
      throw new MicrolinkRateLimitError(resetAt);
    }
    if (!res.ok) return null;

    const json = (await res.json()) as {
      status?: string;
      code?: string | number;
      message?: string;
      data?: {
        image?: { url?: string } | string | null;
        logo?: { url?: string } | string | null;
      };
    };

    if (
      json.status === "fail" &&
      /rate.?limit|quota|too many/i.test(String(json.message ?? json.code ?? ""))
    ) {
      const resetAt = parseRateLimitReset(res);
      noteMicrolinkRateLimit(resetAt);
      throw new MicrolinkRateLimitError(resetAt);
    }

    if (json.status !== "success") return null;

    const candidates = [json.data?.image, json.data?.logo];
    for (const image of candidates) {
      const url = typeof image === "string" ? image : image?.url;
      if (!url?.startsWith("http")) continue;
      if (url.includes("static.licdn.com/aero")) continue;
      return url;
    }
    return null;
  } catch (err) {
    if (err instanceof MicrolinkRateLimitError) throw err;
    return null;
  }
}

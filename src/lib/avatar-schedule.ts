/**
 * Single source of truth for avatar check/refresh cadences and fairness reserves.
 *
 * Pure and DB-free so both SQL builders, server jobs, and pure smoke tests share the
 * exact same numbers without drift.
 */

export const DAY_MS = 86_400_000;

/**
 * Exponential miss backoff for genuine misses (days):
 *   miss #1 -> 14d (catches newly set photos quickly)
 *   miss #2 -> 60d
 *   miss #3+ -> 180d (stops burning quota on photoless people)
 */
export const MISS_BACKOFF_DAYS = [14, 60, 180] as const;

/**
 * Refresh cadence for existing photos (days), tiered by closeness and cross-account sharing:
 *   high     -> inner orbit OR shared by >= 3 accounts
 *   standard -> close/warm OR shared by 2 accounts
 *   low      -> dormant/untiered OR 1 account
 */
export const REFRESH_DAYS = {
  high: 90,
  standard: 180,
  low: 365,
} as const;

/**
 * Units of each quota'd source's daily allowance reserved for interactive lookups
 * (so profile opens and brand-new saves still feel instant while background fills run).
 */
export const AVATAR_POOL_FILL_INTERACTIVE_RESERVE = 5;

/** Guaranteed interactive lookups per user per day even under heavy multi-user load. */
export const AVATAR_USER_GUARANTEED_FLOOR = 2;

/** Apply +/- 20% jitter so batches imported together spread their future checks naturally. */
export function jitterMs(days: number, rng: () => number = Math.random): number {
  const factor = 0.8 + rng() * 0.4;
  return Math.round(days * DAY_MS * factor);
}

/** Days of backoff for the `missesAfterThis`-th consecutive genuine miss. */
export function missBackoffDays(missesAfterThis: number): number {
  const idx = Math.min(Math.max(Math.floor(missesAfterThis) - 1, 0), MISS_BACKOFF_DAYS.length - 1);
  return MISS_BACKOFF_DAYS[idx];
}

/** Next check timestamp after a genuine miss (never call for transient failures / 429s). */
export function nextAvatarMissDue(
  missesAfterThis: number,
  now = Date.now(),
  rng: () => number = Math.random
): Date {
  return new Date(now + jitterMs(missBackoffDays(missesAfterThis), rng));
}

/** Refresh interval in days for an existing photo, weighted by closeness and sharedness. */
export function avatarRefreshDays(
  tier?: string | null,
  ownerCount = 1
): number {
  if (tier === "inner" || ownerCount >= 3) return REFRESH_DAYS.high;
  if (tier === "close" || tier === "warm" || ownerCount >= 2) return REFRESH_DAYS.standard;
  return REFRESH_DAYS.low;
}

/** Next refresh timestamp for an existing photo (shared pool or free `public` source). */
export function nextAvatarRefreshDue(
  tier?: string | null,
  ownerCount = 1,
  now = Date.now(),
  rng: () => number = Math.random
): Date {
  return new Date(now + jitterMs(avatarRefreshDays(tier, ownerCount), rng));
}

/**
 * Sources that are never periodically re-scraped:
 *   - upload: user explicitly chose the photo
 *   - google / outlook: updated only on address-book delta sync
 *   - extension: refreshed passively when the user visits the profile in Chrome
 */
export const NON_PERIODIC_PHOTO_SOURCES = ["upload", "google", "outlook", "extension"] as const;

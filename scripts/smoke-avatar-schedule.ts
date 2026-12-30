import assert from "node:assert/strict";
import {
  AVATAR_POOL_FILL_INTERACTIVE_RESERVE,
  AVATAR_USER_GUARANTEED_FLOOR,
  DAY_MS,
  MISS_BACKOFF_DAYS,
  NON_PERIODIC_PHOTO_SOURCES,
  REFRESH_DAYS,
  avatarRefreshDays,
  jitterMs,
  missBackoffDays,
  nextAvatarMissDue,
  nextAvatarRefreshDue,
} from "../src/lib/avatar-schedule";

// Exponential miss backoff: 14d -> 60d -> 180d -> 180d
assert.deepEqual([...MISS_BACKOFF_DAYS], [14, 60, 180]);
assert.equal(missBackoffDays(0), 14);
assert.equal(missBackoffDays(1), 14);
assert.equal(missBackoffDays(2), 60);
assert.equal(missBackoffDays(3), 180);
assert.equal(missBackoffDays(10), 180);

// Jitter stays strictly within +/- 20%
assert.equal(jitterMs(10, () => 0), 8 * DAY_MS);
assert.equal(jitterMs(10, () => 0.5), 10 * DAY_MS);
assert.equal(jitterMs(10, () => 1), 12 * DAY_MS);

// Refresh tiers by closeness & cross-account sharing
assert.deepEqual(REFRESH_DAYS, { high: 90, standard: 180, low: 365 });
assert.equal(avatarRefreshDays("inner", 1), 90);
assert.equal(avatarRefreshDays("dormant", 3), 90);
assert.equal(avatarRefreshDays("close", 1), 180);
assert.equal(avatarRefreshDays("warm", 1), 180);
assert.equal(avatarRefreshDays(null, 2), 180);
assert.equal(avatarRefreshDays("dormant", 1), 365);
assert.equal(avatarRefreshDays(null, 1), 365);

// Next due timestamps apply jitter deterministically
const now = Date.UTC(2026, 0, 1);
assert.equal(nextAvatarMissDue(1, now, () => 0.5).getTime(), now + 14 * DAY_MS);
assert.equal(nextAvatarMissDue(2, now, () => 0.5).getTime(), now + 60 * DAY_MS);
assert.equal(nextAvatarMissDue(4, now, () => 0.5).getTime(), now + 180 * DAY_MS);
assert.equal(nextAvatarRefreshDue("inner", 1, now, () => 0.5).getTime(), now + 90 * DAY_MS);
assert.equal(nextAvatarRefreshDue("warm", 1, now, () => 0.5).getTime(), now + 180 * DAY_MS);
assert.equal(nextAvatarRefreshDue(null, 1, now, () => 0.5).getTime(), now + 365 * DAY_MS);

// Reserves & non-periodic sources
assert.equal(AVATAR_POOL_FILL_INTERACTIVE_RESERVE, 5);
assert.equal(AVATAR_USER_GUARANTEED_FLOOR, 2);
assert.deepEqual([...NON_PERIODIC_PHOTO_SOURCES], ["upload", "google", "outlook", "extension"]);

console.log("smoke-avatar-schedule: OK");

/**
 * The one cache tag on the waitlist's public reads (sign-up count, poll tally, demo switch),
 * which `waitlist-public-cache.ts` holds across every instance. Every write that changes
 * one of them calls `bustWaitlistPublic()` from the same hook that clears its memo.
 *
 * Why a tag and not a short TTL: an uptime monitor loads the waitlist once a minute, and any
 * read under five minutes apart keeps Neon Free's compute from ever sleeping. That alone spent
 * the month's 100 CU-hours by about the 17th (Nov 2026 and Dec 2026). Cached until a write,
 * the page costs no query at all between sign-ups.
 */
import { revalidateTag } from "next/cache";

export const WAITLIST_PUBLIC_TAG = "waitlist-public";

/**
 * Drops the cached reads so the next visit reads fresh. `expire: 0` because the writer has
 * just woken the database anyway: the next visitor should see the new number, not a stale one.
 *
 * Outside a Next request (smoke scripts, `tsx`) Next throws an invariant here and there is no
 * cache to drop, so that is swallowed; the 6-hour refresh covers anything else.
 */
export function bustWaitlistPublic(): void {
  try {
    revalidateTag(WAITLIST_PUBLIC_TAG, { expire: 0 });
  } catch {
    // No Next request store: nothing is cached here to drop.
  }
}

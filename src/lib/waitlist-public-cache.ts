/**
 * The waitlist's public reads, cached across instances (Next's data cache) until a write
 * busts `WAITLIST_PUBLIC_TAG`. Next-only: import it from pages and route handlers, never from
 * the libraries the smoke scripts run (`unstable_cache` needs a request).
 *
 * Each wrapper reads straight from the database, past the per-instance memos: a memo on
 * another instance may be up to a minute behind a write, and caching that here would pin it
 * until the next refresh. Reads that throw are not cached, so a database hiccup is retried.
 *
 * The 6-hour refresh only covers writes made outside the app (SQL by hand). The `v1` key
 * part is for a change to a value's shape: bump it, since this cache outlives a deploy.
 */
import { unstable_cache } from "next/cache";
import { readInterestProof } from "@/lib/interest-list-ticket";
import { getWaitlistDemoEnabled } from "@/lib/waitlist-demo";
import { readPollResultsFresh } from "@/lib/waitlist-poll-votes";
import { WAITLIST_PUBLIC_TAG } from "@/lib/waitlist-public-tag";

const OPTIONS = { tags: [WAITLIST_PUBLIC_TAG], revalidate: 6 * 60 * 60 };

/**
 * `unstable_cache`, or a plain read where Next has no cache to offer: a smoke script rendering
 * the page outside a request gets Next's "incrementalCache missing" invariant, and should
 * still see the page. On Vercel the cache is always there.
 */
function shared<T>(read: () => Promise<T>, key: string): () => Promise<T> {
  const cached = unstable_cache(read, [key, "v1"], OPTIONS);
  return () =>
    cached().catch((err: unknown) => {
      if (err instanceof Error && err.message.includes("incrementalCache missing")) return read();
      throw err;
    });
}

export const cachedInterestProof = shared(() => readInterestProof(), "waitlist-proof");

export const cachedPollResults = shared(() => readPollResultsFresh(), "waitlist-poll-results");

/** Throws on a failed read (`fresh`), so the caller's fallback applies and nothing is cached. */
export const cachedWaitlistDemo = shared(() => getWaitlistDemoEnabled({ fresh: true }), "waitlist-demo");

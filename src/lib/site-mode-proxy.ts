/**
 * The proxy's read of the stealth switch (`site_settings.stealth_enabled`).
 *
 * WHY NOT `@/db`. The app's database module opens PGlite when there is no `DATABASE_URL`, and
 * PGlite is single-writer: a second instance in the proxy's bundle would sit beside the app's
 * own on the same `.data/pglite` directory and corrupt it. So the proxy talks to Neon directly
 * with one statement, and without `DATABASE_URL` (a local worktree) it uses the env default —
 * the console's switch then only reaches the proxy on a Neon-backed server. Nothing is lost
 * there in practice: a worktree without Clerk keys runs as the demo account, which is signed
 * in, and stealth never redirects a signed-in visitor.
 *
 * CACHED per instance, stale-while-revalidate. Only an instance's FIRST read waits on the
 * database (at most `READ_TIMEOUT_MS`); after that every request answers from memory at once,
 * and the first one after each scheduler mark (:00, :30) refreshes it in the background
 * (`after`) for the next one. So a toggle reaches every instance within half an hour plus one
 * request, or at once with a redeploy. A read that fails or runs long answers with the last
 * value this instance saw, else the env default — a database hiccup never decides who can see
 * the site on its own — and a failed one is tried again after `RETRY_MS`.
 *
 * WHY THE SCHEDULER'S MARKS: Neon Free suspends its compute after 5 idle minutes, so anything
 * read every 5 minutes or faster keeps it awake all month, about 186 compute-hours of the 100
 * the plan has. A monitor loading `/` once a minute did that, with a 10 s cache and again with
 * a 5-minute one. Just after a mark the scheduled jobs have the database awake anyway.
 * ponytail: per-instance staleness; an instant toggle everywhere needs a shared store (Global
 * Config, or an ISR route the toggle revalidates).
 */
import { after } from "next/server";
import { neon } from "@neondatabase/serverless";
import { TICK_MINUTES } from "@/lib/schedules";
import { resolveStealth } from "@/lib/waitlist-host";

const TICK_MS = TICK_MINUTES * 60_000;
export const RETRY_MS = 5 * 60_000;
const READ_TIMEOUT_MS = 1_500;

/** `refreshAt` is when the answer is next due a read; 0 until this instance has one. */
type ProxyStealthCache = { value: boolean; refreshAt: number; inflight?: Promise<boolean> };

const globalForProxy = globalThis as unknown as {
  orbitProxyStealth?: ProxyStealthCache;
  orbitProxyNeon?: ReturnType<typeof neon>;
};

async function readStored(databaseUrl: string): Promise<boolean | null> {
  globalForProxy.orbitProxyNeon ??= neon(databaseUrl);
  const rows = (await globalForProxy.orbitProxyNeon`
    SELECT stealth_enabled FROM site_settings WHERE id = 1
  `) as Array<{ stealth_enabled: boolean | null }>;
  return rows[0]?.stealth_enabled ?? null;
}

/** Starts one read for this instance (never two at once) and records its answer when it lands. */
function refresh(databaseUrl: string, read: typeof readStored): Promise<boolean> {
  const cached = globalForProxy.orbitProxyStealth;
  if (cached?.inflight) return cached.inflight;
  const fallback = cached?.value ?? resolveStealth(null);
  const entry: ProxyStealthCache = cached ?? { value: fallback, refreshAt: 0 };
  entry.inflight = read(databaseUrl)
    .then((stored) => {
      entry.value = resolveStealth(stored);
      entry.refreshAt = (Math.floor(Date.now() / TICK_MS) + 1) * TICK_MS;
    })
    // A missing table (a deploy whose migration has not run yet) lands here too.
    .catch(() => {
      entry.value = fallback;
      entry.refreshAt = Date.now() + RETRY_MS;
    })
    .then(() => {
      entry.inflight = undefined;
      return entry.value;
    });
  globalForProxy.orbitProxyStealth = entry;
  return entry.inflight;
}

export async function readStealthForProxy(read: typeof readStored = readStored): Promise<boolean> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) return resolveStealth(null);

  const cached = globalForProxy.orbitProxyStealth;
  if (cached && cached.refreshAt > 0) {
    if (Date.now() >= cached.refreshAt && !cached.inflight) {
      const pending = refresh(databaseUrl, read);
      try {
        after(pending); // keeps the invocation alive until the read lands
      } catch {
        // Outside a request (a test): the read simply finishes on its own.
      }
    }
    return cached.value;
  }

  // This instance has no answer yet: wait for the first one, but never past the timeout.
  const fallback = cached?.value ?? resolveStealth(null);
  const first = refresh(databaseUrl, read);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(fallback), READ_TIMEOUT_MS);
  });
  try {
    return await Promise.race([first, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Tests only: forget this instance's answer. */
export function resetProxyStealthCacheForTests() {
  globalForProxy.orbitProxyStealth = undefined;
}

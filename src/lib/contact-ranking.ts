/**
 * Ranked contact search for a given user — server-only, and deliberately NOT a Server Action.
 *
 * This takes `userId` explicitly so callers that already have one (`listContactsPage`) can
 * pass it straight through instead of paying for a second auth lookup. That is only safe
 * because nothing here is exported from a `"use server"` module: an export of one of those
 * is a POST endpoint Next.js mints an action id for, so a `userId` parameter on it would be
 * a parameter an attacker fills in. `rankContacts` used to live in `src/actions/search.ts`
 * as `getRankedContacts`, which is exactly that hole — any signed-in user could rank another
 * account's contacts and learn who was in their network.
 *
 * The rule this file exists to keep: a function that needs an explicit user belongs under
 * `src/lib/`, and the action is a thin `requireUserId()` wrapper over it. Enforced by
 * `scripts/smoke-action-user-scope.ts`.
 */
import { getQueryEmbedding, normalizeQuery } from "@/lib/embedding-cache";
import { hybridSearchContacts, type RankedContact } from "@/lib/hybrid-search";
import { shouldUseSemanticArm } from "@/lib/search-adapter";

/** Lexical results are never held hostage by the embedding API. */
const EMBED_SOFT_TIMEOUT_MS = 300;

/**
 * How long the contacts list's background enrichment waits for an embedding. Nothing is
 * painted behind it (the lexical page is already on screen), so it can afford to wait for a
 * cold embedding the synchronous path would have given up on — the semantic arm then lands
 * instead of being skipped until the next keystroke finds the embedding in the cache.
 */
export const ENRICHMENT_EMBED_TIMEOUT_MS = 1000;

async function embeddingWithSoftTimeout(
  userId: string,
  query: string,
  timeoutMs: number
): Promise<number[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    // On timeout the underlying promise keeps running and lands in the cache,
    // so the next keystroke gets the semantic arm for free.
    return await Promise.race([
      getQueryEmbedding(userId, query).catch(() => null),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Returns the full `RankedContact`, not just an id, so a caller that needs `matchedArms`
 * (to explain *why* something matched) doesn't have to ask twice.
 */
export async function rankContacts(
  userId: string,
  query: string,
  limit: number,
  options: { embedTimeoutMs?: number; onInstant?: (ids: string[]) => void } = {}
): Promise<RankedContact[]> {
  const q = query.trim();
  if (!q) return [];

  // Handed over pending, not awaited: the lexical arms run while the embedding is fetched,
  // and only the semantic arm waits for it (still bounded by the same soft timeout). Awaiting
  // it here put up to 300 ms in front of every search of 3+ characters.
  const embedding =
    q.length >= 3 && shouldUseSemanticArm(q)
      ? embeddingWithSoftTimeout(userId, q, options.embedTimeoutMs ?? EMBED_SOFT_TIMEOUT_MS)
      : null;

  return hybridSearchContacts(userId, { query: q, embedding, limit, onInstant: options.onInstant });
}

/** One run of the ranking, from which both can be had. */
export type RankRun = {
  /**
   * The ids of its first answer, best first, as soon as the word and name arms are in: before
   * the embedding is, and before anyone's profile is read (`onInstant`). Never rejects. Empty
   * when the run fails, or ends without one.
   */
  instant: Promise<string[]>;
  final: Promise<RankedContact[]>;
};

/**
 * `rankContacts`, shared while in flight — never remembered once it settles.
 *
 * The contacts page asks for one search's ranking from two places at once (the list's
 * enrichment and the subtitle's count both hang off it), and a quick retype can land the
 * same query twice before the first answer is back. Those concurrent asks share one run of
 * the retrieval arms. A finished ranking is NOT kept: contacts change through dozens of write
 * paths (edits, imports, work-history research, embedding rebuilds) with no single point to
 * invalidate from, and a remembered ranking would keep a just-edited contact in (or out of)
 * the results. Keyed by account + normalised query + limit + embedding wait.
 */
const globalForRank = globalThis as unknown as { orbitRankInFlight?: Map<string, RankRun> };

function inFlight(): Map<string, RankRun> {
  return (globalForRank.orbitRankInFlight ??= new Map());
}

export function startContactRanking(
  userId: string,
  query: string,
  limit: number,
  options: { embedTimeoutMs?: number } = {}
): RankRun {
  const running = inFlight();
  const key = `${userId}\n${normalizeQuery(query)}\n${limit}\n${options.embedTimeoutMs ?? EMBED_SOFT_TIMEOUT_MS}`;
  const hit = running.get(key);
  if (hit) return hit;
  const { promise: instant, resolve: answer } = Promise.withResolvers<string[]>();
  const final = rankContacts(userId, query, limit, { embedTimeoutMs: options.embedTimeoutMs, onInstant: answer });
  const run: RankRun = { instant, final };
  running.set(key, run);
  const settle = () => {
    if (running.get(key) === run) running.delete(key);
    answer([]); // Does nothing when there was a first answer.
  };
  final.then(settle, settle);
  return run;
}

/** The ranking alone, for a caller with no use for a first answer. */
export function rankContactsShared(
  userId: string,
  query: string,
  limit: number,
  options: { embedTimeoutMs?: number } = {}
): Promise<RankedContact[]> {
  return startContactRanking(userId, query, limit, options).final;
}

/** Test seam. */
export function resetRankInFlight() {
  inFlight().clear();
}

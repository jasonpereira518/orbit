import { sha256Hex } from "@/lib/crypto";
import { createEmbedding, resolveEmbeddingBackend } from "@/lib/ai";
import { resolveAiAccess, type AiAccess } from "@/lib/ai-access";
import { reportUnlessQuiet } from "@/lib/report-error";

/**
 * In-memory LRU for query embeddings. Fluid Compute reuses function instances
 * across requests, so a module-level cache gets a real hit rate: incremental
 * ask-bar typing and repeated chat phrasings skip the external embedding call.
 * Values are per-user (embedding backend is resolved from user settings).
 */
type Entry = { value: number[]; expiresAt: number };

const MAX_ENTRIES = 500;
const TTL_MS = 60 * 60 * 1000;

let nowFn: () => number = Date.now;

const globalForCache = globalThis as unknown as {
  orbitQueryEmbeddingCache?: Map<string, Entry>;
};

function cache(): Map<string, Entry> {
  if (!globalForCache.orbitQueryEmbeddingCache) {
    globalForCache.orbitQueryEmbeddingCache = new Map();
  }
  return globalForCache.orbitQueryEmbeddingCache;
}

export function normalizeQuery(q: string): string {
  return q.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Resolves the embedding backend ("openai" | "gemini") for a user, so it can
 * be folded into the cache key — a user switching providers must not get
 * stale-model vectors served back for up to an hour. Backend uniquely
 * determines the model (OPENAI_EMBEDDING_MODEL / GEMINI_EMBEDDING_MODEL are
 * constants), so the backend string alone suffices as the scope.
 */
export async function defaultResolveScope(userId: string, access?: AiAccess): Promise<string> {
  try {
    const { backend } = await resolveEmbeddingBackend(userId, access);
    return backend;
  } catch {
    return "unresolved";
  }
}

function cacheKey(userId: string, scope: string, query: string): string {
  return sha256Hex(`${userId}\n${scope}\n${normalizeQuery(query)}`);
}

/**
 * The query's embedding, from the cache when this account asked the same thing recently.
 *
 * The scope and the embedding both need the account's AI access — they used to open it
 * separately, two serial `user_settings` reads on every search. It is opened once here (or
 * taken from `options.access`, when the request already resolved it) and handed to both.
 * The embedding's grant, and so its managed-allowance check, is still minted per call.
 * If that shared open fails, both halves open their own as they always did, so a failure
 * degrades exactly as before ("unresolved" scope, then the embedding's own error).
 */
export async function getQueryEmbedding(
  userId: string,
  query: string,
  embed: (userId: string, text: string, access?: AiAccess) => Promise<number[]> = createEmbedding,
  resolveScope: (userId: string, access?: AiAccess) => Promise<string> = defaultResolveScope,
  options: { access?: AiAccess; softTimeoutMs?: number } = {}
): Promise<number[]> {
  // Only the real gate-backed halves need an access; injected stand-ins get none opened.
  const needsAccess = embed === createEmbedding || resolveScope === defaultResolveScope;
  const access =
    options.access ?? (needsAccess ? await resolveAiAccess(userId).catch(() => undefined) : undefined);
  const scope = await resolveScope(userId, access);
  const key = cacheKey(userId, scope, query);
  const store = cache();
  const now = nowFn();

  const hit = store.get(key);
  if (hit && hit.expiresAt > now) {
    // Re-insert to refresh LRU position (Map preserves insertion order).
    store.delete(key);
    store.set(key, hit);
    return hit.value;
  }
  if (hit) store.delete(key);

  // A soft deadline for callers that would rather fall back (keyword search) than wait out the
  // provider's own 45 s. The request itself is not cancelled: its answer still lands in the
  // cache below, so the next identical question is instant.
  const pending = embed(userId, query, access);
  // Here for everyone who asks: they all fall back to a search by words. Being too slow for the
  // soft deadline isn't in it, and neither is a missing or refused key.
  void pending.catch((err) => reportUnlessQuiet(err, { where: "search.query-embedding", userId }));
  const value = await (options.softTimeoutMs
    ? new Promise<number[]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("embedding timeout")), options.softTimeoutMs);
        pending.then(
          (v) => { clearTimeout(timer); resolve(v); },
          (e) => { clearTimeout(timer); reject(e); },
        );
        pending.then((v) => remember(key, v, store), () => undefined);
      })
    : pending);
  remember(key, value, store);
  return value;
}

function remember(key: string, value: number[], store: ReturnType<typeof cache>) {
  if (store.size >= MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  store.set(key, { value, expiresAt: nowFn() + TTL_MS });
}

export function __clearEmbeddingCacheForTests() {
  cache().clear();
}

export function __setNowForTests(fn: (() => number) | null) {
  nowFn = fn ?? Date.now;
}

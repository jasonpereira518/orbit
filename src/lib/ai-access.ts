// Types only at the top: the SDKs themselves load on the first client built. This module is
// reached by most server routes (the app layout, the app pulse, health), and evaluating three
// provider SDKs — @google/genai pulls google-auth-library, protobufjs and ws — was part of
// every cold start for routes that never make a model call.
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import type Anthropic from "@anthropic-ai/sdk";
import type { GoogleGenAI } from "@google/genai";
import type OpenAI from "openai";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb, rowsOf } from "@/db";
import { usageEvents, userSettings } from "@/db/schema";
import { getAppBaseUrl } from "@/lib/app-url";
import type { PgColumn } from "drizzle-orm/pg-core";
import { decryptAndRewrap } from "@/lib/crypto-rewrap";
import { isDemoAccount, isLocalhost } from "@/lib/demo-account";
import { resolvePlan, type BillingColumns } from "@/lib/entitlements";
import { classifyAiError } from "@/lib/errors";
import { ERROR_SOURCES, recordErrorEvent, shouldRecordThrottled } from "@/lib/error-events";
import { PLAN_CONFIG, type Plan, type PlanConfig } from "@/lib/plans/plan-config";
import { recordGateHitThrottled } from "@/lib/gate-events";
import { AI_OPERATIONS } from "@/lib/ai-operations";
import {
  creditPeriodFor,
  ensureAllowance,
  getCreditBalance,
  packsUsable,
  placeHold,
  releaseHold,
  type CreditBalance,
} from "@/lib/credits/ledger";
import { creditsToMicros } from "@/lib/credits/grants";
import {
  AI_PROVIDERS,
  resolveAiModel,
  resolveAiProvider,
  type AiProvider,
  type EmbeddingBackend,
} from "@/lib/ai-providers";
import {
  AI_ACCESS_COPY,
  BACKGROUND_RESERVE_MESSAGE,
  MANAGED_PROVIDER_FAILURE_MESSAGE,
  refusalCopyFor,
} from "@/lib/ai-access-copy";
import { JEV_MODEL } from "@/lib/ai-models";
import { deepgramOpenFor } from "@/lib/speech-credit";
import { speechAllowance } from "@/lib/speech-quota";
import {
  systemOneRequest,
  type SystemOneRequest,
  type SystemOneResponse,
} from "@/lib/typesafe-api";
import {
  chooseCompletionKey,
  WEB_SEARCH_MANAGED_EXCLUDED,
  chooseEmbeddingKey,
  holdEstimateMicros,
  managedEligibility,
  managedModel,
  nothingUsable,
  BACKGROUND_FLOOR_SHARE,
  BACKGROUND_OPERATIONS,
  MANAGED_AI_POOLS,
  POOL_ALSO_COUNTS,
  earliestPoolWindowStart,
  poolWindowStart,
  MANAGED_PROVIDER_ORDER,
  UNPRICED_CALL_MICROS,
  type AiAccessDenial,
  type AiKeyPreference,
  type AiKeySource,
  type KeyFacts,
  type ManagedEligibility,
} from "@/lib/managed-ai-policy";

/**
 * THE AI GATE — the single place Orbit decides whose key pays for an AI call.
 *
 * Every provider call in the product goes through `src/lib/ai.ts`, and `ai.ts` cannot build
 * a provider client on its own: the three SDK constructors are imported HERE and nowhere
 * else, and the only way to get a client is to hand `geminiClient` / `openaiClient` /
 * `anthropicClient` a grant this module minted. The raw key lives in a module-private
 * `WeakMap` keyed by the grant object, so a grant cannot be forged with a cast or rebuilt
 * from its fields, and the key string never reaches the caller. `scripts/smoke-ai-access.ts`
 * fails the suite if any other file imports an AI SDK or reads an AI key from the
 * environment.
 *
 * The rule itself (who may use which key) is pure and lives in `managed-ai-policy.ts`. This
 * module adds the three things that need I/O:
 *
 *  1. Loading the account — keys and billing columns in ONE `user_settings` read, so the
 *     plan is re-resolved on every call. There is no cached "is Lifetime" anywhere: a refund,
 *     a revoked comp or an upgrade takes effect on the very next AI call, in every tab and in
 *     every background job.
 *  2. The managed allowance (`usage_events` for this account, `key_owner = 'orbit'`, this
 *     month), checked before any managed grant is minted.
 *
 * Refusals are `AiAccessError`s with a typed `reason` and copy from `ai-access-copy.ts`.
 * Nothing here ever substitutes Orbit's key for a user who is not entitled to it; there is
 * no "just this once" path, and no environment in which a non-eligible account reaches one.
 */

/* --------------------------------------------------------------------- errors ------- */

export class AiAccessError extends Error {
  readonly reason: AiAccessDenial;

  constructor(reason: AiAccessDenial, message: string = AI_ACCESS_COPY[reason]) {
    super(message);
    this.name = "AiAccessError";
    this.reason = reason;
  }
}

export function isAiAccessError(err: unknown): err is AiAccessError {
  // `name` as well as `instanceof`, for the same second-module-instance reason as
  // `UserFacingError` in errors.ts.
  return err instanceof AiAccessError || (err instanceof Error && err.name === "AiAccessError");
}

/* ------------------------------------------------------------------ managed keys ----- */

const MANAGED_ENV: Record<AiProvider, string> = {
  gemini: "ORBIT_MANAGED_GEMINI_API_KEY",
  openai: "ORBIT_MANAGED_OPENAI_API_KEY",
  anthropic: "ORBIT_MANAGED_ANTHROPIC_API_KEY",
  // Never read: MANAGED_PROVIDER_ORDER excludes openrouter, so managedKey() never looks this
  // name up. Present only to satisfy the Record — Orbit holds no OpenRouter key.
  openrouter: "ORBIT_MANAGED_OPENROUTER_API_KEY",
};

/**
 * The names local development always used. Honoured OFF Vercel only, and — the change —
 * only as a MANAGED key: before the gate, a developer's `GEMINI_API_KEY` paid for any
 * account at all when a tsx script ran against a shared database; now it pays only for the
 * accounts the policy says Orbit pays for.
 */
const LOCAL_ENV: Record<AiProvider, string> = {
  gemini: "GEMINI_API_KEY",
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  // Never read as a MANAGED key, for the same reason as MANAGED_ENV.openrouter above — but
  // named to match anyway, in case something outside the gate ever reads it directly.
  openrouter: "OPENROUTER_API_KEY",
};

/**
 * TypeSafe (Jev, the decision model). This one is read on a dev server alone, like `LOCAL_ENV`.
 */
const LOCAL_TYPESAFE_ENV = "TYPESAFE_API_KEY";

/**
 * Orbit's own TypeSafe key (Jason, Nov 10 2026 — reversing "BYOK only"): it pays for the
 * decisions that save Orbit web searches, and ONLY those (`ORBIT_PAID_DECISIONS`). Every other
 * decision still needs the account's own key. Spec: 2026-11-10-jev-work-history-design.md.
 */
const MANAGED_TYPESAFE_ENV = "ORBIT_MANAGED_TYPESAFE_API_KEY";

/** The decisions Orbit's TypeSafe key answers. Widening this is its own rollout. */
export const ORBIT_PAID_DECISIONS: ReadonlySet<string> = new Set([
  "contact.work_history.recheck.gate",
  "contact.work_history.verify.gate",
]);

/**
 * `ORBIT_JEV=off` — the decision model's emergency stop. Every decision call site falls
 * back to the path it had before Jev, so switching it off loses speed and savings, never a
 * feature.
 */
export function jevSwitchedOff(): boolean {
  return process.env.ORBIT_JEV?.trim().toLowerCase() === "off";
}

/**
 * `ORBIT_MANAGED_AI=off` — the env emergency stop. Every plan falls back to "add your own
 * key". Wins over the admin console's runtime switch below.
 */
export function managedAiSwitchedOff(): boolean {
  return process.env.ORBIT_MANAGED_AI?.trim().toLowerCase() === "off";
}

/**
 * The admin console's runtime switch (`site_settings.managed_ai_paused`), cached for 30s per
 * server instance so it costs one read per instance, not per call. Unset reads as RUNNING on
 * every deployment: the legal text describing included AI has shipped (Terms → Included AI,
 * Privacy → subprocessors), so it is on unless an admin pauses it. A read failure keeps the
 * last answer, or pauses if there is none.
 *
 * Each provider whose pool (`MANAGED_AI_POOLS`) is spent drops out of the managed set, read
 * in the same cached pass — so the pools cost one aggregate per instance per 30s, not one per
 * call. `managedAiPaused` is true when the switch is off OR every provider Orbit holds a key
 * for has spent its pool.
 */
const PAUSE_TTL_MS = 30_000;
type PoolState = {
  paused: boolean;
  spent: ReadonlySet<AiProvider>;
  webSearchPaused: boolean;
  /** Orbit's TypeSafe key ran dry or was refused within the last 2 hours (`noteDecisionFailure`). */
  typesafeOut: boolean;
};
let pauseCache: (PoolState & { at: number }) | null = null;

export function managedAiPausedDefault(): boolean {
  return false;
}

/** The `usage_events.provider` values one pool pays for: its own, plus `POOL_ALSO_COUNTS`. */
function poolProviders(provider: AiProvider): Array<(typeof usageEvents.$inferSelect)["provider"]> {
  return [provider, ...(POOL_ALSO_COUNTS[provider] ?? [])] as Array<(typeof usageEvents.$inferSelect)["provider"]>;
}

/** Orbit-paid spend on one provider since its pool's window opened, in micros. */
export async function managedPoolSpentMicros(provider: AiProvider, now = new Date()): Promise<number> {
  const pool = MANAGED_AI_POOLS[provider];
  if (!pool) return 0;
  const db = await getDb();
  const [row] = await db
    .select({ micros: sql<string>`coalesce(sum(${managedCostSql()}), 0)::bigint` })
    .from(usageEvents)
    .where(
      and(
        eq(usageEvents.keyOwner, "orbit"),
        inArray(usageEvents.provider, poolProviders(provider)),
        gte(usageEvents.createdAt, poolWindowStart(pool, now))
      )
    );
  return Number(row?.micros ?? 0);
}

/**
 * Every pooled provider's spend in its current window — ONE statement (a `FILTER` per
 * provider), because this runs inside the gate on every page that asks about AI and pages
 * hold statement budgets (`smoke-page-budgets`).
 */
export async function managedPoolsSpent(now = new Date()): Promise<Partial<Record<AiProvider, number>>> {
  const providers = Object.keys(MANAGED_AI_POOLS) as AiProvider[];
  if (providers.length === 0) return {};
  const starts = providers.map((p) => poolWindowStart(MANAGED_AI_POOLS[p]!, now));
  const earliest = earliestPoolWindowStart(now)!; // non-null: `providers` is non-empty
  const columns = Object.fromEntries(
    providers.map((p, i) => [
      p,
      sql<string>`coalesce(sum(${managedCostSql()}) FILTER (WHERE ${inArray(usageEvents.provider, poolProviders(p))} AND ${usageEvents.createdAt} >= ${starts[i]}), 0)::bigint`,
    ])
  );
  const db = await getDb();
  const [row] = await db
    .select(columns)
    .from(usageEvents)
    .where(and(eq(usageEvents.keyOwner, "orbit"), gte(usageEvents.createdAt, earliest)));
  return Object.fromEntries(providers.map((p) => [p, Number((row as Record<string, string> | undefined)?.[p] ?? 0)]));
}

/** A provider with this many outage-shaped failures inside the window is failed over. */
const OUTAGE_FAILURES = 3;
const OUTAGE_WINDOW_MINUTES = 3;
/** Per instance, per provider: outage failures are recorded at most this often. */
const OUTAGE_RECORD_THROTTLE_MS = 15_000;

/**
 * Whether a failed managed call looks like the provider being down rather than the request
 * being wrong: a timeout, or an unclassified failure that is not a 4xx (a 5xx, a 529
 * "overloaded", or a network error with no status at all). A 400 from a bad request is the
 * caller's bug and must not move every account to another provider.
 */
export function isOutageShapedAiError(err: unknown, kind: ReturnType<typeof classifyAiError>): boolean {
  if (kind === "timeout") return true;
  if (kind !== "other") return false;
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status !== "number" || status >= 500;
}

export async function managedPoolState(now = Date.now()): Promise<PoolState> {
  if (pauseCache && now - pauseCache.at < PAUSE_TTL_MS) return pauseCache;
  try {
    const db = await getDb();
    // One statement, still one row with no site_settings row: the switch, plus every provider
    // whose balance ran dry or whose key was refused (`runOnGrant`) within the last 2 hours —
    // longer than the 1 h per-instance record throttle, so a dry provider stays out on every
    // instance until one of them tries it again after the window.
    // The pool spend runs beside it: independent reads, so one round between them.
    const [result, spentMicros] = await Promise.all([
      db.execute(sql`
        SELECT (SELECT managed_ai_paused FROM site_settings WHERE id = 1) AS paused,
               (SELECT web_search_paused FROM site_settings WHERE id = 1) AS web_search_paused,
               (SELECT array_agg(DISTINCT context->>'provider') FROM error_events
                 WHERE source = ${ERROR_SOURCES.managedAi}
                   AND (kind = 'quota' OR (kind = 'auth' AND context->>'keyRefused' = 'true'))
                   AND created_at > now() - interval '2 hours') AS dry,
               EXISTS (SELECT 1 FROM error_events
                 WHERE source = ${ERROR_SOURCES.managedAi} AND kind IN ('quota', 'auth')
                   AND context->>'provider' = 'typesafe'
                   AND created_at > now() - interval '2 hours') AS typesafe_out,
               (SELECT array_agg(p) FROM (
                  SELECT context->>'provider' AS p FROM error_events
                   WHERE source = ${ERROR_SOURCES.managedAiOutage}
                     AND created_at > now() - interval '${sql.raw(String(OUTAGE_WINDOW_MINUTES))} minutes'
                   GROUP BY 1 HAVING count(*) >= ${OUTAGE_FAILURES}) d) AS down
      `),
      managedPoolsSpent(new Date(now)),
    ]);
    const [row] = rowsOf<{
      paused: boolean | null;
      web_search_paused: boolean | null;
      dry: string[] | null;
      typesafe_out: boolean | null;
      down: string[] | null;
    }>(result);
    const spent = new Set<AiProvider>([
      ...(Object.keys(spentMicros) as AiProvider[]).filter((p) => (spentMicros[p] ?? 0) >= MANAGED_AI_POOLS[p]!.capMicros),
      // TypeSafe is no chat provider: its own window is `typesafeOut`.
      ...((row?.dry ?? []).filter((p) => p !== "typesafe") as AiProvider[]),
    ]);
    // A provider failing like an outage is skipped, but only while another held provider
    // remains: with none left, trying the failing one beats refusing every call. It comes back
    // on its own as the events age out of the window.
    const down = ((row?.down ?? []) as AiProvider[]).filter((p) => !spent.has(p));
    if (down.length > 0) {
      const remaining = MANAGED_PROVIDER_ORDER.filter((p) => managedKey(p) && !spent.has(p) && !down.includes(p));
      if (remaining.length > 0) for (const p of down) spent.add(p);
    }
    pauseCache = {
      paused: row?.paused ?? managedAiPausedDefault(),
      spent,
      webSearchPaused: row?.web_search_paused ?? false,
      typesafeOut: Boolean(row?.typesafe_out),
      at: now,
    };
    return pauseCache;
  } catch {
    // Web search stays up on a read failure: its budget buckets are writes that fail closed.
    return pauseCache ?? { paused: true, spent: new Set(), webSearchPaused: false, typesafeOut: true };
  }
}

export async function managedAiPaused(now = Date.now()): Promise<boolean> {
  const state = await managedPoolState(now);
  if (state.paused) return true;
  const held = MANAGED_PROVIDER_ORDER.filter((p) => managedKey(p));
  return held.length > 0 && held.every((p) => state.spent.has(p));
}

/**
 * The admin console's web-search switch (`site_settings.web_search_paused`), read in the same
 * cached pass as the managed-AI switch. Applies to every key, the account's own included.
 */
export async function webSearchPaused(now = Date.now()): Promise<boolean> {
  return (await managedPoolState(now)).webSearchPaused;
}

/** For the admin switch: forget the cached answer so this instance sees the change at once. */
export function forgetManagedAiPause() {
  pauseCache = null;
}

function managedKey(provider: AiProvider): string | null {
  // Orbit never spends its own Gemini key, in production or on a dev server.
  if (managedAiSwitchedOff() || !MANAGED_PROVIDER_ORDER.includes(provider)) return null;
  const explicit = process.env[MANAGED_ENV[provider]]?.trim();
  if (explicit) return explicit;
  if (!process.env.VERCEL) return process.env[LOCAL_ENV[provider]]?.trim() || null;
  return null;
}

/** Which providers this deployment can pay for. Presence only. */
export function managedKeysConfigured(): Record<AiProvider, boolean> {
  return {
    gemini: Boolean(managedKey("gemini")),
    openai: Boolean(managedKey("openai")),
    anthropic: Boolean(managedKey("anthropic")),
    // Orbit holds no OpenRouter key — never a managed provider (managed-ai-policy.ts).
    openrouter: false,
  };
}

/** The env var an operator sets for a provider's managed key — for Settings and the runbook. */
export function managedEnvVar(provider: AiProvider): string {
  return MANAGED_ENV[provider];
}

/**
 * LOCALHOST ONLY — `next dev` runs AI on the keys in the developer's own `.env.local`, the
 * way local development always worked, unmetered. Two conditions, neither settable by a
 * deployment: the process is not a Vercel runtime, and `NODE_ENV` is development — which
 * `next build` and every deployment are not. `ORBIT_DEMO_MANAGED_AI=off` turns it off, which
 * is how the production BYOK and credit states are seen on a laptop.
 */
function localDevAiEnabled(): boolean {
  if (process.env.ORBIT_DEMO_MANAGED_AI?.trim().toLowerCase() === "off") return false;
  return !process.env.VERCEL && isLocalhost();
}

/**
 * Demo accounts on a dev server run on the developer's keys, unmetered. A DEPLOYED demo
 * account (the showcase, `DEMO_ACCOUNT_USER_ID`) is not exempt: it follows the plan it holds,
 * so it can never spend Orbit's money outside the credit ledger.
 */
function demoCountsAsManaged(userId: string): boolean {
  return localDevAiEnabled() && isDemoAccount(userId);
}

/* ------------------------------------------------------------------------ grants ----- */

/**
 * Permission to make ONE kind of call on ONE key. Everything a caller may know about it —
 * never the key itself. `keyOwner` is what `usage_events.key_owner` records.
 */
export type AiGrant<P extends AiProvider = AiProvider> = Readonly<{
  provider: P;
  model: string;
  source: AiKeySource;
  keyOwner: "user" | "orbit";
  operation: string;
}>;

const GRANT_KEYS = new WeakMap<object, string>();

function mint<P extends AiProvider>(
  provider: P,
  model: string,
  source: AiKeySource,
  key: string,
  operation: string,
): AiGrant<P> {
  const grant = Object.freeze({
    provider,
    model,
    source,
    keyOwner: source === "managed" ? ("orbit" as const) : ("user" as const),
    operation,
  });
  GRANT_KEYS.set(grant, key);
  return grant;
}

function keyFor(grant: AiGrant<AiProvider>, provider: AiProvider): string {
  const key = GRANT_KEYS.get(grant);
  if (!key || grant.provider !== provider) {
    // A programming error, not a user state: something tried to build a client without
    // going through the gate, or with a grant for a different provider.
    throw new Error(`No ${provider} grant — AI clients are only issued by src/lib/ai-access.ts`);
  }
  return key;
}

// The grant is checked before the SDK loads, so a forged or mismatched grant is refused
// without ever importing a provider.
export async function geminiClient(grant: AiGrant<AiProvider>): Promise<GoogleGenAI> {
  const apiKey = keyFor(grant, "gemini");
  const { GoogleGenAI } = await import("@google/genai");
  const client = new GoogleGenAI({ apiKey });
  // The OpenAI and Anthropic SDKs retry a transient failure twice on their own; this one does
  // not retry unless told to, and Gemini is the default provider. Its own `retryOptions` throws a
  // bare "Retryable HTTP Error" once the attempts run out (no status, so a rate limit would read
  // as an unknown failure), so the retry lives here instead: one try plus two retries on
  // 408/429/5xx with a short backoff, and the SDK's error reaches the caller untouched.
  // Only generation retries; embeddings have a backoff of their own.
  const generate = client.models.generateContent.bind(client.models);
  client.models.generateContent = (params) => retryTransientGemini(() => generate(params), params.config?.abortSignal);
  return client;
}

const GEMINI_RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const GEMINI_RETRY_ATTEMPTS = 3;
const GEMINI_RETRY_BASE_MS = 500;

async function retryTransientGemini<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      const status = (err as { status?: unknown } | null)?.status;
      if (attempt >= GEMINI_RETRY_ATTEMPTS || typeof status !== "number" || !GEMINI_RETRY_STATUSES.has(status)) throw err;
      if (signal?.aborted) throw err;
      await new Promise((resolve) => setTimeout(resolve, GEMINI_RETRY_BASE_MS * 2 ** (attempt - 1)));
      if (signal?.aborted) throw err;
    }
  }
}

export async function openaiClient(grant: AiGrant<AiProvider>): Promise<OpenAI> {
  const apiKey = keyFor(grant, "openai");
  const { default: OpenAI } = await import("openai");
  return new OpenAI({ apiKey });
}

export async function anthropicClient(grant: AiGrant<AiProvider>): Promise<Anthropic> {
  const apiKey = keyFor(grant, "anthropic");
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  return new Anthropic({ apiKey });
}

/**
 * OpenRouter is the OpenAI SDK pointed somewhere else. `keyFor` keeps the invariant that a
 * grant minted for one provider cannot build another's client.
 */
export async function openrouterClient(grant: AiGrant<AiProvider>): Promise<OpenAI> {
  const apiKey = keyFor(grant, "openrouter");
  const { default: OpenAI } = await import("openai");
  return new OpenAI({
    apiKey,
    baseURL: "https://openrouter.ai/api/v1",
    defaultHeaders: {
      "HTTP-Referer": getAppBaseUrl(),
      "X-Title": "Orbit",
    },
  });
}

/** Providers that speak the OpenAI wire format, so `ai.ts` can share one code path. */
export function isOpenAiShaped(provider: AiProvider): boolean {
  return provider === "openai" || provider === "openrouter";
}

export function openAiShapedClient(grant: AiGrant<AiProvider>): Promise<OpenAI> {
  return grant.provider === "openrouter" ? openrouterClient(grant) : openaiClient(grant);
}

/**
 * OpenRouter puts a `cost` field (USD, not micros) on the `usage` object of every response,
 * with no extra request parameter needed — direct OpenAI's `usage` never carries it. The
 * OpenAI SDK's own `usage` type has no such field, so this narrow shape exists to read it
 * without an `as any`.
 */
export type OpenAiUsageWithCost = { usage?: { cost?: number } };

/**
 * USD × 1e6, or `null` when the response carried no `usage.cost` — always true for direct
 * OpenAI, never true for OpenRouter.
 */
export function reportedCostMicros(response: OpenAiUsageWithCost): number | null {
  const cost = response.usage?.cost;
  return typeof cost === "number" ? Math.round(cost * 1_000_000) : null;
}

/**
 * Orbit's payloads are private relationship notes, so every OpenRouter request constrains
 * the upstream pool to providers that do not retain or train on what is sent.
 *
 * A helper rather than a spread at each call site on purpose: a privacy guarantee that
 * depends on remembering to spread is one forgotten spread away from being off, and
 * `smoke-provider-exhaustive` asserts no OpenRouter `.create(` bypasses this.
 */
export function withOpenRouterRouting<T extends object>(provider: AiProvider, params: T): T {
  if (provider !== "openrouter") return params;
  return { ...params, provider: { data_collection: "deny" } };
}

/**
 * Permission to ask TypeSafe's decision model one set of questions. Deliberately NOT an
 * `AiGrant`: TypeSafe is not an `AiProvider`, because an `AiProvider` is something a person
 * can pick for chat, and every completion path in `ai.ts` would fall through to its
 * Anthropic branch for a fourth value. Same WeakMap, so it cannot be forged either.
 */
export type DecisionGrant = Readonly<{
  provider: "typesafe";
  model: string;
  source: AiKeySource;
  keyOwner: "user" | "orbit";
  operation: string;
}>;

function mintDecision(model: string, source: AiKeySource, key: string, operation: string): DecisionGrant {
  const grant = Object.freeze({
    provider: "typesafe" as const,
    model,
    source,
    keyOwner: source === "managed" ? ("orbit" as const) : ("user" as const),
    operation,
  });
  GRANT_KEYS.set(grant, key);
  return grant;
}

/** The decision model's client. `ai-access.ts` is the only file allowed to hand it a key. */
export function typesafeClient(grant: DecisionGrant): {
  systemOne(body: SystemOneRequest, opts?: { signal?: AbortSignal }): Promise<SystemOneResponse>;
} {
  const key = GRANT_KEYS.get(grant);
  if (!key || grant.provider !== "typesafe") {
    throw new Error("No typesafe grant — AI clients are only issued by src/lib/ai-access.ts");
  }
  return { systemOne: (body, opts) => systemOneRequest(key, body, { signal: opts?.signal }) };
}

/**
 * Run a provider call made on `grant`, rewording failures that are ORBIT'S problem.
 *
 * A managed key that the provider refuses or throttles is an ops incident, and the default
 * copy ("Gemini didn't accept your API key — check it in Settings") would send a Lifetime
 * user to fix a key they never gave us. So a managed auth/rate-limit/quota failure becomes
 * `MANAGED_PROVIDER_FAILURE_MESSAGE` and an error event the ops sweep pages on. Wrap the
 * `withUsage` call, not its callback, so `usage_events.error_kind` still records the
 * provider's real failure kind.
 *
 * A quota failure (Orbit's balance with that provider ran dry) or a refused key (401/403)
 * also takes the provider out of the managed set: on this instance at once, and on every
 * other through the error event `managedPoolState` reads. The key is judged by HTTP status,
 * never by message text: a 400 that mentions an "invalid … key" is a bad request, and must not
 * move every account off a working provider.
 */
export async function runOnGrant<T>(grant: AiGrant<AiProvider>, call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    if (grant.source !== "managed") throw err;
    const kind = classifyAiError(err);
    // An outage-shaped failure (timeout, 5xx, 529) is recorded so a run of them fails the
    // provider over (`managedPoolState`), but the caller still sees the original error. Off
    // Vercel the key is a developer's own, so nothing reaches the shared table.
    if (isOutageShapedAiError(err, kind)) {
      if (process.env.VERCEL && shouldRecordThrottled(`ai.managed_outage:${grant.provider}`, OUTAGE_RECORD_THROTTLE_MS)) {
        await recordErrorEvent({
          source: ERROR_SOURCES.managedAiOutage,
          kind,
          message: err,
          context: { provider: grant.provider, model: grant.model, operation: grant.operation },
        }).catch(() => {});
      }
      throw err;
    }
    if (kind !== "auth" && kind !== "rate_limit" && kind !== "quota") throw err;
    // Off Vercel (a localhost demo account) the "managed" key is the developer's own. Its
    // failures keep the managed copy but must not reach the shared DB, where a dry dev key
    // would pull Orbit's real provider out of production for two hours.
    if (!process.env.VERCEL) throw new AiAccessError("managed_unavailable", MANAGED_PROVIDER_FAILURE_MESSAGE);
    // ponytail: no in-request retry (9 call sites); the failing call errors once and later
    // calls fail over — add a function-taking retry helper if that one failure matters.
    const status = (err as { status?: unknown } | null)?.status;
    const keyRefused = kind === "auth" && (status === 401 || status === 403);
    if ((kind === "quota" || keyRefused) && pauseCache) {
      pauseCache = { ...pauseCache, spent: new Set([...pauseCache.spent, grant.provider]) };
    }
    if (shouldRecordThrottled(`ai.managed:${grant.provider}:${keyRefused ? "key-refused" : kind}`)) {
      await recordErrorEvent({
        source: ERROR_SOURCES.managedAi,
        kind,
        message: err,
        context: { provider: grant.provider, model: grant.model, operation: grant.operation, keyRefused },
      });
    }
    throw new AiAccessError("managed_unavailable", MANAGED_PROVIDER_FAILURE_MESSAGE);
  }
}

/**
 * A decision call failed. When it ran on ORBIT's TypeSafe key and TypeSafe ran dry (402) or
 * refused the key (401), take Orbit's key out — on this instance at once, and on every other
 * through the error event `managedPoolState` reads — for two hours. Every gate then runs its
 * call as before, without waiting on a dead one; ops hears about it through the event.
 *
 * An account's own key, a dev server's key (no `VERCEL`), or any other failure: nothing.
 * Never throws.
 */
export async function noteDecisionFailure(grant: DecisionGrant, err: unknown): Promise<void> {
  try {
    if (grant.keyOwner !== "orbit" || !process.env.VERCEL) return;
    // By HTTP status, never by message text: a 400 whose body says "invalid … key" is a bad
    // request, not a refused key, and must not take Orbit's key out or page anyone.
    // By name, like `isAiAccessError`: a second module instance would defeat `instanceof`.
    const status =
      err instanceof Error && err.name === "TypeSafeApiError" ? ((err as Error & { status?: number }).status ?? null) : null;
    const kind = status === 402 ? "quota" : status === 401 || status === 403 ? "auth" : null;
    if (!kind) return;
    if (pauseCache) pauseCache = { ...pauseCache, typesafeOut: true };
    if (shouldRecordThrottled(`ai.managed:typesafe:${kind}`)) {
      await recordErrorEvent({
        source: ERROR_SOURCES.managedAi,
        kind,
        message: err,
        context: { provider: "typesafe", model: grant.model, operation: grant.operation },
      });
    }
  } catch {
    // Best effort: the caller has already fallen back.
  }
}

/* ------------------------------------------------------------------ account read ----- */

type AccountRow = typeof userSettings.$inferSelect;

async function loadAccount(userId: string): Promise<AccountRow | undefined> {
  const db = await getDb();
  return db.query.userSettings.findFirst({ where: eq(userSettings.userId, userId) });
}

/**
 * What one `usage_events` row costs the managed allowance, in micros. Unpriced successful
 * calls are charged their pessimistic stand-in (UNPRICED_CALL_MICROS); a failed call with
 * no reported tokens costs nothing. Shared by the cap and the ops sweep so the two can never
 * disagree about what "spent" means.
 */
export function managedCostSql() {
  return sql`coalesce(${usageEvents.estimatedCostMicros},
    CASE WHEN ${usageEvents.success} = 1 THEN
      CASE ${usageEvents.kind}
        WHEN 'transcription' THEN ${sql.raw(String(UNPRICED_CALL_MICROS.transcription))}
        WHEN 'embedding' THEN ${sql.raw(String(UNPRICED_CALL_MICROS.embedding))}
        ELSE ${sql.raw(String(UNPRICED_CALL_MICROS.other))}
      END
    ELSE 0 END)`;
}

/* -------------------------------------------------------------------- the gate ------- */

/**
 * One account's AI access: the settings read, plan and keys, resolved once per AI call — or
 * once per request, when a request that makes several calls opens it once and passes it
 * down (`/api/chat`; see `forUser`). Only the account READ is shared that way: credits are
 * held in `grant()`, so every `completion()` / `embedding()` on a shared access places its
 * own hold against the live balance.
 *
 * Built by `resolveAiAccess`. Decrypts only what exists and holds the plaintext privately;
 * callers only ever see grants.
 */
export class AiAccess {
  private constructor(
    readonly userId: string,
    /** The account row, for the few non-key fields AI calls read (`aiModel`, names). */
    readonly settings: AccountRow | undefined,
    readonly plan: Plan,
    readonly eligibility: ManagedEligibility,
    /** Which key runs first when the account could use either. */
    readonly preference: AiKeyPreference,
    private readonly personal: Partial<Record<AiProvider, string>>,
    private readonly managed: Partial<Record<AiProvider, string>>,
    /**
     * The decision model's key: the account's own, on `next dev` the developer's, or Orbit's
     * (`orbitPaid`, which answers only `ORBIT_PAID_DECISIONS`).
     */
    private readonly decisionKey: { key: string; source: AiKeySource; orbitPaid?: true } | null,
  ) {}

  static async open(userId: string, opts: AiAccessOptions = {}): Promise<AiAccess> {
    if (opts.row && opts.row.userId !== userId) {
      throw new Error("AiAccess.open was handed another account's settings row");
    }
    const row = opts.row !== undefined ? (opts.row ?? undefined) : await loadAccount(userId);
    const plan = resolvePlan(row).plan;

    const personal: Partial<Record<AiProvider, string>> = {};
    // Re-encrypts a legacy or previous-secret ciphertext on the way past (audit L-06).
    const settingsKey = (stored: string | null | undefined, column: PgColumn) =>
      decryptAndRewrap(stored, { table: userSettings, column, idColumn: userSettings.userId, id: row?.userId });
    const [gemini, openai, anthropic, openrouter, ownDecisionKey] = await Promise.all([
      settingsKey(row?.geminiApiKeyEncrypted, userSettings.geminiApiKeyEncrypted),
      settingsKey(row?.openaiApiKeyEncrypted, userSettings.openaiApiKeyEncrypted),
      settingsKey(row?.anthropicApiKeyEncrypted, userSettings.anthropicApiKeyEncrypted),
      settingsKey(row?.openrouterApiKeyEncrypted, userSettings.openrouterApiKeyEncrypted),
      settingsKey(row?.typesafeApiKeyEncrypted, userSettings.typesafeApiKeyEncrypted),
    ]);
    const decrypted = { gemini, openai, anthropic, openrouter };
    for (const [provider, key] of Object.entries(decrypted)) {
      if (key) personal[provider as AiProvider] = key;
    }

    const eligibility = managedEligibility(plan, demoCountsAsManaged(userId), await getEffectivePlanConfig());
    const managed: Partial<Record<AiProvider, string>> = {};
    // The admin pause stops Orbit-paid AI on every plan, and a spent pool takes its provider
    // out; a dev server's own keys are not Orbit's, so a localhost demo account is unaffected.
    const pools = eligibility === "plan" ? await managedPoolState() : null;
    if (eligibility && !pools?.paused) {
      for (const provider of MANAGED_PROVIDER_ORDER) {
        if (pools?.spent.has(provider)) continue;
        const key = managedKey(provider);
        if (key) managed[provider] = key;
      }
    }

    // The account's own key first; then the dev server's own `.env.local`, on the same terms
    // as every other provider there (a localhost demo account); then Orbit's, for an account
    // on included AI — stopped by every managed-AI stop, a spent Anthropic pool (which it
    // counts against), and two hours after it ran dry or was refused.
    const devDecisionKey =
      eligibility === "demo" && localDevAiEnabled()
        ? process.env[LOCAL_TYPESAFE_ENV]?.trim() || null
        : null;
    const orbitDecisionKey =
      eligibility === "plan" && pools && !pools.paused && !pools.typesafeOut && !pools.spent.has("anthropic") && !managedAiSwitchedOff()
        ? process.env[MANAGED_TYPESAFE_ENV]?.trim() || null
        : null;
    const decisionKey = ownDecisionKey
      ? { key: ownDecisionKey, source: "personal" as const }
      : devDecisionKey
        ? { key: devDecisionKey, source: "managed" as const }
        : orbitDecisionKey
          ? { key: orbitDecisionKey, source: "managed" as const, orbitPaid: true as const }
          : null;

    const preference = (row?.aiKeyPreference ?? null);
    return new AiAccess(userId, row, plan, eligibility, preference, personal, managed, decisionKey);
  }

  /**
   * This access, for a call made on behalf of `userId` — the idiom every `access?` parameter
   * uses: `access?.forUser(userId) ?? (await resolveAiAccess(userId))`. An access opened for
   * another account is a programming error, never something to bill: it throws.
   */
  forUser(userId: string): AiAccess {
    if (this.userId !== userId) throw new Error("AiAccess was opened for another account");
    return this;
  }

  get selectedProvider(): AiProvider {
    return resolveAiProvider(this.settings?.aiProvider);
  }

  get selectedModel(): string {
    return resolveAiModel(this.selectedProvider, this.settings?.aiModel);
  }

  facts(): KeyFacts {
    return {
      eligibility: this.eligibility,
      preference: this.preference,
      selectedProvider: this.selectedProvider,
      selectedModel: this.selectedModel,
      personal: {
        gemini: Boolean(this.personal.gemini),
        openai: Boolean(this.personal.openai),
        anthropic: Boolean(this.personal.anthropic),
        openrouter: Boolean(this.personal.openrouter),
      },
      managed: {
        gemini: Boolean(this.managed.gemini),
        openai: Boolean(this.managed.openai),
        anthropic: Boolean(this.managed.anthropic),
        // Orbit holds no OpenRouter key — never a managed provider (managed-ai-policy.ts).
        openrouter: false,
      },
    };
  }

  refusal(reason: AiAccessDenial, message?: string): AiAccessError {
    return new AiAccessError(reason, message);
  }

  private async grant<P extends AiProvider>(
    provider: P,
    source: AiKeySource,
    model: string,
    operation: string,
  ): Promise<AiGrant<P>> {
    const key = source === "personal" ? this.personal[provider] : this.managed[provider];
    // Unreachable when the policy and the maps agree; a refusal beats a crash if they don't.
    if (!key) throw this.refusal(nothingUsable(this.eligibility).reason);
    // Credits are Orbit's spend ceiling: hold this call's estimate against the live balance,
    // or refuse — the hard stop. On a dev server the "managed" key is the developer's own
    // (eligibility "demo"), so there is nothing to meter.
    if (source === "managed" && this.eligibility === "plan") await this.holdCredits(operation);
    return mint(provider, model, source, key, operation);
  }

  /**
   * One more credit hold for a call that bills several rounds on ONE grant — a web search
   * that Anthropic pauses and Orbit resumes (audit L-15). The grant's own hold covered the
   * first round only; each resume reserves its own, so a balance that cannot cover the next
   * round stops the call there instead of overspending. Null when the grant is not metered
   * (the person's own key, or a dev server); throws the same refusal as a first hold.
   * Release each id with `releaseStepHold` once the call is done: the usage settle releases
   * only the grant's own hold.
   */
  async holdStep(grant: AiGrant): Promise<string | null> {
    if (grant.keyOwner !== "orbit" || this.eligibility !== "plan") return null;
    return this.holdCredits(grant.operation);
  }

  /** Release a hold `holdStep` placed, by id, without touching any concurrent call's. */
  async releaseStepHold(grant: AiGrant, holdId: string): Promise<void> {
    await releaseHold(this.userId, grant.operation, holdId);
  }

  private async holdCredits(operation: string): Promise<string> {
    await ensureAllowance(this.userId, this.plan, creditPeriodFor(this.settings));
    const tier = (AI_OPERATIONS as Record<string, { tier?: string }>)[operation]?.tier;
    const planConfig = await getEffectivePlanConfig();
    const monthly = planConfig[this.plan].monthlyCredits ?? 0;
    const background = BACKGROUND_OPERATIONS.has(operation);
    const hold = await placeHold({
      userId: this.userId,
      micros: holdEstimateMicros(tier),
      operation,
      packs: packsUsable(this.plan, planConfig),
      floorMicros: background ? creditsToMicros(monthly * BACKGROUND_FLOOR_SHARE) : 0,
      // Free's one-time starter credits are for things the person asks for, never background work.
      reserveStarter: background && this.plan === "free",
    });
    if (hold) return hold;
    // Below the background floor with credits left is not "you've used your credits".
    if (background) {
      const balance = await getCreditBalance(this.userId, this.plan, this.settings, undefined, { ensure: false });
      if (balance.spendable > 0) {
        await this.recordCreditWall("backgroundFloor", operation, background);
        throw this.refusal("managed_unavailable", BACKGROUND_RESERVE_MESSAGE);
      }
    }
    await this.recordCreditWall("managedCredits", operation, background);
    throw this.refusal("managed_limit", refusalCopyFor("managed_limit", this.plan));
  }

  /**
   * The pricing-v2 money moment, recorded as a gate hit: out of credits, or below the floor
   * kept for what the person asks for. The refusal threw before anything was written, so
   * neither `usage_events` nor `gate_events` saw it (audit D1). Throttled to one row per
   * account, wall and hour, because a nightly job or a chat that makes several model calls
   * would otherwise write one per attempt. Best effort and silent: the caller throws its own
   * refusal, with its own text, whether or not this lands.
   */
  private async recordCreditWall(feature: "managedCredits" | "backgroundFloor", operation: string, background: boolean) {
    await recordGateHitThrottled({
      userId: this.userId,
      feature,
      plan: this.plan,
      context: { surface: background ? "cron" : "web", route: operation },
    });
  }

  /** A grant for "the user's model": chat, capture, drafts, briefs, OCR. */
  async completion(operation: string, opts: { webSearch?: boolean } = {}): Promise<AiGrant> {
    const choice = chooseCompletionKey(
      this.facts(),
      opts.webSearch ? { skipManaged: WEB_SEARCH_MANAGED_EXCLUDED } : {},
    );
    if (!choice.ok) throw this.refusal(choice.reason);
    return this.grant(choice.provider, choice.source, choice.model, operation);
  }

  /**
   * A grant to collect, or delete, a batch that was already submitted, on the key that
   * submitted it. No credits are held: reading results costs nothing, and the batch's own hold
   * covers what they settle at. So a balance spent since, a paused or dry pool, or a newly
   * picked provider cannot throw away finished work. Null when that key is gone.
   */
  batchReader(job: { provider: AiProvider; model: string; keyOwner: "user" | "orbit"; operation: string }): AiGrant | null {
    const source: AiKeySource = job.keyOwner === "orbit" ? "managed" : "personal";
    const key = source === "managed" ? managedKey(job.provider) : this.personal[job.provider];
    return key ? mint(job.provider, job.model, source, key, job.operation) : null;
  }

  /** A grant for search embeddings. `provider` is the embedding backend. */
  async embedding(operation: string): Promise<AiGrant<EmbeddingBackend>> {
    const choice = chooseEmbeddingKey(this.facts());
    if (!choice.ok) throw this.embeddingRefusal(choice.reason);
    return this.grant(choice.provider, choice.source, "", operation);
  }

  /** Which embedding backend this account would use, without minting (a cache scope). */
  embeddingBackend(): EmbeddingBackend | null {
    const choice = chooseEmbeddingKey(this.facts());
    return choice.ok ? choice.provider : null;
  }

  /** The same answer, but refusing rather than returning null. */
  requireEmbeddingBackend(): EmbeddingBackend {
    const choice = chooseEmbeddingKey(this.facts());
    if (!choice.ok) throw this.embeddingRefusal(choice.reason);
    return choice.provider;
  }

  private embeddingRefusal(reason: AiAccessDenial): AiAccessError {
    // Anthropic has no embeddings API at all, so "add a key" has to name which one.
    return this.refusal(
      reason,
      reason === "key_required" && this.selectedProvider === "anthropic"
        ? "Anthropic has no embeddings API. Add an OpenAI or Gemini API key in Settings for search embeddings."
        : undefined,
    );
  }

  /**
   * A grant for the decision model (TypeSafe's Jev), or null — no key, or `ORBIT_JEV=off`.
   * Null is the normal answer for most accounts, and every caller has the path it used
   * before Jev to fall back on; that is why this returns rather than refuses.
   */
  decision(operation: string): DecisionGrant | null {
    if (!this.decisionKey || jevSwitchedOff()) return null;
    if (this.decisionKey.orbitPaid && (pauseCache?.typesafeOut || !ORBIT_PAID_DECISIONS.has(operation))) return null;
    return mintDecision(JEV_MODEL, this.decisionKey.source, this.decisionKey.key, operation);
  }

  /** Whether any decision model may answer for this account — `openDecider`'s probe. */
  hasDecisionModel(): boolean {
    return Boolean(this.decisionKey) && !jevSwitchedOff();
  }

  /**
   * Speech to text. The user's own OpenAI key (Whisper), then their own Gemini
   * key; for an eligible account with neither, Orbit's Gemini before Orbit's OpenAI —
   * Gemini's audio is priced per token, where Whisper's usage is invisible to the allowance.
   * Null when nothing is available.
   */
  async transcription(operation: string): Promise<AiGrant | null> {
    if (this.personal.openai) return this.grant("openai", "personal", "whisper-1", operation);
    if (this.personal.gemini) {
      return this.grant("gemini", "personal", resolveAiModel("gemini", this.settings?.aiModel), operation);
    }
    if (!this.eligibility) return null;
    if (this.managed.gemini) {
      return this.grant("gemini", "managed", managedModel("gemini", this.settings?.aiModel), operation);
    }
    if (this.managed.openai) return this.grant("openai", "managed", "whisper-1", operation);
    return null;
  }

  /**
   * Whether any speech-to-text engine is available — the same chain as `transcription()`,
   * presence only. Anthropic has no speech-to-text, so an Anthropic-only
   * BYOK account can summarize but not transcribe.
   */
  canTranscribe(): boolean {
    if (this.personal.openai || this.personal.gemini) return true;
    return Boolean(this.eligibility && (this.managed.openai || this.managed.gemini));
  }
}

export type AiAccessOptions = {
  /**
   * The account's whole `user_settings` row, when the caller already holds it — the one
   * `requireAuthenticatedUser()` returns is the same full-row read. Skips the gate's own
   * read; `null` means "no row". Only pass a row read in the same request: the plan is
   * resolved from it, so that read is always what the grants are built from.
   */
  row?: AccountRow | null;
};

/** The one entry point. Every AI call in `ai.ts` starts here. */
export function resolveAiAccess(userId: string, opts?: AiAccessOptions): Promise<AiAccess> {
  return AiAccess.open(userId, opts);
}

/* ------------------------------------------------------------------ status (UI) ------ */

export type AiAccessStatus = {
  /** Whether "the user's model" would run right now. What every "add your key" notice asks. */
  ready: boolean;
  reason: AiAccessDenial | null;
  /** Whose key completions would run on, when ready. */
  source: AiKeySource | null;
  /** The provider and model completions would run on (the managed default, on Orbit's key). */
  provider: AiProvider;
  model: string;
  selectedProvider: AiProvider;
  plan: Plan;
  eligibility: ManagedEligibility;
  /** The selected provider has a (decryptable) personal key. */
  hasPersonalKey: boolean;
  /** This deployment holds at least one managed key. */
  managedConfigured: boolean;
  /** Voice and meeting capture have an engine — Deepgram's quota or `AiAccess.canTranscribe()`. */
  canTranscribe: boolean;
  /** Which key runs first when the account has both (`null` = the saved key). */
  preference: AiKeyPreference;
  /** Orbit-paid AI is paused by the admin switch or the env kill switch. */
  managedPaused: boolean;
  /** The credit balance — plans with included AI. */
  credits: (CreditBalance & { monthlyCredits: number }) | null;
};

/**
 * What the UI should say about AI for this account. Never throws for an AI reason.
 *
 * Runs the same policy as the gate, plus the allowance for eligible accounts, so a notice
 * can never promise something `completion()` would then refuse — the failure mode of the
 * old `hasApiKey`, which knew nothing about plans.
 */
export async function getAiAccessStatus(userId: string): Promise<AiAccessStatus> {
  const access = await resolveAiAccess(userId);
  const facts = access.facts();
  const choice = chooseCompletionKey(facts);
  const now = new Date();

  // Deepgram is per-account quota, not a key someone pasted, so it is resolved here rather
  // than inside `AiAccess.canTranscribe()` — that method stays the key-presence answer other
  // callers rely on.
  const monthlyCredits = (await getEffectivePlanConfig())[access.plan].monthlyCredits;
  const [balance, speech, paused] = await Promise.all([
    monthlyCredits && access.eligibility === "plan" ? getCreditBalance(userId, access.plan, access.settings, now) : null,
    deepgramOpenFor(userId, "shortform").then((open) => (open ? speechAllowance(userId, "shortform") : null)),
    access.eligibility === "plan" ? managedAiPaused() : Promise.resolve(false),
  ]);

  let reason: AiAccessDenial | null = null;
  if (!choice.ok) {
    reason = choice.reason;
  } else if (choice.source === "managed" && access.eligibility === "plan" && balance && balance.spendable <= 0) {
    reason = "managed_limit";
  }

  const deepgram = speech ? !speech.exhausted : false;

  return {
    ready: reason === null,
    reason,
    source: choice.ok ? choice.source : null,
    provider: choice.ok ? choice.provider : facts.selectedProvider,
    model: choice.ok ? choice.model : facts.selectedModel,
    selectedProvider: facts.selectedProvider,
    plan: access.plan,
    eligibility: access.eligibility,
    hasPersonalKey: facts.personal[facts.selectedProvider],
    managedConfigured: Object.values(managedKeysConfigured()).some(Boolean),
    canTranscribe: deepgram || access.canTranscribe(),
    preference: access.preference,
    managedPaused: managedAiSwitchedOff() || paused,
    credits: balance && monthlyCredits ? { ...balance, monthlyCredits } : null,
  };
}

type AiSettingsRow = {
  aiProvider?: string | null;
  aiModel?: string | null;
  aiKeyPreference?: string | null;
  geminiApiKeyEncrypted?: string | null;
  openaiApiKeyEncrypted?: string | null;
  anthropicApiKeyEncrypted?: string | null;
  openrouterApiKeyEncrypted?: string | null;
} & BillingColumns;

/**
 * The settings-level denial: presence only, no credits and no admin pause (like the alert it
 * feeds). Null = AI would run. No decryption, no credit query, no Stripe, and the same policy
 * function as the gate, so the "add your API key" alert and the gate cannot disagree about
 * who needs a key.
 */
export function aiDenialFromSettings(
  userId: string,
  row: AiSettingsRow | null,
  /** The effective plan table (`getEffectivePlanConfig`) where the caller has it; else the code table. */
  config: Record<Plan, PlanConfig> = PLAN_CONFIG
): AiAccessDenial | null {
  const selectedProvider = resolveAiProvider(row?.aiProvider);
  const { plan } = resolvePlan(row);
  const facts = {
    eligibility: managedEligibility(plan, demoCountsAsManaged(userId), config),
    selectedProvider,
    selectedModel: resolveAiModel(selectedProvider, row?.aiModel),
    personal: {
      gemini: Boolean(row?.geminiApiKeyEncrypted),
      openai: Boolean(row?.openaiApiKeyEncrypted),
      anthropic: Boolean(row?.anthropicApiKeyEncrypted),
      openrouter: Boolean(row?.openrouterApiKeyEncrypted),
    },
    managed: managedKeysConfigured(),
  };
  const choice = chooseCompletionKey(facts);
  return choice.ok ? null : choice.reason;
}

/** The presence-only yes/no, for the notifications panel's 120-second poll. */
export function aiReadyFromSettings(userId: string, row: AiSettingsRow | null): boolean {
  return aiDenialFromSettings(userId, row) === null;
}

/** For Settings copy: the label of each provider Orbit can pay for. */
export function managedProviderLabels(): string[] {
  const configured = managedKeysConfigured();
  return AI_PROVIDERS.filter((p) => configured[p.id]).map((p) => p.label);
}

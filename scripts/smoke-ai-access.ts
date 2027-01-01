/**
 * Pins the AI gate (`src/lib/ai-access.ts`): who may run AI on whose key, end to end.
 *
 *   1. The source guard — no file but the gate imports an AI SDK, builds a client, or reads an
 *      AI key from the environment. This is what makes the gate the ONLY path to a key.
 *   2. The pure policy — the plan × key matrix, managed model downgrades, the allowance.
 *   3. The real gate against a temp PGlite, with `fetch` stubbed so the real SDK calls run
 *      and the key that actually went on the wire is checked: Lifetime + own key, Lifetime +
 *      no key (managed), non-Lifetime + own key, non-Lifetime + no key (refused, and nothing
 *      sent) — for completions, embeddings and transcription.
 *   4. Transitions without a reload: buy Lifetime mid-session, keep your own key after
 *      buying, refund/revoke mid-session, the allowance running out, the kill switch, a
 *      managed key the provider refuses, and a paid checkout whose webhook has not landed.
 *
 * Run: npx tsx scripts/smoke-ai-access.ts
 */
import "./smoke/_env";

// Production's key rules: the local-dev key names are ignored on Vercel, so the only managed
// key is the explicit one set here. Set BEFORE the gate is imported or first called.
process.env.VERCEL = "1";
// On Vercel a missing ENCRYPTION_SECRET is refused rather than defaulted (audit L-06). A
// test value, so the BYOK keys below can be encrypted and read back.
process.env.ENCRYPTION_SECRET ||= "smoke-ai-access-test-secret-not-a-real-one-000";
for (const name of ["GEMINI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
  delete process.env[name];
  delete process.env[`ORBIT_MANAGED_${name}`];
}
delete process.env.ORBIT_MANAGED_AI;
delete process.env.ORBIT_DEMO_MANAGED_AI;
delete process.env.STRIPE_SECRET_KEY;
delete process.env.DEMO_ACCOUNT_USER_ID;
// Orbit never pays for Gemini: the base managed keys are Anthropic (first) and OpenAI.
process.env.ORBIT_MANAGED_ANTHROPIC_API_KEY = "managed-anthropic-key";
process.env.ORBIT_MANAGED_OPENAI_API_KEY = "managed-openai-key";

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { getDb } from "../src/db";
import {
  billingEvents,
  creditGrants,
  creditHolds,
  errorEvents,
  gateEvents,
  rateLimitBuckets,
  siteSettings,
  usageEvents,
  userSettings,
} from "../src/db/schema";
import { encrypt } from "../src/lib/crypto";
import { openAiSearchInputTokens, priceFor, WEB_SEARCH_FEE_MICROS } from "../src/lib/ai-pricing";
import type { AiOperationId } from "../src/lib/ai-operations";
import { DEFAULT_MODELS } from "../src/lib/ai-providers";
import {
  AiAccessError,
  aiDenialFromSettings,
  aiReadyFromSettings,
  geminiClient,
  getAiAccessStatus,
  isAiAccessError,
  managedKeysConfigured,
  forgetManagedAiPause,
  managedPoolState,
  managedPoolsSpent,
  noteDecisionFailure,
  ORBIT_PAID_DECISIONS,
  resolveAiAccess,
  runOnGrant,
  typesafeClient,
  type AiGrant,
  type DecisionGrant,
} from "../src/lib/ai-access";
import {
  AI_ACCESS_COPY,
  BACKGROUND_RESERVE_MESSAGE,
  FREE_LIMIT_MESSAGE,
  MANAGED_LIMIT_MESSAGES,
  MANAGED_PROVIDER_FAILURE_MESSAGE,
  aiDenialFromMessage,
  refusalCopyFor,
} from "../src/lib/ai-access-copy";
import { getCreditBalance, settleManagedUsage } from "../src/lib/credits/ledger";
import { PLAN_CONFIG } from "../src/lib/plans/plan-config";
import {
  MANAGED_AI_POOLS,
  poolWindowStart,
  MANAGED_DEFAULT_MODELS,
  MANAGED_MODELS,
  MANAGED_PROVIDER_ORDER,
  chooseCompletionKey,
  WEB_SEARCH_MANAGED_EXCLUDED,
  chooseEmbeddingKey,
  holdEstimateMicros,
  managedEligibility,
  managedModel,
  type KeyFacts,
} from "../src/lib/managed-ai-policy";
import {
  completeJson,
  completeJsonOn,
  createEmbedding,
  resolveEmbeddingBackend,
  transcribeAudioWithAI,
  transcribeImagePages,
} from "../src/lib/ai";
import { __clearEmbeddingCacheForTests, defaultResolveScope, getQueryEmbedding } from "../src/lib/embedding-cache";
import { capturedQueries, startQueryCount, stopQueryCount } from "../src/lib/query-counter";
import { friendlyError, isMissingAiApiKeyError, isUserFacingError } from "../src/lib/errors";
import { normalizeCaptureInput } from "../src/lib/capture-ingest";
import { theirRefusal } from "../src/lib/report-error";
import { cleanCause } from "../src/lib/user-errors/clean";
import { loadManagedAiOpsFacts } from "../src/lib/managed-ai-ops";
import { TypeSafeApiError } from "../src/lib/typesafe-api";
import { PROVIDER_KEY_ENV, run } from "./smoke/_env";

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${String(detail)}`}`);
  }
}

/* ------------------------------------------------------------------ fetch stub ------- */

type Sent = { url: string; key: string | null; headers: Record<string, string>; body: string | null };
const sent: Sent[] = [];
let respondWith: "ok" | "empty" | "model_missing" | "key_refused" | "anthropic_out_of_credit" | "anthropic_key_revoked" = "ok";

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const key =
    headers.get("x-goog-api-key") ??
    headers.get("x-api-key") ??
    headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    null;
  sent.push({
    url,
    key,
    headers: Object.fromEntries(headers.entries()),
    body: typeof init?.body === "string" ? init.body : null,
  });
  if (respondWith === "key_refused") {
    return new Response(
      JSON.stringify({ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }),
      { status: 400, headers: { "content-type": "application/json" } },
    );
  }
  if (respondWith === "model_missing") {
    return Response.json({ error: { code: 404, message: "model not found: ada-lovelace-notes", status: "NOT_FOUND" } }, { status: 404 });
  }
  if (respondWith === "empty" && /generativelanguage/.test(url)) {
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: '{"text":""}' }] }, finishReason: "STOP" }] });
  }
  if (respondWith === "anthropic_out_of_credit" && /api\.anthropic\.com/.test(url)) {
    return Response.json(
      { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } },
      { status: 400 },
    );
  }
  if (respondWith === "anthropic_key_revoked" && /api\.anthropic\.com/.test(url)) {
    return Response.json(
      { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } },
      { status: 401 },
    );
  }
  if (/embedContent|batchEmbedContents/.test(url)) {
    return Response.json({ embeddings: [{ values: [0.1, 0.2, 0.3] }] });
  }
  if (/generativelanguage/.test(url)) {
    return Response.json({
      candidates: [{ content: { role: "model", parts: [{ text: '{"ok":true,"text":"hello there"}' }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100 },
    });
  }
  if (/^https:\/\/api\.anthropic\.com\/v1\/messages/.test(url)) {
    return Response.json({
      id: "msg_smoke", type: "message", role: "assistant", model: "stub",
      content: [{ type: "text", text: '{"ok":true,"text":"hello there"}' }],
      stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 1000, output_tokens: 100 },
    });
  }
  if (/^https:\/\/api\.openai\.com\/v1\/chat\/completions/.test(url)) {
    return Response.json({
      id: "chatcmpl_smoke", object: "chat.completion", created: 0, model: "stub",
      choices: [{ index: 0, message: { role: "assistant", content: '{"ok":true,"text":"hello there"}' }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1000, completion_tokens: 100 },
    });
  }
  if (/^https:\/\/api\.openai\.com\/v1\/embeddings/.test(url)) {
    return Response.json({ object: "list", data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2, 0.3] }], model: "stub", usage: { prompt_tokens: 3, total_tokens: 3 } });
  }
  if (/^https:\/\/api\.openai\.com\/v1\/audio\/transcriptions/.test(url)) {
    return Response.json({ text: "hello there" });
  }
  if (/^https:\/\/openrouter\.ai\/api\/v1\/embeddings/.test(url)) {
    return Response.json({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
  }
  if (/^https:\/\/openrouter\.ai\/api\/v1\/chat\/completions/.test(url)) {
    return Response.json({
      choices: [{ message: { role: "assistant", content: '{"ok":true,"text":"hello there"}' }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1000, completion_tokens: 100 },
    });
  }
  return realFetch(input, init);
}) as typeof fetch;

/* ---------------------------------------------------------------- source guard ------- */

/**
 * Paths are returned with forward slashes on every platform.
 *
 * `join` uses the OS separator, so on Windows this yielded `src\lib\ai-access.ts` while every
 * exemption below is written `src/lib/ai-access.ts`. Nothing matched, and the guard reported
 * the gate itself — plus its own source file — as offenders on a clean tree.
 */
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.(ts|tsx|mts|js|mjs)$/.test(name) ? [path.replace(/\\/g, "/")] : [];
  });
}

const GATE = "src/lib/ai-access.ts";
/**
 * The one other file allowed to build a client: the launch plan's save-time key check
 * (phase 0, task 12). It probes the key the user just PASTED, before it is stored — never a
 * stored or managed key — so it has nothing to ask the gate. Listed ahead of time so its
 * merge does not fail this guard.
 */
const KEY_PROBE = "src/lib/ai-key-check.ts";
/**
 * TypeSafe's transport (the decision model). It takes a raw key, so it is guarded like an
 * SDK: only the gate and the key probe may import it, and it is the one file allowed to name
 * TypeSafe's host. Its own smoke tests it directly, with a stubbed fetch.
 */
const TYPESAFE_TRANSPORT = "src/lib/typesafe-api.ts";
const TYPESAFE_TRANSPORT_TEST = "scripts/smoke-jev-client.ts";
/**
 * Deepgram's own client (task 3 of the speech-to-text plan). It is not an LLM provider and
 * is deliberately outside the gate above, but it still reads exactly one key and names
 * exactly one host — so it gets the same narrow exemption as the gate and the transport.
 */
const DEEPGRAM_CLIENT = "src/lib/deepgram.ts";
/**
 * The live Deepgram socket wrapper (task 8). It runs in the BROWSER, holds only the
 * 30-second grant token `deepgram.ts` minted server-side, and never sees `DEEPGRAM_API_KEY`
 * — so it is exempted from the host check (it does legitimately open a socket to Deepgram)
 * but not from the env-key check (it has no business reading the raw key, and doesn't).
 */
const DEEPGRAM_LIVE_CLIENT = "src/lib/deepgram-live.ts";
/**
 * The CSP builder (task 8). It only NAMES `api.deepgram.com` inside a policy string so the
 * browser is allowed to reach it — it never dials the host itself — so it gets the same
 * host-check exemption as the two files above.
 */
const SECURITY_HEADERS = "src/lib/security-headers.ts";
/**
 * The eval harness, exempted from the ENV-KEY rule only (task 17). It is a developer tool
 * that never ships and is never imported by the app, and holding provider keys is its whole
 * job — it already carries Gemini/OpenAI/Anthropic/TypeSafe keys, which only escape this
 * regex because it reads them under `ORBIT_EVAL_*` names. Deepgram is the one that cannot be
 * hidden that way: it is not an `AiProvider`, so it cannot ride the encrypted-`userSettings`
 * BYOK path `setUpUser` uses for the other four, and `src/lib/deepgram.ts` reads it straight
 * off `process.env` — so `setDeepgramKey` has to write `process.env.DEEPGRAM_API_KEY` by that
 * literal name for a `--task transcribe` run to reach Deepgram at all.
 *
 * Narrow on purpose: this file is still held to the SDK-import, client-construction,
 * TypeSafe-transport and provider-host rules below, and every other file — including every
 * other script — is still held to the env-key rule.
 */
const EVAL_HARNESS = "scripts/eval-ai.ts";

function sourceGuard() {
  console.log("\nOnly the gate can reach a provider");
  const SDKS = ["@google/genai", "openai", "@anthropic-ai/sdk"];
  const valueImport = new RegExp(
    String.raw`^\s*import\s+(?!type\b)[^;]*?from\s+["'](${SDKS.map((s) => s.replace(/[/@.-]/g, (c) => `\\${c}`)).join("|")})["']`,
    "m",
  );
  const dynamicImport = new RegExp(String.raw`import\(\s*["'](${SDKS.map((s) => s.replace(/[/@.-]/g, (c) => `\\${c}`)).join("|")})["']\s*\)`);
  const construct = /new\s+(GoogleGenAI|OpenAI|Anthropic)\s*\(/;
  const transportImport = /^\s*import\s+(?!type\b)[^;]*?from\s+["'](?:@\/lib|\.\.?(?:\/[\w.-]+)*)\/typesafe-api["']|import\(\s*["'][^"']*typesafe-api["']\s*\)/m;
  const envKey = /process\.env(\.|\[\s*["'`])(ORBIT_MANAGED_[A-Z_]*|GEMINI_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GOOGLE_API_KEY|TYPESAFE_API_KEY|OPENROUTER_API_KEY|DEEPGRAM_API_KEY)\b/;
  // OpenRouter's own bare host, unlike the other three, is also where a person's browser
  // legitimately links out — the credits page (errors.ts's quota copy, verified by curl to
  // be /settings/credits — /credits itself 308s there) and the authorize URL (Task 5).
  // Task 5 adds two more narrow exceptions, both raw HTTP because OpenRouter has no SDK:
  // `ai-key-check.ts`'s save-time probe (`GET /api/v1/key`, the same file and reasoning
  // that already exempts the other three probes' SDK constructors) and the OAuth
  // callback's code-for-key exchange (`POST /api/v1/auth/keys`), which mints the very key
  // the gate later hands out — it has nothing of its own to ask the gate either.
  // Excluding only these specific paths, rather than requiring "/api", keeps the bare-host
  // literal itself tripping the guard everywhere else — including a split host/path form
  // (`const H = "https://openrouter.ai"; fetch(\`${H}/api/v1/...\`)`) that a "must contain
  // /api" pattern would miss, since the literal alone carries no path.
  const providerHost = /generativelanguage\.googleapis\.com|api\.openai\.com|api\.anthropic\.com|api\.typesafe\.ai|api\.deepgram\.com|openrouter\.ai(?!\/(settings\/credits|settings\/keys|auth|api\/v1\/key|api\/v1\/auth\/keys)\b)/;

  const offenders: string[] = [];
  for (const file of [...walk("src"), ...walk("scripts")]) {
    if (file === GATE || file === "scripts/smoke-ai-access.ts") continue;
    const src = readFileSync(file, "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const probe = file === KEY_PROBE;
    if (!probe && (valueImport.test(code) || dynamicImport.test(code))) offenders.push(`${file}: imports an AI SDK`);
    if (!probe && construct.test(code)) offenders.push(`${file}: constructs an AI client`);
    if (!probe && file !== TYPESAFE_TRANSPORT_TEST && transportImport.test(code)) offenders.push(`${file}: imports TypeSafe's raw-key transport`);
    if (
      envKey.test(code) &&
      file !== "scripts/smoke-contact-brief.ts" &&
      file !== DEEPGRAM_CLIENT &&
      file !== EVAL_HARNESS
    )
      offenders.push(`${file}: reads an AI key from the environment`);
    if (
      providerHost.test(code) &&
      file !== TYPESAFE_TRANSPORT &&
      file !== DEEPGRAM_CLIENT &&
      file !== DEEPGRAM_LIVE_CLIENT &&
      file !== SECURITY_HEADERS
    )
      offenders.push(`${file}: talks to a provider host directly`);
  }
  check("no file outside the gate imports an SDK, builds a client, reads a key or calls a provider", offenders.length === 0, offenders.join("\n       "));

  const gate = readFileSync(GATE, "utf8");
  check("the gate itself holds all three SDK constructors", ["new GoogleGenAI(", "new OpenAI(", "new Anthropic("].every((c) => gate.includes(c)));
  check("…and the only hand-off of a TypeSafe key to its transport", /systemOneRequest\(key,/.test(gate));
  // The rules above are regexes over source text; prove each new one bites on a sample.
  check("the transport-import rule catches a stray import", transportImport.test(`import { systemOneRequest } from "@/lib/typesafe-api";`) && transportImport.test(`import { x } from "../src/lib/typesafe-api";`));
  check("…but not a type-only one", !transportImport.test(`import type { SystemOneRequest } from "@/lib/typesafe-api";`));
  check("the env rule catches TYPESAFE_API_KEY", envKey.test("process.env.TYPESAFE_API_KEY"));
  // The exemption above is by exact path, so the rule it exempts must still bite everywhere
  // else — otherwise a weakened regex and a working guard look identical on a clean tree.
  check("the env rule catches DEEPGRAM_API_KEY", envKey.test(`const k = process.env.DEEPGRAM_API_KEY;`) && envKey.test(`process.env["DEEPGRAM_API_KEY"]`));
  check("…and the eval harness is the only script exempted from it", EVAL_HARNESS === "scripts/eval-ai.ts" && envKey.test(readFileSync(EVAL_HARNESS, "utf8")));
  check("the host rule catches TypeSafe's host", providerHost.test("https://api.typesafe.ai/v1/systemone"));
  check("…and OpenRouter's API path", providerHost.test("https://openrouter.ai/api/v1/chat/completions"));
  check(
    "…and a split host/path form of the same call",
    providerHost.test('const H = "https://openrouter.ai"; fetch(`${H}/api/v1/chat/completions`)')
  );
  check("…but not a plain link to OpenRouter's credits page", !providerHost.test("https://openrouter.ai/settings/credits"));
  check("…nor the OAuth authorize URL (Task 5)", !providerHost.test("https://openrouter.ai/auth"));
  check("…nor the save-time key-check probe (Task 5)", !providerHost.test("https://openrouter.ai/api/v1/key"));
  check("…nor the OAuth code-for-key exchange (Task 5)", !providerHost.test("https://openrouter.ai/api/v1/auth/keys"));
  const ai = readFileSync("src/lib/ai.ts", "utf8");
  check("ai.ts imports the SDKs for types only", !valueImport.test(ai) && /import type OpenAI/.test(ai));
  check("every ai.ts provider path starts at resolveAiAccess", (ai.match(/resolveAiAccess\(/g) ?? []).length >= 6);
}

/* ------------------------------------------------------------------ pure policy ------ */

const facts = (over: Partial<KeyFacts>): KeyFacts => ({
  eligibility: null,
  selectedProvider: "gemini",
  selectedModel: "gemini-3.5-flash",
  personal: { gemini: false, openai: false, anthropic: false, openrouter: false },
  managed: { gemini: false, openai: false, anthropic: false, openrouter: false },
  ...over,
});

function purePolicy() {
  console.log("\nThe rule, as a matrix");
  const own = { gemini: true, openai: false, anthropic: false, openrouter: false };
  const pick = (f: KeyFacts) => {
    const c = chooseCompletionKey(f);
    return c.ok ? `${c.source}:${c.provider}:${c.model}` : `refused:${c.reason}`;
  };
  check("Pro and Max are eligible for included AI", managedEligibility("orbit", false) === "plan" && managedEligibility("max", false) === "plan");
  check("Free and Lifetime are eligible for their allowances too",
    managedEligibility("free", false) === "plan" && managedEligibility("lifetime", false) === "plan");
  check("a (localhost) demo account is 'demo'", managedEligibility("free", true) === "demo");
  // Pool windows: a monthly pool restarts on its reset day (UTC midnight), never before `since`.
  const monthly = { capMicros: 1, since: "2026-09-15T00:00:00Z", monthlyResetDay: 15 };
  const at = (iso: string) => poolWindowStart(monthly, new Date(iso)).toISOString().slice(0, 10);
  check("on/after the 15th the window starts this month's 15th", at("2026-10-15T00:00:00Z") === "2026-10-15" && at("2026-10-31T23:00:00Z") === "2026-10-15");
  check("before the 15th it is last month's 15th", at("2026-11-14T23:59:59Z") === "2026-10-15");
  check("…across a year end", at("2027-01-03T00:00:00Z") === "2026-12-15");
  check("never earlier than `since`", poolWindowStart({ ...monthly, since: "2026-10-20T00:00:00Z" }, new Date("2026-11-01T00:00:00Z")).toISOString() === "2026-10-20T00:00:00.000Z");
  check("a prepaid pool's window is just `since`", poolWindowStart({ capMicros: 1, since: "2026-10-11T00:00:00Z" }, new Date("2027-03-01T00:00:00Z")).toISOString() === "2026-10-11T00:00:00.000Z");
  check("fast work on Orbit's OpenAI key runs on gpt-4.1-nano; Anthropic stays on Haiku 5.5",
    managedModel("openai", null, "fast") === "gpt-4.1-nano" && managedModel("anthropic", null, "fast") === "claude-haiku-5-5");
  check("Pro + own key, no preference → their key, their model", pick(facts({ eligibility: "plan", personal: own })) === "personal:gemini:gemini-3.5-flash");
  // Orbit holding every key: the spend order decides, never the account's selection.
  const allManaged = { gemini: true, openai: true, anthropic: true, openrouter: false };
  check("Pro + own key + chose included → Orbit's key first, on Orbit's route",
    pick(facts({ eligibility: "plan", personal: own, preference: "included", managed: allManaged })) === "managed:anthropic:claude-haiku-5-5");
  const geminiOnly = { gemini: true, openai: false, anthropic: false, openrouter: false };
  check("Orbit never pays for Gemini: a managed Gemini key alone is not a route",
    pick(facts({ eligibility: "plan", managed: geminiOnly })) === "refused:managed_unavailable" &&
    !(MANAGED_PROVIDER_ORDER as readonly string[]).includes("gemini"));
  // Web search on Orbit's key goes to the cheaper search first: the per-search fee plus any
  // per-search token floor on the fast model searches run on. A price change that makes the
  // second provider cheaper fails here instead of silently costing more (Jason, Nov 7 2026).
  const searchCostMicros = (p: "anthropic" | "openai") => {
    const model = managedModel(p, null, "fast");
    const floorTokens = p === "openai" ? openAiSearchInputTokens(model, 0, 1) ?? 0 : 0;
    return WEB_SEARCH_FEE_MICROS[p] + floorTokens * (priceFor(model)?.input ?? 0);
  };
  const [firstSearch, ...laterSearch] = MANAGED_PROVIDER_ORDER.filter(
    (p): p is "anthropic" | "openai" => p === "anthropic" || p === "openai"
  );
  check(
    "the first managed provider is the cheapest for a web search",
    firstSearch !== undefined && laterSearch.every((p) => searchCostMicros(firstSearch) <= searchCostMicros(p)),
    MANAGED_PROVIDER_ORDER.map((p) => (p === "anthropic" || p === "openai" ? `${p}=${searchCostMicros(p)}` : p)).join(" ")
  );
  // Web search on Orbit's key never runs on its Gemini key.
  const search = (f: KeyFacts) => {
    const c = chooseCompletionKey(f, { skipManaged: WEB_SEARCH_MANAGED_EXCLUDED });
    return c.ok ? `${c.source}:${c.provider}` : `refused:${c.reason}`;
  };
  check("search on Orbit's keys → Anthropic first", search(facts({ eligibility: "plan", managed: allManaged })) === "managed:anthropic");
  check("…then OpenAI when Anthropic is spent", search(facts({ eligibility: "plan", managed: { ...allManaged, anthropic: false } })) === "managed:openai");
  check("…and refuses rather than fall to Orbit's Gemini key",
    search(facts({ eligibility: "plan", managed: { ...allManaged, anthropic: false, openai: false } })) === "refused:managed_unavailable");
  check("their own Gemini key still searches", search(facts({ eligibility: "plan", personal: own, managed: allManaged })) === "personal:gemini");
  check("…but chose-included with only Orbit's Gemini key left uses their own key, not Orbit's",
    search(facts({ eligibility: "plan", personal: own, preference: "included" })) === "personal:gemini");
  check("both Orbit pools spent: ordinary completions refuse (add your own key), never Gemini",
    pick(facts({ eligibility: "plan", managed: { ...allManaged, anthropic: false, openai: false } })) === "refused:managed_unavailable");
  check("Pro + own key + chose own → their key", pick(facts({ eligibility: "plan", personal: own, preference: "own" })) === "personal:gemini:gemini-3.5-flash");
  check("Pro + no key → Orbit's key, on Orbit's route (Anthropic first, Haiku 5.5)",
    pick(facts({ eligibility: "plan", managed: allManaged })) === "managed:anthropic:claude-haiku-5-5");
  check("…OpenAI next when Orbit holds no Anthropic key",
    pick(facts({ eligibility: "plan", selectedProvider: "anthropic", managed: { ...allManaged, anthropic: false } })) === `managed:openai:${MANAGED_DEFAULT_MODELS.openai}`);
  // `facts({})` has eligibility null: Lifetime's case now.
  check("no eligibility + own key → their key", pick(facts({ personal: own })) === "personal:gemini:gemini-3.5-flash");
  check("no eligibility + no key → refused, never Orbit's key", pick(facts({ managed: { gemini: true, openai: true, anthropic: true, openrouter: true } })) === "refused:key_required");
  check("an ineligible account's 'included' preference means nothing", pick(facts({ personal: own, preference: "included" })) === "personal:gemini:gemini-3.5-flash");
  check("Pro + no key + no managed key → managed_unavailable", pick(facts({ eligibility: "plan", managed: { gemini: false, openai: false, anthropic: false, openrouter: false } })) === "refused:managed_unavailable");
  check("a demo account with no key anywhere is told to add one — it was never promised Orbit's AI",
    pick(facts({ eligibility: "demo", managed: { gemini: false, openai: false, anthropic: false, openrouter: false } })) === "refused:key_required");

  console.log("\nManaged keys run managed models");
  // The allowlist protects Orbit's money; with managed AI off the only key behind that path
  // is the developer's own, so `next dev` runs the model Settings asks for.
  check("an expensive model on Orbit's key is downgraded",
    pick(facts({ eligibility: "plan", selectedModel: "gemini-2.5-pro", managed: allManaged })) === `managed:anthropic:${MANAGED_DEFAULT_MODELS.anthropic}`);
  check("…the same model on their own key is theirs to choose",
    pick(facts({ eligibility: "plan", selectedModel: "gemini-2.5-pro", personal: own })) === "personal:gemini:gemini-2.5-pro");
  check("an Anthropic user on Pro asking for Opus runs on Orbit's Haiku 5.5",
    pick(facts({ eligibility: "plan", selectedProvider: "anthropic", selectedModel: "claude-opus-4", managed: allManaged })) === `managed:anthropic:${MANAGED_DEFAULT_MODELS.anthropic}`);
  check("every managed model is priced (an unpriced one would be metered at a stand-in, not its cost)",
    Object.values(MANAGED_MODELS).flat().every((m) => priceFor(m) !== null));

  console.log("\nEmbeddings");
  const emb = (f: KeyFacts) => {
    const c = chooseEmbeddingKey(f);
    return c.ok ? `${c.source}:${c.provider}` : `refused:${c.reason}`;
  };
  check("Anthropic-only with no eligibility → refused", emb(facts({ selectedProvider: "anthropic", personal: { gemini: false, openai: false, anthropic: true, openrouter: false } })) === "refused:key_required");
  check("Anthropic-only on Pro → Orbit's OpenAI", emb(facts({ eligibility: "plan", selectedProvider: "anthropic", personal: { gemini: false, openai: false, anthropic: true, openrouter: false }, managed: { gemini: false, openai: true, anthropic: true, openrouter: false } })) === "managed:openai");
  check("…and never Orbit's Gemini, even if one were present", emb(facts({ eligibility: "plan", selectedProvider: "anthropic", personal: { gemini: false, openai: false, anthropic: true, openrouter: false }, managed: geminiOnly })) === "refused:managed_unavailable");
  check("a personal OpenAI key beats a managed Gemini one", emb(facts({ eligibility: "plan", personal: { gemini: false, openai: true, anthropic: false, openrouter: false } })) === "personal:openai");
  check("…even when the account chose included AI (moving vectors means re-indexing)",
    emb(facts({ eligibility: "plan", preference: "included", personal: { gemini: false, openai: true, anthropic: false, openrouter: false } })) === "personal:openai");

  const noManaged = { gemini: false, openai: false, anthropic: false, openrouter: false };

  const pickedWithGemini = chooseEmbeddingKey({
    eligibility: null,
    selectedProvider: "openrouter",
    selectedModel: "",
    personal: { gemini: true, openai: false, anthropic: false, openrouter: true },
    managed: noManaged,
  });
  check(
    "a personal gemini key still embeds when openrouter is selected",
    pickedWithGemini.ok && pickedWithGemini.provider === "gemini",
  );

  const pickedWithOpenai = chooseEmbeddingKey({
    eligibility: null,
    selectedProvider: "openrouter",
    selectedModel: "",
    personal: { gemini: false, openai: true, anthropic: false, openrouter: true },
    managed: noManaged,
  });
  check(
    "a personal openai key still embeds when openrouter is selected",
    pickedWithOpenai.ok && pickedWithOpenai.provider === "openai",
  );

  const pickedOpenrouterOnly = chooseEmbeddingKey({
    eligibility: null,
    selectedProvider: "openrouter",
    selectedModel: "",
    personal: { gemini: false, openai: false, anthropic: false, openrouter: true },
    managed: noManaged,
  });
  check(
    "openrouter embeds only when there is nothing else",
    pickedOpenrouterOnly.ok && pickedOpenrouterOnly.provider === "openrouter",
  );
  check(
    "an openrouter-only account can embed at all",
    pickedOpenrouterOnly.ok,
  );

  console.log("\nHold estimates");
  check("every tier holds something, and a capture holds more than an embedding",
    ["user", "fast", "vision", "embed", "transcribe", "decision", undefined].every((t) => holdEstimateMicros(t) > 0) &&
      holdEstimateMicros("vision") > holdEstimateMicros("embed"));

  console.log("\nThe words");
  for (const [reason, copy] of Object.entries(AI_ACCESS_COPY)) {
    check(`${reason}: house voice (no trailing period, curly apostrophes, no "failed")`,
      !copy.trimEnd().endsWith(".") && !/\w'\w/.test(copy) && !/\bfailed\b/i.test(copy), copy);
    check(`${reason}: friendlyError passes it through verbatim`, friendlyError(new Error(copy), "fallback") === copy);
    check(`${reason}: reads back as itself`, aiDenialFromMessage(copy) === reason);
    check(
      `${reason}: flips the UI into the notice state`,
      isMissingAiApiKeyError(copy),
    );
  }
  for (const [plan, copy] of Object.entries(MANAGED_LIMIT_MESSAGES)) {
    check(`${plan}: out-of-credits copy passes through, reads as managed_limit and flips the notice`,
      friendlyError(new Error(copy), "x") === copy && aiDenialFromMessage(copy) === "managed_limit" && isMissingAiApiKeyError(copy), copy);
  }
  check("the managed-failure copy passes through and reads as managed_unavailable",
    friendlyError(new Error(MANAGED_PROVIDER_FAILURE_MESSAGE), "x") === MANAGED_PROVIDER_FAILURE_MESSAGE &&
      aiDenialFromMessage(MANAGED_PROVIDER_FAILURE_MESSAGE) === "managed_unavailable");
}

/* ------------------------------------------------------------------- real gate ------- */

const USER_KEY = "user-gemini-key";
const MANAGED = "managed-anthropic-key";
const OPENAI_MANAGED = "managed-openai-key";
const ANTHROPIC_MANAGED = MANAGED;
const USER_OPENROUTER_KEY = "user-openrouter-key";
const U = {
  proOwn: "smoke-aia-pro-own",
  maxNone: "smoke-aia-max-none",
  lifetimeOwn: "smoke-aia-lifetime-own",
  lifetimeNone: "smoke-aia-lifetime-none",
  freeOwn: "smoke-aia-free-own",
  freeNone: "smoke-aia-free-none",
  proNone: "smoke-aia-pro-none",
  proOpenAiNone: "smoke-aia-pro-openai-none",
  compNone: "smoke-aia-comp-none",
  demoNone: "smoke-aia-demo-none",
  localDev: "smoke-aia-local-dev",
  buyer: "smoke-aia-buyer",
  keeper: "smoke-aia-keeper",
  capped: "smoke-aia-capped",
  pending: "smoke-aia-pending",
  asyncPayer: "smoke-aia-async",
  shared: "smoke-aia-shared",
  other: "smoke-aia-other",
  openrouterOnly: "smoke-aia-openrouter-only",
  jevOrbit: "smoke-aia-jev-orbit",
  jevOwn: "smoke-aia-jev-own",
};

async function account(userId: string, cols: Partial<typeof userSettings.$inferInsert>) {
  const db = await getDb();
  await db.delete(creditGrants).where(eq(creditGrants.userId, userId));
  await db.delete(creditHolds).where(eq(creditHolds.userId, userId));
  await db.delete(usageEvents).where(eq(usageEvents.userId, userId));
  await db.delete(billingEvents).where(eq(billingEvents.userId, userId));
  await db.delete(userSettings).where(eq(userSettings.userId, userId));
  await db.insert(userSettings).values({ userId, aiProvider: "gemini", aiModel: "gemini-3.5-flash", ...cols });
}

const PAST = new Date("2026-01-01T00:00:00Z");
const ownKey = () => ({ geminiApiKeyEncrypted: encrypt(USER_KEY) });

async function lastSent(fn: () => Promise<unknown>): Promise<{ result: unknown; err: unknown; req: Sent | null; count: number }> {
  const before = sent.length;
  let result: unknown = null;
  let err: unknown = null;
  try {
    result = await fn();
  } catch (e) {
    err = e;
  }
  return { result, err, req: sent.length > before ? sent[sent.length - 1] : null, count: sent.length - before };
}

const json = (userId: string, operation: AiOperationId = "capture.parse") =>
  completeJson(userId, { system: "Return JSON.", user: "hi", operation });

/** Usage rows (and the credit settlement behind them) land fire-and-forget; give them time. */
const settle = () => new Promise((r) => setTimeout(r, 400));

const PRO = { subscriptionPlan: "orbit" as const, subscriptionStatus: "active" as const };

/** Micros left on this account's allowance grants and on its packs. */
async function remaining(userId: string) {
  const db = await getDb();
  const rows = await db.select().from(creditGrants).where(eq(creditGrants.userId, userId));
  const sum = (kind: string) => rows.filter((g) => g.kind === kind).reduce((n, g) => n + g.microsRemaining, 0);
  return { allowance: sum("allowance"), pack: sum("pack"), grants: rows };
}

async function realGate() {
  await account(U.proOwn, { ...PRO, ...ownKey() });
  await account(U.proNone, { ...PRO, aiModel: "gemini-2.5-pro" });
  await account(U.proOpenAiNone, { ...PRO, aiProvider: "openai", aiModel: "gpt-4.1" });
  await account(U.maxNone, { compedPlan: "max" });
  await account(U.lifetimeOwn, { lifetimePurchasedAt: PAST, ...ownKey() });
  await account(U.lifetimeNone, { lifetimePurchasedAt: PAST });
  await account(U.freeOwn, ownKey());
  await account(U.freeNone, { aiModel: "gemini-2.5-pro" });
  await account(U.compNone, { compedPlan: "orbit" });
  await account(U.openrouterOnly, {
    aiProvider: "openrouter",
    aiModel: DEFAULT_MODELS.openrouter,
    openrouterApiKeyEncrypted: encrypt(USER_OPENROUTER_KEY),
  });

  console.log("\nThe matrix, through the real SDK calls (completions)");
  let r = await lastSent(() => json(U.proOwn));
  check("Pro + own key: their key went on the wire", r.req?.key === USER_KEY, r.req?.key ?? r.err);
  r = await lastSent(() => json(U.proNone));
  check("Pro + no key: Orbit's managed key went on the wire", r.req?.key === MANAGED, r.req?.key ?? r.err);
  check(
    "…at the managed model, not the gemini-2.5-pro they picked",
    JSON.parse(r.req?.body ?? "{}").model === MANAGED_DEFAULT_MODELS.anthropic,
    r.req?.url
  );
  r = await lastSent(() => json(U.maxNone));
  check("comped Max + no key: managed", r.req?.key === MANAGED, r.req?.key ?? r.err);
  r = await lastSent(() => json(U.compNone));
  check("comped Pro + no key: managed (comps get the new Pro, credits included)", r.req?.key === MANAGED, r.req?.key ?? r.err);
  r = await lastSent(() => json(U.freeOwn));
  check("Free + own key: their key went on the wire", r.req?.key === USER_KEY, r.req?.key ?? r.err);
  r = await lastSent(() => json(U.freeNone));
  check("Free + no key: Orbit's managed key went on the wire", r.req?.key === MANAGED, r.req?.key ?? r.err);
  check("…at the managed model", JSON.parse(r.req?.body ?? "{}").model === MANAGED_DEFAULT_MODELS.anthropic, r.req?.url);
  await settle();
  const freeBal = await getCreditBalance(U.freeNone, "free", null);
  check("…metered: the starter is granted and the allowance is charged first",
    freeBal.starterRemaining === 25 * 10_000 && (freeBal.allowance?.remaining ?? 0) < PLAN_CONFIG.free.monthlyCredits! * 10_000, freeBal);
  const freeOwnBefore = await getCreditBalance(U.freeOwn, "free", null);
  r = await lastSent(() => json(U.freeOwn));
  await settle();
  const freeOwnAfter = await getCreditBalance(U.freeOwn, "free", null);
  check("Free + own key spends nothing",
    r.req?.key === USER_KEY && freeOwnAfter.spendable === freeOwnBefore.spendable, [freeOwnBefore.spendable, freeOwnAfter.spendable]);
  r = await lastSent(() => json(U.lifetimeNone));
  check("Lifetime + no key: Orbit's managed key, on its own allowance", r.req?.key === MANAGED, r.req?.key ?? r.err);
  r = await lastSent(() => json(U.lifetimeOwn));
  check("Lifetime + own key: their key", r.req?.key === USER_KEY, r.req?.key ?? r.err);

  await settle();
  const db = await getDb();
  const owners = async (userId: string) =>
    (await db.select({ o: usageEvents.keyOwner }).from(usageEvents).where(eq(usageEvents.userId, userId))).map((x) => x.o);
  check("usage records Orbit as the payer for the managed call", (await owners(U.proNone)).every((o) => o === "orbit") && (await owners(U.proNone)).length > 0);
  check("…and the user for their own key, even on Pro", (await owners(U.proOwn)).every((o) => o === "user"));
  const spent = await remaining(U.proNone);
  check("the managed call was charged to the allowance at its real cost",
    spent.allowance > 0 && spent.allowance < PLAN_CONFIG.orbit.monthlyCredits! * 10_000, spent.allowance);
  const own = await remaining(U.proOwn);
  check("a call on the account's own key spends no credits", own.grants.every((g) => g.microsRemaining === g.microsGranted), own.grants);
  const holds = await db.select().from(creditHolds).where(eq(creditHolds.userId, U.proNone));
  check("…and its hold was released on settlement", holds.length === 0, holds);

  console.log("\nEmbeddings and transcription use the same gate");
  r = await lastSent(() => createEmbedding(U.proNone, "a contact"));
  check("Pro + no key: embedding on Orbit's OpenAI key (never Gemini)", r.req?.key === OPENAI_MANAGED, r.req?.key ?? r.err);
  r = await lastSent(() => createEmbedding(U.freeNone, "a contact"));
  check("Free + no key: embedding on Orbit's OpenAI key", r.req?.key === OPENAI_MANAGED, r.req?.key ?? r.err);
  const audio = { mimeType: "audio/webm", base64: Buffer.from("fake audio").toString("base64") };
  r = await lastSent(() => transcribeAudioWithAI(U.proNone, audio));
  check("Pro + no key: transcription on Orbit's OpenAI Whisper (never Gemini)", r.req?.key === OPENAI_MANAGED && (r.result as { engine?: string })?.engine === "whisper", r.req?.key ?? r.err);
  r = await lastSent(() => transcribeAudioWithAI(U.freeOwn, audio));
  check("own Gemini key: transcription on their key", r.req?.key === USER_KEY, r.req?.key ?? r.err);
  r = await lastSent(() => transcribeAudioWithAI(U.freeNone, audio));
  check("Free + no key: transcription on Orbit's OpenAI key", r.req?.key === OPENAI_MANAGED, r.req?.key ?? r.err);

  // Orbit's own service comes first where it is set up, and theirs or Orbit's Whisper takes over.
  const others = globalThis.fetch;
  const warn = console.warn;
  process.env.DEEPGRAM_API_KEY = "smoke";
  let deepgram = () => new Response("no", { status: 503 });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (String(input).includes("deepgram") ? deepgram() : others(input, init))) as typeof fetch;
  let warned: string[] = [];
  console.warn = (line: unknown) => void warned.push(String(line));
  const down = await lastSent(() => transcribeAudioWithAI(U.freeNone, audio));
  const reports = warned.filter((line) => line.includes("[orbit:ai.transcribe.deepgram]"));
  warned = [];
  deepgram = () => Response.json({ results: {} });
  const silence = await lastSent(() => transcribeAudioWithAI(U.freeNone, audio));
  const silent = warned.filter((line) => line.includes("deepgram"));
  console.warn = warn;
  globalThis.fetch = others;
  delete process.env.DEEPGRAM_API_KEY;
  check("Orbit's own transcription down: Whisper takes over, and one warning says why", down.req?.key === OPENAI_MANAGED && reports.length === 1 && reports[0]!.includes(`user=${U.freeNone}`), down.err ?? reports);
  check("nothing said: Whisper is asked as well, and it is no fault", silence.req?.key === OPENAI_MANAGED && silent.length === 0, silence.err ?? silent);

  r = await lastSent(() => transcribeImagePages(U.freeNone, [{ mimeType: "image/jpeg", base64: "AAAA" }]));
  check("photo OCR with no key goes out on the managed key, not a key-missing page", r.req?.key === MANAGED, r.req?.key ?? r.err);
  r = await lastSent(() => transcribeImagePages(U.lifetimeNone, [{ mimeType: "image/jpeg", base64: "AAAA" }]));
  check("Lifetime photo OCR with no key goes out on the managed key too", r.req?.key === MANAGED, r.req?.key ?? r.err);

  console.log("\nOpenRouter shares the OpenAI-shaped path and never lets a provider keep the data");
  r = await lastSent(() => json(U.openrouterOnly));
  const captured = r.req;
  check("openrouter completions go to openrouter.ai", (captured?.url ?? "").startsWith("https://openrouter.ai/api/v1/"), captured?.url);
  check("openrouter completions carry the user’s key", captured?.headers.authorization === `Bearer ${USER_OPENROUTER_KEY}`, captured?.headers.authorization);
  check("openrouter completions identify Orbit", captured?.headers["x-title"] === "Orbit", captured?.headers["x-title"]);
  check("openrouter completions carry a referer", Boolean(captured?.headers["http-referer"]), captured?.headers["http-referer"]);
  check("openrouter completions refuse data collection", JSON.parse(captured?.body ?? "{}").provider?.data_collection === "deny", captured?.body);
  r = await lastSent(() => createEmbedding(U.openrouterOnly, "a contact"));
  const capturedEmbed = r.req;
  check("openrouter embeddings go to openrouter.ai", (capturedEmbed?.url ?? "").startsWith("https://openrouter.ai/api/v1/"), capturedEmbed?.url);
  check("openrouter embeddings refuse data collection", JSON.parse(capturedEmbed?.body ?? "{}").provider?.data_collection === "deny", capturedEmbed?.body);
  check("openrouter embeddings use the 1536-dim model", JSON.parse(capturedEmbed?.body ?? "{}").model === "openai/text-embedding-3-small", capturedEmbed?.body);

  console.log("\nWhat the UI is told");
  const status = async (u: string) => {
    const st = await getAiAccessStatus(u);
    return `${st.ready}:${st.reason}:${st.source}`;
  };
  check("Pro + own key → ready on their key", (await status(U.proOwn)) === "true:null:personal");
  check("Pro + no key → ready on Orbit's", (await status(U.proNone)) === "true:null:managed");
  check("…with its credits", (await getAiAccessStatus(U.proNone)).credits?.monthlyCredits === PLAN_CONFIG.orbit.monthlyCredits);
  check("Max carries more", (await getAiAccessStatus(U.maxNone)).credits?.monthlyCredits === PLAN_CONFIG.max.monthlyCredits);
  check("Free + own key → ready", (await status(U.freeOwn)) === "true:null:personal");
  check("Free + no key → ready on Orbit's, with its monthly credits",
    (await status(U.freeNone)) === "true:null:managed" && (await getAiAccessStatus(U.freeNone)).credits?.monthlyCredits === PLAN_CONFIG.free.monthlyCredits);

  check("Lifetime + no key → ready on Orbit's, with its monthly credits",
    (await status(U.lifetimeNone)) === "true:null:managed" && (await getAiAccessStatus(U.lifetimeNone)).credits?.monthlyCredits === PLAN_CONFIG.lifetime.monthlyCredits);
  for (const u of [U.proOwn, U.proNone, U.freeOwn, U.freeNone, U.lifetimeNone]) {
    const row = await db.query.userSettings.findFirst({ where: eq(userSettings.userId, u) });
    check(`the notification alert agrees with the gate (${u})`, aiReadyFromSettings(u, row ?? null) === (await getAiAccessStatus(u)).ready);
    const st = await getAiAccessStatus(u);
    check(`aiDenialFromSettings agrees with the status, short of credits (${u})`,
      aiDenialFromSettings(u, row ?? null) === (st.reason === "managed_limit" ? null : st.reason));
  }

  console.log("\nFree background work never spends the starter credits");
  await db.update(creditGrants).set({ microsRemaining: 40_000 })
    .where(and(eq(creditGrants.userId, U.freeNone), eq(creditGrants.kind, "allowance")));
  r = await lastSent(() => json(U.freeNone, "radar.rerank"));
  check("full starter, allowance below half: a background operation is refused, nothing sent",
    isAiAccessError(r.err) && r.count === 0, r.err);
  check("…with words that don't claim the credits are gone",
    (r.err as Error | null)?.message === BACKGROUND_RESERVE_MESSAGE && !/used/i.test(BACKGROUND_RESERVE_MESSAGE), r.err);
  check("…which the client reads as a key-remedy refusal, not out-of-credits",
    aiDenialFromMessage(BACKGROUND_RESERVE_MESSAGE) === "managed_unavailable" && isMissingAiApiKeyError(BACKGROUND_RESERVE_MESSAGE));
  r = await lastSent(() => json(U.freeNone, "chat.answer"));
  check("…while a foreground operation still runs", r.req?.key === MANAGED, r.req?.key ?? r.err);
  await settle();
  r = await lastSent(() => json(U.freeNone, "radar.why.ask"));
  check("…and the Radar button's own request (radar.why.ask) runs", r.req?.key === MANAGED, r.req?.key ?? r.err);
  await settle();
  r = await lastSent(() => json(U.freeNone, "radar.why"));
  check("…while the nightly radar.why is refused", isAiAccessError(r.err) && r.count === 0, r.err);
  {
    // Audit D1: the refusal threw before anything was written, so the money moment left no trace.
    const floor = await db.select().from(gateEvents).where(and(eq(gateEvents.userId, U.freeNone), eq(gateEvents.feature, "backgroundFloor")));
    check("the background-floor refusal is recorded as a gate hit — one row though two operations were refused (throttled)",
      floor.length === 1 && floor[0]!.plan === "free" && floor[0]!.unlockPlan === "orbit", floor);
    check("…located by surface and operation",
      (floor[0]!.context as { surface?: string; route?: string }).surface === "cron" && (floor[0]!.context as { route?: string }).route === "radar.rerank", floor[0]?.context);
    check("…and a foreground request that ran fine recorded no wall",
      (await db.select().from(gateEvents).where(and(eq(gateEvents.userId, U.freeNone), eq(gateEvents.feature, "managedCredits")))).length === 0);
  }

  console.log("\nFree at zero");
  await db.update(creditGrants).set({ microsRemaining: 0 }).where(eq(creditGrants.userId, U.freeNone));
  r = await lastSent(() => json(U.freeNone, "chat.answer"));
  check("refused with the Free out-of-credits copy, nothing sent",
    isAiAccessError(r.err) && (r.err as AiAccessError).reason === "managed_limit" &&
      (r.err as Error).message === FREE_LIMIT_MESSAGE && r.count === 0, r.err);
  check("…which the client reads back as managed_limit", aiDenialFromMessage(FREE_LIMIT_MESSAGE) === "managed_limit");
  check("…and the status agrees", (await status(U.freeNone)) === "false:managed_limit:managed");
  {
    const walls = async (u: string) => db.select().from(gateEvents).where(and(eq(gateEvents.userId, u), eq(gateEvents.feature, "managedCredits")));
    const first = await walls(U.freeNone);
    check("out-of-credits is recorded as a gate hit, with the operation that hit it",
      first.length === 1 && first[0]!.plan === "free" && (first[0]!.context as { surface?: string; route?: string }).route === "chat.answer" &&
        (first[0]!.context as { surface?: string }).surface === "web", first);
    await lastSent(() => json(U.freeNone, "chat.answer"));
    check("…a second refusal in the same hour is still one row, and the refusal text did not change", (await walls(U.freeNone)).length === 1);
  }

  console.log("\nMax and Lifetime at zero: each hears only what its plan can do");
  for (const [user, plan] of [[U.maxNone, "max"], [U.lifetimeNone, "lifetime"]] as const) {
    await db.update(creditGrants).set({ microsRemaining: 0 }).where(eq(creditGrants.userId, user));
    r = await lastSent(() => json(user, "chat.answer"));
    check(`${plan}: refused with its own plan's out-of-credits words, nothing sent`,
      isAiAccessError(r.err) && (r.err as AiAccessError).reason === "managed_limit" &&
        (r.err as Error).message === MANAGED_LIMIT_MESSAGES[plan] && r.count === 0, r.err);
  }
  for (const [user, plan] of [[U.maxNone, "max"], [U.lifetimeNone, "lifetime"]] as const) {
    const rows = await db.select().from(gateEvents).where(and(eq(gateEvents.userId, user), eq(gateEvents.feature, "managedCredits")));
    check(`${plan}: out-of-credits is recorded on its own plan, with no plan above it to unlock`, rows.length === 1 && rows[0]!.plan === plan && rows[0]!.unlockPlan === null, rows);
  }
  check("…Max is offered a pack and never Max", /pack/.test(MANAGED_LIMIT_MESSAGES.max) && !/move to Max/.test(MANAGED_LIMIT_MESSAGES.max));
  check("…Lifetime is offered no pack", !/pack/i.test(MANAGED_LIMIT_MESSAGES.lifetime));

  console.log("\nA grant cannot be forged");
  const forged = Object.freeze({ provider: "gemini", model: "x", source: "managed", keyOwner: "orbit", operation: "x" }) as AiGrant;
  let threw = false;
  try {
    await geminiClient(forged);
  } catch {
    threw = true;
  }
  check("a hand-built grant gets no client", threw);
  const real = await (await resolveAiAccess(U.proNone)).completion("x");
  threw = false;
  try {
    await (await import("../src/lib/ai-access")).openaiClient(real);
  } catch {
    threw = true;
  }
  check("a Gemini grant does not open an OpenAI client", threw);

  // Audit L-15: a web search Anthropic pauses is resumed on the SAME grant, each resume a
  // billed round. The grant's hold covered only the first; each resume now holds its own.
  console.log("\nA multi-round call reserves credits per round (L-15)");
  await db.delete(creditHolds).where(eq(creditHolds.userId, U.proNone));
  const access = await resolveAiAccess(U.proNone);
  const metered = await access.completion("research.person");
  const heldNow = async () => (await db.select().from(creditHolds).where(eq(creditHolds.userId, U.proNone))).length;
  check("the grant holds its first round", (await heldNow()) === 1, await heldNow());
  const step = await access.holdStep(metered);
  check("a resume on a managed grant places its own hold", typeof step === "string" && (await heldNow()) === 2, { step, held: await heldNow() });
  await access.releaseStepHold(metered, step!);
  check("…released by id, leaving the grant's own for its settle", (await heldNow()) === 1, await heldNow());
  await db.delete(creditHolds).where(eq(creditHolds.userId, U.proNone));
  const ownGrant = await (await resolveAiAccess(U.proOwn)).completion("research.person");
  check("a call on the account's own key holds nothing per round", (await (await resolveAiAccess(U.proOwn)).holdStep(ownGrant)) === null);
  const aiSource = readFileSync("src/lib/ai.ts", "utf8");
  const loop = aiSource.slice(aiSource.indexOf("const stepHolds"), aiSource.indexOf("const stepHolds") + 3_000);
  check("webSearchJson's resume loop holds per round and releases in finally",
    /access\.holdStep\(grant\)/.test(loop) && /finally \{\s*for \(const id of stepHolds\) await access\.releaseStepHold\(grant, id\)/.test(loop));
}

async function transitions() {
  const db = await getDb();

  console.log("\nSubscribing mid-session, no reload");
  await account(U.buyer, {});
  let r = await lastSent(() => json(U.buyer));
  check("before: a Free account runs on Free's allowance", r.req?.key === MANAGED, r.req?.key ?? r.err);
  await db.update(userSettings).set(PRO).where(eq(userSettings.userId, U.buyer));
  r = await lastSent(() => json(U.buyer));
  check("the very next call runs on Orbit's key", r.req?.key === MANAGED, r.req?.key ?? r.err);

  console.log("\nA refund or lapse mid-session");
  await db.update(userSettings).set({ subscriptionStatus: "canceled", subscriptionPeriodEnd: PAST }).where(eq(userSettings.userId, U.buyer));
  r = await lastSent(() => json(U.buyer));
  check("the next call falls back to Free's allowance — still metered, not a crash", r.req?.key === MANAGED, r.req?.key ?? r.err);

  console.log("\nAn own key, and the choice of which runs");
  await account(U.keeper, { ...PRO, ...ownKey() });
  r = await lastSent(() => json(U.keeper));
  check("with no preference their saved key runs", r.req?.key === USER_KEY, r.req?.key ?? r.err);
  await db.update(userSettings).set({ aiKeyPreference: "included" }).where(eq(userSettings.userId, U.keeper));
  r = await lastSent(() => json(U.keeper));
  check("choosing included AI puts Orbit's key first", r.req?.key === MANAGED, r.req?.key ?? r.err);
  await db.update(userSettings).set({ aiKeyPreference: "own" }).where(eq(userSettings.userId, U.keeper));
  r = await lastSent(() => json(U.keeper));
  check("choosing their own key puts it back first", r.req?.key === USER_KEY, r.req?.key ?? r.err);

  console.log("\nCredits running out: the hard stop");
  await account(U.capped, PRO);
  r = await lastSent(() => json(U.capped, "chat.answer"));
  check("a fresh Pro account runs on its allowance", r.req?.key === MANAGED, r.err);
  await settle();
  const allowanceKey = (await remaining(U.capped)).grants.find((g) => g.kind === "allowance")!.grantKey;
  const setAllowance = (micros: number) =>
    db.update(creditGrants).set({ microsRemaining: micros }).where(eq(creditGrants.grantKey, allowanceKey));
  // 40% left: below the background floor (half the allowance), above zero.
  await setAllowance(80 * 10_000);
  r = await lastSent(() => json(U.capped, "import.linkedin.timeline"));
  // Credits remain, so it is not "out of credits": the reserve refusal (final review #2).
  check("background work stops at half the allowance",
    isAiAccessError(r.err) && (r.err as AiAccessError).reason === "managed_unavailable" &&
      (r.err as Error).message === BACKGROUND_RESERVE_MESSAGE && r.count === 0, r.err);
  r = await lastSent(() => json(U.capped, "chat.answer"));
  check("…while the person can still ask", r.req?.key === MANAGED, r.err);
  await settle();
  // One access opened BEFORE the balance runs out, as `/api/chat` opens one per question.
  const sharedCapped = await resolveAiAccess(U.capped);
  await setAllowance(0);
  r = await lastSent(() => json(U.capped, "chat.answer"));
  check("at zero: refused as managed_limit, nothing sent", isAiAccessError(r.err) && (r.err as AiAccessError).reason === "managed_limit" && r.count === 0, r.err);
  r = await lastSent(() => completeJson(U.capped, { system: "Return JSON.", user: "hi", operation: "chat.answer", access: sharedCapped }));
  check("…and on an access opened before (one per request), still refused per call",
    isAiAccessError(r.err) && (r.err as AiAccessError).reason === "managed_limit" && r.count === 0, r.err);
  check("…with words that say so (a Pro account's: pack or Max)", friendlyError(r.err, "x") === refusalCopyFor("managed_limit", "orbit") && /move to Max/.test(friendlyError(r.err, "x")));
  check("…and the UI is told the same", (await getAiAccessStatus(U.capped)).reason === "managed_limit");
  // A batch submitted while there WERE credits is paid for: it must still be readable.
  const holdsBefore = (await db.select().from(creditHolds).where(eq(creditHolds.userId, U.capped))).length;
  const batch = { provider: "anthropic", model: "claude-haiku-4-5", operation: "relationship.digest" } as const;
  const cappedNow = await resolveAiAccess(U.capped);
  const reader = cappedNow.batchReader({ ...batch, keyOwner: "orbit" });
  check("…but a batch already submitted on Orbit's key can still be collected", reader?.provider === "anthropic" && reader.model === batch.model, reader);
  check("…holding nothing more for it", (await db.select().from(creditHolds).where(eq(creditHolds.userId, U.capped))).length === holdsBefore);
  check("…and one sent on a key they have since removed cannot", cappedNow.batchReader({ ...batch, keyOwner: "user" }) === null);

  console.log("\nOnly the call already in flight gets through");
  await setAllowance(1);
  const [a, b] = await Promise.all([
    lastSent(() => json(U.capped, "chat.answer")),
    (async () => {
      const inner = await resolveAiAccess(U.capped);
      return inner.completion("chat.answer").then(() => "granted", (e) => (isAiAccessError(e) ? e.reason : String(e)));
    })(),
  ]);
  const granted = [a.req?.key === MANAGED ? "granted" : "refused", b].filter((x) => x === "granted").length;
  check("two concurrent calls on 1 micro: exactly one is granted", granted === 1, [a.req?.key ?? a.err, b]);
  await settle();
  const after = await remaining(U.capped);
  check("the overshoot is Orbit's: no grant goes below zero", after.grants.every((g) => g.microsRemaining >= 0), after.grants);

  console.log("\nA pack is spent after the allowance");
  await setAllowance(0);
  await db.insert(creditGrants).values({
    userId: U.capped, kind: "pack", grantKey: `pack:smoke:${U.capped}`, microsGranted: 250 * 10_000, microsRemaining: 250 * 10_000,
    amountCents: 500, stripeRef: "pi_smoke_capped",
  });
  r = await lastSent(() => json(U.capped, "chat.answer"));
  check("with the allowance gone, the pack carries the call", r.req?.key === MANAGED, r.err);
  await settle();
  const packed = await remaining(U.capped);
  check("…and is charged to the pack", packed.pack > 0 && packed.pack < 250 * 10_000 && packed.allowance === 0, packed);
  await setAllowance(100 * 10_000);
  const beforePack = (await remaining(U.capped)).pack;
  r = await lastSent(() => json(U.capped, "chat.answer"));
  await settle();
  const afterPack = await remaining(U.capped);
  check("with allowance back, the allowance pays first and the pack is untouched",
    afterPack.pack === beforePack && afterPack.allowance < 100 * 10_000, afterPack);

  console.log("\nDowngrading freezes packs, resubscribing restores them");
  await db.update(userSettings).set({ subscriptionStatus: "canceled", subscriptionPeriodEnd: PAST }).where(eq(userSettings.userId, U.capped));
  r = await lastSent(() => json(U.capped, "chat.answer"));
  check("on Free the call runs on Free's own allowance", r.req?.key === MANAGED, r.req?.key ?? r.err);
  await settle();
  const frozen = await remaining(U.capped);
  check("…and the pack is frozen, untouched",
    frozen.pack === afterPack.pack && frozen.grants.some((g) => g.kind === "pack" && g.status === "active"), frozen);
  await db.update(userSettings).set({ ...PRO, subscriptionPeriodEnd: null }).where(eq(userSettings.userId, U.capped));
  await setAllowance(0);
  r = await lastSent(() => json(U.capped, "chat.answer"));
  check("back on Pro, the same pack credits carry the call again", r.req?.key === MANAGED, r.err);

  console.log("\nThe kill switch and the admin pause");
  process.env.ORBIT_MANAGED_AI = "off";
  r = await lastSent(() => json(U.proNone));
  check("ORBIT_MANAGED_AI=off: Pro + no key → managed_unavailable, nothing sent",
    isAiAccessError(r.err) && (r.err as AiAccessError).reason === "managed_unavailable" && r.count === 0, r.err);
  r = await lastSent(() => json(U.proOwn));
  check("…own keys are untouched", r.req?.key === USER_KEY);
  delete process.env.ORBIT_MANAGED_AI;
  await db.insert(siteSettings).values({ id: 1, managedAiPaused: true }).onConflictDoUpdate({
    target: siteSettings.id,
    set: { managedAiPaused: true },
  });
  forgetManagedAiPause();
  r = await lastSent(() => json(U.proNone));
  check("the admin pause stops Orbit-paid AI too", isAiAccessError(r.err) && r.count === 0, r.err);
  check("…and the UI says it is paused", (await getAiAccessStatus(U.proNone)).managedPaused === true);
  await db.update(siteSettings).set({ managedAiPaused: false }).where(eq(siteSettings.id, 1));
  forgetManagedAiPause();
  r = await lastSent(() => json(U.proNone));
  check("unpausing brings it straight back", r.req?.key === MANAGED, r.err);

  // The provider pools. Orbit spends Anthropic first, then OpenAI; a spent pool takes its
  // provider out, and with every key-holding provider spent included AI refuses.
  const poolRows: string[] = [];
  const spend = async (provider: "anthropic" | "openai", micros: number, createdAt = new Date()) => {
    const [row] = await db.insert(usageEvents).values({
      userId: U.proNone, operation: "smoke.pool", provider, model: "stub", kind: "completion",
      keyOwner: "orbit", estimatedCostMicros: micros, createdAt,
    }).returning();
    poolRows.push(row.id);
    forgetManagedAiPause();
  };
  try {
    forgetManagedAiPause();
    r = await lastSent(() => json(U.proNone));
    const first = JSON.parse(r.req?.body ?? "{}");
    check("Orbit spends the Anthropic credit first", r.req?.key === ANTHROPIC_MANAGED && /api\.anthropic\.com/.test(r.req?.url ?? ""), r.req?.url ?? r.err);
    check("…on Claude Haiku 5.5", first.model === "claude-haiku-5-5", first.model);
    check("…at low effort, with no temperature (Haiku 5.5 rejects it)",
      first.output_config?.effort === "low" && first.temperature === undefined, first);
    r = await lastSent(() => json(U.proOpenAiNone));
    check("Orbit picks the route, not the account: Pro with OpenAI selected still runs on Haiku 5.5",
      r.req?.key === ANTHROPIC_MANAGED, r.req?.url ?? r.err);

    await spend("anthropic", MANAGED_AI_POOLS.anthropic!.capMicros, new Date(poolWindowStart(MANAGED_AI_POOLS.anthropic!, new Date()).getTime() - 86_400_000));
    r = await lastSent(() => json(U.proNone));
    check("Anthropic spend from before this month's window does not count", r.req?.key === ANTHROPIC_MANAGED, r.req?.url ?? r.err);

    await spend("anthropic", MANAGED_AI_POOLS.anthropic!.capMicros);
    r = await lastSent(() => json(U.proNone));
    const fallback = JSON.parse(r.req?.body ?? "{}");
    check("a spent Anthropic pool falls through to Orbit's OpenAI key", r.req?.key === OPENAI_MANAGED, r.req?.url ?? r.err);
    check("…at a managed OpenAI model", ["gpt-4o-mini", "gpt-4.1-nano"].includes(fallback.model), fallback.model);
    check("…and the UI is not told included AI is paused", (await getAiAccessStatus(U.proNone)).managedPaused === false);

    await spend("openai", MANAGED_AI_POOLS.openai!.capMicros);
    r = await lastSent(() => json(U.proNone));
    check("every pool spent: Pro refused as managed_unavailable, nothing sent",
      isAiAccessError(r.err) && (r.err as AiAccessError).reason === "managed_unavailable" && r.count === 0, r.err);
    check("…and the UI says included AI is paused", (await getAiAccessStatus(U.proNone)).managedPaused === true);
    r = await lastSent(() => json(U.proOwn));
    check("…own keys are untouched by the pools", r.req?.key === USER_KEY);
  } finally {
    if (poolRows.length) await db.delete(usageEvents).where(inArray(usageEvents.id, poolRows));
    forgetManagedAiPause();
  }
  r = await lastSent(() => json(U.proNone));
  check("with the pools clear it runs again", r.req?.key === MANAGED, r.err);

  console.log("\nOrbit's key refused by the provider");
  respondWith = "key_refused";
  r = await lastSent(() => json(U.proNone));
  check("a Pro user is not told to fix a key they never gave",
    r.err instanceof Error && r.err.message === MANAGED_PROVIDER_FAILURE_MESSAGE, r.err);
  const rows = await db.select().from(errorEvents).where(eq(errorEvents.source, "ai.managed"));
  check("…and ops gets an error event for it", rows.some((e) => (e.context as { provider?: string })?.provider === "anthropic"));
  r = await lastSent(() => json(U.freeOwn));
  check("their own refused key still says check your key", r.err instanceof Error && /didn’t accept your API key/.test(r.err.message), r.err);

  console.log("\nWhat refused them is kept, when it is theirs to fix");
  const refusedBy = (err: unknown) => cleanCause(theirRefusal(err, err instanceof Error ? err.message : ""));
  check("their refused key: provider, status and code", refusedBy(r.err) === "Error: Gemini 400 INVALID_ARGUMENT", refusedBy(r.err));
  const photo = { files: [{ filename: "page.jpg", mimeType: "image/jpeg", base64: "AAAA" }] };
  r = await lastSent(() => normalizeCaptureInput(U.freeOwn, photo));
  check("a photo nobody could read for it says so, and keeps it too",
    isUserFacingError(r.err) && /didn’t accept your API key/.test(r.err.message) && refusedBy(r.err) === "Error: Gemini 400 INVALID_ARGUMENT", refusedBy(r.err));
  r = await lastSent(() => normalizeCaptureInput(U.proNone, photo));
  check("…but not when the key was Orbit's", isUserFacingError(r.err) && r.err.message === MANAGED_PROVIDER_FAILURE_MESSAGE && r.err.cause === undefined, r.err);
  check("…which is reported, and its code kept with the words", isUserFacingError(r.err) && /^[0-9a-f]{8}$/.test((r.err as { ref?: string | null }).ref ?? ""), r.err);
  respondWith = "model_missing";
  r = await lastSent(() => json(U.freeOwn));
  check("a model of theirs that is gone", refusedBy(r.err) === "Error: Gemini 404 NOT_FOUND", refusedBy(r.err));
  r = await lastSent(() => json(U.proNone));
  check("a model Orbit picked is Orbit's to fix", r.err instanceof Error && /model isn’t available/.test(r.err.message) && theirRefusal(r.err, r.err.message) === null, r.err);
  respondWith = "empty";
  r = await lastSent(() => normalizeCaptureInput(U.freeOwn, photo));
  check("a photo with nothing to read in it", isUserFacingError(r.err) && /Couldn’t read that photo/.test(r.err.message) && refusedBy(r.err) === "Error: No text found in 1 of 1 pages", refusedBy(r.err));
  respondWith = "ok";
  const grant = await (await resolveAiAccess(U.freeOwn)).completion("x");
  const passthrough = new Error("401 unauthorized");
  const back = await runOnGrant(grant, Promise.reject(passthrough)).catch((e) => e);
  check("runOnGrant leaves personal-key failures alone", back === passthrough);

  console.log("\nOrbit's own provider balance runs dry");
  const quotaEvents = and(eq(errorEvents.source, "ai.managed"), eq(errorEvents.kind, "quota"));
  respondWith = "anthropic_out_of_credit";
  try {
    forgetManagedAiPause();
    r = await lastSent(() => json(U.proNone));
    // The failing call is repeated once on the next provider (P1-3): the person gets an answer
    // from Orbit's OpenAI key instead of an error, and the last request on the wire is that retry.
    check("the call that found Anthropic dry is answered by Orbit's OpenAI key, not failed",
      r.req?.key === OPENAI_MANAGED && !r.err, r.err);
    const quota = await db.select().from(errorEvents).where(quotaEvents);
    check("…and ops gets a quota error event naming the provider",
      quota.some((e) => (e.context as { provider?: string })?.provider === "anthropic"), JSON.stringify(quota));
    r = await lastSent(() => json(U.proNone));
    check("the next call on this instance fails over to Orbit's OpenAI key", r.req?.key === OPENAI_MANAGED, r.req?.url ?? r.err);
    forgetManagedAiPause();
    check("a fresh pool read (any instance) has Anthropic spent", (await managedPoolState()).spent.has("anthropic"));
    await db.update(errorEvents).set({ createdAt: new Date(Date.now() - 3 * 3_600_000) }).where(quotaEvents);
    forgetManagedAiPause();
    check("…for two hours, then Anthropic is tried again", !(await managedPoolState()).spent.has("anthropic"));

    // A "managed" grant off Vercel is a developer's own key (localhost demo), not Orbit's: its
    // dry balance must not take the provider out of production through the shared database.
    const devGrant = { provider: "openai", model: "x", source: "managed", keyOwner: "orbit", operation: "x" } as const;
    const dry = () => Promise.reject(new Error("You exceeded your current quota, please check your plan and billing details."));
    const openaiQuota = and(eq(errorEvents.source, "ai.managed"), eq(errorEvents.kind, "quota"), sql`${errorEvents.context}->>'provider' = 'openai'`);
    await managedPoolState();
    delete process.env.VERCEL;
    const offVercel = await runOnGrant(devGrant, dry()).catch((e) => e);
    process.env.VERCEL = "1";
    check("off Vercel a managed grant's quota error keeps the user-facing copy", offVercel instanceof Error && offVercel.message === MANAGED_PROVIDER_FAILURE_MESSAGE, offVercel);
    check("…but leaves the pool unspent", !(await managedPoolState()).spent.has("openai"));
    check("…and records no ai.managed event", (await db.select().from(errorEvents).where(openaiQuota)).length === 0);
    await runOnGrant(devGrant, dry()).catch(() => null);
    check("on Vercel the same error marks the provider spent", (await managedPoolState()).spent.has("openai"));
    check("…and records the quota event", (await db.select().from(errorEvents).where(openaiQuota)).length === 1);
  } finally {
    respondWith = "ok";
    await db.delete(errorEvents).where(quotaEvents);
    forgetManagedAiPause();
  }

  console.log("\nOrbit's own key is revoked");
  const authEvents = and(eq(errorEvents.source, "ai.managed"), eq(errorEvents.kind, "auth"));
  await db.delete(errorEvents).where(authEvents);
  try {
    // A 400 that merely mentions a key is a bad request: it must not move anyone off Anthropic.
    const worded = Object.assign(new Error("tools.0: invalid schema, unknown key 'x'"), { status: 400 });
    const managedGrant = { provider: "anthropic", model: "x", source: "managed", keyOwner: "orbit", operation: "x" } as const;
    await managedPoolState();
    await runOnGrant(managedGrant, Promise.reject(worded)).catch(() => null);
    check("a bad request that mentions a key leaves the provider in", !(await managedPoolState()).spent.has("anthropic"));
    forgetManagedAiPause();
    check("…on every instance", !(await managedPoolState()).spent.has("anthropic"));

    respondWith = "anthropic_key_revoked";
    r = await lastSent(() => json(U.proNone));
    check("the call that found the key refused is answered by Orbit's OpenAI key", r.req?.key === OPENAI_MANAGED && !r.err, r.err);
    forgetManagedAiPause();
    check("a fresh pool read (any instance) has Anthropic out", (await managedPoolState()).spent.has("anthropic"));
  } finally {
    respondWith = "ok";
    await db.delete(errorEvents).where(authEvents);
    forgetManagedAiPause();
  }
}

/** `NODE_ENV` is readonly in the Node types; the gate reads it at call time either way. */
function setNodeEnv(value: string | undefined) {
  const env = process.env as Record<string, string | undefined>;
  if (value === undefined) delete env.NODE_ENV;
  else env.NODE_ENV = value;
}

/**
 * Every plan, including a DEPLOYED showcase account on Free and a (comped) Lifetime account,
 * is metered on Orbit's managed key. `next dev` still runs on the developer's own
 * `.env.local`, unmetered.
 */
async function localDevAndByok() {
  const db = await getDb();
  const DEV_KEY = "dev-laptop-gemini-key";
  const DEV_TYPESAFE_KEY = "dev-laptop-typesafe-key";
  const saved = {
    VERCEL: process.env.VERCEL,
    DEMO: process.env.DEMO_ACCOUNT_USER_ID,
    NODE_ENV: process.env.NODE_ENV,
  };
  delete process.env.VERCEL;
  for (const p of ["GEMINI", "OPENAI", "ANTHROPIC"]) {
    process.env[`ORBIT_MANAGED_${p}_API_KEY`] = p === "OPENAI" ? OPENAI_MANAGED : MANAGED;
    process.env[`${p}_API_KEY`] = DEV_KEY;
  }
  process.env.TYPESAFE_API_KEY = DEV_TYPESAFE_KEY;
  process.env.DEMO_ACCOUNT_USER_ID = U.demoNone;

  try {
    await account(U.lifetimeOwn, { lifetimePurchasedAt: PAST, ...ownKey() });
    await account(U.lifetimeNone, { lifetimePurchasedAt: PAST });
    await account(U.compNone, { compedPlan: "lifetime" });
    await account(U.demoNone, {});
    await account(U.localDev, {});
    await account(U.freeNone, {});
    await account(U.freeOwn, ownKey());
    await account(U.openrouterOnly, {
      aiProvider: "openrouter",
      aiModel: DEFAULT_MODELS.openrouter,
      openrouterApiKeyEncrypted: encrypt(USER_OPENROUTER_KEY),
    });

    console.log("\nLifetime and a comped Lifetime run metered on Orbit's key");
    const keyless = [U.lifetimeNone, U.compNone];
    const audio = { mimeType: "audio/webm", base64: Buffer.from("fake audio").toString("base64") };
    for (const u of keyless) {
      let r = await lastSent(() => json(u));
      check(`${u}: completion on Orbit's managed key`, r.req?.key === MANAGED, r.req?.key ?? r.err);
      r = await lastSent(() => createEmbedding(u, "a contact"));
      check(`${u}: embedding on Orbit's managed key`, r.req?.key === OPENAI_MANAGED, r.req?.key ?? r.err);
      r = await lastSent(() => transcribeAudioWithAI(u, audio));
      check(`${u}: transcription on Orbit's managed key`, r.req?.key === OPENAI_MANAGED, r.req?.key ?? r.err);
      const s = await getAiAccessStatus(u);
      check(`${u}: the UI is told it runs on Orbit's credits`,
        s.ready && s.source === "managed" && s.credits?.monthlyCredits === PLAN_CONFIG.lifetime.monthlyCredits, JSON.stringify(s));
      const row = await db.query.userSettings.findFirst({ where: eq(userSettings.userId, u) });
      check(`${u}: the notification alert agrees`, aiReadyFromSettings(u, row ?? null) === true);
      check(`${u}: no decision grant — TypeSafe is BYOK, and .env.local is not a deployment's`,
        (await resolveAiAccess(u)).decision("chat.rerank.decide") === null);
    }
    await settle();
    const lifetimeOwners = await db.select({ o: usageEvents.keyOwner }).from(usageEvents).where(inArray(usageEvents.userId, keyless));
    check("…and usage names Orbit as the payer", lifetimeOwners.length > 0 && lifetimeOwners.every((x) => x.o === "orbit"));
    const packsOff = await getAiAccessStatus(U.lifetimeNone);
    check("…with no packs to buy", packsOff.credits?.packsFrozen === false && PLAN_CONFIG.lifetime.features.creditPacks === false);

    const sentBefore = sent.length;
    const byokUsers = [U.lifetimeOwn, U.freeOwn];
    for (const u of byokUsers) {
      const r = await lastSent(() => json(u));
      check(`${u}: their own key went on the wire`, r.req?.key === USER_KEY, r.req?.key ?? r.err);
    }
    await settle();
    const owners = await db.select({ o: usageEvents.keyOwner }).from(usageEvents).where(inArray(usageEvents.userId, byokUsers));
    check("own-key usage never names Orbit as the payer", owners.length > 0 && owners.every((x) => x.o === "user"), owners.map((x) => x.o).join(","));
    check("neither Orbit's nor the developer's key went on the wire for an own-key account",
      sent.slice(sentBefore).every((x) => x.key !== MANAGED && x.key !== DEV_KEY));

    for (const u of [U.freeNone, U.demoNone]) {
      const r = await lastSent(() => json(u));
      check(`${u}: a deployed Free account runs metered on Orbit's managed key`, r.req?.key === MANAGED, r.req?.key ?? r.err);
    }

    console.log("\nLocalhost still runs on the developer's .env.local");
    // A laptop's .env.local carries the bare names; explicit ORBIT_MANAGED_* names would
    // outrank them (a deliberately configured managed key), so this case clears them.
    for (const p of ["GEMINI", "OPENAI", "ANTHROPIC"]) delete process.env[`ORBIT_MANAGED_${p}_API_KEY`];
    setNodeEnv("development");
    check(
    "…and only then does a key count as configured",
    MANAGED_PROVIDER_ORDER.every((p) => managedKeysConfigured()[p]) &&
      // OpenRouter is never a managed provider — Orbit holds no key for it.
      !managedKeysConfigured().openrouter
  );
    let local = await lastSent(() => json(U.localDev));
    check("`next dev`: the key from .env.local went on the wire", local.req?.key === DEV_KEY, local.req?.key ?? local.err);
    // A stored `gemini-2.5-pro` now migrates on read (`LEGACY_MODEL_MAP`) to
    // `gemini-3.8-flash` — Google 404s the old id, so the wire request must carry the
    // remapped model, not the broken one Settings still has on file.
    await account(U.localDev, { aiModel: "gemini-2.5-pro" });
    local = await lastSent(() => json(U.localDev));
    check("…on Orbit's route at the managed default, with no credits to meter it",
      /api\.anthropic\.com/.test(local.req?.url ?? "") && JSON.parse(local.req?.body ?? "{}").model === MANAGED_DEFAULT_MODELS.anthropic,
      local.req?.url ?? local.err);
    const localStatus = await getAiAccessStatus(U.localDev);
    check("…and the UI says AI will run, with no credits to show",
      localStatus.ready && localStatus.source === "managed" && localStatus.credits === null, JSON.stringify(localStatus));
    await db.update(userSettings).set(ownKey()).where(eq(userSettings.userId, U.localDev));
    local = await lastSent(() => json(U.localDev));
    check("a saved key still wins over .env.local", local.req?.key === USER_KEY, local.req?.key ?? local.err);

    console.log("\nThe decision model: the account's own TypeSafe key, or .env.local on a dev server");
    let decision = (await resolveAiAccess(U.localDev)).decision("chat.rerank.decide");
    check("`next dev`: .env.local's TypeSafe key backs a decision grant",
      decision?.provider === "typesafe" && decision.source === "managed", JSON.stringify(decision));
    await db.update(userSettings).set({ typesafeApiKeyEncrypted: encrypt("user-typesafe-key") }).where(eq(userSettings.userId, U.localDev));
    decision = (await resolveAiAccess(U.localDev)).decision("chat.rerank.decide");
    check("…and a saved TypeSafe key wins over it, on the user's bill",
      decision?.source === "personal" && decision.keyOwner === "user", JSON.stringify(decision));
    process.env.ORBIT_JEV = "off";
    check("ORBIT_JEV=off: no decision grant, even with a key saved",
      (await resolveAiAccess(U.localDev)).decision("chat.rerank.decide") === null);
    delete process.env.ORBIT_JEV;
    await db.update(userSettings).set({ typesafeApiKeyEncrypted: null }).where(eq(userSettings.userId, U.localDev));

    process.env.ORBIT_DEMO_MANAGED_AI = "off";
    await account(U.localDev, {});
    local = await lastSent(() => json(U.localDev));
    const metered = await getAiAccessStatus(U.localDev);
    check("ORBIT_DEMO_MANAGED_AI=off: localhost sees what a deployment sees — a Free account, metered",
      local.req?.key === DEV_KEY && metered.eligibility === "plan" && metered.credits !== null, JSON.stringify(metered));
    delete process.env.ORBIT_DEMO_MANAGED_AI;

    process.env.VERCEL = "1";
    local = await lastSent(() => json(U.localDev));
    check("a Vercel runtime never reaches .env.local, whatever NODE_ENV says",
      isAiAccessError(local.err) && local.count === 0, local.req?.key ?? local.err);
    delete process.env.VERCEL;
    setNodeEnv("production");
    local = await lastSent(() => json(U.localDev));
    const prodStatus = await getAiAccessStatus(U.localDev);
    check("a production build off Vercel gets no demo exemption: metered on the bare env key",
      local.req?.key === DEV_KEY && prodStatus.eligibility === "plan" && prodStatus.credits !== null, JSON.stringify(prodStatus));
    setNodeEnv(undefined);

    console.log("\nA grant cannot be forged");
    const forged = Object.freeze({ provider: "gemini", model: "x", source: "managed", keyOwner: "orbit", operation: "x" }) as AiGrant;
    let threw = false;
    try {
      await geminiClient(forged);
    } catch {
      threw = true;
    }
    check("a hand-built grant gets no client", threw);
    const forgedDecision = Object.freeze({ provider: "typesafe", model: "x", source: "personal", keyOwner: "user", operation: "x" }) as DecisionGrant;
    threw = false;
    try {
      typesafeClient(forgedDecision);
    } catch {
      threw = true;
    }
    check("…nor does a hand-built decision grant", threw);
  } finally {
    for (const p of ["GEMINI", "OPENAI", "ANTHROPIC"]) {
      delete process.env[`${p}_API_KEY`];
      delete process.env[`ORBIT_MANAGED_${p}_API_KEY`];
    }
    delete process.env.TYPESAFE_API_KEY;
    delete process.env.ORBIT_JEV;
    process.env.ORBIT_MANAGED_ANTHROPIC_API_KEY = ANTHROPIC_MANAGED;
    process.env.ORBIT_MANAGED_OPENAI_API_KEY = OPENAI_MANAGED;
    if (saved.VERCEL === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = saved.VERCEL;
    if (saved.DEMO === undefined) delete process.env.DEMO_ACCOUNT_USER_ID;
    else process.env.DEMO_ACCOUNT_USER_ID = saved.DEMO;
    setNodeEnv(saved.NODE_ENV);
  }
}

/** `user_settings` statements issued while `fn` runs (the query counter is process-wide). */
async function settingsReads(fn: () => Promise<unknown>): Promise<{ reads: number; err: unknown }> {
  startQueryCount();
  let err: unknown = null;
  try {
    await fn();
  } catch (e) {
    err = e;
  } finally {
    stopQueryCount();
  }
  return { reads: capturedQueries().filter((q) => /"user_settings"/.test(q)).length, err };
}

/**
 * One request, one account read (`AiAccess.forUser`, `AiAccess.open({ row })`): a request that makes
 * several model calls — `/api/chat` makes up to nine — resolves the account once and passes
 * it down. What must NOT be shared is pinned too: each call still mints its own grant and
 * writes its own usage row, and an access for one account can never pay for another.
 * (The managed allowance on a shared access is pinned in `transitions()`.)
 */
async function sharedAccess() {
  const db = await getDb();
  await account(U.shared, ownKey());
  await account(U.other, ownKey());
  __clearEmbeddingCacheForTests();

  console.log("\nOne account read per request");
  // The old shape: scope and embedding each opened the account for themselves.
  const unshared = await settingsReads(() =>
    getQueryEmbedding(U.shared, "who knows rust", (u, t) => createEmbedding(u, t), (u) => defaultResolveScope(u)),
  );
  check("a query embedding with separately-opened halves reads user_settings twice (the old cost)", unshared.reads === 2, `${unshared.reads} ${String(unshared.err)}`);
  __clearEmbeddingCacheForTests();
  let r = await lastSent(() => getQueryEmbedding(U.shared, "who knows rust"));
  check("getQueryEmbedding still embeds on the account's own key", r.req?.key === USER_KEY, r.req?.key ?? r.err);
  __clearEmbeddingCacheForTests();
  const shared = await settingsReads(() => getQueryEmbedding(U.shared, "who knows rust"));
  check("getQueryEmbedding: scope + embedding now share ONE user_settings read", shared.reads === 1, `${shared.reads} ${String(shared.err)}`);
  const hit = await settingsReads(() => getQueryEmbedding(U.shared, "who knows rust"));
  check("…and a cache hit costs that one read, as before", hit.reads === 1, String(hit.reads));

  const access = await resolveAiAccess(U.shared);
  __clearEmbeddingCacheForTests();
  const passed = await settingsReads(() =>
    getQueryEmbedding(U.shared, "who knows go", createEmbedding, defaultResolveScope, { access }),
  );
  check("with the request's access passed in: no user_settings read at all", passed.reads === 0, `${passed.reads} ${String(passed.err)}`);
  check("resolveEmbeddingBackend on a passed access agrees with a fresh open",
    (await resolveEmbeddingBackend(U.shared, access)).backend === (await resolveEmbeddingBackend(U.shared)).backend);

  const before = sent.length;
  const calls = await settingsReads(async () => {
    await completeJson(U.shared, { system: "Return JSON.", user: "hi", operation: "chat.understand", access });
    await completeJsonOn(access)(U.shared, { system: "Return JSON.", user: "hi", operation: "chat.title" });
    await createEmbedding(U.shared, "a contact", access);
  });
  check("three model calls on one access: zero user_settings reads", calls.reads === 0, `${calls.reads} ${String(calls.err)}`);
  check("…each still went out on the account's own key", sent.length - before === 3 && sent.slice(before).every((x) => x.key === USER_KEY), sent.slice(before).map((x) => x.key).join(","));
  await settle();
  const usage = await db.select({ op: usageEvents.operation, owner: usageEvents.keyOwner }).from(usageEvents).where(eq(usageEvents.userId, U.shared));
  check("…and each wrote its own usage row (accounting is per call, not per access)",
    ["chat.understand", "chat.title", "search.embed"].every((op) => usage.some((u) => u.op === op && u.owner === "user")),
    usage.map((u) => u.op).join(","));

  const row = await db.query.userSettings.findFirst({ where: eq(userSettings.userId, U.shared) });
  const fromRow = await settingsReads(() => resolveAiAccess(U.shared, { row: row ?? null }));
  check("AiAccess.open with the caller's row: no read of its own", fromRow.reads === 0, String(fromRow.reads));
  const viaRow = await resolveAiAccess(U.shared, { row: row ?? null });
  check("…and resolves exactly what its own read would",
    JSON.stringify(viaRow.facts()) === JSON.stringify(access.facts()) && viaRow.plan === access.plan && viaRow.eligibility === access.eligibility);
  const noRow = await resolveAiAccess(U.freeNone + "-missing", { row: null });
  const noRowGrant = await noRow.completion("chat.answer").catch(() => null);
  check("a null row is 'no row': a Free account with no key, on Orbit's metered key",
    noRowGrant?.source === "managed" && noRow.plan === "free");

  console.log("\nA shared access never crosses accounts");
  r = await lastSent(() => completeJson(U.other, { system: "Return JSON.", user: "hi", operation: "chat.answer", access }));
  check("another account's access is refused before anything is sent", r.err instanceof Error && r.count === 0, r.err);
  r = await lastSent(() => createEmbedding(U.other, "a contact", access));
  check("…for embeddings too", r.err instanceof Error && r.count === 0, r.err);
  let crossed = false;
  try {
    access.forUser(U.other);
  } catch {
    crossed = true;
  }
  check("AiAccess.forUser refuses a mismatched account", crossed);
  check("AiAccess.open refuses another account's row", await resolveAiAccess(U.other, { row: row ?? null }).then(() => false, () => true));
}

/**
 * Orbit's own TypeSafe key (spec 2026-11-10-jev-work-history-design.md): it answers ONLY the
 * two work-history gates, counts against the Anthropic pool, stops with every managed-AI stop,
 * and a dry or refused key takes it out for two hours — while an account's own key carries on.
 */
async function orbitPaidJev() {
  console.log("\nOrbit's TypeSafe key: work-history gates only");
  const db = await getDb();
  const RECHECK = "contact.work_history.recheck.gate";
  const typesafeEvents = and(eq(errorEvents.source, "ai.managed"), sql`${errorEvents.context}->>'provider' = 'typesafe'`);
  const rowsOfTypesafe = async () => (await db.select().from(errorEvents).where(typesafeEvents)).length;
  process.env.ORBIT_MANAGED_TYPESAFE_API_KEY = "managed-typesafe-key";
  await account(U.jevOrbit, { ...PRO });
  await account(U.jevOwn, { ...PRO, typesafeApiKeyEncrypted: encrypt("user-typesafe-key") });
  const poolRows: string[] = [];
  try {
    forgetManagedAiPause();
    // A real Orbit-paid key left in a developer's env must never reach a smoke run.
    const gateSource = readFileSync(join(process.cwd(), "src", "lib", "ai-access.ts"), "utf8");
    const managedNames = [...gateSource.matchAll(/"(ORBIT_MANAGED_[A-Z_]+_API_KEY)"/g)]
      .map((m) => m[1]!)
      // Present only to satisfy a Record; never read (ai-access.ts says so).
      .filter((n) => n !== "ORBIT_MANAGED_OPENROUTER_API_KEY");
    const unstripped = managedNames.filter((n) => !(PROVIDER_KEY_ENV as readonly string[]).includes(n));
    check("every Orbit-paid key the gate reads is stripped from smoke runs",
      managedNames.includes("ORBIT_MANAGED_TYPESAFE_API_KEY") && unstripped.length === 0, unstripped);

    console.log("\nOrbit's TypeSafe calls cost the account no credits");
    const settleRow = { userId: U.jevOrbit, operation: RECHECK, kind: "completion", keyOwner: "orbit" as const, success: 1 };
    await json(U.jevOrbit, "chat.answer"); // one real (stubbed) managed call opens this month's allowance
    await settle();
    const opened = await remaining(U.jevOrbit);
    check("the account has an allowance to charge", opened.grants.some((g) => g.kind === "allowance"), opened);
    await settleManagedUsage({ ...settleRow, provider: "typesafe", estimatedCostMicros: 1_000_000 });
    const afterTypesafe = await remaining(U.jevOrbit);
    check("an Orbit-paid TypeSafe call charges nothing",
      afterTypesafe.allowance === opened.allowance && afterTypesafe.pack === opened.pack, { opened, afterTypesafe });
    await settleManagedUsage({ ...settleRow, provider: "anthropic", estimatedCostMicros: 1_000_000 });
    check("control: the same charge on Orbit's Anthropic key does come off the allowance",
      (await remaining(U.jevOrbit)).allowance < afterTypesafe.allowance);

    check("ORBIT_PAID_DECISIONS is exactly the two work-history gates",
      ORBIT_PAID_DECISIONS.size === 2 && ORBIT_PAID_DECISIONS.has(RECHECK) && ORBIT_PAID_DECISIONS.has("contact.work_history.verify.gate"));
    let access = await resolveAiAccess(U.jevOrbit);
    const orbitGrant = access.decision(RECHECK);
    check("a Pro account with no TypeSafe key gets Orbit's key for the re-check gate",
      orbitGrant?.provider === "typesafe" && orbitGrant.keyOwner === "orbit", JSON.stringify(orbitGrant));
    check("…but not for any other decision", access.decision("chat.rerank.decide") === null);
    check("…and it has a decision model to open", access.hasDecisionModel());
    const own = (await resolveAiAccess(U.jevOwn)).decision("chat.rerank.decide");
    check("an account's own TypeSafe key still answers every decision", own?.keyOwner === "user", JSON.stringify(own));

    process.env.ORBIT_JEV = "off";
    check("ORBIT_JEV=off stops Orbit's key", (await resolveAiAccess(U.jevOrbit)).decision(RECHECK) === null);
    delete process.env.ORBIT_JEV;
    process.env.ORBIT_MANAGED_AI = "off";
    forgetManagedAiPause();
    check("ORBIT_MANAGED_AI=off stops Orbit's key", (await resolveAiAccess(U.jevOrbit)).decision(RECHECK) === null);
    delete process.env.ORBIT_MANAGED_AI;
    await db.insert(siteSettings).values({ id: 1, managedAiPaused: true }).onConflictDoUpdate({ target: siteSettings.id, set: { managedAiPaused: true } });
    forgetManagedAiPause();
    check("the admin pause stops Orbit's key", (await resolveAiAccess(U.jevOrbit)).decision(RECHECK) === null);
    await db.update(siteSettings).set({ managedAiPaused: false }).where(eq(siteSettings.id, 1));

    console.log("\nOrbit's TypeSafe spend is in the Anthropic pool");
    forgetManagedAiPause();
    const before = (await managedPoolsSpent()).anthropic ?? 0;
    const [ts] = await db.insert(usageEvents).values({
      userId: U.jevOrbit, operation: RECHECK, provider: "typesafe", model: "jev-1.13.0", kind: "completion",
      keyOwner: "orbit", estimatedCostMicros: 1_000_000,
    }).returning();
    poolRows.push(ts.id);
    const after = (await managedPoolsSpent()).anthropic ?? 0;
    check("a 1,000,000-micro TypeSafe row raises the Anthropic pool by exactly that", after - before === 1_000_000, { before, after });
    const [cap] = await db.insert(usageEvents).values({
      userId: U.jevOrbit, operation: "smoke.pool", provider: "anthropic", model: "stub", kind: "completion",
      keyOwner: "orbit", estimatedCostMicros: MANAGED_AI_POOLS.anthropic!.capMicros,
    }).returning();
    poolRows.push(cap.id);
    forgetManagedAiPause();
    check("a spent Anthropic pool stops Orbit's key", (await resolveAiAccess(U.jevOrbit)).decision(RECHECK) === null);
    await db.delete(usageEvents).where(inArray(usageEvents.id, poolRows));
    poolRows.length = 0;

    console.log("\nOrbit's TypeSafe key runs dry");
    forgetManagedAiPause();
    access = await resolveAiAccess(U.jevOrbit);
    const live = access.decision(RECHECK)!;
    const ownGrant = (await resolveAiAccess(U.jevOwn)).decision("chat.rerank.decide")!;
    await noteDecisionFailure(ownGrant, new TypeSafeApiError(402, "TypeSafe 402: payment required"));
    check("an account's own key running dry records nothing", (await rowsOfTypesafe()) === 0);
    delete process.env.VERCEL;
    await noteDecisionFailure(live, new TypeSafeApiError(402, "TypeSafe 402: payment required"));
    process.env.VERCEL = "1";
    check("off Vercel (a dev key) a dry key records nothing in the shared DB", (await rowsOfTypesafe()) === 0);
    await noteDecisionFailure(live, new TypeSafeApiError(500, "TypeSafe 500: overloaded"));
    check("a plain server error does not take it out", (await rowsOfTypesafe()) === 0);
    await noteDecisionFailure(live, new TypeSafeApiError(400, "TypeSafe 400: invalid question key `yes` for this model"));
    check("a 400 whose text mentions an invalid key is not a refused key", (await rowsOfTypesafe()) === 0);
    await noteDecisionFailure(live, new TypeSafeApiError(402, "TypeSafe 402: payment required"));
    check("on Vercel a dry Orbit key records one error event naming typesafe", (await rowsOfTypesafe()) === 1);
    check("…this instance stops asking at once", (await resolveAiAccess(U.jevOrbit)).decision(RECHECK) === null);
    forgetManagedAiPause();
    check("…and so does every instance (a fresh pool read)", (await resolveAiAccess(U.jevOrbit)).decision(RECHECK) === null);
    check("…while an account's own key carries on", (await resolveAiAccess(U.jevOwn)).decision("chat.rerank.decide")?.keyOwner === "user");
    check("…and ops hears about it", (await loadManagedAiOpsFacts(new Date())).failingProviders.includes("typesafe"));
    check("…without pretending a chat provider is spent", !(await managedPoolState()).spent.has("typesafe" as never));
    await db.update(errorEvents).set({ createdAt: new Date(Date.now() - 3 * 3_600_000) }).where(typesafeEvents);
    forgetManagedAiPause();
    check("after two hours it is tried again", (await resolveAiAccess(U.jevOrbit)).decision(RECHECK) !== null);

    await noteDecisionFailure(live, new TypeSafeApiError(401, "TypeSafe 401: invalid api key"));
    forgetManagedAiPause();
    check("a refused (401) Orbit key takes it out too", (await resolveAiAccess(U.jevOrbit)).decision(RECHECK) === null);
    await db.update(errorEvents).set({ createdAt: new Date(Date.now() - 3 * 3_600_000) }).where(typesafeEvents);
    forgetManagedAiPause();
    check("(back after the window)", (await resolveAiAccess(U.jevOrbit)).decision(RECHECK) !== null);
    // The event is throttled per instance per hour (the 401 above used it), so this checks the
    // instance's own cache: a 403 is a refused key too.
    await noteDecisionFailure(live, new TypeSafeApiError(403, "TypeSafe 403: forbidden"));
    check("…and so does a 403", (await resolveAiAccess(U.jevOrbit)).decision(RECHECK) === null);
  } finally {
    if (poolRows.length) await db.delete(usageEvents).where(inArray(usageEvents.id, poolRows));
    await db.delete(errorEvents).where(typesafeEvents);
    await db.update(siteSettings).set({ managedAiPaused: false }).where(eq(siteSettings.id, 1));
    delete process.env.ORBIT_MANAGED_TYPESAFE_API_KEY;
    delete process.env.ORBIT_JEV;
    delete process.env.ORBIT_MANAGED_AI;
    process.env.VERCEL = "1";
    forgetManagedAiPause();
  }
}

/**
 * `run-smoke` shares one PGlite directory across scripts, and the ops sweep and admin
 * readers scan every account — so the Lifetime accounts, managed usage and managed-failure
 * events this script creates would open alerts in `smoke-ops-sweep` if left behind.
 */
async function cleanup() {
  const db = await getDb();
  const users = Object.values(U);
  await db.delete(usageEvents).where(inArray(usageEvents.userId, users));
  await db.delete(creditGrants).where(like(creditGrants.userId, "smoke-aia-%"));
  await db.delete(creditHolds).where(like(creditHolds.userId, "smoke-aia-%"));
  await db.delete(billingEvents).where(inArray(billingEvents.userId, users));
  await db.delete(userSettings).where(inArray(userSettings.userId, users));
  await db.delete(errorEvents).where(eq(errorEvents.source, "ai.managed"));
  await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.bucket, "lifetime-confirm:smoke-aia-%"));
}

run(async () => {
  sourceGuard();
  purePolicy();
  await cleanup();
  try {
    await realGate();
    await transitions();
    await localDevAndByok();
    await orbitPaidJev();
    await sharedAccess();
  } finally {
    await cleanup();
  }
  if (failures) throw new Error(`${failures} check(s) failed`);
  console.log("\nsmoke-ai-access: all checks passed");
});

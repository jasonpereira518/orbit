/**
 * Sign in with ChatGPT, used for one thing: letting Orbit's OWN AI features (chat, capture,
 * drafts, briefs) run on the person's ChatGPT plan instead of Orbit's credits or a pasted
 * API key — OpenAI's "token sharing".
 *
 * ## Off until OpenAI approves Orbit
 *
 * A paid, hosted app needs OpenAI to issue it a client id through the Sign in with ChatGPT
 * interest form (developers.openai.com/siwc). Until then `siwcEnabled()` is false and nothing
 * here runs: no settings card, no policy branch. Turn it on with `ORBIT_SIWC=on` and
 * `OPENAI_SIWC_CLIENT_ID`.
 *
 * ## What it is not
 *
 * It shares the plan's USAGE, not ChatGPT's memory, chats or connectors — OpenAI says so. The
 * route that gets the person's memory and connectors is the other direction: Orbit inside
 * ChatGPT as a connector, and "Continue in ChatGPT" (`src/lib/assistant-handoffs.ts`).
 * Claude has no equivalent: Anthropic's terms keep Pro/Max sign-ins to Anthropic's own apps,
 * so the Claude option for Orbit's own AI stays a pasted Anthropic API key.
 *
 * ## UNVERIFIED until the client id arrives
 *
 * The endpoints, scope and the error that marks the plan's weekly cap are configurable below
 * because OpenAI's docs for them are behind the approval. Check each against the docs that
 * come with the client id before turning the flag on for anyone but yourself:
 *  - `OPENAI_SIWC_AUTHORIZE_URL` / `OPENAI_SIWC_TOKEN_URL` / `OPENAI_SIWC_REVOKE_URL`
 *  - `OPENAI_SIWC_SCOPE`
 *  - `OPENAI_SIWC_API_BASE` (where a plan token is accepted, if not api.openai.com)
 *  - `isPlanCapError` below
 *
 * No SDK here: `scripts/smoke-ai-access.ts` keeps every model SDK inside `ai-access.ts`.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { decryptOrNull, encrypt } from "@/lib/crypto";
import { getAppBaseUrl } from "@/lib/app-url";
import { reportError } from "@/lib/report-error";

export const CHATGPT_PLAN_STATE_COOKIE = "orbit_chatgpt_plan_oauth";

/** How long the plan is skipped after OpenAI reports its cap, before Orbit tries it again. */
export const PLAN_EXHAUSTED_BACKOFF_MS = 6 * 60 * 60 * 1000;

/** Every call to OpenAI's auth endpoints gives up after this long. */
const AUTH_TIMEOUT_MS = 10_000;

/** Refresh when the access token has less than this left. */
const REFRESH_MARGIN_MS = 2 * 60 * 1000;

export function siwcEnabled(): boolean {
  return process.env.ORBIT_SIWC === "on" && Boolean(process.env.OPENAI_SIWC_CLIENT_ID?.trim());
}

export function siwcConfig() {
  return {
    clientId: process.env.OPENAI_SIWC_CLIENT_ID?.trim() ?? "",
    authorizeUrl: process.env.OPENAI_SIWC_AUTHORIZE_URL?.trim() || "https://auth.openai.com/oauth/authorize",
    tokenUrl: process.env.OPENAI_SIWC_TOKEN_URL?.trim() || "https://auth.openai.com/oauth/token",
    revokeUrl: process.env.OPENAI_SIWC_REVOKE_URL?.trim() || null,
    scope: process.env.OPENAI_SIWC_SCOPE?.trim() || "openid profile email offline_access",
    /** Undefined = the OpenAI SDK's own default. */
    apiBase: process.env.OPENAI_SIWC_API_BASE?.trim() || undefined,
    redirectUri: `${getAppBaseUrl()}/api/chatgpt-plan/callback`,
  };
}

export function buildAuthorizeUrl(challenge: string, state: string): string {
  const c = siwcConfig();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: c.clientId,
    redirect_uri: c.redirectUri,
    scope: c.scope,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });
  return `${c.authorizeUrl}?${params.toString()}`;
}

export type PlanTokens = { accessToken: string; refreshToken: string | null; expiresAt: Date };

function parseTokenResponse(body: unknown, now: number): PlanTokens | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.access_token !== "string" || !b.access_token) return null;
  const expiresIn = typeof b.expires_in === "number" && b.expires_in > 0 ? b.expires_in : 3600;
  return {
    accessToken: b.access_token,
    refreshToken: typeof b.refresh_token === "string" && b.refresh_token ? b.refresh_token : null,
    expiresAt: new Date(now + expiresIn * 1000),
  };
}

async function tokenRequest(params: Record<string, string>): Promise<PlanTokens | null> {
  const c = siwcConfig();
  const res = await fetch(c.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ client_id: c.clientId, ...params }).toString(),
    signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  return parseTokenResponse(await res.json().catch(() => null), Date.now());
}

export function exchangeCode(code: string, verifier: string): Promise<PlanTokens | null> {
  return tokenRequest({
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: siwcConfig().redirectUri,
  });
}

export async function storePlanTokens(userId: string, tokens: PlanTokens, opts: { connected?: boolean } = {}) {
  const db = await getDb();
  await db
    .update(userSettings)
    .set({
      chatgptPlanTokenEncrypted: encrypt(tokens.accessToken),
      // A refresh that returns no new refresh token keeps the old one.
      ...(tokens.refreshToken ? { chatgptPlanRefreshEncrypted: encrypt(tokens.refreshToken) } : {}),
      chatgptPlanExpiresAt: tokens.expiresAt,
      ...(opts.connected ? { chatgptPlanConnectedAt: new Date(), chatgptPlanExhaustedUntil: null } : {}),
    })
    .where(eq(userSettings.userId, userId));
}

type PlanColumns = {
  chatgptPlanTokenEncrypted: string | null;
  chatgptPlanRefreshEncrypted: string | null;
  chatgptPlanExpiresAt: Date | null;
  chatgptPlanExhaustedUntil: Date | null;
};

/** Whether this row holds a plan connection Orbit may try right now. No decryption. */
export function planUsable(row: PlanColumns | undefined, now: number = Date.now()): boolean {
  if (!siwcEnabled() || !row?.chatgptPlanTokenEncrypted) return false;
  if (row.chatgptPlanExhaustedUntil && row.chatgptPlanExhaustedUntil.getTime() > now) return false;
  return true;
}

/**
 * A usable access token for this account, refreshed first when it is about to expire.
 * Null when there is none, or the refresh failed — the caller falls back or refuses.
 */
export async function freshPlanToken(userId: string, row: PlanColumns | undefined): Promise<string | null> {
  if (!planUsable(row)) return null;
  const access = decryptOrNull(row!.chatgptPlanTokenEncrypted);
  const expiresAt = row!.chatgptPlanExpiresAt?.getTime() ?? 0;
  if (access && expiresAt - Date.now() > REFRESH_MARGIN_MS) return access;

  const refresh = decryptOrNull(row!.chatgptPlanRefreshEncrypted);
  if (!refresh) return null;
  try {
    const tokens = await tokenRequest({ grant_type: "refresh_token", refresh_token: refresh });
    if (!tokens) return null;
    await storePlanTokens(userId, tokens);
    return tokens.accessToken;
  } catch (err) {
    reportError(err, { where: "chatgpt_plan.refresh", userId, level: "warning" });
    return null;
  }
}

/**
 * Whether a provider error means "this plan's allowance for Orbit is used up" (the weekly
 * cap the person set, or the plan's own), as opposed to an ordinary rate limit.
 * UNVERIFIED — see the file comment.
 */
export function isPlanCapError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: unknown; code?: unknown; message?: unknown };
  if (e.status === 402) return true;
  if (e.status !== 429) return false;
  if (e.code === "insufficient_quota" || e.code === "usage_limit_reached") return true;
  return typeof e.message === "string" && /usage limit|weekly limit|plan limit|quota/i.test(e.message);
}

export async function markPlanExhausted(userId: string, now: number = Date.now()) {
  const db = await getDb();
  await db
    .update(userSettings)
    .set({ chatgptPlanExhaustedUntil: new Date(now + PLAN_EXHAUSTED_BACKOFF_MS) })
    .where(eq(userSettings.userId, userId));
}

/** Tell OpenAI to drop the grant. Best effort: a failure here never keeps a token in Orbit. */
export async function revokePlanGrant(userId: string, refreshEncrypted: string | null | undefined) {
  const c = siwcConfig();
  const refresh = decryptOrNull(refreshEncrypted);
  if (c.revokeUrl && refresh && c.clientId) {
    try {
      await fetch(c.revokeUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: c.clientId, token: refresh, token_type_hint: "refresh_token" }).toString(),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
      });
    } catch (err) {
      reportError(err, { where: "chatgpt_plan.revoke", userId, level: "warning" });
    }
  }
}

/** Revoke at OpenAI (best effort) and forget the tokens. Used by disconnect. */
export async function clearPlanTokens(userId: string, row?: Pick<PlanColumns, "chatgptPlanRefreshEncrypted"> | null) {
  await revokePlanGrant(userId, row?.chatgptPlanRefreshEncrypted);
  const db = await getDb();
  await db
    .update(userSettings)
    .set({
      chatgptPlanTokenEncrypted: null,
      chatgptPlanRefreshEncrypted: null,
      chatgptPlanExpiresAt: null,
      chatgptPlanConnectedAt: null,
      chatgptPlanExhaustedUntil: null,
    })
    .where(eq(userSettings.userId, userId));
}

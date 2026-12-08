import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { requireUserId, UnauthorizedError } from "@/lib/auth";
import { decrypt } from "@/lib/crypto";
import { safeReturnPath } from "@/lib/safe-return-path";
import {
  CHATGPT_PLAN_STATE_COOKIE,
  exchangeCode,
  siwcEnabled,
  storePlanTokens,
} from "@/lib/chatgpt-plan-oauth";

const DEFAULT_AI_PAGE = "/settings?integration=ai";

function errorRedirect(base: URL, reason: string) {
  base.searchParams.set("chatgpt_plan", "error");
  base.searchParams.set("reason", reason);
  return NextResponse.redirect(base);
}

function decodeState(raw: string | undefined) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(decrypt(raw)) as Record<string, unknown>;
    if (typeof parsed.userId !== "string" || typeof parsed.verifier !== "string" || typeof parsed.state !== "string") {
      return null;
    }
    return {
      userId: parsed.userId,
      verifier: parsed.verifier,
      state: parsed.state,
      returnTo: safeReturnPath(typeof parsed.returnTo === "string" ? parsed.returnTo : null),
    };
  } catch {
    return null;
  }
}

/**
 * Sign in with ChatGPT's callback. Clerk-authenticated (not a public route): the person who
 * started the connect must be the one finishing it. CSRF is covered twice — the `state`
 * nonce must match the encrypted cookie, and the code is exchanged against this session's
 * PKCE verifier.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const aiPage = new URL(DEFAULT_AI_PAGE, url.origin);
  if (!siwcEnabled()) return errorRedirect(aiPage, "unavailable");

  let sessionUserId: string;
  try {
    sessionUserId = await requireUserId();
  } catch (err) {
    if (err instanceof UnauthorizedError) return errorRedirect(aiPage, "signed_out");
    throw err;
  }

  const jar = await cookies();
  const decoded = decodeState(jar.get(CHATGPT_PLAN_STATE_COOKIE)?.value);
  jar.delete({ name: CHATGPT_PLAN_STATE_COOKIE, path: "/" });
  if (!decoded || decoded.userId !== sessionUserId) return errorRedirect(aiPage, "expired");
  if (url.searchParams.get("state") !== decoded.state) return errorRedirect(aiPage, "expired");

  const returnUrl = new URL(decoded.returnTo ?? DEFAULT_AI_PAGE, url.origin);
  const code = url.searchParams.get("code");
  if (!code) return errorRedirect(returnUrl, "access_denied");

  const tokens = await exchangeCode(code, decoded.verifier).catch(() => null);
  if (!tokens) return errorRedirect(returnUrl, "exchange_failed");

  await storePlanTokens(sessionUserId, tokens, { connected: true });
  // Connecting is the choice: Orbit's AI runs on the plan from now on. One switch turns it off.
  const db = await getDb();
  await db
    .update(userSettings)
    .set({ aiKeyPreference: "chatgpt_plan", updatedAt: new Date() })
    .where(eq(userSettings.userId, sessionUserId));

  revalidatePath("/settings");
  revalidatePath("/chat");
  returnUrl.searchParams.set("chatgpt_plan", "connected");
  return NextResponse.redirect(returnUrl);
}

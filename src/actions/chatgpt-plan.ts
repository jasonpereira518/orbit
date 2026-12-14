"use server";

/**
 * Settings → AI → "Use your ChatGPT plan" (Sign in with ChatGPT). Every action here is inert
 * unless `siwcEnabled()` — see `src/lib/chatgpt-plan-oauth.ts`.
 *
 * Every export in this file must be an async function: a single non-async export in a
 * `"use server"` module breaks every export in it, and `tsc` will not tell you.
 */
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { requireUserId } from "@/lib/auth";
import { parseInput } from "@/lib/action";
import { z } from "zod";
import { encrypt } from "@/lib/crypto";
import { safeReturnPath } from "@/lib/safe-return-path";
import { challengeFor, createVerifier } from "@/lib/openrouter-oauth";
import {
  CHATGPT_PLAN_STATE_COOKIE,
  buildAuthorizeUrl,
  clearPlanTokens,
  siwcEnabled,
} from "@/lib/chatgpt-plan-oauth";

export type ChatGptPlanStatus =
  | { enabled: false }
  | {
      enabled: true;
      connected: boolean;
      /** Orbit's AI runs on the plan first. */
      active: boolean;
      fallback: boolean;
      /** ISO time the plan is resting until after a reported cap, or null. */
      exhaustedUntil: string | null;
    };

export async function getChatGptPlanStatus(): Promise<ChatGptPlanStatus> {
  if (!siwcEnabled()) return { enabled: false };
  const userId = await requireUserId();
  const db = await getDb();
  const row = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: {
      chatgptPlanTokenEncrypted: true,
      aiKeyPreference: true,
      chatgptPlanFallback: true,
      chatgptPlanExhaustedUntil: true,
    },
  });
  const exhausted = row?.chatgptPlanExhaustedUntil;
  return {
    enabled: true,
    connected: Boolean(row?.chatgptPlanTokenEncrypted),
    active: row?.aiKeyPreference === "chatgpt_plan",
    fallback: row?.chatgptPlanFallback === 1,
    exhaustedUntil: exhausted && exhausted.getTime() > Date.now() ? exhausted.toISOString() : null,
  };
}

/** Begin the round trip: a PKCE verifier and a state nonce, encrypted together in a cookie. */
export async function startChatGptPlanConnect(input: { returnTo?: string } = {}): Promise<{ url: string } | { error: string }> {
  if (!siwcEnabled()) return { error: "Using your ChatGPT plan isn’t available yet" };
  const parsed = parseInput(z.object({ returnTo: z.string().max(500).optional() }), input, "chatgpt-plan.start");
  if (!parsed.ok) return { error: parsed.error };
  const userId = await requireUserId();
  const verifier = createVerifier();
  const state = randomBytes(16).toString("hex");
  const jar = await cookies();
  jar.set(
    CHATGPT_PLAN_STATE_COOKIE,
    encrypt(JSON.stringify({ userId, verifier, state, returnTo: safeReturnPath(parsed.value.returnTo ?? null) ?? "" })),
    { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 600 }
  );
  return { url: buildAuthorizeUrl(challengeFor(verifier), state) };
}

export async function setChatGptPlanActive(active: boolean): Promise<{ ok: boolean }> {
  if (!siwcEnabled()) return { ok: false };
  const userId = await requireUserId();
  const db = await getDb();
  const row = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: { chatgptPlanTokenEncrypted: true, aiKeyPreference: true },
  });
  if (active && !row?.chatgptPlanTokenEncrypted) return { ok: false };
  const next = active ? "chatgpt_plan" : row?.aiKeyPreference === "chatgpt_plan" ? null : row?.aiKeyPreference ?? null;
  await db.update(userSettings).set({ aiKeyPreference: next, updatedAt: new Date() }).where(eq(userSettings.userId, userId));
  revalidatePath("/settings");
  return { ok: true };
}

export async function setChatGptPlanFallback(fallback: boolean): Promise<{ ok: boolean }> {
  if (!siwcEnabled()) return { ok: false };
  const userId = await requireUserId();
  const db = await getDb();
  await db
    .update(userSettings)
    .set({ chatgptPlanFallback: fallback === true ? 1 : 0, updatedAt: new Date() })
    .where(eq(userSettings.userId, userId));
  return { ok: true };
}

/** Revoke, forget the tokens, and stop preferring the plan. Works with the flag off too, so nobody is stuck. */
export async function disconnectChatGptPlan(): Promise<{ ok: boolean }> {
  const userId = await requireUserId();
  const db = await getDb();
  const row = await db.query.userSettings.findFirst({
    where: eq(userSettings.userId, userId),
    columns: { chatgptPlanRefreshEncrypted: true, aiKeyPreference: true },
  });
  await clearPlanTokens(userId, row ?? null);
  if (row?.aiKeyPreference === "chatgpt_plan") {
    await db.update(userSettings).set({ aiKeyPreference: null, updatedAt: new Date() }).where(eq(userSettings.userId, userId));
  }
  revalidatePath("/settings");
  return { ok: true };
}

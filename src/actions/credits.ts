"use server";

import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { requireAuthenticatedUser, requireUserId } from "@/lib/auth";
import { entitlementsFromSettings, getEntitlements } from "@/lib/entitlements";
import { getCreditBalance, type CreditBalance } from "@/lib/credits/ledger";
import { equivalentsFor, measuredActionCosts, type ActionKey } from "@/lib/credits/equivalents";
import type { Plan } from "@/lib/plans/plan-config";
import { claimCreditsIntroFor } from "@/lib/credits-intro";
import type { CreditsIntroNumbers } from "@/lib/credits-intro-scene";

export type CreditsOverview = {
  plan: Plan;
  monthlyCredits: number;
  balance: CreditBalance;
  equivalents: Array<{ action: ActionKey; count: number }>;
  /** Show the one-time "two packs plus Pro is about the price of Max" prompt now. */
  showMaxNudge: boolean;
  /** Whether Orbit emails at 80% and 100% of the monthly credits. */
  creditEmailEnabled: boolean;
};

/**
 * The credits card's data: allowance and pack credits remaining, the reset date, plain
 * equivalents from measured cost, and whether the Max nudge is due. Every plan includes AI
 * now, so this is null only for a plan with no allowance and no pack credits at all.
 */
export async function getCreditsOverview(): Promise<CreditsOverview | null> {
  // The row the auth gate read is passed on: `cache()` is a pass-through in a Server Action, so
  // looking the account up again is a round trip each time.
  const { userId, settings } = await requireAuthenticatedUser();
  const planConfig = await getEffectivePlanConfig();
  const { plan } = entitlementsFromSettings(userId, settings, planConfig);
  const balance = await getCreditBalance(userId, plan, settings);
  const monthlyCredits = planConfig[plan].monthlyCredits ?? 0;
  if (!monthlyCredits && balance.packRemaining === 0) return null;
  const equivalents = monthlyCredits ? equivalentsFor(balance.spendable, await measuredActionCosts()) : [];
  return {
    plan,
    monthlyCredits,
    balance,
    equivalents,
    showMaxNudge: plan === "orbit" && balance.packsThisCycle >= 2 && !settings.maxNudgeSeenAt,
    creditEmailEnabled: settings.creditEmailEnabled === 1,
  };
}

/**
 * Whole credits a Free account can still spend, for the ask bar's low-credit line. Null for
 * any other plan, or when the account runs on its own key (credits are not what it spends).
 */
export async function getFreeCreditsLeft(): Promise<number | null> {
  const { userId, settings } = await requireAuthenticatedUser();
  const { plan } = entitlementsFromSettings(userId, settings, await getEffectivePlanConfig());
  if (plan !== "free") return null;
  const ownKey = Boolean(settings.geminiApiKeyEncrypted || settings.openaiApiKeyEncrypted || settings.anthropicApiKeyEncrypted || settings.openrouterApiKeyEncrypted);
  if (ownKey && settings.aiKeyPreference !== "included") return null;
  const balance = await getCreditBalance(userId, plan, settings, new Date(), { ensure: false });
  return Math.floor(balance.spendable / 10_000);
}

/** Which key runs by default when the account has both. Pro and Max only. */
export async function setAiKeyPreference(preference: "included" | "own"): Promise<{ ok: boolean }> {
  const userId = await requireUserId();
  if (preference !== "included" && preference !== "own") return { ok: false };
  const { canUseHostedAi } = await getEntitlements(userId);
  if (!canUseHostedAi) return { ok: false };
  const db = await getDb();
  await db.update(userSettings).set({ aiKeyPreference: preference, updatedAt: new Date() }).where(eq(userSettings.userId, userId));
  return { ok: true };
}

/** The Max nudge is shown once, ever. */
export async function dismissMaxNudge(): Promise<void> {
  const userId = await requireUserId();
  const db = await getDb();
  await db.update(userSettings).set({ maxNudgeSeenAt: new Date() }).where(eq(userSettings.userId, userId));
}

/** The emails at 80% and 100% of the monthly credits: on or off. The in-app notices stay either way. */
export async function setCreditEmailEnabled(enabled: boolean): Promise<{ ok: boolean }> {
  const userId = await requireUserId();
  const db = await getDb();
  await db
    .update(userSettings)
    .set({ creditEmailEnabled: enabled === true ? 1 : 0, updatedAt: new Date() })
    .where(eq(userSettings.userId, userId));
  return { ok: true };
}

/**
 * The credits intro watcher's one call: takes this account's single showing of the "your AI
 * credits are here" screen, and hands back the numbers to draw. The server re-checks
 * eligibility, so a stale `due` from the layout can never replay it.
 */
export async function claimCreditsIntro(): Promise<{ claimed: boolean; numbers: CreditsIntroNumbers | null }> {
  const userId = await requireUserId();
  if (!(await claimCreditsIntroFor(userId))) return { claimed: false, numbers: null };
  const overview = await getCreditsOverview();
  if (!overview) return { claimed: true, numbers: null };
  return {
    claimed: true,
    numbers: {
      monthlyCredits: overview.monthlyCredits,
      starterCredits: Math.floor(overview.balance.starterRemaining / 10_000),
      resetsAt: overview.balance.allowance?.periodEnd ?? null,
      answers: overview.equivalents.find((e) => e.action === "chat")?.count ?? null,
    },
  };
}

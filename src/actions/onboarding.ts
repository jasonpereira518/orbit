"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getDb } from "@/db";
import { userSettings } from "@/db/schema";
import { parseInput } from "@/lib/action";
import { requireUserId } from "@/lib/auth";
import { UserFacingError } from "@/lib/errors";
import { completeOnboardingInputSchema, resetOnboardingInputSchema } from "@/lib/onboarding-input";
import { TERMS_VERSION } from "@/lib/legal";
import { persistOnboardingComplete } from "@/lib/onboarding";
import { removeTourExamples } from "@/lib/onboarding-examples/remove";
import { isOnboardingPath, isOnboardingStep, stepAllowedOnPath, type OnboardingPath } from "@/lib/onboarding-steps";
import { ensureUserSettings, recordTermsAcceptance } from "@/lib/user-settings";
import { trackOnboardingPathChosen, trackOnboardingStepAdvance } from "@/lib/onboarding-events";

function revalidateOnboarding() {
  for (const path of ["/onboarding", "/dashboard", "/settings", "/contacts", "/capture", "/imports"]) {
    revalidatePath(path);
  }
}

/** The fallback consent for accounts Clerk did not record one for (also `TermsUpdateNotice`). */
export async function acceptTerms() {
  const userId = await requireUserId();
  await ensureUserSettings(userId);
  await recordTermsAcceptance(userId, { acceptedAt: new Date(), version: TERMS_VERSION });
  return { ok: true as const };
}

/**
 * The welcome screen's choice: the guided tour or quick setup. Both paths open on their
 * first main-line step. `wizard_offered_at` keeps its old funnel meaning of "reached setup",
 * write-once in SQL so choosing again later does not move it.
 */
export async function startOnboardingPath(path: string, first: string) {
  if (!isOnboardingPath(path)) return { ok: false as const };
  const step = isOnboardingStep(first) && stepAllowedOnPath(first, path) ? first : "welcome";
  const userId = await requireUserId();
  const db = await getDb();
  await ensureUserSettings(userId);
  await db
    .update(userSettings)
    .set({
      onboardingPath: path,
      onboardingStep: step,
      wizardOfferedAt: sql`COALESCE(${userSettings.wizardOfferedAt}, now())`,
      updatedAt: new Date(),
    })
    .where(eq(userSettings.userId, userId));
  trackOnboardingPathChosen(userId, path);
  return { ok: true as const };
}

/** Persist the current step so a refresh resumes mid-flow. */
export async function saveOnboardingStep(step: string) {
  if (!isOnboardingStep(step)) return { ok: false as const };

  const userId = await requireUserId();
  const db = await getDb();
  // `ensureUserSettings` already reads the row: its step is the one being left.
  const before = await ensureUserSettings(userId);
  await db
    .update(userSettings)
    .set({ onboardingStep: step, updatedAt: new Date() })
    .where(eq(userSettings.userId, userId));
  trackOnboardingStepAdvance(userId, before.onboardingPath, before.onboardingStep, step);

  return { ok: true as const };
}

/**
 * Mark the stage done. The client navigates — redirect() is unreliable inside
 * useTransition.
 *
 * `finished` is quick setup's "Go to dashboard", as opposed to "Skip setup". Only a finish
 * stamps `wizard_completed_at`, which the admin funnel reads as "Finished setup". The tour
 * path never calls this: its handoff is `startInAppTour` and its finish is `finishTour`.
 */
export async function completeOnboarding(rawOpts: { finished?: boolean } = {}) {
  const parsed = parseInput(completeOnboardingInputSchema, rawOpts, "onboarding.completeOnboarding");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const opts = parsed.value;
  const userId = await requireUserId();
  if (opts.finished) {
    const db = await getDb();
    await ensureUserSettings(userId);
    await db
      .update(userSettings)
      .set({ wizardCompletedAt: new Date(), wizardStep: null, updatedAt: new Date() })
      .where(eq(userSettings.userId, userId));
  }
  await persistOnboardingComplete(userId);
  // No revalidatePath here, on purpose (as in `startInAppTour`). The stage leaves with a full
  // page load, so there is no client cache to refresh; and a revalidating action re-renders
  // the page it was posted to, which is /onboarding, which now redirects to the dashboard.
  // The caller awaits this inside a transition it holds open through "Enter orbit", so React
  // kept that redirect back until the transition ended, the same tick as the full load. The
  // router then fetched the dashboard twice more and the document was served behind them.
  return { ok: true as const, redirectTo: "/dashboard" as const };
}

/**
 * Opt-in replay from Settings — never automatic on later visits. Clears the gate flag but
 * sets `onboarding_step` to "welcome": `/onboarding` renders while a step is set, which is
 * what lets a populated account (whose gate backfill re-stamps the flag) walk the stage
 * again. In-app tour state is cleared too, so a replayed tour starts from its first stop.
 */
export async function resetOnboarding(rawOpts: { path?: OnboardingPath } = {}) {
  const parsed = parseInput(resetOnboardingInputSchema, rawOpts, "onboarding.resetOnboarding");
  if (!parsed.ok) throw new UserFacingError(parsed.error);
  const opts = parsed.value;
  const userId = await requireUserId();
  const db = await getDb();
  const settings = await ensureUserSettings(userId);
  // A replayed tour seeds afresh; anything left from an earlier one goes first.
  await removeTourExamples(userId, { since: settings.tourStartedAt });
  await db
    .update(userSettings)
    .set({
      onboardingCompletedAt: null,
      // "welcome" marks onboarding as in progress, which is what keeps `needsOnboarding`'s
      // backfill from re-completing it on the next page view — with null here, a replay
      // lasted exactly one navigation.
      onboardingStep: "welcome",
      onboardingPath: opts.path ?? null,
      tourStartedAt: null,
      tourStop: null,
      tourExitedAt: null,
      tourCompletedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(userSettings.userId, userId));

  revalidateOnboarding();
  return { ok: true as const, redirectTo: "/onboarding" as const };
}

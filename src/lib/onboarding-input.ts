/**
 * The input boundary of the onboarding Server Actions that take an object
 * (`completeOnboarding`, `resetOnboarding` in `src/actions/onboarding.ts`).
 *
 * A Server Action is a public POST endpoint. `resetOnboarding` wrote its posted `path`
 * straight into `user_settings.onboarding_path`, so any string landed there; the path is now
 * one of `ONBOARDING_PATHS` or nothing. `finished` is a real boolean, not any truthy value.
 * `.strict()` refuses a key the app never sends (the audit H-01 lesson).
 *
 * Pure (zod and constants only), so smoke tests can import it without a database.
 */
import { z } from "zod";
import { ONBOARDING_PATHS } from "@/lib/onboarding-steps";

export const completeOnboardingInputSchema = z.object({ finished: z.boolean().optional() }).strict();

export const resetOnboardingInputSchema = z.object({ path: z.enum(ONBOARDING_PATHS).optional() }).strict();

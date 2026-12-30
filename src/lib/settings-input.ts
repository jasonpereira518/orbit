import { z } from "zod";
import { AI_PROVIDERS, type AiProvider } from "@/lib/ai-providers";
import type { UserSocialLinks } from "@/lib/graph-data";
import { THEME_PREFERENCES } from "@/lib/theme";

/**
 * The shapes the Settings Server Actions accept (`src/actions/settings.ts`), checked before
 * anything runs: a Server Action is a public POST endpoint, and its parameter types are not
 * enforced. Objects are `.strict()`, so a key the settings forms never send is refused.
 * Value-level rules stay where they were (`checkAiKey`, `resolveAiModel`, `normalizeSocialLinks`).
 */

/** Longest secret a provider hands out, with room to spare. Keys are encrypted, not shown. */
const SECRET_MAX = 1_000;
const secret = z.string().max(SECRET_MAX);

export const themePreferenceSchema = z.enum(THEME_PREFERENCES);

export const aiSettingsInputSchema = z
  .object({
    provider: z.enum(AI_PROVIDERS.map((p) => p.id) as [AiProvider, ...AiProvider[]]),
    model: z.string().max(200).optional(),
    apiKey: secret.optional(),
  })
  .strict();

export const outreachSettingsInputSchema = z
  .object({
    apolloApiKey: secret.optional(),
    brightDataApiKey: secret.optional(),
    brightDataZone: z.string().max(200).optional(),
    resendApiKey: secret.optional(),
    twilioAccountSid: z.string().max(200).optional(),
    twilioAuthToken: secret.optional(),
    twilioFromNumber: z.string().max(50).optional(),
  })
  .strict();

/** The socials form sends every field, "" for a blank one. */
const socialLink = z.string().max(2_048).optional();
export const socialLinksInputSchema = z
  .object({
    linkedin: socialLink,
    twitter: socialLink,
    github: socialLink,
    website: socialLink,
  } satisfies Record<keyof UserSocialLinks, typeof socialLink>)
  .strict();

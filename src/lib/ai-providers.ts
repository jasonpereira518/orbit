export type AiProvider = "gemini" | "openai" | "anthropic" | "openrouter";
export type EmbeddingBackend = "gemini" | "openai" | "openrouter";

export const AI_PROVIDERS: Array<{
  id: AiProvider;
  label: string;
  keyPlaceholder: string;
  envVar: string;
  /** Where a person creates a key — onboarding and Settings link straight to it. */
  keyPageUrl: string;
  /** The link's text: names the console, since "Get a key" reads as Orbit selling one. */
  keyPageLabel: string;
  /**
   * Whether a person may PICK this provider in the UI. Defaults to true; only OpenRouter
   * sets it false. `AI_PROVIDERS` is not just a data table — the Settings provider `<Select>`
   * and the onboarding provider tiles both render straight off it, so an entry added here is
   * an option shipped to every account. OpenRouter's plumbing is built (types, key column,
   * probe, routing, OAuth) but deliberately has no user-facing surface, so every list a
   * person chooses from renders from `SELECTABLE_AI_PROVIDERS` instead.
   */
  selectable?: boolean;
}> = [
  {
    id: "gemini",
    label: "Google Gemini",
    keyPlaceholder: "AIza...",
    envVar: "GEMINI_API_KEY",
    keyPageUrl: "https://aistudio.google.com/app/apikey",
    keyPageLabel: "Create a key in Google AI Studio",
  },
  {
    id: "openai",
    label: "OpenAI",
    keyPlaceholder: "sk-...",
    envVar: "OPENAI_API_KEY",
    keyPageUrl: "https://platform.openai.com/api-keys",
    keyPageLabel: "Create a key on OpenAI’s platform",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    keyPlaceholder: "sk-ant-...",
    envVar: "ANTHROPIC_API_KEY",
    keyPageUrl: "https://console.anthropic.com/settings/keys",
    keyPageLabel: "Create a key in the Anthropic console",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    keyPlaceholder: "sk-or-v1-...",
    envVar: "OPENROUTER_API_KEY",
    keyPageUrl: "https://openrouter.ai/settings/keys",
    keyPageLabel: "Create a key on OpenRouter",
  },
];

/**
 * The providers a person may choose, in display order — the ONLY list a user-facing
 * provider picker may render. All four today, pinned by `scripts/smoke-ai-providers.ts`
 * so the membership of this list stays a deliberate decision rather than a side effect.
 * OpenRouter was held out of it while it was plumbing with no card; the AI page now gives
 * it one, so it is selectable here. The ONBOARDING wizard still offers only the first-party
 * three — see `wizard-ai-key.tsx` — because a brand-new account should not be asked to go
 * and mint a key at a fourth service before it can start.
 * Lookups by id (labels, placeholders) still use `AI_PROVIDERS`: an account already on a
 * non-selectable provider must still get its real name in status copy.
 */
export const SELECTABLE_AI_PROVIDERS = AI_PROVIDERS.filter((p) => p.selectable !== false);

/** Whether a provider id may appear in a user-facing picker or provider list. */
export function isSelectableAiProvider(id: AiProvider): boolean {
  return SELECTABLE_AI_PROVIDERS.some((p) => p.id === id);
}

export type ModelTier = "cheapest" | "balanced" | "best";

const TIER_ORDER: readonly ModelTier[] = ["cheapest", "balanced", "best"];

export const PROVIDER_MODELS: Record<
  AiProvider,
  Array<{ value: string; label: string; tier?: ModelTier }>
> = {
  /**
   * `gemini-2.5-pro` was dropped here (Task 2): Google 404s it for any key issued since,
   * same as the two `LEGACY_MODEL_MAP`-remapped 2.5 entries.
   *
   * Gemini gets two tiers, not three. There is no `best` because there is nothing to put
   * there: `gemini-3.5-flash` is not it — the recorded evals
   * (`docs/ai-evals/2026-09-19-gemini-baseline/` vs `-candidate/`) show 3.8 beating 3.5 on
   * nearly every metric (recruiter recall 0.56→1.00, digest attendeeRecall 0.33→1.00,
   * transcribe nameRecall 0.70→1.00, 4x lower WER) while costing HALF as much
   * ($0.75/$3.75 vs $1.50/$9.00, `ai-pricing.ts`) — so 3.5 cannot be sold as "most
   * accurate" over 3.8 without lying to the user about both quality and price. And no
   * *stable* Gemini "pro" text model exists to fill the slot instead: Gemini 3.x's stable
   * channel ships Flash tiers only. `google/gemini-3.1-pro-preview` does exist on
   * OpenRouter ($2.00/$12.00) but is a preview id — putting a preview in front of
   * non-technical users as their top-tier choice is exactly the 404-later risk this pass
   * exists to avoid, so it is deliberately left untagged and unlisted here. (Also true but
   * not relevant to tiering: `gemini-3.6-flash` and `gemini-3.7-flash` exist at the same
   * price as 3.8 — this is not an exhaustive list of every live Gemini id, just the ones
   * worth a tier.)
   */
  gemini: [
    { value: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite", tier: "cheapest" },
    { value: "gemini-3.8-flash", label: "Gemini 3.8 Flash", tier: "balanced" },
  ],
  openai: [
    { value: "gpt-4o-mini", label: "GPT-4o mini", tier: "cheapest" },
    { value: "gpt-4.1-mini", label: "GPT-4.1 mini", tier: "balanced" },
    { value: "gpt-4.1", label: "GPT-4.1", tier: "best" },
    { value: "gpt-4o", label: "GPT-4o" },
  ],
  anthropic: [
    { value: "claude-haiku-5-5", label: "Claude Haiku 5.5", tier: "cheapest" },
    { value: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
    { value: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", tier: "balanced" },
    // Not Opus 5.6: same price, but it answers 400 to an organization with zero data
    // retention, and Orbit cannot tell that about a person's own key. It can still be typed.
    { value: "claude-opus-5-5", label: "Claude Opus 5.5", tier: "best" },
  ],
  /**
   * Verified against `GET https://openrouter.ai/api/v1/models` on 2026-09-23; every one
   * advertises `response_format`, `structured_outputs`, `tools` and `tool_choice`. OpenRouter
   * slugs are NOT Orbit's model ids with a vendor prefix — Anthropic uses dots where Orbit
   * uses dashes (`anthropic/claude-haiku-4.5` against Orbit's `claude-haiku-4-5`) — so this
   * list is literal. Do not invent additions or derive it from the other providers' lists.
   */
  openrouter: [
    { value: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash" },
    { value: "google/gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite (cheapest)" },
    { value: "anthropic/claude-sonnet-5", label: "Claude Sonnet 5" },
    { value: "anthropic/claude-haiku-4.5", label: "Claude Haiku 4.5" },
    { value: "openai/gpt-5.4-mini", label: "GPT-5.4 Mini" },
  ],
};

/**
 * What a new account gets, and what an account that never chose keeps.
 *
 * Gemini's default moved from 3.5 Flash to 3.8 Flash on Sep 19 2026: newer, and half the
 * price per token ($0.75/$3.75 against $1.50/$9.00 — and still cheaper on output after
 * Google's announced Jan 2027 increase). The eval in docs/ai-evals/ measured no accuracy
 * lost on capture, OCR or chat.
 */
export const DEFAULT_MODELS: Record<AiProvider, string> = {
  gemini: "gemini-3.8-flash",
  openai: "gpt-4.1-mini",
  anthropic: "claude-sonnet-5-6",
  openrouter: "google/gemini-3.8-flash",
};

/**
 * Stored ids that resolve to something else on read.
 *
 * The 2.5 entries are not cosmetic: Google answers 404 "no longer available to new users"
 * for those models on a key issued since, so a stored 2.5 id is a broken account until it
 * is remapped. They point at the cheapest current model of the same shape.
 *
 * `gemini-2.5-pro` has no same-shape stable replacement — Gemini 3.x's stable channel ships
 * Flash tiers only, no "pro" text model (a preview, `gemini-3.1-pro-preview`, exists but is
 * deliberately not a landing target — see the comment on `PROVIDER_MODELS.gemini`). "cheapest
 * current model of the same shape" is a tie-break WITHIN a shape, not licence to change shape:
 * someone on Pro at $1.25/$10.00 was buying capability, so this remaps to `gemini-3.8-flash`,
 * the best stable Gemini model — the same destination `gemini-2.5-flash` already has — rather
 * than the floor.
 */
export const LEGACY_MODEL_MAP: Record<string, string> = {
  "gemini-2.5-flash": "gemini-3.8-flash",
  "gemini-2.5-flash-lite": "gemini-3.1-flash-lite",
  "gemini-2.5-pro": "gemini-3.8-flash",
  // Was offered as a preset but was never a valid Anthropic id (the 4.0 alias was
  // claude-opus-4-0, and that snapshot retired June 15 2026). Stored settings migrate on read.
  "claude-opus-4": "claude-opus-5-5",
  // Retired Nov 30 2026 (a 404 on every call) and retiring Jan 22 2027.
  "claude-sonnet-4-5": "claude-sonnet-5-6",
  "claude-sonnet-4-5-20250929": "claude-sonnet-5-6",
  "claude-opus-4-5": "claude-opus-5-5",
  "claude-opus-4-5-20251101": "claude-opus-5-5",
};

/**
 * The three a person actually chooses between, in the order they are shown.
 *
 * Tagged on the preset entries rather than kept in a second table: two tables drift, and
 * the guard against that drift is more work than the tag. Untagged entries stay reachable
 * from Advanced's custom-model field, so nobody already on one loses it.
 */
export function tieredModels(provider: AiProvider) {
  return TIER_ORDER.map((tier) =>
    PROVIDER_MODELS[provider].find((m) => m.tier === tier)
  ).filter((m): m is NonNullable<typeof m> => m !== undefined);
}

/**
 * Anthropic model families that still accept `temperature`.
 *
 * An ALLOWLIST on purpose: Claude 4.7 and later (Opus 4.7, 4.8, 5, Sonnet 5, Fable) return
 * a 400 for a non-default sampling parameter, and a custom id typed into Settings is newer
 * than any list. Omitting temperature is accepted by every model, so an unknown id falls
 * safe. Only families still served are listed — Opus 4.0/4.1, Sonnet 4.0 and Claude 3 are
 * retired, and a request to them fails whatever it carries.
 */
const ANTHROPIC_TEMPERATURE_FAMILIES = [
  "claude-haiku-4-5",
  "claude-sonnet-4-5",
  "claude-sonnet-4-6",
  "claude-opus-4-5",
  "claude-opus-4-6",
];

/**
 * The family id inside a model string, whether it arrived bare or as an OpenRouter
 * `vendor/model` slug. Two normalisations, both load-bearing for the slug form:
 * `anthropic/claude-sonnet-5` has to lose its vendor prefix to match at all, and OpenRouter
 * writes the version with a dot (`claude-haiku-4.5`) where Orbit writes a dash
 * (`claude-haiku-4-5`). Orbit's own ids never contain a dot, so the replace is a no-op on
 * them. An id this fails to recognise falls safe — temperature is simply omitted.
 */
function anthropicFamilyId(model: string): string {
  const slash = model.indexOf("/");
  return (slash === -1 ? model : model.slice(slash + 1)).replace(/\./g, "-");
}

/**
 * Claude 5.x thinks adaptively by default, at effort `medium` or `high`, and thinking bills as
 * output. Orbit's calls are extraction and short answers, where deeper thinking measurably hurt
 * on Gemini, so they run at `low`. A spreadable request fragment; empty for every other model.
 */
export function anthropicEffort(model: string): { output_config?: { effort: "low" } } {
  return /^claude-(haiku|sonnet|opus)-5/.test(anthropicFamilyId(model)) ? { output_config: { effort: "low" } } : {};
}

/** Room for thinking at `low` effort, from Anthropic's Sonnet 5.6 migration guide. */
const ANTHROPIC_THINKING_TOKENS = 16_000;
/** The SDK throws before sending an unstreamed request that asks for more than this. */
const ANTHROPIC_UNSTREAMED_MAX_TOKENS = 21_333;

/**
 * `max_tokens` for an answer of up to `answerTokens`. Sonnet and Opus 5.x cannot turn thinking
 * off, and it spends the same budget: a 400-token cap could go on thinking alone and cut the
 * answer off. A ceiling, not a charge. Haiku 5.5's caps were set with its thinking in them.
 */
export function anthropicMaxTokens(model: string, answerTokens: number): number {
  const thinks = /^claude-(sonnet|opus)-5/.test(anthropicFamilyId(model));
  return Math.min(answerTokens + (thinks ? ANTHROPIC_THINKING_TOKENS : 0), ANTHROPIC_UNSTREAMED_MAX_TOKENS);
}

export function anthropicAcceptsTemperature(model: string): boolean {
  const id = anthropicFamilyId(model);
  return ANTHROPIC_TEMPERATURE_FAMILIES.some(
    (family) => id === family || id.startsWith(`${family}-`)
  );
}

export function resolveAiProvider(value?: string | null): AiProvider {
  if (value === "openai" || value === "anthropic" || value === "gemini" || value === "openrouter") {
    return value;
  }
  return "gemini";
}

function modelBelongsToProvider(provider: AiProvider, model: string) {
  const known = PROVIDER_MODELS[provider].some((m) => m.value === model);
  if (known) return true;
  if (provider === "gemini") return model.startsWith("gemini-");
  if (provider === "openai") {
    return model.startsWith("gpt-") || model.startsWith("o");
  }
  if (provider === "anthropic") return model.startsWith("claude-");
  if (provider === "openrouter") return model.includes("/");
  return false;
}

export function resolveAiModel(
  provider: AiProvider,
  model?: string | null
): string {
  const requested = model?.trim() || "";
  const remapped = LEGACY_MODEL_MAP[requested] || requested;
  if (remapped && modelBelongsToProvider(provider, remapped)) {
    return remapped;
  }
  return DEFAULT_MODELS[provider];
}

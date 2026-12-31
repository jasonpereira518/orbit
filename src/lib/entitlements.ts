import { cache } from "react";
import { isDemoAccount } from "@/lib/demo-account";
import { recordGateHit } from "@/lib/gate-events";
import { ensureUserSettings } from "@/lib/user-settings";
import {
  FEATURE_KEYS,
  FREE_CONTACT_LIMIT,
  PLAN_CONFIG,
  PLAN_LABELS,
  availableOn,
  extraConnectionDenial,
  type FeatureKey,
  type Plan,
  type PlanConfig,
  type PlanSource,
} from "@/lib/plans/plan-config";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";

// Re-exported so server code keeps importing plan identity from this module, while
// client components can reach `plans/plan-config` directly without pulling in the database.
export {
  FEATURE_KEYS,
  FREE_CONTACT_LIMIT,
  PLAN_LABELS,
  type FeatureKey,
  type Plan,
  type PlanSource,
};

export type Entitlements = {
  plan: Plan;
  source: PlanSource;
  /** null = unlimited. Gates contact *creation* only; existing contacts are never hidden. */
  contactLimit: number | null;
  canUseOutreach: boolean;
  /**
   * Whether Orbit's own Resend/Twilio credentials may be used to send email and SMS.
   * True on both paid tiers. Sending is the one metered cost with a standing ceiling —
   * `DAILY_SEND_LIMIT` caps every user per day regardless of plan — so a one-time
   * payment can carry it without buying an unbounded obligation.
   */
  canUseHostedSending: boolean;
  /**
   * Whether Orbit's own Apollo key may be used for contact enrichment. False on every plan:
   * Orbit does not offer hosted enrichment. A user's own Apollo key, saved in Settings, is the
   * only way in and is uncapped.
   */
  canUseHostedEnrichment: boolean;
  canUseRecruiters: boolean;
  canUseSync: boolean;
  canUseExtension: boolean;
  /**
   * The public REST API and outbound webhooks. Max and Lifetime only. (MCP is separate —
   * see `canUseMcp` — and free on every plan.)
   *
   * A key of its own rather than folding into `canUseSync`, for two reasons. The denial copy
   * for sync says "Calendar subscriptions and event sources are available on…", which is
   * simply wrong on an API 402. More importantly `gate_events` is the only place demand for a
   * gated feature is observable, and the pricing question depends entirely on it — conflating
   * "someone wanted to connect Zapier" with "someone wanted a calendar subscription" destroys
   * exactly the signal that table exists to collect.
   */
  canUseApi: boolean;
  /**
   * The MCP server — Orbit inside Claude, ChatGPT or any other assistant that speaks the
   * protocol. True on every plan, including free, which is the one deliberate exception to
   * the paid-connector line above.
   *
   * The reasoning is that this is the funnel, not an add-on. Someone who asks their assistant
   * "who do I know at Stripe?" and gets a real answer has understood the product in one
   * sentence, which no landing page has managed. The plan limits that cost money still apply
   * underneath: the free contact cap bounds `create_contact`, and sending is not a tool at
   * all — an agent can only queue a message for the user to approve.
   *
   * Kept as its own flag rather than reusing `canUseApi` so that the REST API and webhooks,
   * which really are paid, do not silently become free with it.
   */
  canUseMcp: boolean;
  /**
   * Meeting recording and transcription. Orbit pays a per-minute transcription bill for
   * every meeting, so unlike the rest of Capture (notes, voice, scans — all free), this is
   * paid on both tiers. `loadMeetingTranscript` and `discardMeetingSession` stay ungated so
   * a downgraded account can still read and delete meetings it already recorded — only
   * starting, resuming, ending and analyzing a NEW recording cost money.
   */
  canUseMeetings: boolean;
  /** AI on Orbit's provider keys, metered in credits. Every plan. */
  canUseHostedAi: boolean;
  /** Buying a $5 top-up pack of credits. Every plan but Lifetime. */
  canBuyCreditPacks: boolean;
  /** A second Google or Microsoft account. Free keeps its first connection. */
  canUseExtraConnections: boolean;
  /**
   * Every feature flag, by key — what `requireEntitlement` reads. The `canUse*` fields above
   * are the same flags under the names existing call sites use.
   */
  features: Record<FeatureKey, boolean>;
};


/**
 * Thrown when a user's plan does not cover an action. Carries enough structure for the
 * UI to render a specific upgrade prompt rather than a generic failure.
 */
export class PaywallError extends Error {
  /** `page`: an operator limited a whole page to some tiers (`setSurfaceTiers`). */
  readonly feature: FeatureKey | "contacts" | "page";
  readonly currentPlan: Plan;

  constructor(
    feature: FeatureKey | "contacts" | "page",
    currentPlan: Plan,
    message: string
  ) {
    super(message);
    this.name = "PaywallError";
    this.feature = feature;
    this.currentPlan = currentPlan;
  }
}

export function isPaywallError(err: unknown): err is PaywallError {
  return err instanceof Error && err.name === "PaywallError";
}

export type BillingColumns = {
  compedPlan?: "orbit" | "max" | "lifetime" | null;
  lifetimePurchasedAt?: Date | null;
  subscriptionPlan?: "orbit" | "max" | null;
  subscriptionStatus?: "active" | "past_due" | "canceled" | null;
  subscriptionPeriodEnd?: Date | null;
};

/**
 * A canceled subscription keeps working until the period the user already paid for runs
 * out. `past_due` is also honoured until then — dunning is Clerk's job, and yanking access
 * on a transient card failure is the wrong response for a tool holding personal data.
 */
function subscriptionIsLive(row: BillingColumns, now: Date) {
  if (row.subscriptionPlan !== "orbit" && row.subscriptionPlan !== "max") return false;
  if (row.subscriptionStatus === "active") return true;
  if (!row.subscriptionPeriodEnd) return false;
  return row.subscriptionPeriodEnd.getTime() > now.getTime();
}

/**
 * The Stripe customer behind a subscription that is still running, or null. Asked instead of the
 * plan's `source` wherever someone manages what they pay: a granted plan or Lifetime outranks the
 * subscription, but does not stop Stripe charging for it.
 */
export async function billedCustomerId(userId: string): Promise<string | null> {
  const row = await ensureUserSettings(userId);
  return subscriptionIsLive(row, new Date()) ? row.stripeCustomerId?.trim() || null : null;
}

/**
 * Whether Stripe will charge this account again. Not the same as `subscriptionIsLive`: one that
 * Stripe ended early keeps its plan until the paid days run out, with nothing left to manage.
 */
export function isStillBilled(row: BillingColumns & { stripeCustomerId?: string | null }, now = new Date()): boolean {
  return Boolean(row.stripeCustomerId?.trim()) && row.subscriptionStatus !== "canceled" && subscriptionIsLive(row, now);
}

/**
 * Precedence: comp > lifetime > subscription > free.
 *
 * Comp wins outright so a manually granted account is never downgraded by stale billing
 * state. Lifetime outranks subscription: an account holds one plan at a time, and an admin
 * granting Lifetime to a subscriber sets their subscription to end at the period end, so
 * the subscription row still live until then must never outrank the Lifetime granted over it.
 */
export function resolvePlan(
  row: BillingColumns | null | undefined,
  now = new Date()
): { plan: Plan; source: PlanSource } {
  if (!row) return { plan: "free", source: "free" };
  if (row.compedPlan === "lifetime") return { plan: "lifetime", source: "comp" };
  if (row.compedPlan === "max") return { plan: "max", source: "comp" };
  if (row.compedPlan === "orbit") return { plan: "orbit", source: "comp" };
  if (row.lifetimePurchasedAt) return { plan: "lifetime", source: "lifetime" };
  if (subscriptionIsLive(row, now)) {
    return { plan: row.subscriptionPlan === "max" ? "max" : "orbit", source: "subscription" };
  }
  return { plan: "free", source: "free" };
}

/**
 * Every flag and limit comes from the plan table; this only reshapes it for the gates.
 *
 * `config` is the table to read. Server gates pass the EFFECTIVE table (`getEffectivePlanConfig`,
 * code defaults plus the operator's overrides); the default is the code table, for pure callers.
 */
export function entitlementsForPlan(
  plan: Plan,
  source: PlanSource,
  config: Record<Plan, PlanConfig> = PLAN_CONFIG
): Entitlements {
  const planConfig = config[plan];
  const f = planConfig.features;
  return {
    plan,
    source,
    contactLimit: planConfig.contactLimit,
    canUseOutreach: f.outreach,
    canUseHostedSending: f.hostedSending,
    canUseHostedEnrichment: f.hostedEnrichment,
    canUseRecruiters: f.recruiters,
    canUseSync: f.sync,
    canUseExtension: f.extension,
    canUseApi: f.api,
    canUseMcp: true,
    canUseMeetings: f.meetings,
    canUseHostedAi: f.hostedAi,
    canBuyCreditPacks: f.creditPacks,
    canUseExtraConnections: f.extraConnections,
    features: { ...f },
  };
}

/**
 * Every flag on and no contact cap, under whatever plan the account actually holds. Read from
 * the CODE table on purpose: demo accounts stay exempt from operator plan rules, as they are
 * from page tier rules.
 */
function unrestrictedEntitlements(plan: Plan, source: PlanSource): Entitlements {
  return { ...entitlementsForPlan("max", source, PLAN_CONFIG), plan };
}

/**
 * The single entitlement resolver. Every gate in the app goes through this and nothing
 * else — no gate calls Clerk's `has()` or reads Stripe directly.
 *
 * It reads only the database on purpose. Clerk's `has({ plan })` needs an active request
 * context, so background paths (the import job processor, the ICS feed) could never call
 * it; the Clerk webhook mirrors subscription state into `user_settings` so request and
 * background code resolve identically. Same rationale as the mirrored `email` column.
 */
export const getEntitlements = cache(
  async (userId: string): Promise<Entitlements> =>
    entitlementsFromSettings(userId, await ensureUserSettings(userId), await getEffectivePlanConfig())
);

/**
 * `getEntitlements` for a caller that already holds the account's `user_settings` row.
 *
 * `cache()` only deduplicates inside a React render. In a route handler or a Server Action
 * it is a pass-through, so a path that has just read the row (an API key check, say) and
 * then calls `getEntitlements` reads it again. Resolving from the row in hand is the same
 * computation on the same data, one round trip cheaper.
 */
export function entitlementsFromSettings(
  userId: string,
  row: BillingColumns,
  /** The effective plan table (`getEffectivePlanConfig()`) — required so no gate reads the code defaults by accident. */
  config: Record<Plan, PlanConfig>
): Entitlements {
  const { plan, source } = resolvePlan(row);
  // Demo accounts get every feature whatever their plan. `plan` and `source` stay as
  // resolved, deliberately: the showcase runs the upgrade (Ctrl+Shift+U → celebration)
  // from a free account, and the pricing surfaces should still tell the truth about
  // what was bought. Only the gates are lifted.
  if (isDemoAccount(userId)) return unrestrictedEntitlements(plan, source);
  // One plan at a time: a Lifetime holder resolves to Lifetime and gets Lifetime's flags,
  // even while a subscription is still winding down to its period end.
  return entitlementsForPlan(plan, source, config);
}

/**
 * Every feature a plan can be refused. `hostedAi` is not one: every plan has it (it is credits,
 * not a gate), so a denial for it could never be shown.
 */
export type DeniableFeature = Exclude<FeatureKey, "hostedAi">;

/**
 * The refusal for `feature`, naming the plans that have it under `config` — pass the effective
 * table (`getEffectivePlanConfig()`) so the copy follows an operator's change.
 */
export function featureDenial(feature: DeniableFeature, config: Record<Plan, PlanConfig> = PLAN_CONFIG): string {
  const on = availableOn(feature, config);
  switch (feature) {
    case "outreach":
      return `Outreach is available on ${on}.`;
    case "hostedSending":
      return `Sending email and SMS on Orbit's credits is available on ${on}.`;
    case "hostedEnrichment":
      // Not sold on any plan, so no plan name: the only way in is the user's own key.
      return "Orbit doesn’t include contact enrichment — add your own Apollo key in Settings to use it";
    case "recruiters":
      return `Recruiter tracking is available on ${on}.`;
    case "api":
      return `The Orbit API and webhooks are available on ${on}. Claude and ChatGPT connect on any plan, with no key.`;
    case "sync":
      return `Calendar subscriptions and event sources are available on ${on}.`;
    case "extension":
      return `The Orbit extension is available on ${on}.`;
    case "meetings":
      return `Meeting transcription is available on ${on}.`;
    case "creditPacks":
      // Only Lifetime is ever refused a pack (Free, Pro and Max can all buy one), and it is not sold.
      return "Credit packs aren’t available on your plan — add your own AI key in Settings to keep going";
    case "extraConnections":
      return extraConnectionDenial(config);
    case "radar":
      return `Radar is available on ${on}.`;
    case "events":
      return `Events are available on ${on}.`;
    case "findPeople":
      return `Find people is available on ${on}.`;
    case "compose":
      return `Composing email from Orbit is available on ${on}.`;
    case "cloudNotes":
      return `Cloud notes from Google Drive and OneDrive are available on ${on}.`;
  }
}

/**
 * Throws `PaywallError` unless the user's plan covers `feature`.
 *
 * The refusal is recorded before it is thrown. This is the only place demand for a gated
 * feature can be observed — `usage_events` records what happened and by construction never
 * what someone wanted and could not reach — so the pricing question depends entirely on it.
 * `recordGateHit` swallows its own failures, so this cannot turn a paywall into a 500.
 */
export async function requireEntitlement(
  userId: string,
  feature: DeniableFeature,
  /**
   * Where the refusal happened, for `gate_events.context`: `route` is the page, endpoint or
   * action that asked, `surface` who was asking (default "web"). Optional, so every existing
   * caller is unchanged; a caller that can name its route should (an empty context cannot be
   * located in the product).
   */
  where: { surface?: string; route?: string } = {}
) {
  const ent = await getEntitlements(userId);
  if (ent.features[feature] !== true) {
    await recordGateHit({
      userId,
      feature,
      plan: ent.plan,
      context: { surface: where.surface ?? "web", ...(where.route ? { route: where.route } : {}) },
    });
    throw new PaywallError(feature, ent.plan, featureDenial(feature, await getEffectivePlanConfig()));
  }
  return ent;
}

import { describeOAuthReason } from "@/lib/oauth-return";

/** A provider-specific rule tried after the shared ones and before the `other` fallback. */
export type OAuthFailureRule = readonly [pattern: RegExp, kind: string];

/** Gmail and Outlook: the userinfo / Graph profile lookup after the token exchange failed. */
export const PROFILE_FETCH_RULE: OAuthFailureRule = [/profile|no email/i, "profile_fetch_failed"];

/** Eventbrite: the account has no organization to attach events to. */
export const NO_ORGANIZATION_RULE: OAuthFailureRule = [/organization/i, "no_organization"];

/** They said no, came back late or as someone else, or have nothing there to connect. */
const NO_FAULT_KINDS = new Set(["provider_denied", "missing_code", "state_mismatch", "no_organization"]);

/** Whether a connect that failed this way is one for Orbit to look into. */
export function isOAuthFault(kind: string): boolean {
  return !NO_FAULT_KINDS.has(kind);
}

/** What the page a mailbox sign-in lands on calls the account. The others don't say how it went. */
const NAME_ON_RETURN: Record<"google" | "microsoft", Partial<Record<string, string>>> = {
  google: { "/recruiters": "Gmail", "/chat": "Gmail", "/onboarding": "Google", "/settings?integration=google": "Google" },
  // Recruiters says it too, but only with the tab open that has Outlook on it.
  microsoft: { "/onboarding": "Microsoft", "/settings?integration=microsoft": "Microsoft" },
};

/** For `reportError`: the words on the page a broken sign-in lands on, and whether anyone reads them. */
export function mailboxFailure(provider: "google" | "microsoft", landing: URL): { words: string; seen?: true } {
  const integration = landing.searchParams.get("integration");
  const name = NAME_ON_RETURN[provider][landing.pathname + (integration ? `?integration=${integration}` : "")];
  const { message: words } = describeOAuthReason("oauth_failed", name ?? (provider === "google" ? "Google" : "Microsoft"));
  return name ? { words, seen: true } : { words };
}

/**
 * Keeps `error_events.kind` low-cardinality so the admin console can group on it.
 * The first three rules are shared by every OAuth callback; each provider adds its own
 * after them (order matters: the shared rules win).
 */
export function classifyOAuthFailure(err: unknown, ...extraRules: OAuthFailureRule[]): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/authorization code/i.test(message)) return "missing_code";
  if (/OAuth state|does not match/i.test(message)) return "state_mismatch";
  if (/Token exchange/i.test(message)) return "token_exchange_failed";
  for (const [pattern, kind] of extraRules) if (pattern.test(message)) return kind;
  return "other";
}

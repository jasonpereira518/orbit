import { getAppBaseUrl } from "@/lib/app-url";
import { billedCustomerId } from "@/lib/entitlements";
import { reportError } from "@/lib/report-error";
import { getStripe } from "@/lib/stripe";
import { resolvePortalConfigurationId } from "@/lib/stripe-prices";

/**
 * Opens Stripe's hosted customer portal, where a subscriber cancels, changes card or reads
 * invoices. Orbit renders none of that itself: cancellation handled by Stripe is cancellation
 * whose webhook (`customer.subscription.updated` / `.deleted`) the existing handler already
 * turns into the right plan.
 *
 * Only an account with a running subscription gets a session, whatever plan it holds. A
 * Lifetime buyer has a Stripe customer too, but usually nothing recurring to manage — sending
 * them to a portal that shows an empty subscription list reads as a bug. The customer id always
 * comes from the caller's own settings row, never from input.
 *
 * `deps.createSession` exists so the smoke can run without Stripe.
 */

export type BillingPortalResult = { url: string } | { error: string; ref?: string | null };

export const BILLING_PORTAL_COPY = {
  noSubscription: "There’s no subscription on this account to manage",
  unavailable: "Couldn’t open billing just now — try again in a moment",
} as const;

type CreateSession = (args: {
  customer: string;
  return_url: string;
  configuration?: string;
}) => Promise<{ url: string | null }>;

export async function createBillingPortalUrl(
  userId: string,
  deps: { createSession?: CreateSession } = {}
): Promise<BillingPortalResult> {
  const customer = await billedCustomerId(userId);
  if (!customer) return { error: BILLING_PORTAL_COPY.noSubscription };

  const createSession: CreateSession =
    deps.createSession ?? ((args) => getStripe().billingPortal.sessions.create(args));
  try {
    // The pricing v2 configuration (Pro ↔ Max, downgrades at period end, never Lifetime).
    const configuration = deps.createSession ? undefined : await resolvePortalConfigurationId();
    const session = await createSession({
      customer,
      return_url: `${getAppBaseUrl()}/settings#settings-plan`,
      ...(configuration ? { configuration } : {}),
    });
    return session.url ? { url: session.url } : { error: BILLING_PORTAL_COPY.unavailable };
  } catch (err) {
    const ref = reportError(err, { where: "lib.billing-portal.session", userId, words: BILLING_PORTAL_COPY.unavailable });
    return { error: BILLING_PORTAL_COPY.unavailable, ref };
  }
}

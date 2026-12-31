"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { startSubscriptionCheckout } from "@/actions/billing";
import { InlineError } from "@/components/ui/error-card";
import { takeRef } from "@/lib/error-ref";
import { friendlyError } from "@/lib/errors";
import { planCopy } from "@/lib/plan-copy";
import type { BillingPeriod, PurchasablePlan } from "@/lib/plans/plan-config";
import { cn } from "@/lib/utils";

/**
 * Sends the buyer to Stripe Checkout for Orbit Pro or Orbit Max, billed monthly or yearly.
 *
 * The action returns a URL rather than redirecting so refusals (already subscribed, not on
 * sale yet) show right here, next to the button that caused them. A founding discount, when
 * the account has one, is applied by the action and shown by Stripe's checkout page — the
 * label always quotes the list price the card above it shows.
 */
export function SubscriptionCheckoutButton({
  plan,
  period = "monthly",
  gate,
  className,
}: {
  plan: PurchasablePlan;
  period?: BillingPeriod;
  /** The paywall that sent the buyer here (`/upgrade?gate=`), already validated by the page. Event attribution only. */
  gate?: string | null;
  className?: string;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<{ words: string; ref?: string | null; admin?: boolean } | null>(null);
  // A refusal has no `ref` at all and is only words. Anything else is a card, code or not.
  const broke = error?.ref !== undefined;
  const copy = planCopy(plan);
  const label = `Start ${copy.name.replace("Orbit ", "")} — ${copy.price[period].amount}/${period === "annual" ? "year" : "month"}`;

  return (
    <div className="space-y-2">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          setError(null);
          start(async () => {
            try {
              const result = await startSubscriptionCheckout(plan, period, gate);
              if ("url" in result) {
                // A full navigation, not router.push: the destination is Stripe's domain.
                window.location.href = result.url;
                return;
              }
              setError({ words: result.error, ref: result.ref, admin: result.admin });
            } catch (err) {
              // A dropped connection rejects the call, which would otherwise take the page down.
              const words = friendlyError(err, "Checkout didn’t open — try again");
              setError({ words, ref: takeRef(words) });
            }
          });
        }}
        className={cn(
          "flex w-full items-center justify-center gap-2 rounded-xl bg-[#eef7f4] px-4 py-3 text-sm font-medium text-[#0f2e28] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-70",
          className
        )}
      >
        {pending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
        {pending ? "Opening checkout…" : label}
      </button>
      {error && broke ? (
        // This card is dark in both themes, so the error card takes the dark theme's colors.
        <InlineError signedIn admin={error.admin} layout="center" problem={error} className="dark text-[#e8f3f1]" />
      ) : error ? (
        <p role="alert" className="text-center text-xs text-[#e8f3f1]">
          {error.words}
        </p>
      ) : null}
    </div>
  );
}

"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { startCreditPackCheckout } from "@/actions/billing";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/error-card";
import { takeRef } from "@/lib/error-ref";
import { friendlyError } from "@/lib/errors";
import { CREDIT_PACK_PRICE_LABEL } from "@/lib/stripe-config";
import { cn } from "@/lib/utils";

/**
 * "Buy a pack ($5)" — one Stripe Checkout for one pack of credits. Never automatic: the person
 * sees the price on Stripe's page and pays. The server refuses Lifetime accounts, which have no packs.
 */
export function BuyPackButton({
  size = "sm",
  variant = "default",
  label = `Buy a pack (${CREDIT_PACK_PRICE_LABEL})`,
}: {
  size?: "xs" | "sm" | "default";
  variant?: "default" | "outline" | "link";
  label?: string;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<{ words: string; ref?: string | null; admin?: boolean } | null>(null);
  // A refusal has no `ref` at all and is only words. Anything else is a card, code or not.
  const broke = error?.ref !== undefined;
  return (
    // The card takes a line of its own, so it doesn't sit beside its neighbours in a row.
    <div className={cn("inline-flex flex-col gap-1", broke && "w-full items-start gap-3")}>
      <Button
        size={size}
        variant={variant}
        disabled={pending}
        onClick={() => {
          // Outside the transition, which would hold the update until checkout answered.
          setError(null);
          start(async () => {
            try {
              const result = await startCreditPackCheckout();
              if ("url" in result) {
                // A full navigation: the destination is Stripe's domain.
                window.location.href = result.url;
                return;
              }
              setError({ words: result.error, ref: result.ref, admin: result.admin });
            } catch (err) {
              const words = friendlyError(err, "Checkout didn’t open — try again");
              setError({ words, ref: takeRef(words) });
            }
          });
        }}
      >
        {pending && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
        {pending ? "Opening checkout…" : label}
      </Button>
      {error && broke ? (
        // The color is set here because this can sit in a line of muted text.
        <InlineError signedIn admin={error.admin} problem={error} className="text-foreground" />
      ) : error ? (
        <span role="alert" className="text-xs text-destructive">
          {error.words}
        </span>
      ) : null}
    </div>
  );
}

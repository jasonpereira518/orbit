"use client";

import { formatDay } from "@/lib/dates";
import { useEffect, useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import {
  cancelSubscription,
  getSubscriptionOverview,
  resumeSubscription,
  startPlanSwitch,
  type SubscriptionOverview,
} from "@/actions/billing";
import { answerSurvey } from "@/actions/surveys";
import { ManageBillingButton } from "@/components/settings/manage-billing-button";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { friendlyError } from "@/lib/errors";
import { plainErrorRead } from "@/lib/plain-error";
import { toast } from "@/lib/toast";
import { PLAN_LABELS, type PurchasablePlan } from "@/lib/plans/plan-config";
import { useViewerPlan } from "@/components/viewer-plan";
import { SURVEY_DEFINITIONS } from "@/lib/surveys";
import type { SubscriptionDetails } from "@/lib/subscription-management";

type Overview = Extract<SubscriptionOverview, { ok: true }>;
type Flow = null | "cancel";

const UNAVAILABLE = "Couldn’t reach billing just now — try again in a moment";

function money(cents: number, currency: string) {
  const whole = cents % 100 === 0;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

function day(seconds: number | null) {
  if (!seconds) return null;
  return formatDay(seconds * 1000);
}

/**
 * The subscriber's controls on the plan card: what they pay and when it renews, switching
 * between Pro and Max (on Stripe's own confirmation page, which shows the exact prorated
 * charge first), cancel, or undo a cancellation. The portal stays for card and invoices.
 *
 * Reads the subscription from Stripe on mount rather than from the page, so the settings
 * page never waits on Stripe, and so a cancellation made in the portal shows up here.
 *
 * `granted`: their plan is Lifetime or was given to them, so this subscription is only what they
 * still pay. It can be canceled and nothing else: no switch, no resume, and no plan to lose.
 */
export function SubscriptionManager({ granted }: { granted: boolean }) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [flow, setFlow] = useState<Flow>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    getSubscriptionOverview()
      .then((result) => {
        if (!live) return;
        if (result.ok) return setOverview(result);
        setLoadError(result.error);
        plainErrorRead(result);
      })
      .catch((err) => {
        if (!live) return;
        const words = friendlyError(err, UNAVAILABLE);
        setLoadError(words);
        plainErrorRead({ error: words });
      });
    return () => {
      live = false;
    };
  }, [attempt]);

  const retry = () => {
    setLoadError(null);
    setAttempt((n) => n + 1);
  };

  const applied = (subscription: SubscriptionDetails) =>
    setOverview((prev) => (prev ? { ...prev, subscription } : prev));

  if (loadError) {
    return (
      <div className="flex w-full flex-col gap-3">
        <p className="text-sm text-muted-foreground">{loadError}</p>
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" size="sm" onClick={retry}>
            Try again
          </Button>
          <ManageBillingButton />
        </div>
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="flex w-full flex-col gap-3" aria-busy="true" aria-label="Loading your subscription">
        <Skeleton className="h-4 w-64 max-w-full" />
        <div className="flex gap-3">
          <Skeleton className="h-7 w-32" />
          <Skeleton className="h-7 w-28" />
        </div>
      </div>
    );
  }

  const sub = overview.subscription;
  const other: PurchasablePlan = sub.plan === "max" ? "orbit" : "max";
  const endsOn = day(sub.periodEnd);

  return (
    <div className="flex w-full flex-col gap-3">
      <SubscriptionSummary sub={sub} />

      {sub.cancelAtPeriodEnd ? (
        <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-muted/40 p-3">
          <p className="text-sm text-muted-foreground">
            {granted ? (
              "Your subscription is canceled. Your plan stays as it is."
            ) : (
              <>
                Your subscription is canceled. You keep {PLAN_LABELS[sub.plan]}{endsOn ? ` until ${endsOn}` : " until the end of this period"},
                then the account moves to Free.
              </>
            )}
          </p>
          <div className="flex flex-wrap gap-3">
            {!granted && <ResumeButton onResumed={applied} />}
            <ManageBillingButton />
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          {!granted && <SwitchPlanButton target={other} />}
          <ManageBillingButton />
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground hover:text-destructive"
            onClick={() => setFlow("cancel")}
          >
            Cancel subscription
          </Button>
        </div>
      )}

      <CancelDialog
        open={flow === "cancel"}
        onOpenChange={(open) => setFlow(open ? "cancel" : null)}
        endsOn={endsOn}
        planLabel={PLAN_LABELS[sub.plan]}
        granted={granted}
        onCanceled={applied}
      />
    </div>
  );
}

function SubscriptionSummary({ sub }: { sub: SubscriptionDetails }) {
  const price =
    sub.amountCents !== null
      ? `${money(sub.amountCents, sub.currency)} ${sub.period === "annual" ? "per year" : "per month"}`
      : null;
  const date = day(sub.periodEnd);
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      <dt className="text-muted-foreground">Plan</dt>
      <dd className="text-ink">{PLAN_LABELS[sub.plan]}</dd>
      <dt className="text-muted-foreground">Billing</dt>
      <dd className="text-ink">
        {sub.period === "annual" ? "Annual" : "Monthly"}
        {price && <span className="text-muted-foreground"> · {price}</span>}
      </dd>
      {date && (
        <>
          <dt className="text-muted-foreground">{sub.cancelAtPeriodEnd ? "Ends" : "Renews"}</dt>
          <dd className="text-ink">{date}</dd>
        </>
      )}
      {sub.status === "past_due" && (
        <>
          <dt className="text-muted-foreground">Payment</dt>
          <dd className="text-destructive">Last payment didn’t go through — update your card under Manage billing</dd>
        </>
      )}
    </dl>
  );
}

/**
 * Pro → Max is immediate and prorated; Max → Pro takes effect at the end of the period. Both
 * are decided by the portal configuration and shown on Stripe's page before anything
 * changes, so this button only opens it.
 */
function SwitchPlanButton({ target }: { target: PurchasablePlan }) {
  const [pending, start] = useTransition();
  const label = target === "max" ? "Upgrade to Max" : "Switch to Pro";
  return (
    <Button
      size="sm"
      variant={target === "max" ? "default" : "outline"}
      disabled={pending}
      onClick={() =>
        start(async () => {
          try {
            const result = await startPlanSwitch(target);
            if ("url" in result) {
              // A full navigation: the destination is Stripe's domain.
              window.location.href = result.url;
              return;
            }
            toast.failure(result);
          } catch (err) {
            toast.error(friendlyError(err, UNAVAILABLE));
          }
        })
      }
    >
      {pending && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
      {label}
    </Button>
  );
}

function ResumeButton({ onResumed }: { onResumed: (sub: SubscriptionDetails) => void }) {
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          try {
            const result = await resumeSubscription();
            if (!result.ok) {
              toast.failure(result);
              return;
            }
            onResumed(result.subscription);
            toast.success("Your subscription will renew as usual");
          } catch (err) {
            toast.error(friendlyError(err, UNAVAILABLE));
          }
        })
      }
    >
      {pending && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
      Resume subscription
    </Button>
  );
}

function CancelDialog({
  open,
  onOpenChange,
  endsOn,
  planLabel,
  granted,
  onCanceled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  endsOn: string | null;
  planLabel: string;
  granted: boolean;
  onCanceled: (sub: SubscriptionDetails) => void;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  // Optional, one tap, never in the way of cancelling: the answer is a closed choice recorded
  // as a `survey_answered` event after the cancellation has gone through.
  const [reason, setReason] = useState<string | null>(null);
  const cancellation = SURVEY_DEFINITIONS.cancellation;
  // What Free lacks that this plan has, under the effective plan table.
  const { plan, planConfig } = useViewerPlan();
  const freeLimit = planConfig.free.contactLimit;
  const paused = [
    "Included AI",
    ...(
      [
        ["recruiters", "recruiter tracking"],
        ["meetings", "meetings"],
        ["extraConnections", "a second Google or Microsoft account"],
      ] as const
    )
      .filter(([f]) => planConfig[plan].features[f] && !planConfig.free.features[f])
      .map(([, label]) => label),
  ];
  const pausedText = paused.length > 1 ? `${paused.slice(0, -1).join(", ")} and ${paused.at(-1)}` : paused[0];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setError(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{granted ? "Cancel your subscription?" : `Cancel ${planLabel}?`}</DialogTitle>
          <DialogDescription>
            You won’t be charged again.{" "}
            {granted ? (
              "Your plan stays as it is."
            ) : (
              <>
                {planLabel} stays on {endsOn ? `until ${endsOn}` : "until the end of the period you’ve paid for"}, then your
                account moves to Free.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <ul hidden={granted} className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Every contact, note and reminder stays exactly where it is.</li>
          <li>
            {freeLimit === null
              ? "Free keeps adding new contacts."
              : `Free adds new contacts up to ${freeLimit.toLocaleString("en-US")}.`}{" "}
            {pausedText} {paused.length > 1 ? "pause" : "pauses"} until you upgrade again.
          </li>
          <li>Credits from packs you bought are kept, frozen, and come back when you resubscribe.</li>
          <li>You can change your mind any time before then.</li>
        </ul>
        <fieldset className="space-y-1.5 border-t border-border/60 pt-3">
          <legend className="text-sm font-medium">{cancellation.question}</legend>
          <p className="text-xs text-muted-foreground">Optional. It tells us what to fix.</p>
          <div className="flex flex-wrap gap-1.5 pt-1">
            {cancellation.options.map((option) => (
              <label
                key={option.id}
                className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs transition-colors duration-fast ${
                  reason === option.id ? "border-primary bg-primary/10" : "border-border/70 hover:bg-muted"
                }`}
              >
                <input
                  type="radio"
                  name="cancel-reason"
                  value={option.id}
                  checked={reason === option.id}
                  onChange={() => setReason(option.id)}
                  className="sr-only"
                />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="ghost" size="sm" disabled={pending} onClick={() => onOpenChange(false)}>
            {granted ? "Keep subscription" : `Keep ${planLabel}`}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={pending}
            onClick={() =>
              start(async () => {
                setError(null);
                try {
                  const result = await cancelSubscription();
                  if (!result.ok) {
                    setError(result.error);
                    plainErrorRead(result);
                    return;
                  }
                  if (reason) void answerSurvey("cancellation", reason);
                  onCanceled(result.subscription);
                  onOpenChange(false);
                  toast.success(
                    endsOn && !granted
                      ? `Subscription canceled — ${planLabel} stays on until ${endsOn}`
                      : "Subscription canceled"
                  );
                } catch (err) {
                  const words = friendlyError(err, UNAVAILABLE);
                  setError(words);
                  plainErrorRead({ error: words });
                }
              })
            }
          >
            {pending && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
            Cancel subscription
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

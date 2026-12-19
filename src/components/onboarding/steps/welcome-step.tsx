"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, Clock } from "lucide-react";
import { OrbitArt, type OrbitArtName } from "@/components/brand/orbit-art";
import { OnboardingMark } from "@/components/onboarding/onboarding-mark";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  CARD,
  RecommendedTag,
  Stagger,
  StaggerItem,
} from "@/components/onboarding/onboarding-ui";
import { pathSummary, type OnboardingPath, type StepFacts } from "@/lib/onboarding-steps";
import { cn } from "@/lib/utils";

/**
 * The first screen: the mark, one sentence, the choice of path, and consent when Clerk did not
 * record one. The guided tour is the primary card on purpose — it is the one that teaches the
 * real pages — and quick setup is the honest short route beside it. Each card says how long
 * it takes: the tour itself is three minutes, plus About you and accounts.
 *
 * Consent sits above the cards and the buttons stay live: pressing one before ticking says
 * so and moves focus to the box, rather than a greyed button that says nothing.
 */
export function WelcomeStep({
  needsTerms,
  pending,
  facts,
  onChoose,
}: {
  needsTerms: boolean;
  pending: boolean;
  facts: StepFacts;
  onChoose: (path: OnboardingPath) => void;
}) {
  const [agreed, setAgreed] = useState(false);
  const [nudged, setNudged] = useState(false);
  const consentRef = useRef<HTMLElement>(null);
  const choose = (path: OnboardingPath) => {
    if (needsTerms && !agreed) {
      setNudged(true);
      consentRef.current?.focus();
      return;
    }
    onChoose(path);
  };

  return (
    <Stagger className="mx-auto flex w-full max-w-3xl flex-col items-center text-center">
      <StaggerItem className="mb-3">
        <OnboardingMark size={68} />
      </StaggerItem>

      <StaggerItem>
        <h1 className="font-[family-name:var(--font-display)] text-4xl tracking-tight text-ink text-balance sm:text-5xl">
          Welcome to Orbit
        </h1>
      </StaggerItem>
      <StaggerItem>
        <p className="mt-2 max-w-md text-sm text-muted-foreground text-pretty sm:text-[0.9375rem]">
          Orbit remembers the people you meet and tells you when to reach back out. Pick how you’d
          like to start.
        </p>
      </StaggerItem>

      {needsTerms && (
        <StaggerItem className="mt-5 w-full max-w-lg">
          {/* Only "I agree" is the label: the links beside it open the documents, and a click
              on the sentence around them should not land on one by accident. */}
          <p className="flex min-h-9 flex-wrap items-center justify-center gap-x-1.5 text-[0.8125rem] text-muted-foreground">
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-foreground">
              <Checkbox
                ref={consentRef}
                checked={agreed}
                onCheckedChange={(checked) => {
                  setAgreed(checked === true);
                  if (checked === true) setNudged(false);
                }}
                aria-label="I agree to the Terms of Service and Privacy Policy"
                aria-invalid={nudged || undefined}
                aria-describedby={nudged ? "welcome-consent-nudge" : undefined}
              />
              I agree
            </label>
            <span>
              to Orbit’s{" "}
              <Link href="/terms" target="_blank" className="text-primary underline underline-offset-4">
                Terms of Service
              </Link>{" "}
              and{" "}
              <Link href="/privacy" target="_blank" className="text-primary underline underline-offset-4">
                Privacy Policy
              </Link>
              .
            </span>
          </p>
          <p id="welcome-consent-nudge" aria-live="polite" className="min-h-5 text-xs text-destructive">
            {nudged ? "Tick to agree first" : ""}
          </p>
        </StaggerItem>
      )}

      <Stagger as="ul" className="mt-4 grid w-full gap-3 text-left sm:grid-cols-2">
        <StaggerItem as="li">
          <PathCard
            primary
            art="telescope"
            title="Guided tour"
            time="About 5 minutes."
            body={pathSummary("tour", facts)}
            action="Start the tour"
            disabled={pending}
            onClick={() => choose("tour")}
          />
        </StaggerItem>
        <StaggerItem as="li">
          <PathCard
            art="rocket"
            title="Quick setup"
            time="About 2 minutes."
            body={pathSummary("quick", facts)}
            action="Set up quickly"
            disabled={pending}
            onClick={() => choose("quick")}
          />
        </StaggerItem>
      </Stagger>
    </Stagger>
  );
}

function PathCard({
  primary,
  art,
  title,
  body,
  time,
  action,
  disabled,
  onClick,
}: {
  primary?: boolean;
  art: OrbitArtName;
  title: string;
  body: string;
  time: string;
  action: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <div
      className={cn(
        CARD,
        "flex h-full flex-col gap-4 p-4 sm:p-5",
        primary && "border-primary shadow-[0_8px_20px_-10px] shadow-primary/30",
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <OrbitArt name={art} size={48} />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-ink">{title}</h2>
            {primary && <RecommendedTag />}
          </div>
          <p className="text-[0.8125rem] leading-snug text-muted-foreground">{body}</p>
          <p className="flex items-center gap-1.5 text-xs font-medium text-ink">
            <Clock className="size-3.5 text-gold" aria-hidden />
            {time}
          </p>
        </div>
      </div>
      <Button
        type="button"
        size="lg"
        variant={primary ? "default" : "outline"}
        className="mt-auto h-10 w-full text-sm"
        disabled={disabled}
        onClick={onClick}
      >
        {action}
        <ArrowRight className="size-4" aria-hidden />
      </Button>
    </div>
  );
}

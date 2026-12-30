import Link from "next/link";
import { Pause, Play } from "lucide-react";
import { OrbitArt, type OrbitArtName } from "@/components/brand/orbit-art";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { UnlocksWith } from "@/components/locked-feature";
import { comingSoonUnlockPlans } from "@/lib/surfaces";
import type { Plan, PlanConfig } from "@/lib/plans/plan-config";

/**
 * What renders in place of a page that is announced but not released (`comingSoon` in
 * `src/lib/surfaces.ts`).
 *
 * The third "you can't use this" screen, and separate from the other two for the reason
 * `SurfaceUnavailable` gives: `LockedFeature` sells, `SurfaceUnavailable` apologises, and
 * this one promises. It has no action to offer either, so it is allowed to be a picture.
 *
 * The picture is the feature's space object (`OrbitArt`), with hazard tape strung across the
 * front. Server-rendered with CSS loops, no client JS — so it paints with the document and
 * keeps moving in a tab that is starved of animation frames.
 */

type Feature = { art: OrbitArtName; teaser: string };

/** Keyed by surface key. A page marked coming-soon without an entry gets the fallback. */
const FEATURES: Record<string, Feature> = {
  "page.find": {
    art: "telescope",
    teaser:
      "Brief anyone outside your network from the public web — who they are, where they've worked, what to bring up — and save them straight into Orbit.",
  },
  "page.radar": {
    art: "dish",
    teaser:
      "A short list, every morning, of who to reach out to and why, so the people who matter never go quiet. We're still tuning the instruments.",
  },
  "page.events": {
    art: "cluster",
    teaser:
      "One place for the conferences, meetups and dinners where you meet people, and who you spoke to at each. We're still bolting it together.",
  },
  "page.outreach": {
    art: "comet",
    teaser:
      "Campaigns that help you reach the right people at the right moment, in your own voice. It's still in the dry dock.",
  },
};

const FALLBACK: Feature = {
  art: "rocket",
  teaser: "We're still building this part of Orbit. It will open here when it's ready.",
};

const TAPE_PHRASES = ["Under construction", "Coming soon", "Under construction", "Coming soon"];

function HazardTape() {
  // Two identical halves: the track slides left by exactly one of them and loops unseen.
  const half = (hidden: boolean) => (
    <div className="flex shrink-0 items-center" aria-hidden={hidden || undefined}>
      {TAPE_PHRASES.map((phrase, i) => (
        <span key={i} className="flex items-center">
          <span className="px-5 text-2xs font-semibold tracking-[0.22em] whitespace-nowrap uppercase">
            {phrase}
          </span>
          <span className="h-7 w-14 bg-[repeating-linear-gradient(135deg,#1a1406_0_7px,transparent_7px_14px)]" />
        </span>
      ))}
    </div>
  );
  return (
    <div aria-hidden="true" className="pointer-events-none relative mt-3 h-14 md:-mt-12">
      <div className="absolute top-1/2 -right-10 -left-10 -translate-y-1/2 -rotate-3 overflow-hidden bg-[#f2c14e] text-[#1a1406] shadow-md md:-rotate-2">
        <div className="coming-soon-marquee flex w-max">
          {half(false)}
          {half(true)}
        </div>
      </div>
    </div>
  );
}

/**
 * SC 2.2.2: the tape and the space object loop for as long as the page is open, so anyone can
 * stop them, reduced-motion setting or not. A native checkbox and `:has()` rather than
 * state, so the scene stays server-rendered with no client JS; checking it pauses every
 * animation in the card where it stands.
 */
function MotionPauseToggle() {
  return (
    <label
      title="Pause animation"
      className="group/pause absolute top-3 right-3 z-10 grid size-8 cursor-pointer place-items-center rounded-full border border-border/70 bg-card/80 text-muted-foreground transition-colors duration-fast hover:text-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring"
    >
      <input type="checkbox" data-motion-pause className="sr-only" aria-label="Pause animation" />
      <Pause className="size-3.5 group-has-checked/pause:hidden" aria-hidden />
      <Play className="hidden size-3.5 group-has-checked/pause:block" aria-hidden />
    </label>
  );
}

export function ComingSoon({
  surfaceKey,
  label,
  config,
}: {
  surfaceKey: string;
  label: string;
  /** The effective plan table (`getEffectivePlanConfig()`), so "Unlocks with" follows an admin's plan rules. */
  config?: Record<Plan, PlanConfig>;
}) {
  const feature = FEATURES[surfaceKey] ?? FALLBACK;
  return (
    <div className="flex min-h-[calc(100dvh-16.5rem)] min-w-0 flex-col justify-center md:min-h-[calc(100dvh-11rem)]">
      <div className="relative overflow-hidden rounded-3xl border border-border/70 bg-card/50 [&:has([data-motion-pause]:checked)_*]:[animation-play-state:paused]">
        <MotionPauseToggle />
        <div className="flex min-w-0 flex-col items-center gap-2 px-6 pt-6 md:flex-row md:justify-center md:gap-10 md:px-10 md:pt-8">
          <div className="reveal-mount">
            <OrbitArt name={feature.art} size={160} className="my-8 md:my-12" />
          </div>
          <div
            className="reveal-mount min-w-0 max-w-sm space-y-3 text-center md:pb-16 md:text-left"
            style={{ "--reveal-delay": "80ms" } as React.CSSProperties}
          >
            <h1 className="font-[family-name:var(--font-display)] text-ink">
              <span className="block font-sans text-xs font-medium tracking-[0.2em] text-warning uppercase">
                {label}
              </span>
              <span className="mt-1 block text-4xl md:text-5xl">Coming soon</span>
            </h1>
            <p className="text-sm leading-relaxed text-muted-foreground">{feature.teaser}</p>
            <UnlocksWith plans={comingSoonUnlockPlans(surfaceKey, config)} className="justify-center md:justify-start" />
          </div>
        </div>

        <div className="reveal-mount" style={{ "--reveal-delay": "200ms" } as React.CSSProperties}>
          <HazardTape />
        </div>

        <div className="flex justify-center px-6 pt-2 pb-6">
          <Link
            href="/dashboard"
            className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
          >
            Back to dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}

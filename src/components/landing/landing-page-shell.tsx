"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import { HeroPin } from "@/components/landing/hero-pin";
import { LandingHeader } from "@/components/landing/landing-header";
import type { LandingTrailerHandle } from "@/components/landing/landing-trailer";
import { usePastHeroPin } from "@/components/landing/use-past-hero-pin";
import { OpenTrailerContext } from "@/components/landing/watch-demo-button";

export function LandingPageShell({
  clerkOn,
  demoMode = false,
  signedIn = false,
  heroCopy,
  claim,
  children,
}: {
  clerkOn: boolean;
  demoMode?: boolean;
  signedIn?: boolean;
  heroCopy: ReactNode;
  claim: ReactNode;
  children: ReactNode;
}) {
  const [heroPinEl, setHeroPinEl] = useState<HTMLElement | null>(null);
  const pastHero = usePastHeroPin(heroPinEl);
  const authProps = { clerkOn, demoMode, signedIn };

  const setHeroPinNode = useCallback((node: HTMLElement | null) => {
    setHeroPinEl(node);
  }, []);

  // The player lives in the header; the hero copy opens it through this.
  const trailerRef = useRef<LandingTrailerHandle>(null);
  const openTrailer = useCallback((trigger: HTMLElement) => {
    trailerRef.current?.open(trigger);
  }, []);

  return (
    <OpenTrailerContext value={openTrailer}>
      <LandingHeader pastHero={pastHero} trailerRef={trailerRef} {...authProps} />
      {/* One <main> for the whole page (it used to wrap the hero alone), and the skip
          link's target. */}
      {/* On phones the page ends a fade's height lower, so its last links can scroll clear of
          the fixed waitlist pill and social icons (landing-page.tsx). */}
      <main id="main-content" className="max-md:pb-[calc(5rem+env(safe-area-inset-bottom))]">
        <HeroPin ref={setHeroPinNode} heroCopy={heroCopy} claim={claim} />
        {children}
      </main>
    </OpenTrailerContext>
  );
}

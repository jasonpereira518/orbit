import { cn } from "@/lib/utils";
import { LandingAuthControls } from "@/components/landing/landing-auth-controls";
import { WatchDemoButton } from "@/components/landing/watch-demo-button";

/**
 * The hero copy block (server-rendered — it is the page's LCP and must
 * ship visible in the document). The hero pin wraps it in a scrub-driven
 * motion container; .landing-fade still owns the mount rise.
 */
export function LandingHeroCopy({
  clerkOn,
  demoMode = false,
  signedIn = false,
}: {
  clerkOn: boolean;
  demoMode?: boolean;
  signedIn?: boolean;
}) {
  return (
    <div
      // First visit in a session: the block's own fade is swapped for a three-step stagger
      // of the parts below (theme.css, `html[data-landing-intro]`).
      data-landing-hero
      className={cn(
        "landing-fade",
        // Centred while stacked (phones and portrait tablets), so the copy
        // reads as one column over the solar system; left-aligned once the
        // two sit side by side (hero-split, theme.css).
        "text-center hero-split:text-left",
        "motion-reduce:opacity-100 motion-reduce:translate-y-0"
      )}
    >
      <p data-intro-step="1" className="font-[family-name:var(--font-display)] text-[clamp(3rem,min(10vw,15svh),8rem)] leading-[0.95] tracking-tight text-white">
        Orbit
      </p>
      <h1 data-intro-step="2" className="mx-auto mt-3 max-w-xl font-[family-name:var(--font-display)] text-xl leading-snug tracking-tight text-balance text-[#e8f3f1] sm:mt-6 sm:text-2xl md:mt-8 md:text-4xl hero-split:mx-0">
        Keep your connections <span className="text-[#f8d987]">in Orbit.</span>
      </h1>
      <p data-intro-step="2" className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[#9aada8] sm:mt-4 sm:text-base md:text-lg hero-split:mx-0">
        Orbit remembers every conversation and tells you who to follow up with,
        so a good connection doesn&apos;t go cold before it becomes an
        opportunity.
      </p>
      {/* Hidden below md — the fixed header carries Sign in and Get Started at every width, and
        * on a phone tapping the logo plays the trailer. Sign in is left to the header here too:
        * three buttons don't fit the copy column on a small laptop. */}
      <div data-intro-step="3" className="mt-8 hidden flex-wrap gap-3 sm:mt-10 md:flex md:justify-center hero-split:justify-start">
        <LandingAuthControls
          clerkOn={clerkOn}
          demoMode={demoMode}
          signedIn={signedIn}
          variant="hero"
          hideSignIn
        />
        <WatchDemoButton />
      </div>
    </div>
  );
}

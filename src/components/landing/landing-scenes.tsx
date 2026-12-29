import { CometStreak } from "@/components/landing/comet-streak";
import { ConstellationFigure } from "@/components/landing/constellation-figure";
import { GlassCard } from "@/components/landing/glass-card";
import { LandingClosing } from "@/components/landing/landing-closing";
import { MarketingFooter } from "@/components/marketing/marketing-footer";
import { Reveal } from "@/components/motion/reveal";

// All narrative copy is server-rendered here so it ships in the document;
// <Reveal> only choreographs when it becomes visible.

export const KICKER = "text-xs uppercase tracking-[0.16em] text-[#f2c14e]";
export const HEADING =
  "mt-3 font-[family-name:var(--font-display)] text-[clamp(30px,4.4vw,50px)] font-normal leading-[1.15] tracking-[-0.025em] text-balance text-[#e8f3f1]";
export const BODY = "mt-4 max-w-md text-base leading-relaxed text-[#9aada8] sm:text-lg";

export function SceneConstellations() {
  return (
    <section
      aria-labelledby="groups-heading"
      className="landing-scene scene-constellations relative z-10 flex min-h-[72svh] items-center px-8 py-20 md:min-h-[min(110svh,60rem)] md:px-10 md:py-32"
    >
      {/* The menu link's target is the whole row: the figure is taller than the words. */}
      <div
        id="groups"
        className="mx-auto grid w-full max-w-6xl items-center gap-10 lg:grid-cols-[minmax(0,0.66fr)_minmax(0,1fr)] xl:grid-cols-[minmax(0,0.74fr)_minmax(0,1fr)]"
      >
        <div>
          <Reveal className="reveal-celestial">
            <p className={KICKER}>Who you know, where</p>
          </Reveal>
          <Reveal className="reveal-celestial" delay={80}>
            <h2 id="groups-heading" className={HEADING}>
              Every company on your list already has someone in it.
            </h2>
          </Reveal>
          <Reveal className="reveal-celestial" delay={160}>
            {/* The figure is decoration to assistive tech, so this carries the point. */}
            <p className={BODY}>
              Orbit groups your contacts by employer, school, and old team, so the
              company at the top of your list stops being a cold application
              and starts being a warm intro.
            </p>
          </Reveal>
        </div>
        <ConstellationFigure className="mx-auto w-full max-w-[40rem]" />
      </div>
    </section>
  );
}

export function SceneComets() {
  return (
    <section
      aria-labelledby="reminders-heading"
      className="landing-scene scene-comets relative z-10 px-8 pt-24 pb-[calc(9.5rem+28vw)] md:px-10 lg:pb-24"
    >
      <CometStreak />
      {/* relative: paints the copy over the comet layer, which comes first. */}
      <div className="relative mx-auto w-full max-w-6xl">
        <div id="reminders" className="max-w-xl">
          <Reveal className="reveal-celestial">
            <p className={KICKER}>Before it goes cold</p>
          </Reveal>
          <Reveal className="reveal-celestial" delay={80}>
            <h2 id="reminders-heading" className={HEADING}>
              That warm intro is already cooling.
            </h2>
          </Reveal>
          <Reveal className="reveal-celestial" delay={160}>
            <p className={BODY}>
              Two weeks after a great call you are a stranger again. Orbit
              watches the gap and streaks the person back across your sky while
              the referral is still on the table.
            </p>
          </Reveal>
        </div>
        <Reveal className="reveal-celestial" delay={240}>
          {/* landing-glass, not liquid-glass: liquid-glass's light variant
           * has no `.dark` ancestor to invert against on this page, so it
           * rendered as a washed-out white panel instead of a card. */}
          <GlassCard className="mt-10 max-w-sm rounded-2xl p-5">
            {/* Below md the pill drops to its own line: on a phone the name
             * block was squeezed to ~97px, wrapping the subtitle to three
             * lines beside a shrink-0 badge. */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 md:flex-nowrap md:gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#0f3d3e] text-sm font-medium text-[#e8f3f1]">
                PR
              </div>
              {/* A real basis, so on a phone the chip wraps under the text (its ml-13 lines it up)
                  instead of squeezing the name into a column a few letters wide. */}
              <div className="min-w-0 flex-1 basis-40 md:flex-initial md:basis-auto">
                <p className="text-sm font-medium text-[#e8f3f1]">
                  Priya Raman
                </p>
                <p className="text-xs text-[#9aada8]">
                  Referral call · 3 weeks ago · no follow-up sent
                </p>
              </div>
              <span className="ml-13 shrink-0 rounded-full bg-[#f2c14e]/15 px-2.5 py-1 text-xs text-[#f2c14e] md:ml-auto">
                Follow up today
              </span>
            </div>
          </GlassCard>
        </Reveal>
      </div>
    </section>
  );
}

export function SceneFinale({
  clerkOn,
  demoMode = false,
  signedIn = false,
  signUpsClosed,
}: {
  clerkOn: boolean;
  demoMode?: boolean;
  signedIn?: boolean;
  signUpsClosed?: boolean;
}) {
  return (
    <section
      aria-labelledby="cta-heading"
      className="landing-scene scene-finale relative z-10 flow-root px-6 md:px-10"
    >
      {/* Deep-space vignette: the base starfield stays put underneath, but
       * the last stretch of page (footer included) darkens toward it, so
       * reaching the bottom reads as descending further into space. Anchored
       * to a fixed pixel height off the bottom edge rather than a percentage
       * of the section — a percentage shrinks to nothing on short content,
       * which read as an abrupt cut instead of a gradual descent. On phones it
       * goes on under the page's bottom padding, which would be a lighter band. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[640px] max-md:-bottom-[calc(5rem+env(safe-area-inset-bottom))] bg-[linear-gradient(to_bottom,transparent_0%,rgba(0,2,8,0.55)_55%,#00010a_100%)]"
      />
      <LandingClosing clerkOn={clerkOn} demoMode={demoMode} signedIn={signedIn} signUpsClosed={signUpsClosed} />

      <div aria-hidden="true" className="relative z-10 mx-auto h-px w-full max-w-5xl bg-[#e8f3f1]/[0.14]" />

      {/* Rule, footer and word share the closing's column, so the page's left and right edges
       * line up from its answers to the bottom. */}
      <MarketingFooter className="max-w-5xl py-3.5" />

      {/* The stars around the headline come down to here and write "Orbit" (closing-rings.ts). It
       * holds the word's height from the start, so nothing moves when they do. Landing only: the
       * other marketing pages end on the plain footer. */}
      <div data-word aria-hidden="true" className="closing-word" />
    </section>
  );
}

"use client";

import { useEffect, useRef, useSyncExternalStore, type Ref } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useReducedMotionPreference } from "@/lib/use-prefers-reduced-motion";
import { LandingAuthControls } from "@/components/landing/landing-auth-controls";
import { LandingSectionNav } from "@/components/landing/landing-section-nav";
import { LandingTrailer, type LandingTrailerHandle } from "@/components/landing/landing-trailer";
import { useActiveLandingSection } from "@/components/landing/use-active-landing-section";
import { OrbitLogo } from "@/components/orbit-logo";
import { cn } from "@/lib/utils";

const FLUID_EASE = [0.22, 1, 0.36, 1] as const;

/** Soft settle with a hint of life — not bouncy, but not dead. */
const PILL_SPRING = {
  type: "spring" as const,
  stiffness: 340,
  damping: 30,
  mass: 0.82,
};

const GLASS_SPRING = {
  type: "spring" as const,
  stiffness: 420,
  damping: 34,
  mass: 0.75,
};

function subscribeLg(cb: () => void) {
  const mq = window.matchMedia("(min-width: 1024px)");
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

function useIsLgUp() {
  return useSyncExternalStore(
    subscribeLg,
    () => window.matchMedia("(min-width: 1024px)").matches,
    () => false
  );
}

// The two widths as CSS, for the server render. The hero state used to be
// full-bleed, which put the logo ~40px from the edge of a 2560 screen while the
// copy started ~700px in. 77rem is the 72rem content column plus its md:px-10
// gutters, so the logo lines up with the copy at every width.
const HERO_WIDTH_CSS = "min(100%, 77rem)";
const PILL_WIDTH_CSS = "min(calc(100% - 1.5rem), 72rem)";

function subscribeResize(cb: () => void) {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
}

/** "viewport px:root font px", a string so the snapshot compares by value. */
function readHeaderMetrics() {
  const root = document.documentElement;
  return `${root.clientWidth}:${parseFloat(getComputedStyle(root).fontSize)}`;
}

/**
 * The same two widths in px. Motion can't tween between two `min()` strings, so
 * with CSS values the width jumped to the pill in one frame and only the radius
 * sprang. Re-read on resize: theme.css scales the root font on screens 1600px
 * and wider, so rem moves with the window too. `null` on the server.
 */
function useHeaderWidths(): { hero: number | string; pill: number | string } {
  const metrics = useSyncExternalStore(subscribeResize, readHeaderMetrics, () => null);
  if (!metrics) return { hero: HERO_WIDTH_CSS, pill: PILL_WIDTH_CSS };
  const [viewport, rem] = metrics.split(":").map(Number);
  return {
    hero: Math.min(viewport, 77 * rem),
    pill: Math.min(viewport - 1.5 * rem, 72 * rem),
  };
}

export function LandingHeader({
  pastHero,
  clerkOn,
  demoMode = false,
  signedIn = false,
  trailerRef,
}: {
  pastHero: boolean;
  clerkOn: boolean;
  demoMode?: boolean;
  signedIn?: boolean;
  trailerRef?: Ref<LandingTrailerHandle>;
}) {
  const reduced = useReducedMotionPreference();
  const isLgUp = useIsLgUp();
  const widths = useHeaderWidths();
  const wasPastHero = useRef(pastHero);
  const enteringNav = pastHero && !wasPastHero.current;
  const showSectionNav = pastHero && isLgUp;
  const { activeId, setActiveId } = useActiveLandingSection(showSectionNav);

  useEffect(() => {
    wasPastHero.current = pastHero;
  }, [pastHero]);

  const instant = reduced ? { duration: 0 } : undefined;

  return (
    <header className="pointer-events-none fixed inset-x-0 top-0 z-50">
      <motion.div
        className="pointer-events-auto relative mx-auto overflow-hidden"
        initial={
          reduced || !enteringNav ? false : { y: -12, scale: 0.985 }
        }
        animate={{
          // Numbers, so the PILL_SPRING below actually runs (see useHeaderWidths).
          width: pastHero ? widths.pill : widths.hero,
          marginTop: pastHero ? 12 : 0,
          borderRadius: pastHero ? 22 : 0,
          y: 0,
          scale: 1,
        }}
        transition={
          instant ?? {
            width: PILL_SPRING,
            marginTop: PILL_SPRING,
            borderRadius: PILL_SPRING,
            y: PILL_SPRING,
            scale: PILL_SPRING,
          }
        }
      >
        <motion.div
          aria-hidden
          className="landing-header-glass pointer-events-none absolute inset-0 z-0"
          style={{ position: "absolute" }}
          initial={false}
          animate={{
            opacity: pastHero ? 1 : 0,
            scale: pastHero ? 1 : 0.96,
          }}
          transition={
            instant ?? {
              opacity: { duration: 0.38, ease: FLUID_EASE },
              scale: GLASS_SPRING,
            }
          }
        />

        <div
          className={cn(
            "relative z-10 flex w-full items-center",
            pastHero
              ? cn(
                  // px-5 below sm: the pill is already inset 12px by its
                  // animated width, so 12 + 20 matches the sections' 32px
                  // gutter. sm:px-5 is the same value, so this lands on
                  // 0-639px only.
                  "gap-2 px-5 py-2 sm:gap-3 sm:px-5 sm:py-2.5 md:px-6 md:py-3",
                  showSectionNav ? "justify-start" : "justify-between"
                )
              : "justify-between px-8 py-5 md:px-10"
          )}
        >
          <LandingTrailer ref={trailerRef} reducedMotion={reduced}>
            <OrbitLogo size="md" priority />
            <span
              className={cn(
                "font-[family-name:var(--font-display)] text-xl tracking-tight text-[#e8f3f1]",
                pastHero ? "hidden sm:inline" : "inline"
              )}
            >
              Orbit
            </span>
          </LandingTrailer>

          <AnimatePresence initial={false}>
            {showSectionNav ? (
              <motion.div
                key="section-nav"
                className="flex min-w-0 flex-1"
                initial={reduced ? false : { opacity: 0, y: 6, filter: "blur(4px)" }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                exit={
                  reduced
                    ? undefined
                    : { opacity: 0, y: 4, filter: "blur(4px)" }
                }
                transition={
                  instant ?? {
                    opacity: { duration: 0.32, ease: FLUID_EASE, delay: 0.08 },
                    y: GLASS_SPRING,
                    filter: { duration: 0.32, ease: FLUID_EASE, delay: 0.08 },
                  }
                }
              >
                <LandingSectionNav activeId={activeId} setActiveId={setActiveId} />
              </motion.div>
            ) : null}
          </AnimatePresence>

          <div className="shrink-0">
            <LandingAuthControls
              clerkOn={clerkOn}
              demoMode={demoMode}
              signedIn={signedIn}
              variant="header"
            />
          </div>
        </div>
      </motion.div>
    </header>
  );
}

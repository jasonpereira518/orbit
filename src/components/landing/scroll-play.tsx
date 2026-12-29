"use client";

import { useEffect, useRef, type ComponentProps } from "react";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";

const PLAY = {
  comet: () => import("@/components/landing/comet-flight").then((m) => m.flyComet),
  constellation: () => import("@/components/landing/constellation-gather").then((m) => m.gatherStars),
  earth: () => import("@/components/landing/earth-story").then((m) => m.tellEarthStory),
  closing: () => import("@/components/landing/closing-rings").then((m) => m.gatherRings),
};

/**
 * The box a landing drawing moves in with the scroll. This is the only part of one the page loads
 * up front: the page has a budget for that, so the motion comes after it. The markup inside comes
 * from the server and is the drawing at rest, which is what reduced motion and no JavaScript show.
 * The closing's stars are not in the markup, so with reduced motion its script draws them at rest.
 */
export function ScrollPlay({
  scene,
  ...props
}: { scene: keyof typeof PLAY } & Omit<ComponentProps<"div">, "ref">) {
  const box = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();
  useEffect(() => {
    const el = box.current;
    if (!el || (reduced && scene !== "closing")) return;
    let gone = false;
    let stop: (() => void) | undefined;
    void PLAY[scene]().then(
      (play) => {
        if (!gone) stop = play(el, reduced);
      },
      () => {} // not loaded: it stays at rest
    );
    return () => {
      gone = true;
      stop?.();
    };
  }, [reduced, scene]);

  return <div ref={box} {...props} />;
}

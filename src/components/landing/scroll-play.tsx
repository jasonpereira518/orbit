"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";

const PLAY = {
  comet: () => import("@/components/landing/comet-flight").then((m) => m.flyComet),
  constellation: () => import("@/components/landing/constellation-gather").then((m) => m.gatherStars),
};

/**
 * The box a landing drawing moves in with the scroll. This is the only part of one the page loads
 * up front: the page has a budget for that, so the motion comes after it. The markup inside comes
 * from the server and is the drawing at rest, which is what reduced motion and no JavaScript show.
 */
export function ScrollPlay({
  scene,
  className,
  children,
}: {
  scene: keyof typeof PLAY;
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();
  useEffect(() => {
    const el = box.current;
    if (reduced || !el) return;
    let gone = false;
    let stop: (() => void) | undefined;
    void PLAY[scene]().then(
      (play) => {
        if (!gone) stop = play(el);
      },
      () => {} // not loaded: it stays at rest
    );
    return () => {
      gone = true;
      stop?.();
    };
  }, [reduced, scene]);

  return (
    <div ref={box} aria-hidden className={className}>
      {children}
    </div>
  );
}

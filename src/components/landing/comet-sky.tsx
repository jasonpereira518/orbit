"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { usePrefersReducedMotion } from "@/lib/use-prefers-reduced-motion";

/**
 * The section-sized layer the comet flies in. The only part of the comet the page loads up front:
 * the page has a budget for that, so the flight comes after it and the markup from the server.
 */
export function CometSky({ children }: { children: ReactNode }) {
  const sky = useRef<HTMLDivElement>(null);
  const reduced = usePrefersReducedMotion();
  useEffect(() => {
    const el = sky.current;
    if (reduced || !el) return;
    let gone = false;
    let land: (() => void) | undefined;
    void import("@/components/landing/comet-flight").then(
      ({ flyComet }) => {
        if (!gone) land = flyComet(el);
      },
      () => {} // not loaded: it stays at rest
    );
    return () => {
      gone = true;
      land?.();
    };
  }, [reduced]);

  return (
    <div ref={sky} aria-hidden className="comet-sky pointer-events-none absolute inset-0 overflow-hidden">
      {children}
    </div>
  );
}

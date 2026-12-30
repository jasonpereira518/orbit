"use client";

import { Component, type ReactNode } from "react";
import { LandingSolarSystem, LandingStarfield } from "@/components/landing/landing-visuals";
import { useMediaQuery } from "@/lib/use-media-query";

/**
 * Draws nothing once its contents fail. The scenery arrives as separate downloads, and an
 * error thrown under a layout skips that segment's own error.tsx: without this, a star chunk
 * that never arrived would take the sign-in form down with it.
 */
export class SceneryBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * The landing page's stars, behind the whole page. The canvas mounts well after the form, so
 * the fade waits for it with `:has` instead of running on an empty wrapper.
 */
export function AuthSky() {
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 z-0 opacity-0 transition-opacity duration-celestial ease-house has-[canvas]:opacity-100"
    >
      <SceneryBoundary>
        <LandingStarfield />
      </SceneryBoundary>
    </div>
  );
}

/**
 * The landing page's solar system, to the left of the form from `lg` up; someone coming from
 * the landing page sees it glide across. It is mounted only when there is room, not hidden
 * with CSS: a hidden one would still download every planet.
 */
export function AuthSolarSystem() {
  const wide = useMediaQuery("(min-width: 1024px)");
  return (
    <div
      data-auth-planets
      aria-hidden
      className="pointer-events-none hidden w-full max-w-[min(100%,35rem,calc(100svh-11rem))] justify-self-start lg:order-first lg:block"
    >
      <SceneryBoundary>{wide ? <LandingSolarSystem /> : null}</SceneryBoundary>
    </div>
  );
}

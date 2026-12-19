"use client";

import { useId } from "react";
import { PlanetMarkSprite } from "@/components/brand/planet-mark-sprite";
import { cn } from "@/lib/utils";

/** The orbit's ellipse and tilt, in the -50..50 viewBox. */
const RX = 40;
const RY = 13;
const SQUASH = RY / RX;
const TILT = -20;
const MOON_R = 8.5;
/** Where reduced motion parks the moon: front right, clear of the planet's face. */
const PARK_DEG = 35;

/**
 * Chat's "the model is working" mark: a planet with one moon on a tilted orbit.
 *
 * The default tone is the rendered gas giant (`PlanetMarkSprite`, small render, 1.6s lap eased in
 * and out). Reduced motion parks its moon front-right; the global clamp lands it there too, so
 * the first render, before `usePrefersReducedMotion` knows, is covered either way.
 *
 * `tone="current"` is a flat one-colour SVG for spots on a primary fill. Its moon dips behind the
 * planet and swings back round in front, which takes two copies of the same moon on the same
 * lap: one drawn under the planet, and one over it, clipped to the orbit's near half. The lap is
 * CSS (`.orbit-mark-lap` in theme.css): a spin inside a squashed group, with a counter-spin so
 * the moon stays round. Reduced motion parks the moon at render time instead of letting the
 * clamp stop it on a random frame (it would leave it at the back, behind the planet).
 */
export function OrbitMark({
  reduceMotion,
  className,
  /**
   * "primary" (default) is the rendered planet, for the muted text this sits beside. "current"
   * draws a flat planet in `currentColor`, for a spot on a primary fill like the ask bar's send
   * button.
   */
  tone = "primary",
}: {
  reduceMotion: boolean;
  className?: string;
  tone?: "primary" | "current";
}) {
  const nearHalf = `${useId()}-near`;
  if (tone === "primary") {
    return <PlanetMarkSprite variant="sm" lapSeconds={1.6} paused={reduceMotion} className={cn("size-5", className)} />;
  }

  const moon = (
    <g transform={`scale(1 ${SQUASH})`}>
      <g className="orbit-mark-lap">
        <g transform={`translate(${RX} 0)`}>
          <g className="orbit-mark-unlap">
            <circle r={MOON_R} transform={`scale(1 ${1 / SQUASH})`} fill="var(--gold)" />
          </g>
        </g>
      </g>
    </g>
  );
  const rad = (PARK_DEG * Math.PI) / 180;

  return (
    <svg
      viewBox="-50 -50 100 100"
      aria-hidden="true"
      focusable="false"
      className={cn("size-5 shrink-0 overflow-visible", className)}
    >
      <defs>
        <clipPath id={nearHalf} clipPathUnits="userSpaceOnUse">
          <rect x={-60} y={0} width={120} height={60} />
        </clipPath>
      </defs>

      {/* Far side: the back of the orbit, and a moon the planet hides. */}
      <g transform={`rotate(${TILT})`}>
        <path
          d={`M${RX} 0A${RX} ${RY} 0 0 0 ${-RX} 0`}
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
          opacity={0.35}
        />
        {!reduceMotion && moon}
      </g>

      <circle r={21} fill="currentColor" />

      {/* Near side: the front of the orbit, and the moon passing in front of the planet. */}
      <g transform={`rotate(${TILT})`}>
        <path
          d={`M${-RX} 0A${RX} ${RY} 0 0 0 ${RX} 0`}
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
          opacity={0.5}
        />
        {reduceMotion ? (
          <circle cx={RX * Math.cos(rad)} cy={RY * Math.sin(rad)} r={MOON_R} fill="var(--gold)" />
        ) : (
          <g clipPath={`url(#${nearHalf})`}>{moon}</g>
        )}
      </g>
    </svg>
  );
}

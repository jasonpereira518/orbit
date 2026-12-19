"use client";

import { useMediaQuery } from "@/lib/use-media-query";

const QUERY = "(min-width: 1024px)";

/** Twin of the `hero-split` variant in theme.css: copy and solar system side
 * by side on any landscape window from md up. Portrait tablets stay stacked. */
export const HERO_SPLIT_QUERY = "(min-width: 768px) and (min-aspect-ratio: 1/1)";

/** Twin of the `hiw-pin` variant in theme.css: below this height the pinned
 * orbit's stage hits STAGE_MIN and its labels run under the header and off the
 * bottom, so shorter windows get the timeline instead. */
export const HIW_PIN_QUERY = "(min-width: 1024px) and (min-height: 720px)";

/**
 * Whether the viewport is at the `lg` breakpoint. Server-renders as false —
 * use it to gate client-only behaviour (pins, WebGL), never layout, or the
 * first paint will disagree with the markup.
 */
export function useIsLg() {
  return useMediaQuery(QUERY);
}

/** Same server-false caveat as useIsLg. */
export function useHeroSplit() {
  return useMediaQuery(HERO_SPLIT_QUERY);
}

/** Same server-false caveat as useIsLg. */
export function useHiwPin() {
  return useMediaQuery(HIW_PIN_QUERY);
}

"use client";

import { useMediaQuery } from "@/lib/use-media-query";

/** Twin of the `hero-split` variant in theme.css: copy and solar system side
 * by side on any landscape window from md up. Portrait tablets stay stacked. */
export const HERO_SPLIT_QUERY = "(min-width: 768px) and (min-aspect-ratio: 1/1)";

/**
 * Whether the hero is side by side. Server-renders as false: use it to gate
 * client-only behaviour, never layout, or the first paint will disagree with
 * the markup.
 */
export function useHeroSplit() {
  return useMediaQuery(HERO_SPLIT_QUERY);
}

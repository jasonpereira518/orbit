"use client";

import { useHiddenSurfaces } from "@/components/layout/hidden-surfaces";
import { COMPOSE_SURFACE_KEY } from "@/lib/surfaces";

/** False while Compose is hidden or unreleased for this viewer: every way into it hides too. */
export function useComposeLive(): boolean {
  return !useHiddenSurfaces().has(COMPOSE_SURFACE_KEY);
}

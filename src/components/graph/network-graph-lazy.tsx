"use client";

import { useEffect, useMemo, useState } from "react";
import type { GraphPayload } from "@/components/graph/graph-chart-types";
import { decodeGraphPayload, type GraphWire } from "@/lib/graph-wire";
import { predictSlowIntro } from "@/lib/graph/intro-choreography";
import { beginIntro } from "@/lib/graph/intro-signal";
import { markOpenStage } from "@/lib/graph/open-marks";
import { SMALL_SKY_QUERY } from "@/components/graph/use-small-sky";
import {
  ConstellationLoading,
  CONSTELLATION_STAGE_HEIGHT,
} from "@/components/graph/constellation-loading";
import {
  preloadConstellation,
  useNetworkGraphModule,
  useSkyLayoutReady,
} from "@/components/graph/constellation-modules";
import { prefersReducedMotion } from "@/lib/motion-preference";

/**
 * Decision two: the payload has arrived, so the layout cost is finally knowable.
 *
 * This component renders before the heavy chunk is even requested, which makes it the only
 * place in the pipeline that sees the contact count ahead of React Flow mounting that many
 * nodes. Only reachable when decision one (cold chunk, made in `ConstellationIntro`) declined,
 * because `beginIntro` is idempotent.
 *
 * Compact is excluded: the dashboard preview has no intro host above it, so a run started here
 * would have nowhere to draw. The bus refuses it anyway; this just avoids asking.
 */
function decideFromPayload(contactCount: number | null) {
  // The canvas renderer has no mount cost worth covering, and `ConstellationIntro` has
  // already suppressed the run for these devices. Asking again would be harmless but
  // misleading — this is the second of the two decision points, and both must agree.
  if (
    typeof window !== "undefined" &&
    window.matchMedia(SMALL_SKY_QUERY).matches
  ) {
    return;
  }

  const reduced =
    typeof window !== "undefined" &&
    prefersReducedMotion();
  const { warp, reason } = predictSlowIntro({
    reduced,
    chunkLoaded: true,
    contactCount,
    cores:
      typeof navigator !== "undefined"
        ? (navigator.hardwareConcurrency ?? null)
        : null,
  });
  if (warp && reason) beginIntro(reason);
}

export function NetworkGraphLazy({
  initialData = null,
  compact = false,
}: {
  /** The server action's columnar wire form (see lib/graph-wire.ts). */
  initialData?: GraphWire | null;
  compact?: boolean;
}) {
  // One decode for the session: the payload arrives once, and both the intro decision and the
  // chart should see the same objects rather than each rebuilding their own.
  const payload: GraphPayload | null = useMemo(
    () => (initialData ? decodeGraphPayload(initialData) : null),
    [initialData]
  );
  const contactCount = payload?.contacts.length ?? null;
  // In an effect, not during render — this has a side effect on the intro bus. It still lands
  // well before the phase it predicts: the dynamic import below only starts on this same
  // commit, and the layout cost it is guarding against happens after that chunk resolves.
  // `beginIntro` is idempotent, so StrictMode's double-invoke is a no-op.
  useEffect(() => {
    if (compact) return;
    if (contactCount !== null) markOpenStage("data-received");
    decideFromPayload(contactCount);
  }, [compact, contactCount]);

  // Usually already under way (see `ConstellationIntro`); this covers any other host.
  useEffect(() => preloadConstellation(), []);

  // Loaded without a Suspense boundary — see constellation-modules.ts for why that matters.
  const graph = useNetworkGraphModule();
  const layoutReady = useSkyLayoutReady(payload);
  /**
   * Once the chart has been on screen it stays mounted. A write elsewhere revalidates /graph and
   * the server hands down a new payload whose layout is not cached yet; holding the chart on that
   * swapped it for the loading panel and back, a remount that threw away the selection, filters
   * and camera. `NetworkGraph` adopts the new payload itself, laid out in slices first.
   * (State set during render, React's pattern for remembering something from a previous render.)
   */
  const [shownOnce, setShownOnce] = useState(false);
  if (graph && layoutReady && !shownOnce) setShownOnce(true);
  if (!graph || (!layoutReady && !shownOnce)) {
    return <ConstellationLoading className={CONSTELLATION_STAGE_HEIGHT} />;
  }
  return <graph.NetworkGraph initialData={payload} />;
}

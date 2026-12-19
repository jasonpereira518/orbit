import { sendClientEvent } from "@/lib/client-events";
import { OPEN_MARK_PREFIX, openStageMarked, type OpenStage } from "@/lib/graph/open-marks";
import { getIntroRun, openWasCold } from "@/lib/graph/intro-signal";
// Type-only: the schemas module carries zod, which this lazy chart chunk must not ship.
import type { CONSTELLATION_SIZES } from "@/lib/product-event-schemas";

/** `CLIENT_TIMING_CAP_MS` in product-event-schemas.ts; `smoke-constellation-open-report` pins the two. */
export const OPEN_TIMING_CAP_MS = 600_000;

/**
 * One `constellation_opened` per open of /graph, built from the stage marks in `open-marks.ts`.
 *
 * It exists because "the constellation is slow" came in as reports with no field data behind
 * them: this says, per open, how long the chart took from its data arriving to its first frame
 * and from there to interactive, on which size of screen, for roughly how many stars, whether
 * the code was cold and whether the warp intro played. Nothing identifying: sizes are buckets,
 * timings are clamped, and the server takes the user from the session.
 *
 * Only an open the page itself measured is reported: `data-received` must belong to this open
 * (the dashboard preview never marks it), so a stale mark from an earlier visit cannot pair
 * with this one's paint.
 */

type Size = (typeof CONSTELLATION_SIZES)[number];

export function constellationSizeBucket(count: number): Size {
  if (count < 100) return "lt100";
  if (count < 1000) return "lt1k";
  if (count < 5000) return "lt5k";
  return "5k_plus";
}

/** Milliseconds from `from` to `to`, rounded and clamped to what the schema admits. */
export function stageGapMs(from: number, to: number): number {
  return Math.min(OPEN_TIMING_CAP_MS, Math.max(0, Math.round(to - from)));
}

function markTime(stage: OpenStage): number | null {
  const entries = performance.getEntriesByName(OPEN_MARK_PREFIX + stage, "mark");
  return entries.length ? entries[entries.length - 1].startTime : null;
}

/** `smallViewport`: the renderer's own read of `SMALL_SKY_QUERY` (src/components, so passed in). */
export function reportConstellationOpen({
  contactCount,
  smallViewport,
}: {
  contactCount: number;
  smallViewport: boolean;
}) {
  try {
    if (typeof window === "undefined" || typeof performance?.getEntriesByName !== "function") return;
    if (!openStageMarked("data-received")) return;
    const received = markTime("data-received");
    const painted = markTime("first-paint");
    const interactive = markTime("interactive");
    if (received === null || painted === null || interactive === null) return;
    sendClientEvent("constellation_opened", {
      viewport: smallViewport ? "small" : "large",
      size: constellationSizeBucket(contactCount),
      cold: openWasCold(),
      // A run that has started at all, at any status past idle, means the warp played.
      warp: getIntroRun().status !== "idle",
      data_to_paint_ms: stageGapMs(received, painted),
      paint_to_interactive_ms: stageGapMs(painted, interactive),
    });
  } catch {
    // Telemetry never surfaces.
  }
}

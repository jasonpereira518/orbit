import type { GraphPayload } from "@/components/graph/graph-chart-types";

/**
 * Lay out `payload`'s sky in slices ahead of handing it to the chart, so the chart's render finds
 * it cached instead of computing it in one long task (see `precomputeSkyLayout`). For a payload
 * that arrives while the chart is already on screen: a focus refetch, "show all", or the server
 * re-rendering /graph after a write. Never rejects: a failed or aborted precompute only means the
 * chart lays out in render, as it always could.
 *
 * Its own module, reaching the layout through a dynamic import, rather than a helper in
 * `constellation-modules.ts`: that module lazily imports `network-graph.tsx`, the one caller, so
 * importing back from it closed a circular import (`npm run check:cycles`). The dynamic import
 * resolves to the chunk the layout slot already loads, so nothing is fetched twice.
 */
export async function prepareSkyLayout(payload: GraphPayload, signal: AbortSignal): Promise<void> {
  try {
    const layout = await import("@/lib/graph/sky-layout");
    if (signal.aborted) return;
    await layout.precomputeSkyLayout(payload, signal);
  } catch {
    // Laid out in render instead.
  }
}

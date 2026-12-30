import { markOpenStage, openStageMarked } from "@/lib/graph/open-marks";
import { reportConstellationOpen } from "@/lib/graph/open-report";

// Apart from open-marks.ts because only the renderer (a lazy chunk) needs it; the page itself
// ships the smaller half.
/**
 * Mark `first-paint` once the current frame is on screen, then `interactive` at the next idle,
 * and report the open (`constellation_opened`) the moment it is interactive. `contactCount` is
 * the stars drawn; `report: false` for a host that is not the /graph page (the dashboard preview).
 */
export function markFirstPaintThenInteractive({
  contactCount,
  smallViewport,
  report,
}: {
  contactCount: number;
  smallViewport: boolean;
  report: boolean;
}) {
  if (typeof window === "undefined" || openStageMarked("first-paint")) return;
  const interactive = () => {
    if (markOpenStage("interactive") && report) {
      reportConstellationOpen({ contactCount, smallViewport });
    }
  };
  requestAnimationFrame(() => {
    // rAF callbacks run before the frame paints; a task queued from one runs after it.
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      markOpenStage("first-paint");
      if (typeof requestIdleCallback === "function") {
        requestIdleCallback(interactive);
      } else {
        setTimeout(interactive, 0);
      }
    };
    channel.port2.postMessage(null);
  });
}

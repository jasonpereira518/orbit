"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * "Refresh now", with the run's progress filled in behind its label. A fixed minimum width keeps
 * the toolbar from shifting as the label goes from "Refresh now" to "Refreshing 42%".
 *
 * Progress is spoken from a live region beside the button, not from the button: a button can't
 * carry aria-value*. Quarter steps, so the stages don't each get announced.
 */
export function RefreshRadarButton({
  busy,
  percent,
  onClick,
}: {
  busy: boolean;
  /** 0-100; only read while `busy`. */
  percent: number;
  onClick: () => void;
}) {
  const pct = Math.min(100, Math.max(0, Math.round(percent)));
  return (
    <>
      <span role="status" className="sr-only">
        {busy ? `Refreshing Radar, ${Math.floor(pct / 25) * 25}% done` : ""}
      </span>
      <Button
        {...tourAnchor("radar.refresh")}
        type="button"
        size="sm"
        variant="outline"
        className="relative h-8 justify-center overflow-hidden px-2.5 sm:min-w-[8.5rem]"
        disabled={busy}
        aria-busy={busy}
        onClick={onClick}
      >
        {busy && (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 origin-left bg-primary/15 transition-transform duration-slow ease-house motion-reduce:transition-none"
            style={{ transform: `scaleX(${pct / 100})` }}
          />
        )}
        <RefreshCw className={busy ? "relative size-3.5 animate-spin motion-reduce:animate-none" : "relative size-3.5"} aria-hidden />
        <span className="relative tabular-nums">{busy ? `Refreshing ${pct}%` : "Refresh now"}</span>
      </Button>
    </>
  );
}

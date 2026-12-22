import type { ReactNode } from "react";
import { PlanetMarkSprite } from "@/components/brand/planet-mark-sprite";
import { cn } from "@/lib/utils";

/**
 * Orbit's loader for a wait that takes a while: reading notes, summarizing a meeting,
 * building Radar's first plan, reading an import. The planet, with one line on what is
 * happening. A wait inside a button keeps the button's spinner, and a panel waiting for its
 * rows shows `ListSkeleton` (docs/brand.md, "Loading").
 *
 * `sm` sits in a line of text; `lg` stands alone, centred. Reduced motion is the global CSS
 * clamp, which rests the moon front-right (`PlanetMarkSprite`).
 */
export function OrbitLoader({
  label,
  size = "sm",
  className,
}: {
  label: ReactNode;
  size?: "sm" | "lg";
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "text-sm text-muted-foreground",
        size === "lg" ? "flex flex-col items-center gap-3 text-center" : "flex items-center gap-2",
        className
      )}
    >
      <PlanetMarkSprite variant={size} lapSeconds={size === "lg" ? 3 : 1.6} className={size === "lg" ? "size-14" : "size-5"} />
      <span>{label}</span>
    </div>
  );
}

import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

/**
 * Each strip's frame count, and its rest frame: the moon front-right of the planet, where the
 * old SVG parked it. Printed by `scripts/brand/pack-planet-mark.ts`; update both if re-rendered.
 */
const STRIPS = {
  /** 192px frames, one linear lap starting at the ring's right end. For marks over 28px. */
  lg: { frames: 72, park: 7 },
  /** 56px frames: broader bands, bigger moon, lap eased in and out from the back. */
  sm: { frames: 40, park: 16 },
} as const;

/**
 * Orbit's planet mark: a Blender-rendered gas giant with a gold ring, its moon orbiting once per
 * `lapSeconds` (see `scripts/brand/render-planet-mark.py`). The frames sit side by side in one
 * WebP strip; CSS slides the strip one frame at a time (`planet-mark-lap` in theme.css), and
 * `.dark` swaps the strip, so only the theme in use downloads.
 *
 * The strip's own transform is the rest frame. The animation overrides it while it runs; when
 * the global reduced-motion clamp ends the animation, or `paused` leaves it off, the moon rests
 * front-right instead of wherever the lap was. Decorative: size it with `className` or `style`.
 */
export function PlanetMarkSprite({
  variant,
  lapSeconds,
  paused = false,
  className,
  style,
}: {
  variant: keyof typeof STRIPS;
  lapSeconds: number;
  paused?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const { frames, park } = STRIPS[variant];
  return (
    <span aria-hidden className={cn("inline-block shrink-0 overflow-hidden", className)} style={style}>
      <span
        className={cn("planet-mark-strip block h-full", `planet-mark-strip-${variant}`)}
        style={{
          width: `${frames * 100}%`,
          transform: `translateX(${(-park / frames) * 100}%)`,
          animation: paused ? undefined : `planet-mark-lap ${lapSeconds}s steps(${frames}) infinite`,
        }}
      />
    </span>
  );
}

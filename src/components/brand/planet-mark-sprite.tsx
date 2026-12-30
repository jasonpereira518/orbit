import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

/**
 * Orbit's planet mark: a Blender-rendered gas giant with a gold ring (see
 * `scripts/brand/render-planet-mark.py`), its moon orbiting once per `lapSeconds`.
 *
 * The planet is one still image, large enough to stay sharp when the page is zoomed. The moon is
 * a second, small image that CSS carries round the orbit (`planet-mark-lap` in theme.css): a spin
 * inside a tilted, squashed plane, with a counter-spin so the moon stays round and upright. Two
 * copies ride the same lap, one under the planet showing the orbit's far half and one over it
 * showing the near half, so the moon passes behind the planet and back across its face. Only
 * transforms animate. `.dark` swaps both images, so only the theme in use downloads.
 *
 * `sm` (28px and under) is drawn bolder and eases its lap from the back; `lg` laps evenly from
 * the ring's right end. Each element's own transform is the rest position: when the global
 * reduced-motion clamp ends the animation, or `paused` leaves it off, the moon rests front-right
 * instead of wherever the lap was. Decorative: size it with `className` or `style`.
 */
export function PlanetMarkSprite({
  variant,
  lapSeconds,
  paused = false,
  className,
  style,
}: {
  variant: "lg" | "sm";
  lapSeconds: number;
  paused?: boolean;
  className?: string;
  style?: CSSProperties;
}) {
  const moon = (
    <span className="planet-mark-arm">
      <span className="planet-mark-moon" />
    </span>
  );
  return (
    <span
      aria-hidden
      className={cn("relative inline-block shrink-0", `planet-mark-${variant}`, paused && "planet-mark-paused", className)}
      style={{ "--pm-lap": `${lapSeconds}s`, ...style } as CSSProperties}
    >
      <span className="planet-mark-plane planet-mark-far">{moon}</span>
      <span className="planet-mark-body" />
      <span className="planet-mark-plane planet-mark-near">{moon}</span>
    </span>
  );
}

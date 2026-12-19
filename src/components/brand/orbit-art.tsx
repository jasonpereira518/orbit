import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import manifest from "./orbit-art.json";
import styles from "./orbit-art.module.css";

/**
 * One of Orbit's nine rendered space objects, for picture moments: empty pages, errors, gates,
 * onboarding. Each stands for one idea (see "Space objects" in docs/brand.md).
 *
 * Like the planet mark, an object is a still body plus a few small parts rendered on their own
 * (`scripts/brand/render-space-objects.py`), placed from `orbit-art.json` and moved by CSS with
 * transform and opacity only. Every element's own style is the still pose, so the global
 * reduced-motion clamp and `paused` both leave the object at rest. Images come in as CSS
 * variables per theme and `.dark` picks one, so only the theme in use downloads. No hooks: it
 * renders in server and client components alike. Decorative, so always `aria-hidden`.
 */
export type OrbitArtName = keyof typeof manifest;

type Layer = {
  name: string;
  motion?: string;
  delay?: number;
  left?: number;
  top?: number;
  size?: number;
  origin?: number[];
  under?: boolean;
  drift?: number[];
  roll?: number;
  squash?: number;
};

/** Loop lengths in seconds, as set in orbit-art.module.css: a delay is placed within its loop. */
const LOOP: Record<string, number> = { twinkle: 6, breathe: 6, drift: 6, pulse: 3, flicker: 1.4, blink: 2.4, flare: 7 };

const pct = (n = 0) => `${n}%`;

export function OrbitArt({
  name,
  size,
  tone = "auto",
  paused = false,
  className,
}: {
  name: OrbitArtName;
  /** Rendered width and height in px; above 72 the 1024px renders are used. */
  size: number;
  /** "dark" keeps the dark palette on a light page, for always-navy surfaces like the waitlist. */
  tone?: "auto" | "dark";
  paused?: boolean;
  className?: string;
}) {
  const { root, layers } = manifest[name] as { root: string | null; layers: Layer[] };
  const res = size > 72 ? "lg" : "md";
  const img = (layer: string) => {
    const file = (theme: string) => `url("/brand/art/${name}-${layer}-${theme}-${res}.webp")`;
    return { "--oa-light": file(tone === "dark" ? "dark" : "light"), "--oa-dark": file("dark") } as CSSProperties;
  };

  let body: ReactNode = null;
  const under: ReactNode[] = [];
  const over: ReactNode[] = [];
  for (const l of layers) {
    if (l.name === "body") {
      body = <span key="body" className={styles.img} style={img("body")} />;
      continue;
    }
    const box: CSSProperties = { left: pct(l.left), top: pct(l.top), width: pct(l.size), height: pct(l.size) };
    if (l.motion === "disc") {
      // The disc turns inside its tilted, squashed plane; its far half sits behind the body, its near half in front.
      const plane = (half: "far" | "near") => (
        <span key={`${l.name}-${half}`} className={cn(styles.plane, styles[half])} style={{ ...box, transform: `rotate(${l.roll}deg) scaleY(${l.squash})` }}>
          <span className={cn(styles.img, styles.disc)} style={img(l.name)} />
        </span>
      );
      under.push(plane("far"));
      over.push(plane("near"));
      continue;
    }
    const loop = LOOP[l.motion ?? ""] ?? 6;
    const part = (
      <span
        key={l.name}
        className={cn(styles.layer, l.motion && styles[l.motion])}
        style={{
          ...box,
          ...img(l.name),
          ...(l.origin && { transformOrigin: `${l.origin[0]}% ${l.origin[1]}%` }),
          ...(l.drift && { "--dx": pct(l.drift[0]), "--dy": pct(l.drift[1]) }),
          // Negative, so the loop is already under way on the first frame rather than waiting.
          ...(l.delay && { animationDelay: `${l.delay - loop}s` }),
        }}
      />
    );
    (l.under ? under : over).push(part);
  }

  return (
    <span aria-hidden className={cn(styles.art, paused && styles.paused, className)} style={{ width: size, height: size }}>
      <span className={cn(styles.root, root && styles[root])}>
        {under}
        {body}
        {over}
      </span>
    </span>
  );
}

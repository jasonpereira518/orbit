/** How a city's light and the stars are drawn: the same on the Earth and in the picture of it to share. */
import { sunHeight } from "@/lib/earth/sun";
import type { LatLon } from "@/lib/earth/earth-types";

type Brush = CanvasRenderingContext2D;
export const EARTH_DARK = "#03060d";
export const HEADLINE_GOLD = "#f8d987";
export const COUNT_GOLD = "#f2c14e";

/** A light on screen. `lit` is how far on it is, `day` how high the sun is there, both 0 to 1. */
export type Lit = { light: { core: number }; x: number; y: number; lit: number; day: number };
export type LightArt = { glow: HTMLCanvasElement; shade: HTMLCanvasElement };

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const coreOf = (count: number) => Math.min(9, 1.9 + Math.sqrt(count) * 0.92);
export const dayAt = (sun: LatLon, at: LatLon) => clamp01((sunHeight(sun, at) + 0.09) / 0.31);
/** How close the painter should take this zoom to be: 0 in orbit, 1 right down over a city. */
export const closeAt = (zoom: number) => Math.min(1, Math.max(0.12, (zoom - 0.8) / 2.2));

/** A soft round light, drawn once and stamped: a gradient per city per frame is not affordable. */
function stamp(stops: [number, string][]): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [at, color] of stops) g.addColorStop(at, color);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return c;
}
export const lightArt = (): LightArt => ({
  glow: stamp([[0, "rgba(255,206,110,.75)"], [0.22, "rgba(246,178,70,.34)"], [0.55, "rgba(226,140,40,.09)"], [1, "rgba(200,110,20,0)"]]),
  // On a sunlit coast gold needs something dark behind it.
  shade: stamp([[0, "rgba(4,9,20,.66)"], [0.45, "rgba(4,9,20,.36)"], [1, "rgba(4,9,20,0)"]]),
});

function disc(ctx: Brush, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, 7);
  ctx.fill();
}
/** A gold bead: a thin dark rim, gold, a paler dome and a bright middle. Shapes, so it is sharp at any size. */
export function drawBead(ctx: Brush, x: number, y: number, r: number) {
  disc(ctx, x, y, r + Math.min(1.3, r * 0.5), "rgba(7,11,22,.6)");
  disc(ctx, x, y, r, "#f0b542");
  disc(ctx, x, y - r * 0.06, r * 0.82, "#ffd987");
  disc(ctx, x, y - r * 0.06, r * 0.46, "#fffaf0");
}

/** All of them, fullest first and so on top. `crowd` and `size` are how big: for how many there are, and for how close you are. */
export function drawLit(ctx: Brush, { glow, shade }: LightArt, seen: Lit[], crowd: number, size: number) {
  for (const { light, x, y, lit, day } of seen) {
    if (day === 0) continue;
    const r = light.core * size * 4.4;
    ctx.globalAlpha = lit * day;
    ctx.drawImage(shade, x - r, y - r, r * 2, r * 2);
  }
  ctx.globalCompositeOperation = "lighter";
  for (let i = seen.length - 1; i >= 0; i--) {
    const { light, x, y, lit, day } = seen[i];
    const r = light.core * size;
    ctx.globalAlpha = lit * Math.sqrt(crowd) * (1 - 0.3 * day);
    ctx.drawImage(glow, x - r * 6.5, y - r * 6.5, r * 13, r * 13);
  }
  ctx.globalCompositeOperation = "source-over";
  for (let i = seen.length - 1; i >= 0; i--) {
    const { light, x, y, lit } = seen[i];
    ctx.globalAlpha = lit;
    drawBead(ctx, x, y, Math.max(2.6 * crowd, light.core * size * 1.02));
  }
  ctx.globalAlpha = 1;
}

export function drawStars(ctx: Brush, w: number, h: number) {
  ctx.fillStyle = "#e8eefc";
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < (w * h) / 5200; i++) {
    ctx.globalAlpha = 0.18 + 0.5 * rnd() ** 3;
    const r = 0.35 + 0.55 * rnd() ** 2;
    ctx.beginPath();
    ctx.arc(rnd() * w, rnd() * h, r, 0, 7);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

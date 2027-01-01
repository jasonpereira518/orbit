import { glowAcross } from "@/lib/graph/sky-stars";
import type { StarVisual } from "@/lib/graph/star-style";
import { withAlpha } from "@/lib/school-color";

const SPRITE_PX = 128;
const sprites = new Map<string, { canvas: HTMLCanvasElement; halo: number } | null>();

/**
 * One DOM star, baked: `ContactNode`'s halo span and disc, gradient for gradient.
 *
 * Not the phone renderer's `starSprite`: that one approximates the star (its body fades out at
 * 78% of the radius, where the DOM's `circle at 35% 30%` gradient runs to the far corner and
 * stays nearly opaque), and side by side with DOM stars a canvas star read smaller and dimmer.
 * Keyed by the handful of score tiers × cluster colours × emphasis states a sky has.
 */
export function starPicture(v: StarVisual) {
  // As `ContactNode` sizes them, in node units before the zoom relief.
  const halo = glowAcross(v);
  const key = `${v.fill}|${v.core}|${v.spotlightBoost}|${v.alphaScale}|${v.disc}|${halo}`;
  const hit = sprites.get(key);
  if (hit !== undefined) return hit;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SPRITE_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    sprites.set(key, null);
    return null;
  }
  const c = SPRITE_PX / 2;
  const haloCore = Math.round((v.disc / halo) * 100) / 100;
  const glow = ctx.createRadialGradient(c, c, 0, c, c, c);
  glow.addColorStop(haloCore, withAlpha(v.fill, 0.32 * v.spotlightBoost * v.alphaScale));
  glow.addColorStop(Math.min(0.92, haloCore + 0.3), withAlpha(v.fill, 0.1 * v.alphaScale));
  glow.addColorStop(1, withAlpha(v.fill, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
  // `radial-gradient(circle at 35% 30%, #fff 0%, core 50%, transparent 78%)` on a round disc:
  // the default size is the farthest corner of the disc's box.
  const d = (v.disc / halo) * SPRITE_PX;
  const left = c - d / 2;
  const top = c - d / 2;
  const body = ctx.createRadialGradient(
    left + 0.35 * d,
    top + 0.3 * d,
    0,
    left + 0.35 * d,
    top + 0.3 * d,
    d * Math.hypot(0.65, 0.7)
  );
  body.addColorStop(0, "#ffffff");
  body.addColorStop(0.5, v.core);
  body.addColorStop(0.78, withAlpha(v.core, 0));
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(c, c, d / 2, 0, Math.PI * 2);
  ctx.fill();
  const sprite = { canvas, halo };
  sprites.set(key, sprite);
  return sprite;
}

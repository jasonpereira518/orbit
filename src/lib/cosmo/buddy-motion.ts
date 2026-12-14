/**
 * How Cosmo's buddy cursor moves. Pure maths, no DOM: the arc it flies to a control and back,
 * and the spring that trails it behind the mouse. The numbers follow Clicky's open-source
 * overlay (MIT), which is the feel Jason asked for (Nov 27): tune them here.
 */
export type Point = { x: number; y: number };

/** Where the buddy rides relative to the real mouse: below and right, off what you're about to click. */
export const FOLLOW_OFFSET: Point = { x: 35, y: 25 };
/** The trailing spring: about a 0.2s response at 0.6 damping. */
export const FOLLOW_STIFFNESS = 987;
export const FOLLOW_DAMPING = 38;
/** Degrees. At rest the tip points up and to the left, like a cursor. */
export const REST_ANGLE = -35;
/** How far it leans into its travel while trailing the mouse, degrees. */
export const MAX_LEAN = 12;

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

/** Longer trips take longer, within 0.6s to 1.4s. */
export const flightSeconds = (distance: number) => clamp(distance / 800, 0.6, 1.4);
/** The arc lifts a fifth of the trip, 80px at most. */
export const arcHeight = (distance: number) => Math.min(distance * 0.2, 80);

export type FlightFrame = Point & { angle: number; scale: number };

/**
 * One frame of a flight from `from` to `to` at linear progress `p` (0 to 1): eased along a
 * lifted arc, tip first, swelling to 1.3x halfway and landing exactly on `to`. `to` may move
 * between frames (a page scrolling the control into view); the arc bends to follow it.
 */
export function flightFrame(from: Point, to: Point, p: number): FlightFrame {
  const linear = clamp(p, 0, 1);
  const t = linear * linear * (3 - 2 * linear);
  const u = 1 - t;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const cx = from.x + dx / 2;
  const cy = from.y + dy / 2 - arcHeight(Math.hypot(dx, dy));
  const tx = 2 * u * (cx - from.x) + 2 * t * (to.x - cx);
  const ty = 2 * u * (cy - from.y) + 2 * t * (to.y - cy);
  return {
    x: u * u * from.x + 2 * u * t * cx + t * t * to.x,
    y: u * u * from.y + 2 * u * t * cy + t * t * to.y,
    // The shape's tip points up at 0 degrees, so heading is the tangent plus a quarter turn.
    angle: tx === 0 && ty === 0 ? REST_ANGLE : (Math.atan2(ty, tx) * 180) / Math.PI + 90,
    scale: 1 + Math.sin(linear * Math.PI) * 0.3,
  };
}

/**
 * One step of the trailing spring on one axis: the new [position, velocity]. `dt` is in
 * seconds and capped, so a dropped frame (a background tab coming back) cannot throw it.
 */
export function springStep(pos: number, vel: number, target: number, dt: number): [number, number] {
  const step = Math.min(dt, 1 / 30);
  const next = vel + (-FOLLOW_STIFFNESS * (pos - target) - FOLLOW_DAMPING * vel) * step;
  return [pos + next * step, next];
}

/** The lean for a sideways speed in px/s. */
export const lean = (vx: number) => clamp(vx * 0.02, -MAX_LEAN, MAX_LEAN);

/** Ease `angle` toward `target` the short way round; `dt` in seconds. */
export function turnToward(angle: number, target: number, dt: number): number {
  const diff = ((((target - angle + 180) % 360) + 360) % 360) - 180;
  return angle + diff * Math.min(1, dt * 14);
}

/** The press before Cosmo's own click: down to 0.86 and back, over `PRESS_MS`. */
export const PRESS_MS = 320;
export function pressScale(elapsedMs: number): number {
  if (elapsedMs <= 0 || elapsedMs >= PRESS_MS) return 1;
  const p = elapsedMs / PRESS_MS;
  return p < 0.4 ? 1 - 0.14 * (p / 0.4) : 0.86 + 0.14 * ((p - 0.4) / 0.6);
}

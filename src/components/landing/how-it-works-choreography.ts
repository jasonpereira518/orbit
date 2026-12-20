/**
 * Beat map for the "From a conversation to a callback" pin.
 *
 * Both writers import from here: the DOM (ring, sun, arc, node markers,
 * labels) via motion values in landing-how-it-works.tsx, and the WebGL globe
 * via its own rAF in earth-globe.tsx. Neither derives geometry on its own —
 * if they did, the sphere would drift off the dashed line the first time a
 * beat is retimed.
 *
 * Progress `p` is the pin wrapper's scrollYProgress under
 * offset ["start start", "end end"].
 */

import { scrub01 } from "@/lib/motion";

/** Pin wrapper height. ~2.6 viewports of scrub once the sticky frame's own
 * 100svh is subtracted. Was 500 (3.6 viewports), which held the reader in
 * the pin long after the loop had read — the beats below are fractions of
 * this, so they all tighten together and keep their relative timing. */
export const PIN_SVH = 360;

export const BEATS = {
  /** Earth shrinks and travels centre → 12 o'clock. */
  pullBack: [0.08, 0.26],
  /** Ring, sun and caption fade in — as a complete circle, no draw-on. */
  sceneIn: [0.1, 0.24],
  /** Step 01 lights at the top node, before the orbit starts moving. */
  step0: [0.24, 0.32],
  /** θ sweeps 0 → 360° clockwise from 12 o'clock. The window is narrower
   * than it was, but PIN_SVH grew to match — the orbit covers the same
   * scroll distance and the difference all goes to the zoom. */
  orbit: [0.28, 0.78],
  /** Earth returns to centre and grows to fill the frame. Twice the runway
   * it used to have: the approach is the moment the whole scene builds to,
   * and rushing it undercut the arrival. */
  zoomIn: [0.78, 0.92],
  /** …then lifts, easing back a little as it goes. It has to travel most of
   * its own radius before its lower limb clears the bottom of the frame —
   * that curve is the whole point of the exit, so the rise is generous and
   * the pin releases with it already in view. */
  riseOut: [0.92, 1],
  /** Everything except Earth clears out. */
  sceneOut: [0.78, 0.86],
} as const satisfies Record<string, readonly [number, number]>;

/*
 * Every px constant below is a design px: it is multiplied by the root font
 * size / 16 (`rootUnit()`, `Geom.unit`), because big screens scale the whole
 * landing up through the root font size (theme.css, `.landing-root`). At the
 * default 16px root the unit is 1 and nothing changes.
 */

/** Widest the ring stage is ever drawn. */
export const STAGE_MAX = 760;
/** Floor for the stage. The pin only runs from 720px tall (HIW_PIN_QUERY in
 * use-is-lg.ts), which is just above where it starts to bind; below that the
 * timeline replaces the ring rather than the bottom label clipping. */
export const STAGE_MIN = 280;
/** Ring radius as a fraction of the stage — matches the dashed border's
 * inset-[6%], whose radius is 44% of the box. */
export const RING_RATIO = 0.44;
/** Earth's radius on the ring, as a fraction of the stage. Sized against the
 * 78px sun at the centre — much smaller and it stops reading as a body. */
export const EARTH_RATIO = 0.065;
/** Label box, and its clearance from the edge of Earth's path. */
export const LABEL_W = 230;
export const LABEL_H = 100;
export const LABEL_GAP = 22;
/** The fixed header pill floats over the top of the pin — the composition
 * has to centre below it, not in the raw frame, or the 12 o'clock label
 * lands underneath it. */
export const HEADER_CLEARANCE = 100;
/** Breathing room under the 6 o'clock step, so its body copy doesn't run to
 * the bottom edge of the frame. */
export const BOTTOM_CLEARANCE = 72;

/** Outermost radius Earth reaches, as a fraction of the stage. */
const OUTER = RING_RATIO + EARTH_RATIO;

/**
 * Earth's radius at the finale, as a fraction of the frame's diagonal — just past the
 * corner, so the globe is full-bleed with no margin to spare and no further.
 */
export const FULL_RATIO = 0.53;

/**
 * The largest radius `earthAt` can ever return for a frame, in CSS px.
 *
 * Exported because the WebGL camera has to know it. Its world units ARE these pixels and
 * a sphere's half-depth is its radius, so the camera's depth range has to clear this or
 * the near plane cuts the front off the globe. See `earth-globe.tsx`.
 *
 * The finale is the widest pose by construction: `heroR` is capped at 0.46·h and 0.34·w,
 * both below 0.53·diagonal, `exitR` is a fraction of this, and `orbitR` is a fraction of
 * the stage.
 */
export function maxEarthRadius(w: number, h: number) {
  return Math.hypot(w, h) * FULL_RATIO;
}

/** Slack between the camera's near plane and the front of the globe, in CSS px. Only has
 * to clear the trail (one unit behind the scene plane) and rounding — the sphere itself
 * is accounted for by `maxEarthRadius`. */
const CAMERA_CLEARANCE = 200;

/**
 * How far in front of the scene plane the WebGL camera stands, in CSS px.
 *
 * It lives here rather than in `earth-globe.tsx` for the same reason everything else in
 * this file does: it is a function of the same geometry, and deriving it separately is
 * how it went wrong. The camera used to be parked at a constant 1000, which put the near
 * plane inside the globe once the frame's diagonal passed ~1887px (about 1644x925 and
 * up) and sliced the front cap off it during the finale — a hole punched through the
 * middle of the planet at the one moment it fills the screen.
 *
 * `scripts/smoke-earth-camera.ts` asserts the resulting frustum against real window sizes.
 */
export function earthCameraStandoff(w: number, h: number) {
  return maxEarthRadius(w, h) + CAMERA_CLEARANCE;
}

/**
 * CSS px per design px: the root font size over the 16px default. 1 outside a
 * browser (the smokes) and on every window under 1600px wide.
 */
export function rootUnit() {
  if (typeof document === "undefined") return 1;
  return parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1;
}

/** Vertical centre of the composition, in frame space — the middle of the
 * band left between the header and the bottom gutter. */
export function centreY(h: number, unit = 1) {
  return (HEADER_CLEARANCE * unit + (h - BOTTOM_CLEARANCE * unit)) / 2;
}

/**
 * Vertical centre of the opening pose. The gutter `centreY` reserves exists
 * for the 6 o'clock step label, and during the hold there are no labels —
 * so Earth centres in the whole band below the header instead, which is
 * where the eye expects the only thing on screen to sit.
 */
export function heroCentreY(h: number, unit = 1) {
  return (HEADER_CLEARANCE * unit + h) / 2;
}

/**
 * Side of the square the ring is drawn in — the largest that still leaves
 * each of the four outward labels inside the frame.
 *
 * The DOM mirrors this as a CSS expression for the pre-measurement paint
 * (STAGE_CSS in landing-how-it-works.tsx, generated from these same
 * constants) and then pins it to this exact value once the frame is
 * measured: the WebGL globe and the dashed ring have to agree on the radius
 * to the pixel or Earth drifts off the line.
 */
export function stageSize(w: number, h: number, unit = 1) {
  const halfBand = (h - (HEADER_CLEARANCE + BOTTOM_CLEARANCE) * unit) / 2;
  const byHeight = (halfBand - (LABEL_H + LABEL_GAP) * unit) / OUTER;
  const byWidth = (w / 2 - (LABEL_W + LABEL_GAP + 16) * unit) / OUTER;
  return Math.max(STAGE_MIN * unit, Math.min(STAGE_MAX * unit, byHeight, byWidth));
}

/** Frame-space geometry, in CSS pixels. Origin is the frame's top-left. */
export type Geom = {
  /** Sticky frame width. */
  w: number;
  /** Sticky frame height. */
  h: number;
  /** Radius of the dashed orbit ring, about the frame centre. */
  ringR: number;
  /** `rootUnit()` at measure time; omitted means 1. */
  unit?: number;
};

/** Decelerating — the pull-back settles onto the ring rather than snapping. */
function easeOut(t: number) {
  return 1 - (1 - t) * (1 - t);
}


/** Accelerating — the finale gathers speed into the scroll-away. */
/** Slow in, slow out — the approach accelerates, then settles. */
function smoothstep(t: number) {
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

/** θ in radians at progress `p`. 0 = 12 o'clock, increasing clockwise. */
export function orbitTheta(p: number) {
  return scrub01(p, ...BEATS.orbit) * Math.PI * 2;
}

/** Progress at which Earth reaches step `i`'s node (i·90° around the ring). */
function stepArrival(index: number) {
  const [a, b] = BEATS.orbit;
  return a + ((b - a) * index) / 4;
}

/**
 * Reveal window for step `i` — derived from the orbit timing rather than
 * hardcoded, so retiming BEATS.orbit can't desync the copy from the planet.
 * It opens slightly before arrival so the label is legible by the time Earth
 * is on top of it.
 */
export function stepWindow(index: number): [number, number] {
  if (index === 0) return [...BEATS.step0];
  const at = stepArrival(index);
  return [at - 0.05, at + 0.03];
}

/** How far the globe recedes across the whole departure. */
const DEPART_SHRINK = 0.62;

/**
 * Earth's placement and key-light direction.
 *
 * `p` is the pin's own progress, clamped at 1 once the sticky frame reaches
 * the end of its travel. `depart` picks up exactly there and runs 0 → 1 as
 * the frame scrolls off the top, which is the only way to keep the globe
 * receding after the pin has stopped driving it.
 */
export function earthAt(p: number, g: Geom, depart = 0) {
  const unit = g.unit ?? 1;
  const cx = g.w / 2;
  const cy = centreY(g.h, unit);
  const heroCy = heroCentreY(g.h, unit);

  // Radius at each of the four anchor poses.
  const orbitR = (g.ringR / RING_RATIO) * EARTH_RATIO;
  // Sized against the band it sits in rather than the raw frame, so the
  // opening reads the same on a short window as on a tall one. The width
  // term only bites on narrow viewports.
  const heroR = Math.min((g.h - HEADER_CLEARANCE * unit) * 0.46, g.w * 0.34);
  // Just past the frame's corner radius: full-bleed with no margin to spare,
  // and no further. Pushing deeper only magnifies one patch of ocean until it
  // reads as the camera being inside the planet rather than in front of it.
  const fullR = maxEarthRadius(g.w, g.h);
  // A slight pull-back on the way out — enough to read as the planet
  // receding rather than merely sliding off the top of the frame.
  const exitR = fullR * 0.82;

  const out = easeOut(scrub01(p, ...BEATS.pullBack));
  const zin = smoothstep(scrub01(p, ...BEATS.zoomIn));
  const theta = orbitTheta(p);

  // Screen axes here: y grows downward, matching the DOM ring.
  const ringX = cx + g.ringR * Math.sin(theta);
  const ringY = cy - g.ringR * Math.cos(theta);

  // Double lerp: centre → ring, then ring → centre for the finale.
  const x = lerp(lerp(cx, ringX, out), cx, zin);

  // Linear, so the lift matches the scroll that drives it rather than
  // easing away from the reader's thumb. Rise and pull-back share the same
  // progress, so they read as one gesture.
  const rise = scrub01(p, ...BEATS.riseOut);
  const r = lerp(lerp(lerp(heroR, orbitR, out), fullR, zin), exitR, rise);
  const yCentred = lerp(lerp(heroCy, ringY, out), g.h / 2, zin);
  // Ends with the bottom of the globe just above the frame's lower edge —
  // measured off exitR so the limb lands there whatever the pull-back does.
  const yRisen = 0.84 * g.h - exitR;
  const y = lerp(yCentred, yRisen, rise);

  // Keep pulling back on the way out. The centre stays put above the frame,
  // so shrinking lifts the visible limb faster than the scroll does and the
  // globe reads as receding rather than merely sliding away.
  const departed = lerp(1, DEPART_SHRINK, depart);

  // Key light. On the ring the sun is at frame centre, so the direction from
  // Earth toward it is -(sinθ, cosθ) in three's world axes (y up). The +z
  // bias keeps a sliver of day facing the camera at θ=180°, where Earth would
  // otherwise present a fully eclipsed disc.
  //
  // During the opening hold and the finale there is no sun on screen to
  // motivate that angle, so blend toward a fixed three-quarter key. `track`
  // reaches 1 only while Earth is actually travelling the ring.
  const track = Math.min(out, 1 - zin);
  // The trail only exists while Earth is actually travelling the ring.
  const onRing = track * scrub01(p, BEATS.orbit[0] - 0.02, BEATS.orbit[0] + 0.04);
  const lx = lerp(-0.45, -Math.sin(theta), track);
  const ly = lerp(0.25, -Math.cos(theta), track);
  const lz = lerp(0.9, 0.35, track);
  const len = Math.hypot(lx, ly, lz) || 1;

  return {
    x,
    y,
    r: r * departed,
    theta,
    onRing,
    light: [lx / len, ly / len, lz / len] as [number, number, number],
  };
}

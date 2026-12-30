/**
 * Carries the night sky across a client-side navigation, so the landing page and sign-in read
 * as one place: the page being left notes where its planets and stars are, and the next page's
 * sky starts from there. Design: docs/superpowers/specs/2026-12-22-sign-in-glide-design.md.
 *
 * No React or Next imports: the smoke runs this under plain tsx.
 */

/** A note older than this belongs to a page change that never drew a sky. */
export const HANDOFF_FRESH_MS = 1_000;
/** The planets' trip from one side of the screen to the other. */
export const GLIDE_MS = 1_300;
/**
 * Away at once, then a long settle. The planets have to clear the form's place while the form
 * fades in there, so the theme's `--ease-glide` starts too slowly for this.
 */
export const GLIDE_EASE = "cubic-bezier(0.35, 0.35, 0, 1)";

/** One note, left by the sky that is going and taken once by the sky that is coming. */
export function createHandoff<T>() {
  let note: { value: T; at: number } | null = null;
  return {
    leave(value: T, now: number) {
      note = { value, at: now };
    },
    take(now: number): T | null {
      const held = note;
      note = null;
      return held && now - held.at < HANDOFF_FRESH_MS ? held.value : null;
    },
  };
}

/** A box on screen by its centre, in viewport px. */
export type Spot = { x: number; y: number; width: number };

export type SolarPose = Spot & {
  /** The stage's computed transform: the landing camera tilts it as the page scrolls. */
  tilt: string;
  /** When its planets started circling, so they carry on from the same angles. */
  startedAt: number;
};

export const solarHandoff = createHandoff<SolarPose>();
/** The stars themselves, and the window size they were scattered over. */
export const starHandoff = createHandoff<{ stars: object[]; width: number; height: number }>();

/** The transform that puts a box resting at `to` back where `from` was. */
export function glideStart(from: Spot, to: Spot): string {
  if (!to.width) return "none";
  return `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${from.width / to.width})`;
}

type Edges = { left: number; right: number; top: number; bottom: number };

/** Whether any part of a box is on screen. A box that is not drawn never is. */
export function onScreen(box: Edges, screen: { width: number; height: number }): boolean {
  return (
    box.right > box.left &&
    box.bottom > box.top &&
    box.right > 0 &&
    box.left < screen.width &&
    box.bottom > 0 &&
    box.top < screen.height
  );
}

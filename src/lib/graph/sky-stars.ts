/**
 * Where every star is on screen, and how it looks, right now.
 *
 * The Earth lies over the sky and knows nothing of it, but when you go from one to the other each
 * person's star flies to their city, and has to leave from exactly where it was. The chart offers
 * its stars here and the flight asks for them, once, as it starts: nothing is kept up to date.
 */
import type { GraphNodeData } from "@/lib/graph-layout";
import { getIntroRun } from "@/lib/graph/intro-signal";
import { starEmphasis, type SkyFocusState } from "@/lib/graph/sky-emphasis";
import { starVisual, zoomRelief, type StarVisual } from "@/lib/graph/star-style";

export type SkyContact = { id: string; position: { x: number; y: number }; data: unknown };
export type SkyStar = {
  id: string;
  x: number;
  y: number;
  /** Across, glow and all, in screen pixels. */
  size: number;
  alpha: number;
  /** A star as `starPicture` draws it, or just the color of a dot in the far view. */
  look: StarVisual | string;
};

const COMET = "#ff6b4a";
/** Steps of a quarter octave, as the dots are drawn. */
const dotZoom = (k: number) => 2 ** (Math.round(Math.log2(Math.max(k, 0.01)) * 4) / 4);

/** How far across a star is with its glow, before the zoom. */
export const glowAcross = (v: StarVisual) => Math.round(v.disc + v.glow * v.spotlightBoost * 6);

export function starsOnScreen({ contacts, camera, focus, drawn, dots }: {
  contacts: ReadonlyMap<string, SkyContact>;
  camera: { x: number; y: number; k: number };
  focus: SkyFocusState;
  /** The stars on the page as elements. The others are on a canvas. */
  drawn: ReadonlySet<string>;
  /** The far view, where everyone on the canvas is a dot. */
  dots: boolean;
}): SkyStar[] {
  const { k } = camera;
  // Elements follow the zoom in steps (`ContactNode`); the canvas follows it exactly.
  const stepped = Math.round(k * 20) / 20;
  return Array.from(contacts.values(), ({ id, position, data }) => {
    const { opacity, selected, spotlight } = starEmphasis(id, focus);
    const own = starVisual(data as GraphNodeData, selected, spotlight);
    const at = { id, x: camera.x + position.x * k, y: camera.y + position.y * k };
    if (dots && !drawn.has(id)) {
      const across = own.disc * zoomRelief(own.disc, dotZoom(k)) * k;
      return { ...at, size: Math.max(1.5, across), alpha: spotlight ? 1 : Math.min(1, 0.9 * own.alphaScale * opacity), look: own.isComet ? COMET : own.fill };
    }
    const look = own.isComet ? { ...own, disc: own.size + 2, fill: COMET, core: COMET } : own;
    return { ...at, size: glowAcross(look) * zoomRelief(look.disc, drawn.has(id) ? stepped : k) * k, alpha: opacity, look };
  });
}

/** Everyone's place, measured from the corner of a box on the page. */
type Offer = (box: DOMRect) => SkyStar[];
let offer: Offer | null = null;
const waiting = new Set<() => void>();

/** The chart has settled and its stars can be asked for. Returns what to call when it goes. */
export function offerSkyStars(from: Offer) {
  offer = from;
  waiting.forEach((fn) => fn());
  return () => {
    if (offer === from) offer = null;
  };
}
/** null while there is no sky to leave from, or it is still playing its opening. */
export function askSkyStars(box: DOMRect): SkyStar[] | null {
  const { status } = getIntroRun();
  return offer && status !== "running" && status !== "arriving" ? offer(box) : null;
}
/** Called when there are stars to ask for: at once, if there already are. */
export function onSkyStars(fn: () => void) {
  waiting.add(fn);
  if (offer) fn();
  return () => void waiting.delete(fn);
}

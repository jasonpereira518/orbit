/**
 * Everyone flying home: from their star in the sky to their city on the Earth, and back.
 *
 * The whole flight is a drawing of one number, `p`: 0 is the sky, 1 is the Earth. Nothing here
 * remembers anything, so the switch can turn it round at any moment and it goes on from there.
 *
 * Pure: `scripts/smoke-earth-flight.ts` flies it. `earth-flight.ts` draws it.
 */
import { LOW_ORBIT, WHOLE, between, clampView, earthAt, type Earth, type Point, type Stage, type View } from "@/lib/earth/camera";

export type Toward = "earth" | "sky";
type Spot = { x: number; y: number };

/** By here the constellations have let go, and only the stars are left on a dark sky. */
export const LET_GO = 0.16;
/** Past this many the sky is a swarm, and a cost. The rest fade with their constellations. */
export const MOST_FLYERS = 400;
/** A phone. Half as many there: more is only a crowd, and drawing them is what costs. */
const NARROW = 600;
export const FLIGHT_MS: Record<"first" | "again", Record<Toward, number>> = {
  first: { earth: 1900, sky: 1400 },
  again: { earth: 1000, sky: 800 },
};
/** The longest frame it counts. A slower one slows the flight, or everyone would skip ahead. */
const MOST_GAP = 34;
/** Unless they are all slow, when that would take for ever. */
const MOST_GAP_SLOW = 250;
/** How much of the flight one person takes, and how much later the last sets out. */
const ON_THE_WAY = 0.5;
const LAST_OUT = 0.2;
/** From here a star is becoming its city's light. */
const LANDING = 0.9;
/** How far outside the stage someone out of view is met. */
const OUTSIDE = 48;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** How far `p` is from `a` to `b`, 0 to 1. */
const span = (p: number, a: number, b: number) => clamp01((p - a) / (b - a));
const soft = (t: number) => t * t * (3 - 2 * t);
const inOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const settle = (t: number) => 1 - (1 - t) ** 4;

/** How far along everything but the stars is, each from 0 to 1. */
export function flightAt(p: number) {
  const night = soft(span(p, 0, LET_GO));
  return {
    /** The dark over the sky and all its lines and names. */
    night,
    /** The flying stars, over the ones they are copies of. Ahead of the dark, or the sky would dip. */
    stars: 1 - (1 - night) ** 2,
    earth: soft(span(p, LET_GO, 0.44)),
    camera: settle(span(p, LET_GO, 0.93)),
    names: soft(span(p, 0.82, 0.96)),
    /** The buttons and panels over the Earth. */
    over: soft(span(p, 0.87, 1)),
  };
}

/** Where the Earth comes from: further out, and turned away. The closer it ends, the less of either. */
export function approach(end: View): View {
  const near = 2 ** -Math.max(0, end.zoom - LOW_ORBIT);
  return clampView({ lat: end.lat - 16 * near, lon: end.lon - 46 * near, zoom: Math.max(WHOLE, end.zoom - 0.9) });
}
/** What the camera sees on the way there. */
export const viewAt = (end: View, p: number): View => between(approach(end), end, flightAt(p).camera);
/** The Earth on screen, coming up from below. */
export function risingEarth(end: View, p: number, stage: Stage): Earth {
  const e = earthAt(viewAt(end, p), stage);
  return { ...e, y: e.y + stage.h * 0.16 * (1 - flightAt(p).camera) };
}

/** Where a city is met: itself, or the globe's edge if it is round the back. */
export function ashore(e: Earth, city: Point): Spot {
  if (city.z >= 0) return city;
  const [x, y] = [city.x - e.x, city.y - e.y];
  const out = e.r / Math.max(1e-6, Math.hypot(x, y));
  return { x: e.x + x * out, y: e.y + y * out };
}
/** The same spot, or just outside the stage if it is far off it: nobody crosses a mile of nothing. */
export function nearby(at: Spot, stage: Stage): Spot {
  const [cx, cy] = [stage.w / 2, stage.h / 2];
  const [x, y] = [at.x - cx, at.y - cy];
  const k = Math.min(1, (cx + OUTSIDE) / Math.max(1e-6, Math.abs(x)), (cy + OUTSIDE) / Math.max(1e-6, Math.abs(y)));
  return { x: cx + x * k, y: cy + y * k };
}

/** An even share of a list, first to last. */
function share<T>(all: T[], n: number): T[] {
  if (all.length <= n) return all;
  return Array.from({ length: n }, (_, i) => all[Math.floor((i * all.length) / n)]);
}
/** Who flies: everyone on screen first, then an even share of the rest. */
export function pickFlyers<T extends Spot>(stars: T[], { w, h }: Stage, part = 1): T[] {
  const most = Math.round(MOST_FLYERS * part * (w < NARROW ? 0.5 : 1));
  const on: T[] = [];
  const off: T[] = [];
  for (const s of stars) (s.x >= 0 && s.x <= w && s.y >= 0 && s.y <= h ? on : off).push(s);
  const first = share(on, most);
  return [...first, ...share(off, most - first.length)];
}

export type Flyer<T extends Spot = Spot> = Spot & {
  star: T;
  /** Their light on the Earth, or null for someone with no city. */
  place: number | null;
  /** 0 leaves first, 1 last. */
  wait: number;
  /** How far, and to which side, they swing out on the way. */
  swing: number;
};
/** Everyone's way: the middle of the sky leaves first, and no two quite together. */
export function plan<T extends Spot>(stars: T[], places: (number | null)[], stage: Stage): Flyer<T>[] {
  const reach = Math.hypot(stage.w, stage.h) * 0.33;
  return stars.map((star, i) => ({
    star,
    ...nearby(star, stage),
    place: places[i] ?? null,
    wait: clamp01(Math.hypot(star.x - stage.w / 2, star.y - stage.h / 2) / reach) * 0.75 + (((i * 53) % 17) / 17) * 0.25,
    swing: (((i * 29) % 11) / 11 - 0.35) * 0.34,
  }));
}

export type OnTheWay = Spot & {
  alpha: number;
  /** From their own color to gold. */
  gold: number;
  /** 1 once they are their city's light. */
  home: number;
};
/** Someone at a moment of the flight; `to` is where their city is right then. */
export function onTheWay(f: Flyer, p: number, to: Spot | null): OnTheWay {
  if (!to) return { x: f.x, y: f.y, alpha: 1 - span(p, LET_GO, 0.42), gold: 0, home: 0 };
  const leaves = LET_GO + f.wait * LAST_OUT;
  const k = inOut(span(p, leaves, leaves + ON_THE_WAY));
  const [dx, dy] = [to.x - f.x, to.y - f.y];
  const bow = Math.sin(k * Math.PI) * f.swing;
  const home = soft(span(k, LANDING, 1));
  return { x: f.x + dx * k - dy * bow, y: f.y + dy * k + dx * bow, alpha: 1 - home, gold: k, home };
}

/** How far on each city's light is, from the people who fly to it. */
export function arrivals(people: { place: number | null; home: number }[]): Map<number, number> {
  const there = new Map<number, { home: number; all: number }>();
  for (const { place, home } of people) {
    if (place === null) continue;
    const at = there.get(place) ?? { home: 0, all: 0 };
    there.set(place, { home: at.home + home, all: at.all + 1 });
  }
  return new Map([...there].map(([place, { home, all }]) => [place, Math.sqrt(home / all)]));
}
/** A light nobody flies to comes on by itself; so does a line. `order` is 0 for the nearest to you, 1 the furthest. */
export const comesOn = (p: number, order: number) => soft(span(p, 0.52 + order * 0.28, 0.72 + order * 0.28));

/** Whether someone has seen everyone fly: this far, from the furthest it had been. Turned back before anyone left, it isn't. */
export const seenIt = (p: number, from: number) => Math.abs(p - from) > LET_GO;

/** The next moment, `gap` ms later. Until the Earth is ready it waits, with the stars in their places. */
export function step(p: number, gap: number, toward: Toward, first: boolean, ready: boolean, slow = false): number {
  const by = Math.min(slow ? MOST_GAP_SLOW : MOST_GAP, gap) / FLIGHT_MS[first ? "first" : "again"][toward];
  if (toward === "sky") return Math.max(0, p - by);
  return Math.min(!ready && p <= LET_GO ? LET_GO : 1, p + by);
}

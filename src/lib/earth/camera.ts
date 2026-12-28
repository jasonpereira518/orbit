/**
 * Where the Earth is looking.
 *
 * A `View` is a place and a zoom: the place is what sits in the middle of the free part of the
 * stage, whatever size it is and whatever panel is open. Everything on screen follows from it.
 * From low orbit the ball's own centre is far below the stage, so "the place you look at" and "the
 * point of the globe facing you" differ by a tilt; `earthAt` is the only thing that knows that.
 *
 * Pure: `scripts/smoke-earth-view-camera.ts` drives it over every stage size.
 */
import type { LatLon } from "@/lib/earth/earth-types";

export type View = LatLon & { zoom: number };
/** The stage in CSS pixels, and how much of it a panel covers: at the side, or along the bottom. */
export type Stage = { w: number; h: number; side: number; sheet: number };
/** The ball on screen, and the point of the globe that faces you. */
export type Earth = { x: number; y: number; r: number; lat: number; lon: number };
export type Point = { x: number; y: number; z: number };

export const WHOLE = 0;
export const LOW_ORBIT = 1;
/** Half as close again: enough to pull New York and Philadelphia apart on a phone. */
export const CLOSEST = 1.6;

/** Where the horizon and the middle of the view sit, as shares of the free height. */
const HORIZON = 0.25;
const MIDDLE = 0.66;
/** Room for the buttons along the top. */
const TOOLBAR = 58;
const EDGE = 14;
/** The row of buttons along the bottom, with room to breathe. A sheet takes its place. */
const BUTTONS = 54;

/** Narrower than this and a panel goes along the bottom. */
const NARROW = 640;
/** The panel's own width, and the gap either side of it. */
export const PANEL_W = 288;
export const PANEL_GAP = 12;

export function stageFor(w: number, h: number, panel: boolean): Stage {
  if (!panel) return { w, h, side: 0, sheet: 0 };
  if (w >= NARROW) return { w, h, side: PANEL_W + PANEL_GAP, sheet: 0 };
  return { w, h, side: 0, sheet: Math.round(Math.min(264, h * 0.44)) };
}

const RAD = Math.PI / 180;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const wrap = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** Degrees to turn from one longitude to another, never more than half way round. */
export function shortTurn(from: number, to: number): number {
  return ((((to - from + 540) % 360) + 360) % 360) - 180;
}

export function clampView(v: View): View {
  return { lat: clamp(v.lat, -58, 80), lon: wrap(v.lon), zoom: clamp(v.zoom, WHOLE, CLOSEST) };
}

function ball({ zoom }: View, stage: Stage): { x: number; y: number; r: number; middle: number } {
  const w = stage.w - stage.side;
  const h = stage.h - stage.sheet;
  const whole = { y: h / 2 + 16, r: Math.max(40, Math.min(w, h - 90) / 2 - 4) };
  // Tall screens would otherwise be all ball and a sliver of country.
  const orbit = Math.min(h * 1.13, w * 1.25);
  const k = Math.min(1, zoom);
  const r = Math.exp(mix(Math.log(whole.r), Math.log(orbit), k)) * 2 ** Math.max(0, zoom - 1);
  // Coming closer flattens the horizon but leaves it where it is.
  const y = zoom >= 1 ? h * HORIZON + r : mix(whole.y, h * HORIZON + orbit, k);
  return { x: w / 2, y, r, middle: mix(whole.y, h * MIDDLE, k) };
}
const tiltOf = (b: { y: number; r: number; middle: number }) => Math.asin(clamp((b.y - b.middle) / b.r, -1, 1));

export function earthAt(view: View, stage: Stage): Earth {
  const b = ball(view, stage);
  return { x: b.x, y: b.y, r: b.r, lat: clamp(view.lat - tiltOf(b) / RAD, -89, 89), lon: view.lon };
}

/** A place on screen. `z` is above 0 on the side facing you; `lift` raises it off the ground. */
export function see(e: Earth, at: LatLon, lift = 1): Point {
  const lat = at.lat * RAD;
  const lon = (at.lon - e.lon) * RAD;
  const look = e.lat * RAD;
  const out = Math.cos(lat) * Math.cos(lon);
  return {
    x: e.x + e.r * lift * Math.cos(lat) * Math.sin(lon),
    y: e.y - e.r * lift * (Math.sin(lat) * Math.cos(look) - out * Math.sin(look)),
    z: Math.sin(lat) * Math.sin(look) + out * Math.cos(look),
  };
}

/** The part of the stage nothing covers. */
export function frameOf(stage: Stage) {
  return { left: EDGE, right: stage.w - stage.side - EDGE, top: Math.min(TOOLBAR, (stage.h - stage.sheet) * 0.24), bottom: stage.h - (stage.sheet ? stage.sheet + EDGE : BUTTONS) };
}
/**
 * How big to draw each light, 1 being full size. Hundreds of full-size lights run together into
 * one white blob, and a phone has less Earth to spread them over.
 */
export function lightScale(cities: number, stage: Stage, zoom: number): number {
  const room = (stage.w * stage.h) / 540_000; // a laptop is 1
  const crowd = cities / Math.max(0.1, room) / 2 ** Math.max(0, zoom - LOW_ORBIT);
  return clamp((60 / Math.max(1, crowd)) ** 0.3, 0.3, 1);
}
/** In clear view: this side of the horizon, and not under a panel or the buttons. */
export function inFrame(p: Point, stage: Stage): boolean {
  const f = frameOf(stage);
  return p.z > 0.12 && p.x >= f.left && p.x <= f.right && p.y >= f.top && p.y <= f.bottom;
}

/** The least movement that puts a city in clear view: none at all if it already is. */
export function turnTo(view: View, at: LatLon, stage: Stage): View {
  const near = { ...view, zoom: Math.max(view.zoom, LOW_ORBIT) };
  if (inFrame(see(earthAt(near, stage), at), stage)) return near;
  return clampView({ ...at, zoom: near.zoom });
}

/** Part way from one view to another, the short way round. */
export function between(a: View, b: View, k: number): View {
  return { lat: mix(a.lat, b.lat, k), lon: k === 0 ? a.lon : wrap(a.lon + shortTurn(a.lon, b.lon) * k), zoom: mix(a.zoom, b.zoom, k) };
}

/** The view after dragging by so many pixels, with the ground staying under the finger. */
export function drag(view: View, dx: number, dy: number, stage: Stage): View {
  const b = ball(view, stage);
  // Near a pole the ground turns under you faster than anyone wants to follow.
  const across = b.r * Math.max(0.35, Math.cos(view.lat * RAD));
  return clampView({ lat: view.lat + dy / (b.r * Math.cos(tiltOf(b))) / RAD, lon: view.lon - dx / across / RAD, zoom: view.zoom });
}

/** Low orbit over the spot that shows the most people. */
export function opening(places: (LatLon & { count: number })[], stage: Stage): View {
  const over = (at: LatLon): View => clampView({ ...at, zoom: LOW_ORBIT });
  if (places.length === 0) return over({ lat: 38, lon: -40 });
  const fullest = [...places].sort((a, b) => b.count - a.count).slice(0, 12);
  const spots: LatLon[] = fullest.flatMap((a, i) => [
    a,
    ...fullest.slice(i + 1).map((b) => ({ lat: (a.lat + b.lat) / 2, lon: wrap(a.lon + shortTurn(a.lon, b.lon) / 2) })),
  ]);
  let best = over(fullest[0]);
  let most = -1;
  let spread = Infinity;
  for (const spot of spots) {
    const view = over(spot);
    const e = earthAt(view, stage);
    let people = 0;
    let off = 0;
    for (const p of places) {
      const q = see(e, p);
      if (!inFrame(q, stage)) continue;
      people += p.count;
      off += p.count * Math.abs(q.x - e.x);
    }
    if (people > most || (people === most && off < spread)) {
      best = view;
      most = people;
      spread = off;
    }
  }
  return best;
}

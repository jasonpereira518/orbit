import { EARTH_NAME, EARTH_TIP, EARTH_TIME } from "@/components/graph/earth/earth-look";
import { takeOff, type Crew, type Flight, type Layers } from "@/components/graph/earth/earth-flight";
import { earthPainter, type EarthPainter } from "@/components/graph/earth/earth-painter";
import { CLOSEST, WHOLE, between, clampView, drag, earthAt, lightScale, opening, see, turnTo, zoomAt, type Earth, type Stage, type View } from "@/lib/earth/camera";
import type { EarthData, EarthSpotlight, LatLon } from "@/lib/earth/earth-types";
import { AREA_KM, distanceKm } from "@/lib/earth/distance";
import { comesOn, flightAt, risingEarth, viewAt, type Toward } from "@/lib/earth/flight";
import { pacer } from "@/lib/earth/pace";
import { layoutNames, rings, touched, type NamedLight } from "@/lib/earth/name-layout";
import { sunAt, sunHeight, timeIn } from "@/lib/earth/sun";
import { prefersReducedMotion } from "@/lib/motion-preference";

/**
 * The Earth on screen: the ball, the lights, their names, and your hand on it.
 *
 * It lives outside React because it changes every frame while something moves, and draws nothing
 * at all once it stops. React owns the panels around it and tells it what is open.
 */
export type Scene = {
  setData(data: EarthData, from: View | null): void;
  /** How much room there is, and which city is open. */
  setStage(stage: Stage, picked: number | null): void;
  lookAt(at: LatLon): void;
  /** Back to where it opened. */
  home(): void;
  /** One step closer or further: onto the open city, if there is one. */
  zoomBy(step: 1 | -1): void;
  view(): View;
  /** Where you turned it, or null if it is still as it opened. */
  turned(): View | null;
  /**
   * Be the view on screen, or stop being it. With a crew, everyone flies there from the sky, or back
   * to it. Without one it is simply there, and the page fades from one to the other by itself.
   */
  go(to: Toward, crew: Crew | null, layers: Layers): void;
  /** Turns a flight round. false if there isn't one. */
  turn(to: Toward): boolean;
  destroy(): void;
};
export type ZoomEnds = { closest: boolean; furthest: boolean };
export type SceneEvents = {
  onPick(place: number | null): void;
  /** Whether there is any further to go. Said in the middle of a frame, so do little with it. */
  onZoom(ends: ZoomEnds): void;
  /** The map is in and it knows where to look. */
  onReady(): void;
  /** It can't be drawn here after all, which takes a moment to find out. The list of places stands in. */
  onBroken(): void;
};

const GLIDE_MS = 2100;
const TURN_MS = 900;
const ROOM_MS = 340;
/** The light of a city you just added. */
const NEW_MS = 700;
/** Past this many, names and lines are a blur and a cost; every light is still drawn. */
const MOST_NAMES = 70;
const MOST_LINES = 60;
const LINE_STEPS = 48;
/** An area comes apart into its towns between these: by the second there is room to touch each. */
const APART = { from: 3.1, to: 3.9 };
/** From here in, each name says what time it is there. */
const TIMES_FROM = 2.2;
const MINUTE = 60_000;
/** The most canvas pixels to fill: a big sharp screen gets a slightly softer Earth, not a slow one. */
const MAX_PIXELS = 6e6;

const same = (a: View, b: View) => Math.abs(a.lat - b.lat) + Math.abs(a.lon - b.lon) + Math.abs(a.zoom - b.zoom) < 0.01;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** The glide down is for the first look in a visit. */
let glided = false;

type Light = {
  place: EarthSpotlight;
  /** The area this town is in, and where that area's own light sits. */
  area: EarthSpotlight | null;
  /** An area with towns of its own. */
  parts: boolean;
  core: number;
  order: number;
  /** How wide its name is, and the time after it. */
  text: number;
  time: { says: string; wide: number };
  el: HTMLElement | null;
  /** Where its name is, while it has one. */
  name: { x: number; y: number } | null;
};
const NAME_H = 17;
type Line = { place: number; order: number; points: { lat: number; lon: number; lift: number; k: number }[] };
type Seen = { light: Light; x: number; y: number; lit: number; day: number };

function layer(root: HTMLElement): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
  root.append(c);
  return c;
}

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

/** The great circle between two places, lifted off the ground in the middle. */
function lineBetween(a: LatLon, b: LatLon): Line["points"] {
  const rad = Math.PI / 180;
  const v = ({ lat, lon }: LatLon) => [Math.cos(lat * rad) * Math.cos(lon * rad), Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad)];
  const [p, q] = [v(a), v(b)];
  const w = Math.acos(Math.min(1, Math.max(-1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])));
  if (w < 0.03 || w > Math.PI - 0.01) return []; // next door, or exactly opposite
  return Array.from({ length: LINE_STEPS + 1 }, (_, i) => {
    const k = i / LINE_STEPS;
    const [s, t] = [Math.sin((1 - k) * w) / Math.sin(w), Math.sin(k * w) / Math.sin(w)];
    const [x, y, z] = [0, 1, 2].map((j) => p[j] * s + q[j] * t);
    return { lat: Math.asin(z) / rad, lon: Math.atan2(y, x) / rad, lift: 1 + Math.sin(k * Math.PI) * Math.min(0.16, w * 0.16), k };
  });
}

/** null when the browser can't draw it: the list of places stands in. */
export function createScene(root: HTMLElement, events: SceneEvents): Scene | null {
  try {
    return buildScene(root, events);
  } catch (err) {
    // Out of canvases, or a surprise. Say so, but don't take the page and the sky down with it.
    reportError(err);
    root.replaceChildren();
    return null;
  }
}

function buildScene(root: HTMLElement, events: SceneEvents): Scene | null {
  const stars = layer(root);
  const ball = layer(root);
  const painter: EarthPainter | null = earthPainter(ball, () => wake());
  if (!painter) {
    root.replaceChildren();
    return null;
  }
  const lightsAt = layer(root);
  const ctx = lightsAt.getContext("2d")!;
  const names = document.createElement("div");
  names.setAttribute("aria-hidden", "true"); // the Places list says all of this, in order
  names.className = "pointer-events-none absolute inset-0 overflow-hidden";
  root.append(names);
  const tip = document.createElement("div");
  tip.className = EARTH_TIP;
  names.append(tip);

  const glow = stamp([[0, "rgba(255,206,110,.75)"], [0.22, "rgba(246,178,70,.34)"], [0.55, "rgba(226,140,40,.09)"], [1, "rgba(200,110,20,0)"]]);
  // On a sunlit coast gold needs something dark behind it.
  const shade = stamp([[0, "rgba(4,9,20,.66)"], [0.45, "rgba(4,9,20,.36)"], [1, "rgba(4,9,20,0)"]]);

  let stage: Stage = { w: 0, h: 0, side: 0, sheet: 0 };
  let view: View = { lat: 20, lon: -40, zoom: WHOLE };
  let homeView: View | null = null;
  let lights: Light[] = [];
  let byId = new Map<number, Light>();
  let cities = 0;
  let lines: Line[] = [];
  let seen: Seen[] = [];
  const sides = new Map<number, number>();
  let picked: number | null = null;
  let hovered: number | null = null;
  /** The last tap, if it opened a light. */
  let opened: (Finger & { at: number }) | null = null;
  /** Where that turned to. */
  let looked: LatLon | null = null;
  let ends = "";
  let sun = sunAt(Date.now());
  let minute = 0;
  let next: ReturnType<typeof setTimeout> | undefined;
  let [showing, ready, gone] = [true, false, false];
  /** On the way from the sky, or back to it. `view` is then the end of it on the Earth. */
  let flight: Flight | null = null;
  /** During one, how far on each city's light is from the people who have landed. */
  let landed = new Map<number, number>();
  /** Where you are looking in this frame. */
  let eye = view;

  // What is moving. Each on its own clock, so a hand on the Earth stops the turn and nothing else.
  let turning: { from: View; to: View; at: number; ms: number; ease: (t: number) => number } | null = null;
  let room: { side: number; sheet: number; toSide: number; toSheet: number; at: number } | null = null;
  let lighting: { at: number; ms: number } | null = null;
  let lit = 1;
  /** Lights of cities added while you watch, and how long each has been coming on. */
  const added = new Map<number, number>();
  let coast: { x: number; y: number } | null = null;
  let wantZoom: number | null = null;
  /** What to come closer to: the pointer, or null for the middle. */
  let toward: { x: number; y: number } | null = null;

  let raf = 0;
  let last = 0;
  const pace = pacer();
  function wake() {
    if (raf || gone || !showing || !stage.w) return;
    raf = requestAnimationFrame(frame);
  }
  const still = () => prefersReducedMotion();

  function frame(now: number) {
    raf = 0;
    const gap = last ? now - last : 16;
    const dt = Math.min(50, gap);
    if (turning) {
      const t = clamp01((now - turning.at) / turning.ms);
      view = between(turning.from, turning.to, turning.ease(t));
      if (t === 1) turning = null;
    }
    if (room) {
      const t = easeOut(clamp01((now - room.at) / ROOM_MS));
      stage = { ...stage, side: room.side + (room.toSide - room.side) * t, sheet: room.sheet + (room.toSheet - room.sheet) * t };
      if (t === 1) room = null;
    }
    if (lighting) {
      lit = clamp01((now - lighting.at) / lighting.ms);
      if (lit === 1) lighting = null;
    }
    // Once the Earth has turned to it, or it would come on out of sight.
    if (!turning)
      for (const [id, ms] of added) {
        if (ms + dt < NEW_MS) added.set(id, ms + dt);
        else added.delete(id);
      }
    if (coast) {
      view = drag(view, coast.x * dt, coast.y * dt, stage);
      const k = Math.exp(-dt / 210);
      coast = Math.hypot(coast.x, coast.y) < 0.02 ? null : { x: coast.x * k, y: coast.y * k };
    }
    if (wantZoom !== null) {
      const zoom = view.zoom + (wantZoom - view.zoom) * (1 - Math.exp(-dt / 70));
      const there = Math.abs(wantZoom - zoom) < 0.002;
      view = closer(there ? wantZoom : zoom);
      if (there) wantZoom = null;
    }
    const there = flight?.next(now, gap, ready);
    const moves = Boolean(flight || turning || room || lighting || coast || wantZoom !== null || added.size > 0);
    const moving = moves || hand.size > 0;
    // A machine that can't keep up gets a softer Earth while it turns, and a sharp one at rest.
    // One very long frame says nothing (`pacer`), and after a second the page was simply out of sight.
    if (moving && last && gap < 1000 && !flight?.holding) pace.frame(gap);
    last = moves ? now : 0;
    const more = draw(moving);
    if (there) land();
    if (more || moves) wake();
  }
  /** The flight is over: at its end, however far it had got. */
  function land(at = flight?.toward) {
    if (!flight) return;
    flight.land(at);
    flight = null;
    names.style.opacity = "";
    if (at === "sky") {
      showing = false;
      tick();
    }
  }
  /** Something else was touched on the way. It is there at once, so that the touch lands on something. */
  function hurry() {
    if (!flight || (flight.toward === "earth" && !ready)) return;
    land();
    if (showing) draw(true);
  }
  const closer = (zoom: number) => (toward ? zoomAt(view, zoom, toward, stage) : clampView({ ...view, zoom }));

  /** The sun and the clocks. A minute is a quarter of a degree of sun, which nobody can see move. */
  function tick() {
    clearTimeout(next);
    if (gone || !showing) return;
    const now = Date.now();
    if (Math.floor(now / MINUTE) !== minute) {
      minute = Math.floor(now / MINUTE);
      sun = sunAt(now);
      for (const light of lights) setTime(light);
      wake();
    }
    next = setTimeout(tick, MINUTE - (now % MINUTE) + 50);
  }

  /** Says whether it wants another frame: squares of the map can still be fading in. */
  function draw(moving: boolean): boolean {
    const { w, h } = stage;
    const sharp = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (w * h)));
    const p = flight?.p ?? 1;
    eye = flight ? viewAt(view, p) : view;
    const e = flight ? risingEarth(view, p, stage) : earthAt(view, stage);
    const close = Math.min(1, Math.max(0.12, (eye.zoom - 0.8) / 2.2));
    // Nothing of the Earth shows as the sky comes back, but on the way out this is when its map loads.
    const seen = !flight || flight.toward === "earth" || flightAt(p).earth > 0;
    const more = seen && painter!.draw(e, stage, { sun, close, scale: moving ? sharp * pace.soft : sharp, atRest: sharp, still: still(), bound: flight ? earthAt(view, stage) : undefined });
    if (lightsAt.width !== Math.round(w * sharp) || lightsAt.height !== Math.round(h * sharp)) {
      lightsAt.width = Math.round(w * sharp);
      lightsAt.height = Math.round(h * sharp);
    }
    ctx.setTransform(sharp, 0, 0, sharp, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (flight) landed = flight.draw(e, (id) => {
      const light = byId.get(id);
      return light ? { at: see(e, spotOf(light)), area: light.area?.id ?? null } : null;
    });
    drawLines(e);
    drawLights(e);
    if (flight) names.style.opacity = flightAt(p).names.toFixed(3);
    drawNames();
    const [closest, furthest] = [view.zoom > CLOSEST - 0.01, view.zoom < WHOLE + 0.01];
    if (`${closest}${furthest}` !== ends) {
      ends = `${closest}${furthest}`;
      events.onZoom({ closest, furthest });
    }
    return more;
  }

  /** How far a city's light has come on: with its people as they land, or else nearest to you first. */
  function on(order: number, id?: number) {
    const own = lit === 1 ? 1 : clamp01((lit * 1.5 - order) / 0.5);
    if (!flight) return own;
    return Math.min(own, (id === undefined ? undefined : landed.get(id)) ?? comesOn(flight.p, order));
  }
  const isIn = (id: number) => (added.get(id) ?? NEW_MS) / NEW_MS;
  /** How far areas have come apart into their towns. */
  const apart = () => easeInOut(clamp01((eye.zoom - APART.from) / (APART.to - APART.from)));
  /** Where a light is. An area's towns set out from its own. */
  function spotOf({ place, area }: Light): LatLon {
    const k = area ? apart() : 1;
    return area && k < 1 ? between({ ...area, zoom: 1 }, { ...place, zoom: 1 }, k) : place;
  }

  function drawLines(e: Earth) {
    ctx.strokeStyle = "#f3cf83";
    ctx.lineCap = "round";
    // Close up a line is only something crossing the picture, on its way somewhere else.
    const faint = 1 - 0.6 * clamp01((eye.zoom - 1.6) / 1.4);
    for (const line of lines) {
      const upTo = LINE_STEPS * on(line.order) * isIn(line.place);
      if (!upTo) continue;
      const open = line.place === picked;
      ctx.lineWidth = open ? 1.3 : 0.9;
      let from = see(e, line.points[0], line.points[0].lift);
      for (let i = 1; i <= upTo; i++) {
        const p = line.points[i];
        const to = see(e, p, p.lift);
        const near = clamp01((to.z + 0.12) / 0.25);
        if (near > 0) {
          ctx.globalAlpha = (open ? 0.75 : 0.24) * faint * near * (0.35 + 0.65 * Math.sin(p.k * Math.PI));
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(to.x, to.y);
          ctx.stroke();
        }
        from = to;
      }
    }
    ctx.globalAlpha = 1;
  }

  /** A gold bead: a thin dark rim, gold, a paler dome and a bright middle. Shapes, so it is sharp at any size. */
  function bead(x: number, y: number, r: number) {
    disc(x, y, r + Math.min(1.3, r * 0.5), "rgba(7,11,22,.6)");
    disc(x, y, r, "#f0b542");
    disc(x, y - r * 0.06, r * 0.82, "#ffd987");
    disc(x, y - r * 0.06, r * 0.46, "#fffaf0");
  }
  function disc(x: number, y: number, r: number, color: string) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fill();
  }

  function drawLights(e: Earth) {
    seen = [];
    const crowd = lightScale(cities, stage, eye.zoom);
    const size = (0.72 + 0.28 * Math.min(1, eye.zoom)) * crowd;
    const k = apart();
    for (const light of lights) {
      // Towns are lit once they have left their area's light, and then it isn't.
      if (light.area ? k === 0 : light.parts && k === 1) continue;
      const p = see(e, spotOf(light));
      const share = light.area ? k : light.parts ? 1 - k : 1;
      const up = clamp01((p.z - 0.04) / 0.1) * on(light.order, light.place.id) * isIn(light.place.id) * share;
      if (up === 0 || p.x < -40 || p.x > stage.w + 40 || p.y < -40 || p.y > stage.h + 40) continue;
      seen.push({ light, x: p.x, y: p.y, lit: up, day: clamp01((sunHeight(sun, light.place) + 0.09) / 0.31) });
    }
    for (const { light, x, y, lit: up, day } of seen) {
      if (day === 0) continue;
      const r = light.core * size * 4.4;
      ctx.globalAlpha = up * day;
      ctx.drawImage(shade, x - r, y - r, r * 2, r * 2);
    }
    ctx.globalCompositeOperation = "lighter";
    for (let i = seen.length - 1; i >= 0; i--) {
      const { light, x, y, lit: up, day } = seen[i];
      const r = light.core * size;
      ctx.globalAlpha = up * Math.sqrt(crowd) * (1 - 0.3 * day);
      ctx.drawImage(glow, x - r * 6.5, y - r * 6.5, r * 13, r * 13);
    }
    ctx.globalCompositeOperation = "source-over";
    for (let i = seen.length - 1; i >= 0; i--) {
      const { light, x, y, lit: up } = seen[i];
      ctx.globalAlpha = up;
      bead(x, y, Math.max(2.6 * crowd, light.core * size * 1.02));
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "rgba(253,224,150,.95)";
    ctx.lineWidth = 1.4;
    for (const ring of rings(seen.filter((s) => s.lit >= 0.5 && isOpen(s.light)).map((s) => ({ x: s.x, y: s.y, r: Math.max(13, s.light.core * size + 8) })))) {
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, ring.r, 0, 7);
      ctx.stroke();
    }
  }
  /** The open light. An open area is also each of its towns, and an open town is in its area. */
  const isOpen = ({ place, area }: Light) => picked !== null && (place.id === picked || area?.id === picked || (picked < 0 && lights.some((l) => l.place.id === picked && l.area?.id === place.id)));

  function nameOf(light: Light): HTMLElement {
    if (light.el) return light.el;
    const el = document.createElement("span");
    el.className = EARTH_NAME;
    write(el, light);
    names.append(el);
    return (light.el = el);
  }
  function write(el: HTMLElement, { place, time }: Light) {
    const count = document.createElement("b");
    count.textContent = place.count.toLocaleString();
    const there = document.createElement("i");
    there.className = EARTH_TIME;
    there.textContent = time.says;
    el.replaceChildren(`${place.name} `, count, there);
  }
  const wide = (text: string, font: string) => {
    ctx.save();
    ctx.font = `${font} ${getComputedStyle(names).fontFamily}`;
    const { width } = ctx.measureText(text);
    ctx.restore();
    return width;
  };
  function setTime(light: Light) {
    const says = timeIn(light.place.zone, Date.now());
    if (says === light.time.says) return;
    light.time = { says, wide: says ? wide(says, "400 12px") + 7 : 0 };
    if (light.el) write(light.el, light);
  }

  function drawNames() {
    const timed = eye.zoom > TIMES_FROM;
    names.dataset.timed = String(timed);
    const near = seen.filter((s) => s.lit > 0.6 || (s.lit > 0 && s.light.place.id === picked));
    const open = new Set(near.filter((s) => isOpen(s.light)).map((s) => s.light.place.id));
    const some = near.filter((s, i) => i < MOST_NAMES || open.has(s.light.place.id));
    const boxes: NamedLight[] = some.map(({ light, x, y }) => ({ id: light.place.id, x, y, r: light.core, w: nameWidth(light), h: NAME_H }));
    const placed = layoutNames(boxes, stage, sides, open);
    for (const [id, p] of placed) sides.set(id, p.spot);
    for (const light of lights) {
      const p = placed.get(light.place.id);
      if (p) {
        const el = nameOf(light);
        el.style.transform = `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px)`;
        el.style.opacity = "1";
      } else if (light.name && light.el) light.el.style.opacity = "0";
      light.name = p ?? null;
    }
    drawTip();
  }
  const nameWidth = (light: Light) => light.text + (eye.zoom > TIMES_FROM ? light.time.wide : 0);
  /** A light with no room for its name says it when the mouse is on it. */
  function drawTip() {
    const s = hovered === null ? undefined : seen.find((o) => o.light.place.id === hovered);
    const wanted = s && !s.light.name;
    tip.style.opacity = wanted ? "1" : "0";
    if (!s || !wanted) return;
    write(tip, s.light);
    const x = Math.min(Math.max(8, s.x - tip.offsetWidth / 2), stage.w - stage.side - tip.offsetWidth - 8);
    tip.style.transform = `translate(${x.toFixed(1)}px,${(s.y - s.light.core - 32).toFixed(1)}px)`;
  }

  function drawStars() {
    const s = Math.min(2, window.devicePixelRatio || 1);
    stars.width = Math.round(stage.w * s);
    stars.height = Math.round(stage.h * s);
    const sky = stars.getContext("2d")!;
    sky.scale(s, s);
    sky.fillStyle = "#e8eefc";
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < (stage.w * stage.h) / 5200; i++) {
      sky.globalAlpha = 0.18 + 0.5 * rnd() ** 3;
      const r = 0.35 + 0.55 * rnd() ** 2;
      sky.beginPath();
      sky.arc(rnd() * stage.w, rnd() * stage.h, r, 0, 7);
      sky.fill();
    }
  }

  function turn(to: View, ms = TURN_MS, ease = easeInOut) {
    coast = null;
    wantZoom = null;
    if (still() || !ready || same(view, to)) {
      turning = null;
      view = to;
    } else turning = { from: view, to, at: performance.now(), ms, ease };
    wake();
  }
  /** The stage as it will be once a panel has finished opening. */
  const settled = (): Stage => (room ? { ...stage, side: room.toSide, sheet: room.toSheet } : stage);

  // ── Your hand on it ──
  type Finger = { x: number; y: number };
  const hand = new Map<number, Finger>();
  let trail: (Finger & { t: number })[] = [];
  let moved = 0;
  const at = (e: MouseEvent): Finger => {
    const box = root.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  function hit(finger: Finger, reach: number): number | null {
    const dots = seen.filter((s) => s.lit >= 0.3).map(({ light, x, y }) => ({ id: light.place.id, x, y, r: light.core }));
    const labels = lights.flatMap((l) => (l.name ? { id: l.place.id, x: l.name.x, y: l.name.y, w: nameWidth(l), h: NAME_H } : []));
    return touched(finger, dots, labels, reach);
  }
  function spread() {
    const [a, b] = [...hand.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }
  function down(e: PointerEvent) {
    if (e.button !== 0 || hand.size === 2) return;
    root.setPointerCapture(e.pointerId);
    hand.set(e.pointerId, at(e));
    [turning, coast, wantZoom] = [null, null, null];
    if (hand.size === 1) [trail, moved] = [[], 0];
    else moved = 99; // two fingers are never a tap
    hover(null);
  }
  function move(e: PointerEvent) {
    const was = hand.get(e.pointerId);
    const now = at(e);
    if (!was) {
      if (e.pointerType === "mouse") hover(hit(now, 8));
      return;
    }
    if (hand.size === 2) {
      const a = spread();
      hand.set(e.pointerId, now);
      const b = spread();
      view = zoomAt(view, view.zoom + Math.log2(Math.max(1, b.d) / Math.max(1, a.d)), a, stage);
      view = drag(view, b.x - a.x, b.y - a.y, stage);
    } else {
      const [dx, dy] = [now.x - was.x, now.y - was.y];
      moved = Math.max(moved, Math.hypot(dx, dy));
      if (moved < 5) return; // a tap is never perfectly still
      hand.set(e.pointerId, now);
      view = drag(view, dx, dy, stage);
      trail = [...trail.filter((p) => e.timeStamp - p.t < 90), { ...now, t: e.timeStamp }];
      root.style.cursor = "grabbing";
    }
    wake();
  }
  function up(e: PointerEvent) {
    const was = hand.get(e.pointerId);
    if (!was) return;
    hand.delete(e.pointerId);
    root.style.cursor = "";
    if (hand.size > 0) {
      trail = [];
      return;
    }
    if (e.type === "pointercancel") return wake();
    if (moved < 5) tap(hit(was, e.pointerType === "mouse" ? 10 : 20), was, e.timeStamp);
    else if (trail.length > 1 && !still() && e.timeStamp - trail[trail.length - 1].t < 60) {
      const [a, b] = [trail[0], trail[trail.length - 1]];
      const ms = Math.max(8, b.t - a.t);
      coast = { x: (b.x - a.x) / ms, y: (b.y - a.y) / ms };
    }
    wake();
  }
  function hover(id: number | null) {
    if (hovered === id) return;
    hovered = id;
    root.style.cursor = id === null ? "" : "pointer";
    drawTip();
  }
  const leave = () => hover(null);
  function lookAt(to: LatLon) {
    looked = to;
    if (ready) turn(turnTo(turning?.to ?? view, to, settled()));
    else first = to;
  }
  /** A second press straight after one that opened a light is a double-click, not another choice. */
  function tap(id: number | null, spot: Finger, now: number) {
    if (opened && now - opened.at < 500 && Math.hypot(spot.x - opened.x, spot.y - opened.y) < 10) {
      // It stopped the turn the first one began, so that carries on.
      if (looked) lookAt(looked);
      return;
    }
    opened = id === null ? null : { ...spot, at: now };
    looked = null;
    events.onPick(id);
  }
  function twice(e: MouseEvent) {
    if (!opened) glideTo(view.zoom + 1, at(e));
  }
  function glideTo(zoom: number, point: { x: number; y: number } | null) {
    [turning, coast, toward] = [null, null, point];
    wantZoom = clampView({ ...view, zoom }).zoom;
    if (still()) [view, wantZoom] = [closer(wantZoom), null];
    wake();
  }
  function wheel(e: WheelEvent) {
    e.preventDefault();
    const lines = e.deltaMode === 1 ? 30 : e.deltaMode === 2 ? 300 : 1;
    // A trackpad pinch arrives as a wheel with Ctrl held, in much smaller steps.
    const step = -e.deltaY * lines * (e.ctrlKey ? 0.01 : 0.0026);
    // On a city, or its name, it is the city you mean and not the ground beside it.
    const point = at(e);
    const on = hit(point, 8);
    glideTo((wantZoom ?? view.zoom) + step, seen.find((s) => s.light.place.id === on) ?? point);
  }
  root.addEventListener("pointerdown", down);
  root.addEventListener("pointermove", move);
  root.addEventListener("pointerup", up);
  root.addEventListener("pointercancel", up);
  root.addEventListener("pointerleave", leave);
  root.addEventListener("wheel", wheel, { passive: false });
  root.addEventListener("dblclick", twice);

  /** Shown once both are in: the map, and where to look. */
  let mapped = false;
  let begin: (() => void) | null = null;
  /** A city picked from the list before then. */
  let first: LatLon | null = null;
  function reveal() {
    if (!mapped || !begin || !stage.w || gone) return;
    begin();
    begin = null;
    ready = true;
    root.dataset.ready = "true";
    events.onReady();
    wake();
  }
  tick();
  const load = painter.load().then(() => {
    mapped = true;
    reveal();
  });
  // The lights and the names still work over a plain sky, so a map that won't load is not an error.
  load.catch(() => {
    if (gone) return;
    if (painter.broken) return events.onBroken();
    mapped = true;
    reveal();
  });

  return {
    setData(data, from) {
      const near = data.home ?? homeView ?? data.places[0];
      const order = [...data.places].sort((a, b) => (near ? distanceKm(near, a) - distanceKm(near, b) : 0));
      const rank = new Map(order.map((p, i) => [p.id, i / Math.max(1, order.length)]));
      for (const l of lights) l.el?.remove();
      const before = ready && !still() ? lights.map((l) => l.place) : null;
      const light = (place: EarthSpotlight, area: EarthSpotlight | null, parts: boolean): Light => ({
        place,
        area,
        parts,
        core: Math.min(9, 1.9 + Math.sqrt(place.count) * 0.92),
        order: rank.get(area?.id ?? place.id) ?? 0,
        text: wide(`${place.name} `, "500 13px") + wide(place.count.toLocaleString(), "600 13px") + 2,
        time: { says: "", wide: 0 },
        el: null,
        name: null,
      });
      // Fullest first, areas and towns alike: names are given out in this order.
      lights = data.places.flatMap((p) => [light(p, null, p.towns !== undefined), ...(p.towns ?? []).map((t) => light(t, p, false))]).sort((a, b) => b.place.count - a.place.count);
      byId = new Map(lights.map((l) => [l.place.id, l]));
      lights.forEach(setTime);
      // A town that joins the light next door is not a light coming on.
      if (before) for (const { place } of lights) if (!before.some((p) => distanceKm(p, place) < AREA_KM)) added.set(place.id, 0);
      // It opened on nothing, so there was nowhere worth going back to.
      if (ready && cities === 0) homeView = opening(data.places, settled());
      cities = data.places.length;
      const home = data.home;
      lines = home
        ? data.places
            .slice(0, MOST_LINES)
            .map((p) => ({ place: p.id, order: rank.get(p.id) ?? 0, points: lineBetween(home, p) }))
            .filter((l) => l.points.length > 0)
        : [];
      if (ready) return wake();
      begin = () => {
        homeView = opening(data.places, settled());
        if (first) {
          glided = true;
          view = turnTo(from ?? homeView, first, settled());
          return;
        }
        if (from || glided || flight || !showing || still()) {
          glided ||= flight !== null;
          view = from ?? homeView;
          return;
        }
        glided = true;
        view = clampView({ lat: homeView.lat - 10, lon: homeView.lon + 52, zoom: WHOLE });
        turning = { from: view, to: homeView, at: performance.now() + 250, ms: GLIDE_MS, ease: easeInOut };
        [lighting, lit] = [{ at: performance.now() + 750, ms: GLIDE_MS }, 0];
      };
      reveal();
    },
    setStage(next, open) {
      picked = open;
      if (!next.w) return; // not measured yet
      const resized = next.w !== stage.w || next.h !== stage.h;
      const now = settled();
      if (resized && stage.w) land();
      if (resized || still() || !ready) {
        stage = next;
        room = null;
        if (resized) drawStars();
      } else if (next.side !== now.side || next.sheet !== now.sheet) {
        room = { side: stage.side, sheet: stage.sheet, toSide: next.side, toSheet: next.sheet, at: performance.now() };
      }
      reveal();
      wake();
    },
    lookAt,
    home: () => homeView && turn(homeView),
    zoomBy(step) {
      // From low orbit, further is the whole globe: there is nothing worth stopping at between them.
      const next = Math.max(WHOLE, Math.round(turning?.to.zoom ?? view.zoom) + step);
      const zoom = next > CLOSEST - 0.5 ? CLOSEST : next;
      const open = step > 0 ? lights.find((l) => l.place.id === picked) : undefined;
      turn(clampView({ ...view, ...(open && { lat: open.place.lat, lon: open.place.lon }), zoom }));
    },
    view: () => turning?.to ?? view,
    turned() {
      const at = turning?.to ?? view;
      return homeView && same(at, homeView) ? null : at;
    },
    go(to, crew, layers) {
      land(to);
      // Leaving, it finishes what it was doing on the way out. Coming back, all of that is done.
      if (to === "earth") {
        view = turning?.to ?? (wantZoom === null ? view : closer(wantZoom));
        [turning, coast, wantZoom, lighting, lit] = [null, null, null, null, 1];
      }
      if (crew) {
        if (!stage.w) {
          stage = crew.stage;
          drawStars();
        }
        flight = takeOff(to, crew, layers, root, hurry);
      } else for (const el of [layers.sky, layers.panel]) el.style.cssText = "";
      showing = flight !== null || to === "earth";
      tick();
      wake();
    },
    turn(to) {
      flight?.turn(to);
      return flight !== null;
    },
    destroy() {
      land();
      gone = true;
      cancelAnimationFrame(raf);
      root.removeEventListener("pointerdown", down);
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerup", up);
      root.removeEventListener("pointercancel", up);
      root.removeEventListener("pointerleave", leave);
      root.removeEventListener("wheel", wheel);
      root.removeEventListener("dblclick", twice);
      clearTimeout(next);
      painter.destroy();
      root.replaceChildren();
      delete root.dataset.ready;
    },
  };
}

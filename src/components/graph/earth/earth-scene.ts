import { EARTH_MAP, EARTH_NAME, EARTH_TIP } from "@/components/graph/earth/earth-look";
import { earthPainter, type EarthPainter } from "@/components/graph/earth/earth-painter";
import { WHOLE, between, clampView, drag, earthAt, lightScale, opening, see, turnTo, type Earth, type Stage, type View } from "@/lib/earth/camera";
import type { EarthData, EarthPlace, LatLon } from "@/lib/earth/earth-types";
import { distanceKm } from "@/lib/earth/distance";
import { layoutNames, type NamedLight } from "@/lib/earth/name-layout";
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
  setWhole(whole: boolean): void;
  view(): View;
  show(on: boolean): void;
  destroy(): void;
};
export type SceneEvents = {
  onPick(place: number | null): void;
  onWhole(whole: boolean): void;
};

const GLIDE_MS = 2100;
const TURN_MS = 900;
const ROOM_MS = 340;
/** Past this many, names and lines are a blur and a cost; every light is still drawn. */
const MOST_NAMES = 70;
const MOST_LINES = 60;
const LINE_STEPS = 48;
/** The most canvas pixels to fill: a big sharp screen gets a slightly softer Earth, not a slow one. */
const MAX_PIXELS = 6e6;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** The glide down is for the first look in a visit. */
let glided = false;

type Light = { place: EarthPlace; core: number; order: number; text: number; el: HTMLElement | null; shown: boolean };
type Line = { place: number; order: number; points: { lat: number; lon: number; lift: number; k: number }[] };
type Seen = { light: Light; x: number; y: number; lit: number };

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
  const core = stamp([[0, "#fffaf0"], [0.5, "#ffe5a8"], [1, "rgba(255,196,92,0)"]]);

  let stage: Stage = { w: 0, h: 0, side: 0, sheet: 0 };
  let view: View = { lat: 20, lon: -40, zoom: WHOLE };
  let homeView: View | null = null;
  let lights: Light[] = [];
  let lines: Line[] = [];
  let seen: Seen[] = [];
  const sides = new Map<number, number>();
  let picked: number | null = null;
  let hovered: number | null = null;
  let whole: boolean | null = null;
  let [showing, ready, gone] = [true, false, false];

  // What is moving. Each on its own clock, so a hand on the Earth stops the turn and nothing else.
  let turning: { from: View; to: View; at: number; ms: number; ease: (t: number) => number } | null = null;
  let room: { side: number; sheet: number; toSide: number; toSheet: number; at: number } | null = null;
  let lighting: { at: number; ms: number } | null = null;
  let lit = 1;
  let coast: { x: number; y: number } | null = null;
  let wantZoom: number | null = null;

  let raf = 0;
  let last = 0;
  let slow = 0;
  let soft = 1;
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
    if (coast) {
      view = drag(view, coast.x * dt, coast.y * dt, stage);
      const k = Math.exp(-dt / 210);
      coast = Math.hypot(coast.x, coast.y) < 0.02 ? null : { x: coast.x * k, y: coast.y * k };
    }
    if (wantZoom !== null) {
      const zoom = view.zoom + (wantZoom - view.zoom) * (1 - Math.exp(-dt / 70));
      const there = Math.abs(wantZoom - zoom) < 0.002;
      view = clampView({ ...view, zoom: there ? wantZoom : zoom });
      if (there) wantZoom = null;
    }
    const alive = Boolean(turning || room || lighting || coast || wantZoom !== null);
    const moving = alive || hand.size > 0;
    // A machine that can't keep up gets a softer Earth while it turns, and a sharp one at rest.
    if (moving && last && gap < 250) {
      slow = slow * 0.85 + gap * 0.15;
      if (slow > 26 && soft > 0.4) [soft, slow] = [soft * 0.75, 16];
    }
    last = alive ? now : 0;
    draw(moving);
    if (alive) wake();
  }

  function draw(moving: boolean) {
    const { w, h } = stage;
    const sharp = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (w * h)));
    const e = earthAt(view, stage);
    painter!.draw(e, w, h, moving ? sharp * soft : sharp);
    if (lightsAt.width !== Math.round(w * sharp) || lightsAt.height !== Math.round(h * sharp)) {
      lightsAt.width = Math.round(w * sharp);
      lightsAt.height = Math.round(h * sharp);
    }
    ctx.setTransform(sharp, 0, 0, sharp, 0, 0);
    ctx.clearRect(0, 0, w, h);
    drawLines(e);
    drawLights(e);
    drawNames();
    const nowWhole = view.zoom < 0.5;
    if (nowWhole !== whole) {
      whole = nowWhole;
      events.onWhole(nowWhole);
    }
  }

  /** How far a city's light has come on, nearest to you first. */
  const on = (order: number) => (lit === 1 ? 1 : clamp01((lit * 1.5 - order) / 0.5));

  function drawLines(e: Earth) {
    ctx.strokeStyle = "#f3cf83";
    ctx.lineCap = "round";
    for (const line of lines) {
      const upTo = LINE_STEPS * on(line.order);
      if (!upTo) continue;
      const open = line.place === picked;
      ctx.lineWidth = open ? 1.3 : 0.9;
      let from = see(e, line.points[0], line.points[0].lift);
      for (let i = 1; i <= upTo; i++) {
        const p = line.points[i];
        const to = see(e, p, p.lift);
        const near = clamp01((to.z + 0.12) / 0.25);
        if (near > 0) {
          ctx.globalAlpha = (open ? 0.75 : 0.24) * near * (0.35 + 0.65 * Math.sin(p.k * Math.PI));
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

  function drawLights(e: Earth) {
    seen = [];
    const crowd = lightScale(lights.length, stage, view.zoom);
    const size = (0.72 + 0.28 * Math.min(1, view.zoom)) * crowd;
    for (const light of lights) {
      const p = see(e, light.place);
      const up = clamp01((p.z - 0.04) / 0.1) * on(light.order);
      if (up === 0 || p.x < -40 || p.x > stage.w + 40 || p.y < -40 || p.y > stage.h + 40) continue;
      seen.push({ light, x: p.x, y: p.y, lit: up });
    }
    ctx.globalCompositeOperation = "lighter";
    for (let i = seen.length - 1; i >= 0; i--) {
      const { light, x, y, lit: up } = seen[i];
      const r = light.core * size;
      ctx.globalAlpha = up * Math.sqrt(crowd);
      ctx.drawImage(glow, x - r * 6.5, y - r * 6.5, r * 13, r * 13);
      ctx.globalAlpha = up;
      ctx.drawImage(core, x - r * 1.25, y - r * 1.25, r * 2.5, r * 2.5);
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    const open = seen.find((s) => s.light.place.id === picked);
    if (open) {
      ctx.strokeStyle = "rgba(253,224,150,.95)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(open.x, open.y, Math.max(13, open.light.core * size + 8), 0, 7);
      ctx.stroke();
    }
  }

  function nameOf(light: Light): HTMLElement {
    if (light.el) return light.el;
    const el = document.createElement("span");
    el.className = EARTH_NAME;
    write(el, light.place);
    names.append(el);
    return (light.el = el);
  }
  function write(el: HTMLElement, place: EarthPlace) {
    const count = document.createElement("b");
    count.textContent = place.count.toLocaleString();
    el.replaceChildren(`${place.name} `, count);
  }

  function drawNames() {
    const near = seen.filter((s) => s.lit > 0.6 || s.light.place.id === picked);
    const some = near.slice(0, MOST_NAMES);
    const open = near.find((s) => s.light.place.id === picked);
    if (open && !some.includes(open)) some.push(open);
    const boxes: NamedLight[] = some.map(({ light, x, y }) => ({ id: light.place.id, x, y, r: light.core, w: light.text, h: 17 }));
    const placed = layoutNames(boxes, stage, sides, picked);
    for (const [id, p] of placed) sides.set(id, p.spot);
    for (const light of lights) {
      const p = placed.get(light.place.id);
      if (p) {
        const el = nameOf(light);
        el.style.transform = `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px)`;
        el.style.opacity = "1";
      } else if (light.shown && light.el) light.el.style.opacity = "0";
      light.shown = Boolean(p);
    }
    drawTip();
  }
  /** A light with no room for its name says it when the mouse is on it. */
  function drawTip() {
    const s = hovered === null ? undefined : seen.find((o) => o.light.place.id === hovered);
    const wanted = s && !s.light.shown;
    tip.style.opacity = wanted ? "1" : "0";
    if (!s || !wanted) return;
    write(tip, s.light.place);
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
    if (still() || !ready) {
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
  const at = (e: PointerEvent): Finger => {
    const box = root.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  function hit({ x, y }: Finger, reach: number): number | null {
    let best: number | null = null;
    let nearest = Infinity;
    for (const s of seen) {
      if (s.lit < 0.3) continue;
      const d = Math.hypot(s.x - x, s.y - y) - s.light.core;
      if (d < reach && d < nearest) [nearest, best] = [d, s.light.place.id];
    }
    if (best !== null) return best;
    return lights.find((l) => l.shown && l.el && inside(l.el, x, y))?.place.id ?? null;
  }
  function inside(el: HTMLElement, x: number, y: number) {
    const [a, b] = [el.getBoundingClientRect(), root.getBoundingClientRect()];
    return x >= a.left - b.left - 4 && x <= a.right - b.left + 4 && y >= a.top - b.top - 6 && y <= a.bottom - b.top + 6;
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
      view = clampView({ ...view, zoom: view.zoom + Math.log2(Math.max(1, b.d) / Math.max(1, a.d)) * 0.8 });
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
    if (moved < 5) events.onPick(hit(was, e.pointerType === "mouse" ? 10 : 20));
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
  function wheel(e: WheelEvent) {
    e.preventDefault();
    const lines = e.deltaMode === 1 ? 30 : e.deltaMode === 2 ? 300 : 1;
    // A trackpad pinch arrives as a wheel with Ctrl held, in much smaller steps.
    const step = -e.deltaY * lines * (e.ctrlKey ? 0.008 : 0.0016);
    [turning, coast] = [null, null];
    wantZoom = clampView({ ...view, zoom: (wantZoom ?? view.zoom) + step }).zoom;
    if (still()) [view, wantZoom] = [{ ...view, zoom: wantZoom }, null];
    wake();
  }
  root.addEventListener("pointerdown", down);
  root.addEventListener("pointermove", move);
  root.addEventListener("pointerup", up);
  root.addEventListener("pointercancel", up);
  root.addEventListener("pointerleave", leave);
  root.addEventListener("wheel", wheel, { passive: false });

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
    wake();
  }
  const load = painter.load(EARTH_MAP).then(() => {
    mapped = true;
    reveal();
  });
  // The lights and the names still work over a plain sky, so a map that won't load is not an error.
  load.catch(() => {
    mapped = true;
    reveal();
  });

  return {
    setData(data, from) {
      const near = data.home ?? homeView ?? data.places[0];
      const order = [...data.places].sort((a, b) => (near ? distanceKm(near, a) - distanceKm(near, b) : 0));
      const rank = new Map(order.map((p, i) => [p.id, i / Math.max(1, order.length)]));
      const font = getComputedStyle(names).fontFamily;
      ctx.save();
      const measure = (text: string, weight: number) => {
        ctx.font = `${weight} 13px ${font}`;
        return ctx.measureText(text).width;
      };
      for (const l of lights) l.el?.remove();
      lights = data.places.map((place) => ({
        place,
        core: Math.min(9, 1.9 + Math.sqrt(place.count) * 0.92),
        order: rank.get(place.id) ?? 0,
        text: measure(`${place.name} `, 500) + measure(place.count.toLocaleString(), 600) + 2,
        el: null,
        shown: false,
      }));
      ctx.restore();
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
        if (from || glided || still()) {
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
      const resized = next.w !== stage.w || next.h !== stage.h;
      const now = settled();
      picked = open;
      if (resized || still() || !ready) {
        stage = next;
        room = null;
        if (resized && next.w) drawStars();
      } else if (next.side !== now.side || next.sheet !== now.sheet) {
        room = { side: stage.side, sheet: stage.sheet, toSide: next.side, toSheet: next.sheet, at: performance.now() };
      }
      reveal();
      wake();
    },
    lookAt(to) {
      if (ready) turn(turnTo(turning?.to ?? view, to, settled()));
      else first = to;
    },
    home: () => homeView && turn(homeView),
    setWhole: (out) => turn({ ...view, zoom: out ? WHOLE : 1 }),
    view: () => turning?.to ?? view,
    show(on) {
      showing = on;
      wake();
    },
    destroy() {
      gone = true;
      cancelAnimationFrame(raf);
      root.removeEventListener("pointerdown", down);
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerup", up);
      root.removeEventListener("pointercancel", up);
      root.removeEventListener("pointerleave", leave);
      root.removeEventListener("wheel", wheel);
      painter.destroy();
      root.replaceChildren();
      delete root.dataset.ready;
    },
  };
}

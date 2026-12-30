import { starPicture } from "@/components/graph/star-picture";
import type { Earth, Point, Stage } from "@/lib/earth/camera";
import { LET_GO, MOST_FLYERS, arrivals, ashore, flightAt, nearby, onTheWay, pickFlyers, plan, step, type Flyer, type Toward } from "@/lib/earth/flight";
import type { SkyStar } from "@/lib/graph/sky-stars";
import type { StarVisual } from "@/lib/graph/star-style";

/**
 * Everyone flying between the sky and the Earth, drawn.
 *
 * The sky itself is never touched. The flying stars are copies, on a canvas over everything that is
 * only there for the flight; the dark behind them is a layer of its own, so for a moment the real
 * sky, the copies and the Earth can all be on screen at once. `earth-scene.ts` runs it in the same
 * loop as the Earth, so the stars and the cities they land on can't drift apart.
 */
export type Crew = {
  /** Everyone who flies, where they are. */
  stars: SkyStar[];
  stage: Stage;
  homeOf(id: string): number | null;
  /** Settles once `homeOf` knows everyone; null if it already does. */
  known: Promise<unknown> | null;
};
/** The layers it fades. */
export type Layers = {
  sky: HTMLElement;
  /** What lies over the sky, with everything below in it. */
  panel: HTMLElement;
  night: HTMLElement;
  /** Where the flying stars are drawn. */
  stars: HTMLElement;
  /** The buttons and panels over the Earth. */
  over: HTMLElement;
};
export type Flight = {
  /** 0 is the sky, 1 the Earth. */
  readonly p: number;
  readonly toward: Toward;
  /** Still in its place, waiting for the page to catch up or for the Earth. */
  readonly holding: boolean;
  turn(toward: Toward): void;
  /** The next moment. true once it is there. */
  next(now: number, gap: number, ready: boolean): boolean;
  /** Draws everyone, and says how far on that leaves each city's light. */
  draw(e: Earth, spotOf: (place: number) => { at: Point; area: number | null } | null): Map<number, number>;
  /** Be there now: `toward`, or wherever it is told. */
  land(at?: Toward): void;
};

/** Handing the page from one view to the other takes a few long frames, so nothing moves until they are over. */
const STILL_MS = 100;
const STILL_AT_MOST_MS = 400;
/** A frame longer than this is one someone could notice. */
const LONG = 30;
const TAIL = 0.03;
/** How big a flying star is as it lands, glow and all. */
const LANDED = 26;
const GOLD = { fill: "#fabe5a", core: "#fff0c8" };
const GOLD_STAR = { disc: 7, glow: 3, spotlightBoost: 1, alphaScale: 1, ...GOLD } as StarVisual;
/** The view's own switch turns it round; anything else you touch lands it. */
const SWITCH = '[role="tab"][aria-controls^="constellation-"]';
/** Focus stays on the switch once it is pressed, so only its own keys are for it. */
const SWITCH_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Enter", " "]);
const TOUCHES = ["pointerdown", "wheel", "keydown"] as const;
const HELD_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

/** The full length once each way, then about half until the page is loaded again. */
const flown: Record<Toward, boolean> = { earth: false, sky: false };
let most = MOST_FLYERS;

/** Who would fly from this sky. Fewer on a machine that couldn't keep up last time. */
export const crewFrom = (stars: SkyStar[], stage: Stage) => pickFlyers(stars, stage, most);

let streak: HTMLCanvasElement | null = null;
/** A trail, bright at its right end, stretched and turned to fit: a gradient for each would be too slow. */
function trail(): HTMLCanvasElement {
  if (streak) return streak;
  streak = document.createElement("canvas");
  [streak.width, streak.height] = [64, 4];
  const c = streak.getContext("2d")!;
  const g = c.createLinearGradient(0, 0, 64, 0);
  g.addColorStop(0, "rgba(250,214,140,0)");
  g.addColorStop(1, "rgba(250,214,140,1)");
  c.fillStyle = g;
  c.fillRect(0, 1, 64, 2);
  return streak;
}

export function takeOff(to: Toward, { stars, stage, homeOf, known }: Crew, layers: Layers, earth: HTMLElement, onTouch: () => void): Flight {
  let [p, toward, started, held] = [to === "earth" ? 0 : 1, to, 0, true];
  let waiting = known !== null;
  const knows = () => void (waiting = false);
  known?.then(knows, knows);
  let [frames, long] = [0, 0];
  let crew: Flyer<SkyStar>[] = plan(stars, [], stage);
  let placed = false;

  const canvas = document.createElement("canvas");
  canvas.className = "absolute inset-0 size-full";
  const sharp = Math.min(2, window.devicePixelRatio || 1);
  [canvas.width, canvas.height] = [Math.round(stage.w * sharp), Math.round(stage.h * sharp)];
  const ctx = canvas.getContext("2d");
  layers.stars.append(canvas);
  layers.panel.dataset.flight = to;

  const styled = [layers.sky, layers.panel, layers.night, layers.over, earth];
  const written = new Map<HTMLElement, string>();
  function fade(el: HTMLElement, to: number, seen = to > 0) {
    const css = `transition:none;opacity:${to.toFixed(3)};visibility:${seen ? "visible" : "hidden"}`;
    if (written.get(el) === css) return;
    written.set(el, css);
    el.style.cssText = css;
  }
  function dress() {
    const now = flightAt(p);
    // Out of sight once it is dark, which is before anyone moves: hiding it costs a frame.
    fade(layers.sky, 1, toward === "sky" || now.night < 1);
    fade(layers.panel, 1);
    fade(layers.night, now.night, true);
    fade(earth, now.earth, true);
    fade(layers.over, now.over);
  }

  function touch(e: Event) {
    const key = e instanceof KeyboardEvent ? e.key : null;
    if (key && (HELD_KEYS.has(key) || (e as KeyboardEvent).repeat)) return;
    const onSwitch = e.target instanceof Element && e.target.closest(SWITCH);
    if (onSwitch && (key === null || SWITCH_KEYS.has(key))) return;
    onTouch();
  }
  for (const type of TOUCHES) window.addEventListener(type, touch, { capture: true, passive: true });
  dress();

  function star({ star: s }: Flyer<SkyStar>, x: number, y: number, alpha: number, gold: number) {
    const size = (s.size + (LANDED - s.size) * gold) * (1 + 0.35 * Math.sin(gold * Math.PI));
    const strength = alpha * (s.alpha + (1 - s.alpha) * gold);
    const stamp = (look: StarVisual, a: number) => {
      const picture = a > 0.004 && starPicture(look);
      if (!picture) return;
      ctx!.globalAlpha = a;
      ctx!.drawImage(picture.canvas, x - size / 2, y - size / 2, size, size);
    };
    // One color goes as the other comes, and together they never dip.
    const own = strength * (1 - gold * gold);
    if (typeof s.look !== "string") stamp(s.look, own);
    else if (own > 0.004) {
      ctx!.globalAlpha = own;
      ctx!.fillStyle = s.look;
      ctx!.beginPath();
      ctx!.arc(x, y, s.size / 2, 0, 7);
      ctx!.fill();
    }
    stamp(typeof s.look === "string" ? GOLD_STAR : { ...s.look, ...GOLD }, strength * (1 - (1 - gold) ** 2));
  }

  return {
    get p() {
      return p;
    },
    get toward() {
      return toward;
    },
    get holding() {
      return held;
    },
    turn(next) {
      toward = layers.panel.dataset.flight = next;
      dress();
    },
    next(now, gap, ready) {
      started ||= now;
      if (held && (now - started < STILL_MS || (gap > LONG && now - started < STILL_AT_MOST_MS))) return false;
      if (toward === "sky" && waiting && p === 1) return false;
      const was = p;
      p = step(p, gap, toward, !flown[toward], ready && !waiting);
      // Counted only while it moves: waiting for the Earth says nothing about this machine.
      if (!held && p !== was) {
        frames++;
        if (gap > LONG) long++;
      }
      held = p === was;
      dress();
      return p === (toward === "earth" ? 1 : 0);
    },
    draw(e, spotOf) {
      if (!placed && !waiting && (p > LET_GO || toward === "sky")) {
        placed = true;
        const place = (id: string) => {
          const home = homeOf(id);
          return home !== null && spotOf(home) ? home : null;
        };
        crew = plan(stars, stars.map((s) => place(s.id)), stage);
      }
      const there = new Map<number, { x: number; y: number; area: number | null }>();
      const home = (id: number) => {
        const known = there.get(id);
        if (known) return known;
        const { at, area } = spotOf(id)!;
        const spot = { ...nearby(ashore(e, at), stage), area };
        there.set(id, spot);
        return spot;
      };
      const landed: { place: number | null; home: number }[] = [];
      const behind = p + (toward === "earth" ? -TAIL : TAIL);
      const trails = long < 5;
      const shown = flightAt(p).stars;
      ctx?.setTransform(sharp, 0, 0, sharp, 0, 0);
      ctx?.clearRect(0, 0, stage.w, stage.h);
      const now = crew.map((f) => {
        const to = f.place === null ? null : home(f.place);
        const at = onTheWay(f, p, to);
        if (to) landed.push({ place: f.place, home: at.home }, { place: to.area, home: at.home });
        return { f, to, at };
      });
      if (!ctx) return arrivals(landed);
      if (trails) {
        for (const { f, to, at } of now) {
          if (!to || at.gold <= 0.01 || at.alpha === 0) continue;
          const from = onTheWay(f, behind, to);
          const [dx, dy] = [at.x - from.x, at.y - from.y];
          const length = Math.hypot(dx, dy);
          if (length < 3) continue;
          ctx.setTransform((sharp * dx) / length, (sharp * dy) / length, (-sharp * dy) / length, (sharp * dx) / length, from.x * sharp, from.y * sharp);
          ctx.globalAlpha = 0.5 * at.alpha * Math.sin(at.gold * Math.PI);
          ctx.drawImage(trail(), 0, -1.5, length, 3);
        }
        ctx.setTransform(sharp, 0, 0, sharp, 0, 0);
      }
      for (const { f, at } of now) if (at.alpha > 0) star(f, at.x, at.y, at.alpha * shown, at.gold);
      return arrivals(landed);
    },
    land(at = toward) {
      for (const type of TOUCHES) window.removeEventListener(type, touch, { capture: true });
      canvas.remove();
      delete layers.panel.dataset.flight;
      for (const el of styled) el.style.cssText = "";
      // The panel fades away by itself when there is no flight. After one it has already gone.
      if (at === "sky") layers.panel.style.cssText = "transition:none;visibility:hidden";
      flown[toward] ||= p > LET_GO;
      if (frames > 20 && long > frames / 3) most = Math.max(100, most >> 1);
    },
  };
}

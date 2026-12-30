import { starPicture } from "@/components/graph/star-picture";
import type { Earth, Point, Stage } from "@/lib/earth/camera";
import { LET_GO, arrivals, ashore, flightAt, nearby, onTheWay, pickFlyers, plan, seenIt, step, type Flyer, type Toward } from "@/lib/earth/flight";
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
/** A frame longer than this is one someone could notice. A phone saving its battery takes 33 on purpose. */
const LONG = 40;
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
/** What this machine can keep up with. When it can't, the trails go first, then some of the stars. */
let trails = true;
let part = 1;
/** More long frames than this in one flight, and something goes. */
const FEW = 2;

/** Who would fly from this sky. Fewer on a machine that couldn't keep up last time. */
export const crewFrom = (stars: SkyStar[], stage: Stage) => pickFlyers(stars, stage, part);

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

const dots = new Map<string, HTMLCanvasElement>();
/** A star of the far view, where it is only a dot. */
function dot(color: string): HTMLCanvasElement {
  const known = dots.get(color);
  if (known) return known;
  const made = document.createElement("canvas");
  made.width = made.height = 16;
  const c = made.getContext("2d")!;
  c.fillStyle = color;
  c.arc(8, 8, 8, 0, 7);
  c.fill();
  dots.set(color, made);
  return made;
}
/** As it is in the sky, and as it lands. Looked up once: doing it for every star in every frame shows. */
function pictures({ look }: SkyStar) {
  if (typeof look === "string") return { own: dot(look), gold: starPicture(GOLD_STAR)?.canvas };
  return { own: starPicture(look)?.canvas, gold: starPicture({ ...look, ...GOLD })?.canvas };
}

export function takeOff(to: Toward, { stars, stage, homeOf, known }: Crew, layers: Layers, earth: HTMLElement, onTouch: () => void): Flight {
  let [p, toward, started, held] = [to === "earth" ? 0 : 1, to, 0, true];
  let waiting = known !== null;
  const knows = () => void (waiting = false);
  known?.then(knows, knows);
  /** The nearest to the sky and to the Earth it has been. */
  let [low, high] = [p, p];
  let long = 0;
  let tails = trails ? 1 : 0;
  /** Frames since the sky was hidden, which takes a long one: nobody leaves until it is over. */
  let dark = 0;
  let crew: Flyer<SkyStar>[] = plan(stars, [], stage);
  let placed = false;
  const looks = new Map(stars.map((s) => [s, pictures(s)]));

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
    dark = toward === "earth" && now.night === 1 ? dark + 1 : 0;
    fade(layers.panel, 1);
    fade(layers.night, now.night, true);
    // Never quite gone: the browser gets ready to draw a layer only once it shows, and that takes
    // it a few long frames, which nobody sees while everyone is still in their place.
    fade(earth, Math.max(0.004, now.earth), true);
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
    const look = looks.get(s)!;
    const stamp = (picture: HTMLCanvasElement | undefined, across: number, a: number) => {
      if (!picture || a < 0.02) return;
      ctx!.globalAlpha = a;
      ctx!.drawImage(picture, x - across / 2, y - across / 2, across, across);
    };
    // One color goes as the other comes, and together they never dip. Halfway there it is all gold.
    const turned = Math.min(1, gold / 0.6);
    stamp(look.own, typeof s.look === "string" ? s.size : size, strength * (1 - turned * turned));
    stamp(look.gold, size, strength * (1 - (1 - turned) ** 2));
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
      p = step(p, gap, toward, !flown[toward], ready && !waiting && dark > 1, long > FEW);
      [low, high] = [Math.min(low, p), Math.max(high, p)];
      // Counted only while they fly: what comes before says nothing about this machine.
      if (!held && was > LET_GO && was < 1 && gap > LONG) long++;
      if (long > FEW) tails = Math.max(0, tails - 0.15);
      held = p === was;
      dress();
      return p === (toward === "earth" ? 1 : 0);
    },
    draw(e, spotOf) {
      // Not before anyone leaves: turned round while it waits, it doesn't know yet where they live.
      if (!placed && !waiting && p > LET_GO) {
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
      if (tails > 0) {
        for (const { f, to, at } of now) {
          if (!to || at.gold <= 0.01 || at.alpha === 0) continue;
          const from = onTheWay(f, behind, to);
          const [dx, dy] = [at.x - from.x, at.y - from.y];
          const length = Math.hypot(dx, dy);
          if (length < 3) continue;
          ctx.setTransform((sharp * dx) / length, (sharp * dy) / length, (-sharp * dy) / length, (sharp * dx) / length, from.x * sharp, from.y * sharp);
          ctx.globalAlpha = 0.5 * tails * at.alpha * Math.sin(at.gold * Math.PI);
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
      flown[toward] ||= seenIt(p, toward === "earth" ? low : high);
      if (long > FEW) [trails, part] = [false, trails ? part : Math.max(0.25, part / 2)];
    },
  };
}

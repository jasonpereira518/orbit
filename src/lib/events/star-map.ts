/**
 * The night sky an event wears when it has no cover photo: where every star goes.
 *
 * ## What it says
 *
 * Every event has a constellation of its own, worked out from its id. It starts as seven faint
 * stars. Each person already in the network turns the next star gold, and from the eighth the
 * shape grows, up to fourteen. Everyone else on the guest list is a white star in the sky around
 * it, and people known beyond the fourteenth are gold ones out there with them.
 *
 * ## Why nothing ever moves
 *
 * Star `i` is placed from the event's id and the stars before it, never from the counts. So
 * connecting with someone can only light a star or add one, and the picture someone recognises
 * their event by stays the picture. `scripts/smoke-event-star-map.ts` pins that, over many ids.
 *
 * Pure: no DOM, no DB, no React. Safe to import from a client component.
 */

/** The faint shape every event starts with, and the most the shape grows to. */
export const FIGURE_MIN = 7;
export const FIGURE_MAX = 14;

/**
 * `card`: shape and guests share one frame, 5:2 like the card's cover.
 * `hero`: the shape has a frame of its own, because the event page puts it beside the title on a
 * wide screen and above it on a phone. Its guests are spread over whatever box the sky fills.
 */
export const STAR_MAP_SHAPES = {
  card: { width: 500, height: 200, figureWidth: 500, figureHeight: 200, cx: 250, cy: 108, rx: 184, ry: 66, minGap: 24, maxField: 40 },
  hero: { width: 1000, height: 200, figureWidth: 460, figureHeight: 170, cx: 230, cy: 85, rx: 214, ry: 72, minGap: 26, maxField: 160 },
} as const;

export type StarMapShape = keyof typeof STAR_MAP_SHAPES;
export type StarPoint = { x: number; y: number };
/** `size` runs 0 (most of them) to 3 (the few bright ones). */
export type FieldStar = StarPoint & { gold: boolean; size: 0 | 1 | 2 | 3 };
/** Two indexes into `figure`: a star already there, then the one that joined it. */
export type StarLink = readonly [from: number, to: number];

export type StarMap = {
  figure: StarPoint[];
  /** `links[i]` joins star `i + 1` to an earlier one. */
  links: StarLink[];
  /** How many of `figure`, from the first, are gold. */
  lit: number;
  field: FieldStar[];
};

/** The same endless sequence of numbers in [0, 1) for the same text (FNV-1a into mulberry32). */
function sequence(seed: string): () => number {
  let a = 2166136261;
  for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `Math.hypot`, several times faster. A list draws a hundred of these. */
const length = (x: number, y: number) => Math.sqrt(x * x + y * y);
const distance = (a: StarPoint, b: StarPoint) => length(a.x - b.x, a.y - b.y);

function distanceToLine(p: StarPoint, a: StarPoint, b: StarPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return length(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

const turn = (a: StarPoint, b: StarPoint, c: StarPoint) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
const crosses = (a: StarPoint, b: StarPoint, c: StarPoint, d: StarPoint) =>
  turn(a, b, c) !== turn(a, b, d) && turn(c, d, a) !== turn(c, d, b);

type Frame = (typeof STAR_MAP_SHAPES)[StarMapShape];
type Figure = { stars: StarPoint[]; links: StarLink[] };

/** Closer than this, a star reads as sitting on a line it has nothing to do with. */
const LINE_CLEARANCE = 12;

/** One attempt at a shape, or null when a star could not be placed cleanly. */
function drawFigure(seed: string, f: Frame): Figure | null {
  const next = sequence(seed);
  const stars: StarPoint[] = [];
  const links: StarLink[] = [];
  const ideal = f.rx * 0.4;

  while (stars.length < FIGURE_MAX) {
    let best: { p: StarPoint; from: number; score: number } | null = null;
    for (let tries = 0; tries < 30; tries++) {
      const angle = next() * Math.PI * 2;
      const reach = Math.sqrt(next());
      const p = { x: Math.round(f.cx + Math.cos(angle) * reach * f.rx), y: Math.round(f.cy + Math.sin(angle) * reach * f.ry) };
      if (stars.length === 0) {
        best = { p, from: -1, score: 0 };
        break;
      }
      let from = 0;
      for (let i = 1; i < stars.length; i++) if (distance(stars[i], p) < distance(stars[from], p)) from = i;
      const gap = distance(stars[from], p);
      if (gap < f.minGap) continue;
      // Even steps, and a preference for carrying on from a loose end over branching.
      const joined = links.filter(([a, b]) => a === from || b === from).length;
      const score = -Math.abs(gap - ideal) - Math.max(0, joined - 1) * ideal * 0.5;
      if (best && score <= best.score) continue;
      const tangled =
        links.some(([a, b]) => distanceToLine(p, stars[a], stars[b]) < LINE_CLEARANCE) ||
        links.some(([a, b]) => a !== from && b !== from && crosses(p, stars[from], stars[a], stars[b])) ||
        stars.some((s, i) => i !== from && distanceToLine(s, p, stars[from]) < LINE_CLEARANCE);
      if (!tangled) best = { p, from, score };
    }
    if (!best) return null;
    if (best.from >= 0) links.push([best.from, stars.length]);
    stars.push(best.p);
  }

  // The seven an event starts with have to read as a shape on their own.
  const xs = stars.slice(0, FIGURE_MIN).map((s) => s.x);
  return Math.max(...xs) - Math.min(...xs) >= f.figureWidth * 0.42 ? { stars, links } : null;
}

function figureFor(id: string, shape: StarMapShape): Figure {
  for (let attempt = 0; ; attempt++) {
    const figure = drawFigure(`${id}:${attempt}`, STAR_MAP_SHAPES[shape]);
    if (figure) return figure;
  }
}

/** Where guest `i` stands depends on the ones before it, so a longer list only adds to the end. */
function drawField(id: string, count: number, shape: StarMapShape, figure: Figure): Omit<FieldStar, "gold">[] {
  const { width, height } = STAR_MAP_SHAPES[shape];
  const next = sequence(`${id}:guests`);
  const stars: Omit<FieldStar, "gold">[] = [];
  for (let i = 0; i < count; i++) {
    let best: StarPoint = { x: 0, y: 0 };
    let room = -1;
    for (let tries = 0; tries < 6; tries++) {
      const p = { x: Math.round(5 + next() * (width - 10)), y: Math.round(5 + next() * (height - 10)) };
      let d = Infinity;
      for (const s of stars) d = Math.min(d, distance(s, p) * 1.4);
      // On the event page the shape is laid out by CSS, so there is no one place to keep clear.
      if (shape === "card") for (const [a, b] of figure.links) d = Math.min(d, distanceToLine(p, figure.stars[a], figure.stars[b]));
      if (d > room) [best, room] = [p, d];
    }
    const u = next();
    stars.push({ ...best, size: u < 0.5 ? 0 : u < 0.82 ? 1 : u < 0.96 ? 2 : 3 });
  }
  return stars;
}

const whole = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);

export function eventStarMap(input: {
  id: string;
  /** Everyone on the guest list. */
  guests: number;
  /** How many of them are already in the network: the card's "11 of 42 connected". */
  known: number;
  shape: StarMapShape;
}): StarMap {
  const known = whole(input.known);
  const guests = Math.max(whole(input.guests), known);
  const size = Math.max(FIGURE_MIN, Math.min(known, FIGURE_MAX));
  const lit = Math.min(known, FIGURE_MAX);

  const others = Math.max(0, guests - size);
  const drawn = Math.min(others, STAR_MAP_SHAPES[input.shape].maxField);
  // One gold star each while there is room; past the cap, gold keeps its share of the room.
  const gold = others > 0 ? Math.ceil(((known - lit) * drawn) / others) : 0;

  const figure = figureFor(input.id, input.shape);
  return {
    figure: figure.stars.slice(0, size),
    links: figure.links.slice(0, size - 1),
    lit,
    field: drawField(input.id, drawn, input.shape, figure).map((s, i) => ({ ...s, gold: i < gold })),
  };
}

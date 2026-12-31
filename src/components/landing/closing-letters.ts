import { ease, scrub01 } from "@/lib/motion";

/**
 * The very end of the landing page: the stars around the closing's headline let go of their rings,
 * come down past the answers, and pile up into the footer's word, "Orbit". This says where the
 * word's stars sit, which star of the rings each one comes from, and how it gets there.
 * closing-rings.ts draws it. Pure, so the smoke suite can check it.
 */

export type Place = { x: number; y: number };
/** One star of the finished word. `row` is how far down the letters it is, 0 to 1. */
export type Letter = Place & { size: number; light: number; big: boolean; row: number };
/** How something falls: when (parts of the way from the rings to the page's end), how far it swings
 * wide of the straight line (px), and how much it wavers. `late`: when it starts to come across. */
type Way = { at: number; span: number; wide: number; deep: number; sway: number; wave: number; late: number };

/** The word's width against its height, from the top of the "b" to its feet. */
export const WORD_SHAPE = 3.4;

/** Numbers from 0 to 1 that look random but come out the same every time, so scrolling back shows
 * the same sky. */
export function dice(seed: number) {
  return () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
}

export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** The three people, in the order of the markup: how each falls (`wide` and `deep` in parts of the
 * window) and how far round its ring it goes meanwhile (radians). The second stays out to the side,
 * clear of the buttons, and comes in last. */
export const LANDINGS = [
  { at: 0.1, span: 0.66, wide: 0.05, deep: -0.06, sway: 0, wave: 0, late: 0, round: 0.5 }, // into the b
  { at: 0.24, span: 0.74, wide: 0, deep: -0.04, sway: 0, wave: 0, late: 0.78, round: -0.24 }, // the dot of the i
  { at: 0.05, span: 0.64, wide: -0.06, deep: -0.04, sway: 0, wave: 0, late: 0, round: -0.3 }, // into the O
];

/** How far down something is when the page is `f` of the way from the finished rings to its end. */
export const fallen = ({ at, span }: Pick<Way, "at" | "span">, f: number) => scrub01(f, at, at + span);

/** Where something is, `k` of the way from `a` to `b`. */
export function onTheWay(a: Place, b: Place, way: Way, k: number): Place {
  const e = ease(k, 0, 1);
  const out = Math.sin(Math.PI * e);
  const waver = Math.sin(k * way.wave * Math.PI) * way.sway * (1 - k);
  return {
    x: mix(a.x, b.x, way.late ? ease(k, way.late, 1) : e) + out * way.wide + waver,
    y: mix(a.y, b.y, 0.45 * k + 0.55 * e) + out * way.deep,
  };
}

/** The word's stars: a few bright ones well apart, then small ones packed along the edges of the
 * letters, then uneven ones inside. `inside` is true where a place is in a letter. */
export function letterStars(
  inside: (x: number, y: number) => boolean,
  width: number,
  height: number,
  small: boolean
) {
  const r = dice(977);
  const pitch = Math.max(small ? 2.7 : 3.6, width / 232);
  const stars: Letter[] = [];
  const cells = new Map<number, Letter[]>(); // by place, so that only neighbours are compared
  const cell = (x: number, y: number) => Math.floor(x / pitch) * 4096 + Math.floor(y / pitch);
  const crowded = (x: number, y: number, room: number) => {
    for (let i = -1; i < 2; i++)
      for (let j = -1; j < 2; j++)
        for (const s of cells.get(cell(x + i * pitch, y + j * pitch)) ?? [])
          if (Math.hypot(s.x - x, s.y - y) < room) return true;
    return false;
  };
  const add = (x: number, y: number, size: number, light: number, big = false) => {
    const star = { x, y, size: size * pitch, light, big, row: Math.min(1, Math.max(0, y / height)) };
    const at = cell(x, y);
    if (!cells.has(at)) cells.set(at, []);
    cells.get(at)!.push(star);
    stars.push(star);
  };
  const deepInside = (x: number, y: number, by: number) =>
    inside(x, y) && inside(x + by, y) && inside(x - by, y) && inside(x, y + by) && inside(x, y - by);

  for (let i = 0; i < 4000 && stars.length < (small ? 12 : 20); i++) {
    const [x, y] = [r() * width, r() * height];
    const apart = stars.every((s) => Math.hypot(s.x - x, s.y - y) > width * 0.062);
    if (apart && deepInside(x, y, pitch)) add(x, y, mix(0.3, 0.46, r()), 1, true);
  }

  const rim: [number, number][] = [];
  for (let y = 0; y <= height + 4; y += 0.5) // the round letters hang below the line a little
    for (let x = -4; x <= width + 4; x += 0.5) if (inside(x, y) && !deepInside(x, y, 0.5)) rim.push([x, y]);
  for (let i = rim.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [rim[i], rim[j]] = [rim[j], rim[i]];
  }
  for (const [x, y] of rim)
    if (!crowded(x, y, pitch * (0.42 + 0.4 * r()))) add(x, y, 0.13 + 0.2 * r() ** 1.8, 0.5 + 0.5 * r());

  for (let i = (6 * width * height) / pitch ** 2; i > 0; i--) {
    const [x, y] = [r() * width, r() * height];
    if (inside(x, y) && !crowded(x, y, pitch * 0.66)) add(x, y, 0.13 + 0.25 * r() ** 2.4, 0.45 + 0.55 * r() ** 1.2);
  }
  return stars;
}

/**
 * Every star of the word, with the star of the rings it comes from: left to left and right to
 * right, so that they don't have to cross. The word has more stars than the rings, so each of those
 * is the `first` of a few; the others part from it as they fall.
 */
export function fallers<Ringed extends { turn: number; tint: string }>(
  word: readonly Letter[],
  ringed: readonly Ringed[],
  { w, h, small }: { w: number; h: number; small: boolean }
) {
  if (!word.length || !ringed.length) return [];
  const r = dice(1919);
  const gauss = () => r() + r() + r() + r() - 2;
  const from = [...ringed].sort((a, b) => Math.cos(a.turn) - Math.cos(b.turn));
  const to = word
    .map((star) => ({ star, x: star.x + 60 * gauss() }))
    .sort((a, b) => a.x - b.x)
    .map(({ star }) => star);
  const count = Math.max(from.length, to.length);
  const pick = <T>(list: readonly T[], i: number) => Math.floor((i * list.length) / count);
  return Array.from({ length: count }, (_, i) => {
    const ring = from[pick(from, i)];
    const star = to[pick(to, i)];
    // White at the top of the letters and gold at their feet.
    const gold = Math.min(1, Math.max(0, (star.row - 0.3) / 0.62 + (r() - 0.5) * 0.5));
    const start = ring.tint.split(",").map(Number);
    const end = [mix(232, 246, gold), mix(241, 199, gold), mix(250, 92, gold)];
    return {
      from: ring,
      to: star,
      first: !i || pick(from, i) !== pick(from, i - 1),
      // The feet of the letters fill first.
      at: 0.05 + 0.2 * (1 - star.row) + 0.1 * r(),
      span: 0.62,
      wide: gauss() * w * (small ? 0.09 : 0.045),
      deep: gauss() * h * 0.05,
      sway: (r() - 0.5) * (small ? 16 : 36),
      wave: 2 + 2.4 * r(),
      late: 0,
      dim: 0.42 + 0.5 * r() ** 2, // on the way, if it is not the first
      colors: [0, 1, 2, 3, 4].map((n) => `rgb(${end.map((v, j) => Math.round(mix(start[j], v, n / 4)))})`),
    };
  });
}

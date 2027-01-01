/**
 * The Earth's map, in squares, so a close look costs a few of them and not the whole world.
 *
 * It is NASA's own grid: level 0 is squares of 288 degrees, and every level halves that. Orbit
 * keeps the whole Earth as one small picture, and the squares down to about 2 km a pixel. Closer
 * than that they are NASA's, and the closest of all, over NASA's last, are Europe's. Those are
 * passed along by `/earth-tiles`, so neither of them ever sees who is looking.
 *
 * Pure: `scripts/smoke-earth-map.ts` holds it to the files that are really there.
 */
import { groundAt, shortTurn, type Earth, type Stage } from "@/lib/earth/camera";
import kept from "@/lib/earth/map-tiles.json";

export type Layer = "day" | "night";
type Levels = { from: number; to: number };

/** A changed map gets a new number: browsers keep the old one for a year. `docs/brand.md` says how it is made. */
export const EARTH_MAP = "/graph/earth-2";
export const TILE = 512;
/** The whole Earth in one picture is as sharp as this. */
export const BASE_LEVEL = 2;
/** The last of NASA's, 500 m a pixel. */
export const NASA_LEVEL = 7;
/** Europe's, 250 m a pixel: land only, by day only, and nothing where it has nothing. */
export const CLOSEST_LEVEL = 8;
/** Asked for at once. At about twenty-five, Europe's server turns everyone away. */
export const CLOSEST_AT_ONCE = 3;
const EUROPE_LAT = { north: 83, south: -60 };
export const STORED: Record<Layer, Levels> = { day: { from: 3, to: 5 }, night: { from: 3, to: 4 } };
/** City lights are soft, so they are one level behind the ground they sit on, and always NASA's. */
export const NEAR: Record<Layer, Levels> = { day: { from: 6, to: CLOSEST_LEVEL }, night: { from: 5, to: CLOSEST_LEVEL - 1 } };

export function gridOf(level: number) {
  const deg = 288 / 2 ** level;
  return { deg, cols: Math.ceil(360 / deg), rows: Math.ceil(180 / deg) };
}
/** Pixels in a degree. */
export const density = (level: number) => TILE / gridOf(level).deg;

/** Whether there is anything to show there. Open sea by day and dark ground by night have no square. */
export function hasTile(layer: Layer, level: number, row: number, col: number): boolean {
  const { rows, cols } = gridOf(level);
  if (level < STORED[layer].from || level > NEAR[layer].to || row < 0 || col < 0 || row >= rows || col >= cols) return false;
  const { deg } = gridOf(level);
  if (layer === "day" && level === CLOSEST_LEVEL && (90 - (row + 1) * deg >= EUROPE_LAT.north || 90 - row * deg <= EUROPE_LAT.south)) return false;
  // NASA has them all, so what is worth asking for is whatever is inside one worth keeping.
  const up = Math.max(0, level - STORED[layer].to);
  const [r, c] = [row >> up, col >> up];
  const i = r * gridOf(level - up).cols + c;
  const bits = (kept[layer] as Record<string, string>)[level - up];
  return ((parseInt(bits[i >> 2] ?? "0", 16) >> (i & 3)) & 1) === 1;
}

export const tileUrl = (layer: Layer, level: number, row: number, col: number) =>
  level <= STORED[layer].to ? `${EARTH_MAP}/${layer}/${level}/${row}-${col}.webp` : `/earth-tiles/${layer}/${level}/${row}-${col}.jpg`;

/** Canvas pixels in a degree of this view. Nearer the poles squares are narrow, and so need less. */
export const needFor = (e: Earth, scale: number) => ((e.r * scale * Math.PI) / 180) * Math.sqrt(Math.max(0.2, Math.cos((e.lat * Math.PI) / 180)));

/** Stretched more than this, a level looks soft. */
const STRETCH = 0.7;
/** NASA's level to show: a little stretched is fine, half again is not. Slow to change its mind. */
export function levelFor(need: number, was: number, most = NASA_LEVEL): number {
  let level = BASE_LEVEL;
  while (level < most && density(level) < need * STRETCH) level++;
  return level === was - 1 && was <= most && density(level) < need * 0.8 ? was : level;
}

/** How many squares to hold at once, for a canvas of this many pixels. Europe's are used smaller. */
export const sheetSize = (w: number, h: number, level = NASA_LEVEL) =>
  level === CLOSEST_LEVEL ? { cols: Math.min(8, Math.ceil(w / 200) + 1), rows: Math.min(6, Math.ceil(h / 256) + 1) } : { cols: Math.min(8, Math.ceil(w / 270) + 1), rows: Math.min(6, Math.ceil(h / 366) + 2) };

const MOST_OF_IT = 0.75;
/** Europe's comes in over NASA's between these, as shares of NASA's full size. */
const FADES = { from: 0.8, to: 0.9 };
/** How much of Europe's shows, 0 to 1: it comes and goes with the zoom, so it never pops. */
export const closestShare = (e: Earth, scale: number) => Math.min(1, Math.max(0, (needFor(e, scale) / density(NASA_LEVEL) - FADES.from) / (FADES.to - FADES.from)));
/**
 * Whether to lay Europe's squares over NASA's last. Theirs are so much crisper that they are worth
 * having once NASA's is at about full size, which is as close as a phone gets, as long as a sheet
 * of them covers all but the edges. `was` is whether they are there now: slow to change its mind too.
 */
export function wantsClosest(e: Earth, stage: Stage, scale: number, was: boolean): boolean {
  const stretched = needFor(e, scale) / density(NASA_LEVEL);
  if (stretched > (was ? 0.92 : 1) / STRETCH) return true;
  const { cols, rows } = sheetSize(stage.w * scale, stage.h * scale, CLOSEST_LEVEL);
  const tall = ((e.r * scale * Math.PI) / 180) * gridOf(CLOSEST_LEVEL).deg * (was ? 1.08 : 1);
  const wide = tall * Math.cos((e.lat * Math.PI) / 180);
  return stretched > (was ? FADES.from : 0.9) && (cols - 1) * wide >= stage.w * scale * MOST_OF_IT && (rows - 1) * tall >= stage.h * scale * MOST_OF_IT;
}

export type Square = {
  row: number;
  col: number;
  /** The column counted on past the edge of the map, so a sheet over the date line is one piece. */
  at: number;
};
/**
 * The sheet of squares under a view: its first column and row, and the ones on screen, middle
 * first. `was` is the column it started at before, so crossing the date line isn't starting over.
 */
export function squaresFor(e: Earth, stage: Stage, level: number, size: { cols: number; rows: number }, was = 0): { col: number; row: number; squares: Square[] } {
  const { deg, cols, rows } = gridOf(level);
  let [west, east, north, south] = [Infinity, -Infinity, Infinity, -Infinity];
  const see = (x: number, y: number) => {
    const g = groundAt(e, { x, y });
    return g && { u: (e.lon + shortTurn(e.lon, g.lon) + 180) / deg, v: (90 - g.lat) / deg };
  };
  for (let i = 0; i <= 12; i++)
    for (let j = 0; j <= 10; j++) {
      const g = see((stage.w * i) / 12, (stage.h * j) / 10);
      if (!g) continue;
      [west, east, north, south] = [Math.min(west, g.u), Math.max(east, g.u), Math.min(north, g.v), Math.max(south, g.v)];
    }
  if (west > east) return { col: was, row: 0, squares: [] };
  const middle = see((stage.w - stage.side) / 2, (stage.h - stage.sheet) * 0.56) ?? { u: (west + east) / 2, v: (north + south) / 2 };
  const about = { u: east - west < size.cols - 1 ? (west + east) / 2 : middle.u, v: south - north < size.rows - 1 ? (north + south) / 2 : middle.v };
  const start = Math.round(about.u - size.cols / 2);
  const col = start + cols * Math.round((was - start) / cols);
  const row = Math.max(0, Math.min(rows - size.rows, Math.round(about.v - size.rows / 2)));

  const squares: (Square & { far: number })[] = [];
  for (let r = row; r < Math.min(rows, row + size.rows); r++)
    for (let n = 0; n < size.cols; n++) {
      const u = start + n;
      if (u + 1 < west || u > east || r + 1 < north || r > south) continue;
      squares.push({ row: r, col: ((u % cols) + cols) % cols, at: col + n, far: Math.hypot(u + 0.5 - middle.u, r + 0.5 - middle.v) });
    }
  squares.sort((a, b) => a.far - b.far);
  return { col, row, squares: squares.map(({ far: _, ...s }) => s) };
}

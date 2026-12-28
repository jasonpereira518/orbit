/**
 * Which cities get their name on the Earth, and on which side of the light.
 *
 * Fullest first. A name that would touch another, cover a light or read as belonging to a
 * neighbour is left off; its light stays, and the Places list has everyone. A name keeps the side
 * it had for as long as it fits there, or turning the Earth would make them all hop about.
 */
import { frameOf, type Stage } from "@/lib/earth/camera";

export type NamedLight = {
  id: number;
  x: number;
  y: number;
  /** The light's own radius. */
  r: number;
  /** The name's size. */
  w: number;
  h: number;
};
export type PlacedName = { x: number; y: number; spot: number };
type Box = { x: number; y: number; w: number; h: number };

/** Around the light, best first: beside it, then under and over, then the corners. */
const SPOTS: ((w: number, h: number, gap: number) => [number, number])[] = [
  (w, h, g) => [g, -h / 2],
  (w, h, g) => [-g - w, -h / 2],
  (w, h, g) => [-w / 2, g - 2],
  (w, h, g) => [-w / 2, -g - h + 2],
  (w, h, g) => [g - 4, 5],
  (w, h, g) => [g - 4, -h - 5],
  (w, h, g) => [-g - w + 4, 5],
  (w, h, g) => [-g - w + 4, -h - 5],
  (w, h, g) => [-w * 0.2, g],
  (w, h, g) => [-w * 0.8, g],
  (w, h, g) => [-w * 0.2, -g - h],
  (w, h, g) => [-w * 0.8, -g - h],
  // Tucked in close, for a crowded coast at the edge of a phone.
  (w, h, g) => [-w * 0.5, g - 5],
  (w, h, g) => [-w * 0.35, g - 5],
  (w, h, g) => [-w * 0.65, g - 5],
  (w, h, g) => [-w * 0.12, g - 5],
];
const LIGHT = 7;

const touch = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const away = (b: Box, l: { x: number; y: number }) => Math.hypot(Math.max(b.x - l.x, 0, l.x - b.x - b.w), Math.max(b.y - l.y, 0, l.y - b.y - b.h));

type Dot = { id: number; x: number; y: number; r: number };
/**
 * Which city a finger or the mouse is on: the light right under it, else the name it is on, else
 * the closest light within `reach`. A name wins over a light nearby, or on a crowded coast
 * touching "New York" opens Raleigh.
 */
export function touched(at: { x: number; y: number }, lights: Dot[], names: (Box & { id: number })[], reach: number): number | null {
  let nearest: Dot | null = null;
  const from = (l: Dot) => Math.hypot(l.x - at.x, l.y - at.y) - l.r;
  for (const l of lights) if (from(l) < reach && (!nearest || from(l) < from(nearest))) nearest = l;
  const on = (dx: number, dy: number) => names.find((n) => at.x >= n.x - dx && at.x <= n.x + n.w + dx && at.y >= n.y - dy && at.y <= n.y + n.h + dy);
  if (nearest && Math.hypot(nearest.x - at.x, nearest.y - at.y) <= Math.min(LIGHT, nearest.r)) return nearest.id;
  return (on(0, 0) ?? nearest ?? on(4, 6))?.id ?? null;
}

/** `lights` in order of importance; `sides` is where each name was last time. */
export function layoutNames(lights: NamedLight[], stage: Stage, sides: Map<number, number>, picked?: number | null): Map<number, PlacedName> {
  const frame = frameOf(stage);
  const right = stage.w - stage.side - 6;
  const bottom = frame.bottom + 6;
  const taken: Box[] = lights.map((l) => ({ x: l.x - LIGHT, y: l.y - LIGHT, w: LIGHT * 2, h: LIGHT * 2 }));
  const placed = new Map<number, PlacedName>();
  const first = lights.find((l) => l.id === picked);
  const inOrder = first ? [first, ...lights.filter((o) => o !== first)] : lights;
  // Twice: once its neighbours have their own names beside them, a name can sit closer to their
  // lights and still not be taken for theirs.
  for (const again of [false, true])
    for (const l of inOrder) {
      if (placed.has(l.id)) continue;
      const gap = (l === first ? 20 : 12) + l.r * 0.6;
      const was = sides.get(l.id);
      const order = was === undefined ? SPOTS.keys() : [was, ...SPOTS.keys()];
      for (const spot of order) {
        const [dx, dy] = SPOTS[spot](l.w, l.h, gap);
        const box = { x: l.x + dx, y: l.y + dy, w: l.w, h: l.h };
        if (box.x < 6 || box.x + box.w > right || box.y < frame.top - 6 || box.y + box.h > bottom) continue;
        if (taken.some((t) => touch(box, t))) continue;
        const own = away(box, l) * 1.12;
        if (lights.some((o) => o !== l && !(again && placed.has(o.id)) && away(box, o) <= own)) continue;
        taken.push(box);
        placed.set(l.id, { x: box.x, y: box.y, spot });
        break;
      }
    }
  return placed;
}

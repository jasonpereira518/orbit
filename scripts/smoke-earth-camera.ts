/**
 * Where the Earth is looking, and where a city lands on screen.
 *
 * A light you can't see, or that sits behind the panel it just opened, is a dead end, and that is
 * all geometry. So it is pinned over the real sizes: a wide screen, a small laptop, a phone, each
 * with and without a panel, and cities near the poles and either side of the date line.
 *
 * Run: npx tsx scripts/smoke-earth-camera.ts
 */
import {
  CLOSEST,
  LOW_ORBIT,
  WHOLE,
  between,
  clampView,
  drag,
  earthAt,
  frameOf,
  inFrame,
  opening,
  see,
  shortTurn,
  turnTo,
  type Stage,
  type View,
} from "../src/lib/earth/camera";
import { layoutNames, type NamedLight } from "../src/lib/earth/name-layout";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}
const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by;

const STAGES: Record<string, Stage> = {
  "a wide screen": { w: 1300, h: 760, side: 0, sheet: 0 },
  "a wide screen with its panel": { w: 1300, h: 760, side: 300, sheet: 0 },
  "a laptop": { w: 877, h: 613, side: 0, sheet: 0 },
  "a laptop with its panel": { w: 877, h: 613, side: 300, sheet: 0 },
  "a phone": { w: 366, h: 600, side: 0, sheet: 0 },
  "a phone with its sheet": { w: 366, h: 600, side: 0, sheet: 236 },
  "a small phone with its sheet": { w: 312, h: 440, side: 0, sheet: 200 },
};
const CITIES = {
  "New York": { lat: 40.71, lon: -74.01 },
  "San Francisco": { lat: 37.77, lon: -122.42 },
  London: { lat: 51.5, lon: -0.13 },
  Mumbai: { lat: 19.07, lon: 72.88 },
  Singapore: { lat: 1.29, lon: 103.85 },
  Sydney: { lat: -33.87, lon: 151.21 },
  Auckland: { lat: -36.85, lon: 174.76 },
  Honolulu: { lat: 21.31, lon: -157.86 },
  Ushuaia: { lat: -54.8, lon: -68.3 },
  Tromso: { lat: 69.65, lon: 18.96 },
  Suva: { lat: -18.14, lon: 178.44 },
};
const from: View = { lat: 38, lon: -95, zoom: LOW_ORBIT };

console.log("\nThe shape of it");
for (const [name, stage] of Object.entries(STAGES)) {
  const frame = frameOf(stage);
  const whole = earthAt({ ...from, zoom: WHOLE }, stage);
  check(`the whole globe fits ${name}`, whole.x - whole.r >= -1 && whole.x + whole.r <= stage.w - stage.side + 1 && whole.y - whole.r >= 30 && whole.y + whole.r <= stage.h - stage.sheet + 1, whole);
  const low = earthAt(from, stage);
  const free = stage.h - stage.sheet;
  check(`low orbit shows the horizon in ${name}`, near((low.y - low.r) / free, 0.25, 0.03) && low.y + low.r > free, low);
  const centre = see(low, from);
  check(`what you look at is in the middle of ${name}`, near(centre.x, (stage.w - stage.side) / 2, 1) && centre.y > frame.top && centre.y < frame.bottom, centre);
}
{
  const e = earthAt(from, STAGES["a laptop"]);
  const west = see(e, CITIES["San Francisco"]);
  const east = see(e, CITIES["New York"]);
  check("west is left, east is right", west.x < east.x);
  check("north is up", see(e, { lat: 60, lon: -95 }).y < see(e, { lat: 20, lon: -95 }).y);
  check("the far side is hidden", see(e, CITIES.Mumbai).z < 0 && see(e, CITIES["New York"]).z > 0);
  check("a line lifts off the ground", see(e, from, 1.1).y !== see(e, from).y);
}

console.log("\nTurning to a city");
for (const [name, stage] of Object.entries(STAGES))
  for (const [city, at] of Object.entries(CITIES)) {
    const to = turnTo(from, at, stage);
    const p = see(earthAt(to, stage), at);
    if (!inFrame(p, stage)) check(`${city} is in view on ${name}`, false, { p, frame: frameOf(stage) });
  }
check("every city can be brought into view, on every size", true);
{
  const stage = STAGES["a laptop with its panel"];
  check("a city already in clear view doesn't move the Earth", turnTo({ ...from, lon: -88 }, CITIES["New York"], stage).lon === -88);
  check("one under the panel does", turnTo({ ...from, lon: -125 }, CITIES["New York"], stage).lon !== -125);
  check("from the whole globe, it comes down to it", turnTo({ ...from, zoom: WHOLE }, CITIES["New York"], stage).zoom === LOW_ORBIT);
  check("but someone closer in stays close", turnTo({ ...from, zoom: CLOSEST }, CITIES.London, stage).zoom === CLOSEST);
}

console.log("\nThe short way round");
check("Auckland to Honolulu crosses the date line", near(shortTurn(174.76, -157.86), 27.38, 0.01), shortTurn(174.76, -157.86));
check("and back", near(shortTurn(-157.86, 174.76), -27.38, 0.01));
{
  const a: View = { lat: -36, lon: 174, zoom: 1 };
  const b: View = { lat: 21, lon: -157, zoom: 1 };
  const mid = between(a, b, 0.5);
  check("halfway is in the Pacific, not Africa", Math.abs(shortTurn(mid.lon, -171.5)) < 1, mid);
  check("it starts and ends where it should", between(a, b, 0).lon === 174 && near(Math.abs(shortTurn(between(a, b, 1).lon, -157)), 0, 1e-9));
}

console.log("\nBy hand");
{
  const stage = STAGES["a laptop"];
  const at = CITIES["New York"];
  const before = see(earthAt({ ...from, ...at }, stage), at);
  const moved = drag({ ...from, ...at }, 60, 30, stage);
  const after = see(earthAt(moved, stage), at);
  check("the ground stays under your finger", near(after.x - before.x, 60, 6) && near(after.y - before.y, 30, 6), { x: after.x - before.x, y: after.y - before.y });
  let v = from;
  for (let i = 0; i < 400; i++) v = drag(v, 40, -40, stage);
  check("turning for ever stays on the map", Math.abs(v.lon) <= 180 && Math.abs(v.lat) <= 90 && Number.isFinite(v.lat + v.lon), v);
  check("zoom stops at both ends", clampView({ ...from, zoom: 9 }).zoom === CLOSEST && clampView({ ...from, zoom: -3 }).zoom === WHOLE);
}

console.log("\nWhere it opens");
const light = (at: { lat: number; lon: number }, count: number) => ({ ...at, count });
for (const [name, stage] of Object.entries(STAGES)) {
  const people = [light({ lat: 35.78, lon: -78.64 }, 27), light(CITIES["San Francisco"], 24), light(CITIES["New York"], 9), light({ lat: 47.6, lon: -122.33 }, 6), light({ lat: 30.27, lon: -97.74 }, 6), light(CITIES.London, 1), light({ lat: 47.37, lon: 8.54 }, 1)];
  const e = earthAt(opening(people, stage), stage);
  const seen = people.filter((p) => inFrame(see(e, p), stage)).reduce((n, p) => n + p.count, 0);
  check(`over most of your people, on ${name}`, seen >= 72, seen);
}
check("one city opens in the middle", near(opening([light(CITIES.Sydney, 3)], STAGES["a phone"]).lon, 151.21, 0.01));
check("nobody yet still opens somewhere", Number.isFinite(opening([], STAGES["a phone"]).lon));
{
  const t0 = performance.now();
  opening(Array.from({ length: 2000 }, (_, i) => light({ lat: ((i * 37) % 140) - 60, lon: ((i * 73) % 360) - 180 }, (i % 9) + 1)), STAGES["a laptop"]);
  check("2,000 cities don't hold it up", performance.now() - t0 < 200, Math.round(performance.now() - t0));
}

console.log("\nNames");
const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
let worst = 0;
for (const [name, stage] of Object.entries(STAGES)) {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const frame = frameOf(stage);
  const lights: NamedLight[] = Array.from({ length: 120 }, (_, i) => ({ id: i, x: rnd() * stage.w, y: rnd() * stage.h, r: 3 + rnd() * 6, w: 50 + rnd() * 90, h: 17 }));
  const placed = layoutNames(lights, stage, new Map());
  const boxes = [...placed].map(([id, p]) => ({ id, x: p.x, y: p.y, w: lights[id].w, h: lights[id].h }));
  const clash = boxes.some((a, i) => boxes.some((b, j) => i < j && overlap(a, b)));
  const out = boxes.some((b) => b.x < 0 || b.x + b.w > stage.w - stage.side || b.y < frame.top - 20 || b.y + b.h > stage.h - stage.sheet);
  const covers = boxes.some((b) => lights.some((l) => l.id !== b.id && overlap(b, { x: l.x - 2, y: l.y - 2, w: 4, h: 4 })));
  if (clash || out || covers) worst++;
  if (clash || out || covers) check(`names are clear of each other on ${name}`, false, { clash, out, covers });
}
check("names never cover each other, a light, or the edge", worst === 0);
{
  const stage = STAGES["a laptop"];
  const pair: NamedLight[] = [
    { id: 1, x: 400, y: 300, r: 6, w: 90, h: 17 },
    { id: 2, x: 404, y: 302, r: 4, w: 90, h: 17 },
    { id: 3, x: 402, y: 298, r: 4, w: 400, h: 90 },
  ];
  check("the fuller city keeps its name", layoutNames(pair, stage, new Map()).has(1));
  const first = layoutNames([pair[0]], stage, new Map());
  const again = layoutNames([{ ...pair[0], x: 405, y: 301 }], stage, new Map([[1, first.get(1)!.spot]]));
  check("a name keeps its side while the Earth moves", again.get(1)!.spot === first.get(1)!.spot);
  check("the picked city is named before any other", layoutNames(pair, stage, new Map(), 2).has(2));
}

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nEvery city can be seen, and named, where it is.");

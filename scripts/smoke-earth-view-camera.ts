/**
 * Where the Earth is looking, and where a city lands on screen.
 *
 * A light you can't see, or that sits behind the panel it just opened, is a dead end, and that is
 * all geometry. So it is pinned over the real sizes: a wide screen, a small laptop, a phone, each
 * with and without a panel, and cities near the poles and either side of the date line.
 *
 * Run: npx tsx scripts/smoke-earth-view-camera.ts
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
  lightScale,
  opening,
  see,
  shortTurn,
  stageFor,
  turnTo,
  type Stage,
  type View,
} from "../src/lib/earth/camera";
import { layoutNames, touched, type NamedLight } from "../src/lib/earth/name-layout";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}
const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by;

const STAGES: Record<string, Stage> = {
  "a wide screen": stageFor(1300, 760, false),
  "a wide screen with its panel": stageFor(1300, 760, true),
  "a laptop": stageFor(877, 613, false),
  "a laptop with its panel": stageFor(877, 613, true),
  "a phone": stageFor(366, 600, false),
  "a phone with its sheet": stageFor(366, 600, true),
  "a small phone with its sheet": stageFor(312, 426, true),
  "a phone on its side with its panel": stageFor(720, 416, true),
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

console.log("\nRoom for a panel");
check("beside the Earth on a computer", stageFor(877, 613, true).side > 250 && stageFor(877, 613, true).sheet === 0);
check("under it on a phone", stageFor(366, 600, true).side === 0 && stageFor(366, 600, true).sheet > 200);
check("none when nothing is open", stageFor(366, 600, false).sheet === 0 && stageFor(877, 613, false).side === 0);
check("always more Earth than sheet", [380, 426, 600, 760].every((h) => stageFor(366, h, true).sheet < h / 2));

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

console.log("\nLights in a crowd");
{
  const [laptop, phone] = [STAGES["a laptop"], STAGES["a phone"]];
  check("a few dozen cities are full size", lightScale(40, laptop, 1) === 1 && lightScale(12, phone, 1) === 1);
  check("900 are small enough to tell apart", lightScale(900, laptop, 1) < 0.5, lightScale(900, laptop, 1));
  check("smaller still on a phone", lightScale(900, phone, 1) < lightScale(900, laptop, 1));
  check("but never too small to see", lightScale(20000, phone, WHOLE) >= 0.3);
  check("and they grow as you come closer", lightScale(900, laptop, CLOSEST) > lightScale(900, laptop, 1));
}

/** The row of buttons along the bottom, when no sheet covers it. */
const BUTTONS = 48;
check("a city under the buttons is not in clear view", Object.values(STAGES).every((s) => s.sheet > 0 || !inFrame({ x: 100, y: s.h - 30, z: 1 }, s)));

console.log("\nNames");
const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
let worst = 0;
let [touches, wrong, missed] = [0, 0, 0];
for (const [name, stage] of Object.entries(STAGES)) {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const frame = frameOf(stage);
  const lights: NamedLight[] = Array.from({ length: 120 }, (_, i) => ({ id: i, x: rnd() * stage.w, y: rnd() * stage.h, r: 3 + rnd() * 6, w: 50 + rnd() * 90, h: 17 }));
  const placed = layoutNames(lights, stage, new Map());
  const boxes = [...placed].map(([id, p]) => ({ id, x: p.x, y: p.y, w: lights[id].w, h: lights[id].h }));
  const clash = boxes.some((a, i) => boxes.some((b, j) => i < j && overlap(a, b)));
  const out = boxes.some((b) => b.x < 0 || b.x + b.w > stage.w - stage.side || b.y < frame.top - 20 || b.y + b.h > stage.h - (stage.sheet || BUTTONS));
  const covers = boxes.some((b) => lights.some((l) => l.id !== b.id && overlap(b, { x: l.x - 2, y: l.y - 2, w: 4, h: 4 })));
  if (clash || out || covers) worst++;
  // A finger anywhere on a name means that name, however near another city's light is.
  for (const b of boxes)
    for (const [fx, fy] of [[0.04, 0.1], [0.04, 0.9], [0.5, 0.5], [0.96, 0.1], [0.96, 0.9]]) {
      touches++;
      if (touched({ x: b.x + b.w * fx, y: b.y + b.h * fy }, lights, boxes, 20) !== b.id) wrong++;
    }
  // And a finger on a light means that light, or one it lies on.
  for (const l of lights) {
    const id = touched(l, lights, boxes, 20);
    const got = lights.find((o) => o.id === id);
    if (!got || Math.hypot(got.x - l.x, got.y - l.y) > got.r) missed++;
  }
  if (clash || out || covers) check(`names are clear of each other on ${name}`, false, { clash, out, covers });
}
check("names never cover each other, a light, or the edge", worst === 0);
check("touching a name opens that city, not a light beside it", touches > 200 && wrong === 0, `${wrong} of ${touches}`);
check("touching a light opens that light", missed === 0, missed);
{
  const alone = [{ id: 1, x: 100, y: 100, r: 5, w: 80, h: 17 }];
  const name = [{ id: 1, x: 120, y: 92, w: 80, h: 17 }];
  check("a finger near a light is close enough", touched({ x: 88, y: 110 }, alone, [], 20) === 1);
  check("or just off the end of its name", touched({ x: 203, y: 112 }, alone, name, 10) === 1);
  check("but open ground is no city", touched({ x: 160, y: 160 }, alone, name, 20) === null);
}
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
{
  // The East Coast on a phone, where five cities share a thumb's width. The free spots near New
  // York are close to its neighbours' lights, but those have their own names right beside them.
  // Each city's last number is its name's real width on the page.
  const cities = [
    ["Raleigh area", 27, 35.85, -78.75, 92], ["San Francisco area", 24, 37.6, -122.3, 130], ["New York", 9, 40.71, -74.01, 66], ["Seattle area", 6, 47.61, -122.3, 82],
    ["Austin", 6, 30.27, -97.74, 47], ["Pittsburgh", 4, 40.44, -79.99, 70], ["Boston", 1, 42.36, -71.06, 51], ["Toronto", 1, 43.7, -79.4, 56], ["London", 1, 51.5, -0.13, 54], ["Zürich", 1, 47.37, 8.54, 50],
  ] as const;
  const places = cities.map(([, count, lat, lon]) => ({ count, lat, lon }));
  // With a sheet over half of a phone, San Francisco's name takes the room Pittsburgh's would need.
  for (const [name, from] of [["a phone", 4], ["a phone with its sheet", 6], ["a laptop", 4], ["a laptop with its panel", 4]] as const) {
    const stage = STAGES[name];
    const e = earthAt(opening(places, STAGES[name.split(" with")[0]]), stage);
    const lights = cities.flatMap(([, count, lat, lon, w], id) => {
      const p = see(e, { lat, lon });
      return p.z > 0.1 && inFrame(p, stage) ? [{ id, x: p.x, y: p.y, r: 1.9 + Math.sqrt(count) * 0.92, w, h: 17 }] : [];
    });
    const placed = layoutNames(lights, stage, new Map());
    const left = lights.filter((l) => !placed.has(l.id)).map((l) => cities[l.id][0]);
    check(`every city with ${from} or more people is named on ${name}`, lights.every((l) => cities[l.id][1] < from || placed.has(l.id)), left);
  }
}

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nEvery city can be seen, and named, where it is.");

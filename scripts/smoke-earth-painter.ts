/**
 * The Earth's painter and its squares, with a stand-in for the graphics card that keeps the one
 * rule that matters here: binding a texture that was deleted does nothing, so whatever is written
 * next lands in the one bound before it.
 *
 * That is how a square of New York once ended up in the sea off Japan: it was still being unpacked
 * when its sheet was dropped, and went into the next one instead.
 *
 * Run: npx tsx scripts/smoke-earth-painter.ts
 */
import { earthPainter } from "../src/components/graph/earth/earth-painter";
import { CLOSEST, between, earthAt, stageFor, type View } from "../src/lib/earth/camera";
import { TILE } from "../src/lib/earth/map-tiles";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}

type Texture = { gone: boolean; cols: number };
const seen = { misplaced: 0, uploads: 0, made: 0, deleted: 0, mostAtOnce: 0, open: 0 };
let bound: (Texture | null)[] = [];
let unit = 0;
let onDeleted = false;
const calls: Record<string, (...a: never[]) => unknown> = {
  createTexture: () => (seen.made++, { gone: false, cols: 0 }),
  activeTexture: (u: number) => void (unit = u),
  bindTexture: (_: unknown, t: Texture | null) => {
    onDeleted = Boolean(t?.gone);
    if (!onDeleted) bound[unit] = t;
  },
  deleteTexture: (t: Texture) => {
    seen.deleted++;
    t.gone = true;
    bound = bound.map((b) => (b === t ? null : b));
  },
  texStorage2D: (_t: unknown, _l: unknown, _f: unknown, w: number) => void (bound[unit]!.cols = w / TILE),
  texSubImage2D: () => {
    seen.uploads++;
    if (onDeleted || !bound[unit]) seen.misplaced++;
  },
  getProgramParameter: () => true,
  isContextLost: () => false,
  getExtension: () => null,
};
for (const make of ["createProgram", "createShader", "createBuffer", "getUniformLocation"]) calls[make] = () => ({});
// Everything it calls that isn't above does nothing, and every constant is a number.
const gl = new Proxy(calls, { get: (t, k: string) => t[k] ?? (/^[A-Z_0-9]+$/.test(k) ? (k.startsWith("TEXTURE") && /\d$/.test(k) ? Number(k.slice(7)) : 1) : () => {}) });

/** Pictures on their way, let go of by the test and not by a clock. */
const unpacking: (() => void)[] = [];
const letThrough = async (n = Infinity) => {
  for (const go of unpacking.splice(0, n)) go();
  await new Promise((r) => setTimeout(r));
};

/** Europe's closest squares, over NASA's: when they are asked for, how many at a time, and when not. */
async function europe(canvas: unknown) {
  console.log("\nEurope's squares");
  type Ask = { url: string; answer: (ok: boolean) => void; signal?: AbortSignal | null };
  let asks: Ask[] = [];
  let woken = 0;
  const near = (a: Ask) => a.url.startsWith("/earth-tiles/day/8/");
  Object.assign(globalThis, {
    createImageBitmap: async () => ({ width: 2560, height: 1280, close() {} }),
    fetch: (url: string, init?: RequestInit) => new Promise((done, fail) => {
      const ask = { url, signal: init?.signal, answer: (ok: boolean) => { asks = asks.filter((a) => a !== ask); done({ ok, status: ok ? 200 : 502, blob: async () => ({}) }); } };
      asks.push(ask);
      init?.signal?.addEventListener("abort", () => { asks = asks.filter((a) => a !== ask); fail(new Error("aborted")); });
    }),
  });
  const settle = () => new Promise((r) => setTimeout(r));
  const painter = earthPainter(canvas as HTMLCanvasElement, () => woken++)!;
  const loading = painter.load();
  while (asks.length) { asks[0].answer(true); await settle(); }
  await loading;
  const stage = stageFor(1300, 760, false);
  const draw = (view: View) => painter.draw(earthAt(view, stage), stage, { sun: { lat: 0, lon: 0 }, close: 1, scale: 1.5, atRest: 1.5, still: true });
  const raleigh = { lat: 35.8, lon: -78.8, zoom: CLOSEST };
  const rest = async (view: View, n = 30) => { for (let i = 0; i < n; i++) { draw(view); await settle(); } };

  await rest(raleigh);
  check("NASA's come first, and nobody waits for Europe to see them", asks.length > 8 && !asks.some(near) && asks.some((a) => a.url.startsWith("/earth-tiles/day/7/")), asks.map((a) => a.url).slice(0, 4));
  for (const a of asks.filter((a) => a.url.includes("/7/")).slice(1)) a.answer(true);
  await rest(raleigh);
  check("not even while one of NASA's is still on its way", !asks.some(near));
  while (asks.some((a) => !near(a))) { asks.find((a) => !near(a))!.answer(true); await rest(raleigh, 2); }
  await rest(raleigh);
  check("then Europe is asked, three at a time", asks.filter(near).length === 3 && asks.filter((a) => !near(a)).length === 0, asks.map((a) => a.url));
  check("and nothing is drawn just to wait for it", draw(raleigh) === false);
  const [first, before] = [asks.find(near)!, woken];
  first.answer(true);
  await settle();
  check("one that arrives asks for a frame", woken > before);
  await rest(raleigh, 3);
  check("and makes room for the next", asks.filter(near).length === 3 && !asks.includes(first));

  const going = asks.filter(near);
  await rest({ ...raleigh, lat: 44 }, 1);
  check("looking away doesn't throw away what Europe is drawing", going.every((a) => asks.includes(a) && !a.signal?.aborted));
  await rest({ ...raleigh, lat: 44 });
  check("nor ask for more on top of it", asks.filter(near).length === 3, asks.filter(near).length);

  let turns = 0;
  while (asks.length && turns++ < 200) { asks[0].answer(true); await rest(raleigh, 2); }
  check("it all comes in, in the end", turns < 200 && !draw(raleigh), turns);
  const tokyo = { lat: 35.7, lon: 139.7, zoom: CLOSEST };
  await rest(tokyo);
  while (asks.some((a) => !near(a))) { asks.find((a) => !near(a))!.answer(true); await rest(tokyo, 2); }
  await rest(tokyo);
  for (const a of asks.filter(near)) a.answer(false);
  await rest(tokyo);
  check("three misses, and Europe is left alone", asks.length === 0, asks.map((a) => a.url));
  await rest({ ...tokyo, lon: 136 });
  check("NASA isn't", asks.some((a) => a.url.startsWith("/earth-tiles/day/7/")) && !asks.some(near), asks.map((a) => a.url).slice(0, 4));
  painter.destroy();
}

async function main() {
  const canvas = { getContext: () => gl, addEventListener() {}, removeEventListener() {}, width: 0, height: 0 };
  Object.assign(globalThis, {
    document: { createElement: () => ({ getContext: () => ({ drawImage() {}, canvas: {} }) }) },
    fetch: async () => ({ ok: true, blob: async () => ({}) }),
    createImageBitmap: () => {
      seen.open++;
      return new Promise((done) => unpacking.push(() => done({ width: 2560, height: 1280, close: () => void seen.open-- })));
    },
  });
  const painter = earthPainter(canvas as unknown as HTMLCanvasElement, () => {})!;
  const loading = painter.load();
  await new Promise((r) => setTimeout(r));
  await letThrough();
  await loading;

  const stage = stageFor(1300, 760, false);
  const draw = (view: View) => {
    const before = seen.uploads;
    const more = painter.draw(earthAt(view, stage), stage, { sun: { lat: 0, lon: 0 }, close: 1, scale: 1, atRest: 1, still: true });
    seen.mostAtOnce = Math.max(seen.mostAtOnce, seen.uploads - before);
    return more;
  };
  const [ny, tokyo] = [{ lat: 40.7, lon: -74, zoom: CLOSEST }, { lat: 35.7, lon: 139.7, zoom: CLOSEST }];
  for (let i = 0; i < 12; i++) draw(ny);
  // Up, over and down: a sheet is dropped at almost every level, with its squares still unpacking.
  for (let k = 0; k <= 1; k += 0.01) {
    draw(between(ny, tokyo, k));
    await letThrough(unpacking.length > 60 ? 4 : 0);
  }
  await letThrough();
  for (let i = 0; i < 60; i++) {
    draw(tokyo);
    await letThrough();
  }
  check("it had plenty to draw", seen.uploads > 40, seen.uploads);
  check("no square lands anywhere but its own sheet", seen.misplaced === 0, seen.misplaced);
  check("a frame never has to take in more than a few", seen.mostAtOnce <= 10, seen.mostAtOnce);
  check("once everything is in, it stops asking for frames", draw(tokyo) === false);
  check("old sheets are given back", seen.deleted > 6, seen.deleted);
  painter.destroy();
  await letThrough();
  check("and so is every picture", seen.open === 0, seen.open);
  await europe(canvas);

  if (failures) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nEvery square is where it belongs.");
  process.exit(0);
}
void main();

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

  if (failures) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nEvery square is where it belongs.");
  process.exit(0);
}
void main();

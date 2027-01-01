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
import { TILE, hasTile, sheetSize, squaresFor, tileUrl } from "../src/lib/earth/map-tiles";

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
for (const make of ["createProgram", "createShader", "createBuffer"]) calls[make] = () => ({});
calls.getUniformLocation = (_: unknown, name: string) => name;
calls.uniform4f = (name: string, _col: number, _row: number, across: number, kind: number) => {
  if (name === "whereA" || name === "whereB") laid[name === "whereA" ? "A" : "B"] = kind ? [across, kind] : [0, 0];
};
// Everything it calls that isn't above does nothing, and every constant is a number.
const gl = new Proxy(calls, { get: (t, k: string) => t[k] ?? (/^[A-Z_0-9]+$/.test(k) ? (k.startsWith("TEXTURE") && /\d$/.test(k) ? Number(k.slice(7)) : 1) : () => {}) });

/** Pictures on their way, let go of by the test and not by a clock. */
const unpacking: (() => void)[] = [];
const letThrough = async (n = Infinity) => {
  for (const go of unpacking.splice(0, n)) go();
  await new Promise((r) => setTimeout(r));
};

/** Which sheet lies where, as the shader is told: how many squares go round the Earth, and 2 if it is Europe's. */
const laid = { A: [0, 0], B: [0, 0] };
/**
 * Europe's closest squares, over NASA's. Frames are drawn only when the painter asks for one, as on
 * the page: a painter that forgets to ask stands still, and drawing anyway would hide that.
 */
async function europe(canvas: unknown) {
  console.log("\nEurope's squares");
  type Ask = { url: string; answer: (ok: boolean) => void; signal?: AbortSignal | null };
  let asks: Ask[] = [];
  let wanted = false;
  let ahead = 0;
  const clock = performance.now.bind(performance);
  performance.now = () => clock() + ahead;
  const [EUROPES, NASAS] = ["/earth-tiles/day/8/", "/earth-tiles/day/7/"];
  const got = new Set<string>();
  Object.assign(globalThis, {
    createImageBitmap: async () => ({ width: 2560, height: 1280, close() {} }),
    fetch: (url: string, init?: RequestInit) => new Promise((done, fail) => {
      const ask = { url, signal: init?.signal, answer: (ok: boolean) => { asks = asks.filter((a) => a !== ask); if (ok) got.add(url); done({ ok, status: ok ? 200 : 502, blob: async () => ({}) }); } };
      asks.push(ask);
      init?.signal?.addEventListener("abort", () => { asks = asks.filter((a) => a !== ask); fail(new Error("aborted")); });
    }),
  });
  const painter = earthPainter(canvas as HTMLCanvasElement, () => (wanted = true))!;
  const wait = () => new Promise((r) => setTimeout(r));
  let stage = stageFor(1300, 760, false);
  let view: View = { lat: 35.8, lon: -78.8, zoom: CLOSEST };
  let wrong = 0;
  /** Frames until it stops asking for more. */
  const rest = async () => {
    let frames = 0;
    for (; wanted && frames < 300; frames++) {
      wanted = painter.draw(earthAt(view, stage), stage, { sun: { lat: 0, lon: 0 }, close: 1, scale: 1.5, atRest: 1.5, still: true });
      // Europe's is marked as Europe's, and never lies on anything but NASA's last.
      if (laid.A[0] === 320 || (laid.B[0] === 320) !== (laid.B[1] === 2) || (laid.B[0] === 320 && laid.A[0] !== 160)) wrong++;
      await wait();
    }
    return frames;
  };
  const look = async (to: Partial<View>) => {
    [view, wanted] = [{ ...view, ...to }, true];
    return rest();
  };
  const near = (from: string) => asks.filter((a) => a.url.startsWith(from));
  const answer = async (ok: boolean, which: (a: Ask) => boolean = () => true) => {
    let n = 0;
    for (let a = asks.find(which); a && n < 400; a = asks.find(which), n++) {
      a.answer(ok);
      await wait();
      await rest();
    }
    return n;
  };
  /** The squares of Europe's on screen that never came. */
  const missing = () => {
    const e = earthAt(view, stage);
    const on = squaresFor(e, stage, 8, sheetSize(stage.w * 1.5, stage.h * 1.5, 8)).squares.filter((q) => hasTile("day", 8, q.row, q.col));
    return on.filter((q) => !got.has(tileUrl("day", 8, q.row, q.col))).length;
  };

  const loading = painter.load();
  while (asks.length) { asks[0].answer(true); await wait(); }
  await loading;

  await look({});
  check("NASA's come first, and nobody waits for Europe to see them", asks.length > 8 && near(EUROPES).length === 0 && near(NASAS).length > 0, asks.map((a) => a.url).slice(0, 4));
  await answer(true, (a) => !a.url.startsWith(NASAS));
  const lastOne = near(NASAS)[0];
  await answer(true, (a) => a !== lastOne);
  check("not even while one of NASA's is still on its way", near(EUROPES).length === 0 && asks.length === 1, asks.map((a) => a.url));
  lastOne.answer(true);
  await wait();
  await rest();
  check("then Europe is asked, three at a time, without anyone touching the Earth", near(EUROPES).length === 3 && asks.every((a) => a.url.startsWith(EUROPES) || a.url.startsWith("/earth-tiles/night/7/")), asks.map((a) => a.url));
  check("and nothing is drawn just to wait for it", !wanted);

  // Looking elsewhere and back, with some still being drawn over there.
  const going = near(EUROPES);
  await look({ lat: 44 });
  check("looking away doesn't throw away what Europe is drawing", going.every((a) => asks.includes(a) && !a.signal?.aborted));
  check("nor ask for more on top of it", near(EUROPES).length === 3, near(EUROPES).length);
  await answer(true, (a) => !a.url.startsWith(EUROPES));
  await answer(true);
  check("squares nobody is waiting for any more make room all the same", missing() === 0, missing());
  await look({ lat: 35.8 });
  await answer(true);
  check("and in the end everything on screen has come", missing() === 0 && got.size > 30, { missing: missing(), got: got.size });

  // One that fails is asked for again, once a minute has gone by.
  await look({ lat: 35.7, lon: 139.7 });
  await answer(true, (a) => !a.url.startsWith(EUROPES));
  const middle = near(EUROPES)[0];
  middle.answer(false);
  await wait();
  await rest();
  await answer(true);
  check("one that fails doesn't hold up the others", missing() === 1 && !got.has(middle.url), missing());
  await look({});
  check("nor is it asked for over and over", asks.length === 0);
  ahead += 61_000;
  await look({});
  check("a minute later it is tried again", asks.length === 1 && asks[0].url === middle.url, asks.map((a) => a.url));
  await answer(true);
  check("and the hole is gone", missing() === 0);

  // Europe is down.
  await look({ lat: 48.8, lon: 2.3 });
  await answer(true, (a) => !a.url.startsWith(EUROPES));
  await answer(false);
  check("three misses, and Europe is left alone", asks.length === 0 && missing() > 10, asks.map((a) => a.url));
  await look({ lon: -2 });
  check("NASA isn't", near(NASAS).length > 0 && near(EUROPES).length === 0, asks.map((a) => a.url).slice(0, 4));
  await answer(true);
  ahead += 61_000;
  await look({});
  await answer(true);
  check("until a minute has gone by", missing() === 0, missing());

  // Room for fewer of NASA's, and as many of Europe's.
  stage = stageFor(1000, 760, false);
  await look({});
  await answer(true);
  stage = stageFor(880, 760, false);
  await look({});
  await answer(true);
  check("it survives a new size", missing() === 0 && laid.B[0] === 320, { missing: missing(), laid });
  await look({ zoom: 4 });
  await answer(true);
  check("further out it goes, and doesn't stay behind as a sharp patch", laid.A[0] !== 320 && laid.B[0] !== 320, laid);
  await look({ zoom: CLOSEST, lat: 0, lon: 0 });
  await answer(true);
  check("the open sea is NASA's alone", missing() === 0 && !wanted);
  check("Europe's was never on anything but NASA's last", wrong === 0, wrong);
  painter.destroy();
  performance.now = clock;
}

/** Asking whether the program is ready, before it is, freezes the page until it is. */
async function program(canvas: unknown) {
  console.log("\nThe drawing program");
  const DONE = 37297;
  let [done, asked, drawn] = [false, 0, 0];
  const was = { ...calls };
  Object.assign(calls, {
    getExtension: (name: string) => (name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: DONE } : null),
    getProgramParameter: (_: unknown, what: number) => (what === DONE ? done : (done || asked++, true)),
    getUniformLocation: (_: unknown, name: string) => (done || asked++, name),
    useProgram: () => void (done || asked++),
    drawArrays: () => void drawn++,
  });
  const painter = earthPainter(canvas as HTMLCanvasElement, () => {})!;
  let loaded = false;
  const loading = painter.load().then(() => (loaded = true));
  const stage = stageFor(1300, 760, false);
  const draw = () => painter.draw(earthAt({ lat: 40, lon: -74, zoom: 1 }, stage), stage, { sun: { lat: 0, lon: 0 }, close: 1, scale: 1, atRest: 1, still: true });
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 5));
    await letThrough();
    draw();
  }
  check("nothing is asked of it while it is being made", asked === 0, asked);
  check("nor drawn with it, and the Earth isn't called ready", drawn === 0 && !loaded, { drawn, loaded });
  done = true;
  await loading;
  draw();
  check("once it is made, it draws", drawn === 1, drawn);
  painter.destroy();
  for (const k of Object.keys(calls)) delete calls[k];
  Object.assign(calls, was);
}

async function main() {
  const canvas = { getContext: () => gl, addEventListener() {}, removeEventListener() {}, width: 0, height: 0 };
  Object.assign(globalThis, {
    document: { createElement: () => ({ getContext: () => ({ drawImage() {}, clearRect() {}, canvas: {} }) }) },
    fetch: async () => ({ ok: true, blob: async () => ({}) }),
    createImageBitmap: () => {
      seen.open++;
      return new Promise((done) => unpacking.push(() => done({ width: 2560, height: 1280, close: () => void seen.open-- })));
    },
  });
  const painter = earthPainter(canvas as unknown as HTMLCanvasElement, () => {})!;
  const loading = painter.load();
  await new Promise((r) => setTimeout(r));
  check("with no map yet, it isn't settled", !painter.settled);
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
  draw(ny);
  check("nor with squares still to come", !painter.settled);
  for (let i = 0; i < 12; i++) draw(ny);
  check("however long that takes", !painter.settled);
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
  check("and it is settled", painter.settled === true);
  check("old sheets are given back", seen.deleted > 6, seen.deleted);
  painter.destroy();
  await letThrough();
  check("and so is every picture", seen.open === 0, seen.open);
  await europe(canvas);
  Object.assign(globalThis, { fetch: async () => ({ ok: true, blob: async () => ({}) }), createImageBitmap: async () => ({ width: 2560, height: 1280, close() {} }) });
  await program(canvas);

  if (failures) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nEvery square is where it belongs.");
  process.exit(0);
}
void main();

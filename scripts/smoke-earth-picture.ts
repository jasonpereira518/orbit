/**
 * The picture of your Earth to share: what is on it, that it all fits, and that nobody's name is.
 * A stand-in page and graphics card, which write down every word drawn and where.
 *
 * Run: npx tsx scripts/smoke-earth-picture.ts
 */
import { drawPicture } from "../src/components/graph/earth/draw-picture";
import { earthAt, inFrame, opening, see, LOW_ORBIT, type View } from "../src/lib/earth/camera";
import { PICTURE, headline, pictureStage, pictureView, totals } from "../src/lib/earth/earth-picture";
import type { EarthData, EarthPlace } from "../src/lib/earth/earth-types";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}

type Word = { text: string; x: number; y: number; w: number; size: number; color: string };
type Canvas = { width: number; height: number; words: Word[]; steps: string[]; getContext(kind: string): unknown; toBlob(done: (b: unknown) => void, type: string): void };
let canvases: Canvas[] = [];
const graphics = { there: true, looks: [] as { lon: number; lat: number }[], drawn: 0, lost: 0 };
/** Half as wide as it is tall, letter by letter: near enough to a real font to see what doesn't fit. */
const wide = (text: string, font: string) => text.length * 0.55 * Number(/([\d.]+)px/.exec(font)![1]);

const gl = new Proxy(
  {
    getProgramParameter: () => true,
    isContextLost: () => false,
    getExtension: (name: string) => (name === "WEBGL_lose_context" ? { loseContext: () => void graphics.lost++ } : null),
    getUniformLocation: (_: unknown, name: string) => name,
    uniform2f: (name: string, x: number, y: number) => void (name === "look" && graphics.looks.push({ lon: (x * 180) / Math.PI, lat: (y * 180) / Math.PI })),
    drawArrays: () => void graphics.drawn++,
  } as Record<string, unknown>,
  { get: (t, k: string) => t[k] ?? (/^[A-Z_0-9]+$/.test(k) ? 1 : /^create/.test(k) ? () => ({}) : () => {}) }
);
function canvas(): Canvas {
  const c: Canvas = {
    width: 0,
    height: 0,
    words: [],
    steps: [],
    getContext(kind) {
      if (kind === "webgl2") return graphics.there ? gl : null;
      let at = { x: 0, y: 0 };
      const kept: { x: number; y: number }[] = [];
      const plain: Record<string, unknown> = {
        save: () => void kept.push({ ...at }),
        restore: () => void (at = kept.pop() ?? at),
        translate: (x: number, y: number) => void (at = { x: at.x + x, y: at.y + y }),
        measureText: (text: string) => ({ width: wide(text, String(plain.font)), fontBoundingBoxAscent: 13, fontBoundingBoxDescent: 3 }),
        createRadialGradient: () => ({ addColorStop() {} }),
        createLinearGradient: () => ({ addColorStop() {} }),
        drawImage: (what: Canvas) => void c.steps.push(what.width === 128 ? "light" : "map"),
        fillRect: () => void c.steps.push("fill"),
        fillText: (text: string, x: number, y: number) => {
          if (plain.shadowOffsetX) return; // only the shadow lands on the picture
          const w = wide(text, String(plain.font));
          const left = plain.textAlign === "center" ? x - w / 2 : plain.textAlign === "right" ? x - w : x;
          c.words.push({ text, x: left + at.x, y: y + at.y, w, size: Number(/([\d.]+)px/.exec(String(plain.font))![1]), color: String(plain.fillStyle) });
        },
      };
      return new Proxy(plain, { get: (t, k: string) => t[k] ?? (() => {}), set: (t, k: string, v) => ((t[k] = v), true) });
    },
    toBlob: (done, type) => done({ type, from: c }),
  };
  const all = { ...c, addEventListener() {}, removeEventListener() {} };
  Object.assign(c, all);
  canvases.push(c);
  return c;
}
let answers: () => Promise<unknown> = async () => ({ ok: true, blob: async () => ({}) });
Object.assign(globalThis, {
  document: { createElement: canvas, fonts: { load: async () => [] } },
  fetch: (_: string, how?: { signal?: AbortSignal }) =>
    new Promise((ok, no) => {
      how?.signal?.addEventListener("abort", () => no(new DOMException("Stopped", "AbortError")));
      answers().then(ok, no);
    }),
  createImageBitmap: async () => ({ width: 2560, height: 1280, close() {} }),
});

const FONTS = { words: "Fraunces", names: "Outfit" };
const city = (id: number, name: string, lat: number, lon: number, count: number, towns?: string[]): EarthPlace => ({
  id,
  name,
  lat,
  lon,
  count,
  zone: "UTC",
  cities: towns ?? [name],
  ...(towns && { towns: towns.map((t, i) => ({ id: -id * 10 - i, name: t, lat, lon: lon + i * 0.1, count: 1, zone: "UTC" })) }),
});
const earth = (places: EarthPlace[]): EarthData => ({ places, unplaced: 3, home: { lat: 35.9, lon: -79 }, homes: [] });
const US = [city(1, "Raleigh area", 35.8, -78.6, 27, ["Raleigh", "Durham", "Cary"]), city(2, "New York", 40.7, -74, 9), city(3, "Austin", 30.3, -97.7, 6), city(4, "Boston", 42.4, -71.1, 1)];

async function make(places: EarthPlace[], turned: View | null = null) {
  canvases = [];
  graphics.looks = [];
  const blob = (await drawPicture(earth(places), turned, FONTS, new AbortController().signal)) as unknown as { type: string; from: Canvas };
  return { type: blob.type, ...blob.from, look: graphics.looks.at(-1)! };
}
const threw = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e);

async function main() {
  console.log("\nWhat it says");
  check("the towns of an area are cities", JSON.stringify(totals(US)) === JSON.stringify({ people: 43, cities: 6 }), totals(US));
  check("in words", headline(US).join(" ") === "43 people, 6 cities", headline(US));
  check("one of each", headline([city(1, "Austin", 30, -97, 1)]).join(" ") === "1 person, 1 city", headline([city(1, "Austin", 30, -97, 1)]));

  console.log("\nWhere it looks");
  const start = opening(US, pictureStage);
  const over = (v: View) => US.filter((p) => inFrame(see(earthAt(v, pictureStage), p), pictureStage)).length;
  const own = pictureView(US, null);
  check("over the most people, if you never turned it", over(own) >= over(start), [over(own), over(start)]);
  const at = US.map((p) => see(earthAt(own, pictureStage), p));
  const [left, right, top, bottom] = [Math.min(...at.map((p) => p.x)), Math.max(...at.map((p) => p.x)), Math.min(...at.map((p) => p.y)), Math.max(...at.map((p) => p.y))];
  check("with them in the middle, clear of the words at the bottom", Math.abs(left + right - 540) < 40 && top > 200 && bottom < 470, { left, right, top, bottom });
  const far = city(9, "Sydney", -33.9, 151.2, 1);
  check("one person on the other side of the world doesn't move it", JSON.stringify(pictureView([...US, far], null)) === JSON.stringify(own));
  check("nor does it matter if everyone is in one place", inFrame(see(earthAt(pictureView([far], null), pictureStage), far), pictureStage));
  const mine = { lat: 38, lon: -90, zoom: 4.4 };
  check("where you turned it, from low orbit", JSON.stringify(pictureView(US, mine)) === JSON.stringify({ ...mine, zoom: LOW_ORBIT }) && over(pictureView(US, mine)) > 0, pictureView(US, mine));
  check("unless there is nobody there", JSON.stringify(pictureView(US, { lat: -20, lon: 130, zoom: 1 })) === JSON.stringify(own));

  console.log("\nThe picture");
  const a = await make(US);
  check("a PNG, 1080 by 1350", a.type === "image/png" && a.width === 1080 && a.height === 1350, [a.type, a.width, a.height]);
  check("with the Earth on it, once", a.steps.filter((s) => s === "map").length === 1, a.steps);
  check("looking where it should", Math.abs(a.look.lon - own.lon) < 0.01, a.look);
  const texts = a.words.map((w) => w.text.trim());
  const allowed = new Set(["43 people,", "6 cities", "Orbit", "Map: NASA", ...US.flatMap((p) => [p.name, String(p.count)])]);
  check("no word but the headline, cities, counts, Orbit and the credit", texts.every((t) => allowed.has(t)), texts);
  check("and all of those", ["43 people,", "6 cities", "Orbit", "Map: NASA", "Raleigh area", "27"].every((t) => texts.includes(t)), texts);
  check("the lights are drawn over the dark at the bottom, and not under it", a.steps.lastIndexOf("fill") < a.steps.indexOf("light"), a.steps);
  check("the graphics card is given back", graphics.lost === 1, graphics.lost);

  const inside = (w: Word) => w.x >= 20 && w.x + w.w <= PICTURE.w - 20 && w.y > 20 && w.y < PICTURE.h - 10;
  for (const count of [1, 80, 12_345, 1_234_567]) {
    const { words } = await make([city(1, "Austin", 30.3, -97.7, count)]);
    const big = words.filter((w) => /people|person|cit(y|ies)$/.test(w.text));
    check(`the words fit for ${count.toLocaleString()}`, big.length === 2 && big.every(inside) && big[0].size === big[1].size, big);
  }
  const long = await make([city(1, "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch", 53.2, -4.2, 2), ...US]);
  check("a very long name is left off rather than cut", long.words.every((w) => w.x >= 0 && w.x + w.w <= PICTURE.w), long.words.filter((w) => w.x < 0 || w.x + w.w > PICTURE.w));

  const crowd = Array.from({ length: 70 }, (_, i) => city(i + 1, `Town ${i}`, 28 + (i % 10) * 2.1, -120 + Math.floor(i / 10) * 8, 70 - i));
  const names = (await make(crowd)).words.filter((w) => w.text.startsWith("Town"));
  const touch = names.some((p, i) => names.some((q, j) => j > i && Math.abs(p.y - q.y) < 15 && p.x < q.x + q.w && q.x < p.x + p.w));
  check("seventy cities don't write over each other", names.length > 8 && !touch, names.length);
  check("and none is under the headline or the name of the app", names.every((w) => w.y > 150 && w.y < PICTURE.h - 40), names.map((w) => w.y));

  console.log("\nWhen it can't");
  graphics.there = false;
  check("no graphics card is an error to say something about", (await threw(make(US))) instanceof Error);
  graphics.there = true;
  answers = async () => ({ ok: false, status: 500 });
  graphics.lost = 0;
  check("so is no map", (await threw(make(US))) instanceof Error && graphics.lost === 1, graphics.lost);
  answers = () => new Promise(() => {});
  const stop = new AbortController();
  const waiting = threw(drawPicture(earth(US), null, FONTS, stop.signal));
  await new Promise((r) => setTimeout(r, 20));
  stop.abort();
  graphics.lost = 0;
  check("closed before it was ready, it stops", (await waiting)?.name === "AbortError", (await waiting)?.name);

  // The whole Earth is in, and the sharper squares never come.
  let asked = 0;
  answers = () => (++asked <= 2 ? Promise.resolve({ ok: true, blob: async () => ({}) }) : new Promise(() => {}));
  const real = performance.now.bind(performance);
  graphics.drawn = 0;
  const slow = make(US);
  await new Promise((r) => setTimeout(r, 60));
  check("it waits for the sharp map", asked > 2 && graphics.drawn > 0, { asked, drawn: graphics.drawn });
  performance.now = () => real() + 7000;
  check("but not forever", (await slow).type === "image/png");
  performance.now = real;

  if (failures) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nYour Earth, and nobody's name.");
  process.exit(0);
}
void main();

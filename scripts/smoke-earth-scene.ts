/**
 * The Earth's scene as a whole: what happens when the switch is pressed before things are ready,
 * or twice, or on a machine that can hardly keep up. A stand-in page and graphics card, and a clock
 * that only moves when the test says so, so that "a tenth of a second later" is exactly that.
 *
 * Run: npx tsx scripts/smoke-earth-scene.ts
 */
import type { Crew, Layers } from "../src/components/graph/earth/earth-flight";
import { createScene, type Scene } from "../src/components/graph/earth/earth-scene";
import { earthAt, opening, see, stageFor, type View } from "../src/lib/earth/camera";
import type { EarthData, EarthPlace, EarthSpotlight } from "../src/lib/earth/earth-types";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}

// ── A clock ──
let now = 1000;
let queue: FrameRequestCallback[] = [];
const frames = (n: number, gap = 16) => {
  for (let i = 0; i < n; i++) {
    now += gap;
    for (const f of queue.splice(0)) f(now);
  }
};
/** Lets everything that was waiting for an answer hear it. */
const settle = () => new Promise((r) => setTimeout(r, 5));

// ── A graphics card that can be told its program won't link ──
let links = true;
/** Where the ball was looked at from, in every frame drawn. */
let looks: { lon: number; lat: number }[] = [];
const gl: Record<string, unknown> = new Proxy(
  {
    getProgramParameter: () => links,
    isContextLost: () => false,
    getExtension: () => null,
    getUniformLocation: (_: unknown, name: string) => name,
    uniform2f: (name: string, x: number, y: number) => {
      if (name === "look") looks.push({ lon: (x * 180) / Math.PI, lat: (y * 180) / Math.PI });
    },
  } as Record<string, unknown>,
  { get: (t, k: string) => t[k] ?? (/^[A-Z_0-9]+$/.test(k) ? 1 : /^create/.test(k) ? () => ({}) : () => {}) }
);

// ── A page ──
class FakeElement {
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  style: Record<string, string> = { cssText: "" };
  dataset: Record<string, string> = {};
  [k: string]: unknown;
  /** The middle of every picture put on this canvas since it was last looked at. */
  stamped: { x: number; y: number; alpha: number }[] = [];
  constructor(public tag = "div") {}
  append(...kids: FakeElement[]) {
    for (const kid of kids) if (kid instanceof FakeElement) [kid.parent] = [this, this.children.push(kid)];
  }
  replaceChildren() {
    this.children = [];
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
  }
  setAttribute() {}
  addEventListener() {}
  removeEventListener() {}
  getContext(kind: string) {
    if (kind === "webgl2") return gl;
    const { stamped } = this;
    return new Proxy({} as Record<string, unknown>, {
      get: (t, k: string) =>
        t[k] ??
        (k === "createRadialGradient" || k === "createLinearGradient"
          ? () => ({ addColorStop() {} })
          : k === "measureText"
            ? () => ({ width: 40 })
            : k === "drawImage"
              ? (_: unknown, x: number, y: number, w: number, h: number) => void (w === h && stamped.push({ x: x + w / 2, y: y + h / 2, alpha: Number(t.globalAlpha) }))
              : () => {}),
      set: (t, k: string, v) => ((t[k] = v), true),
    });
  }
}
/** Someone who asked for less movement. */
let calm = false;
performance.now = () => now;
Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null }, createElement: (tag: string) => new FakeElement(tag) },
  window: { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: calm, addEventListener() {}, removeEventListener() {} }) },
  requestAnimationFrame: (f: FrameRequestCallback) => queue.push(f),
  cancelAnimationFrame: () => void (queue = []),
  getComputedStyle: () => ({ fontFamily: "Outfit" }),
  fetch: async () => ({ ok: true, blob: async () => ({}) }),
  createImageBitmap: async () => ({ width: 2560, height: 1280, close() {} }),
});

const stage = stageFor(1300, 760, false);
const city = (id: number, name: string, lat: number, lon: number, count: number) => ({ id, name, lat, lon, count, zone: "UTC", people: [] }) as unknown as EarthSpotlight;
const data = { places: [city(1, "Austin", 30.3, -97.7, 6), city(2, "Boston", 42.4, -71.1, 3)], home: null, homes: [], unplaced: [] } as unknown as EarthData;
const opens = opening(data.places, stage);
const near = (a: View, b: View) => Math.abs(a.lat - b.lat) < 0.01 && Math.abs(a.lon - b.lon) < 0.01 && Math.abs(a.zoom - b.zoom) < 0.01;

type Setup = { scene: Scene; layers: Layers; crew: Crew; said: string[]; root: FakeElement; air: FakeElement; flying(): boolean };
function setUp(): Setup {
  const [root, air] = [new FakeElement(), new FakeElement()];
  const said: string[] = [];
  const events = { onPick() {}, onZoom() {}, onReady: () => void said.push("ready"), onBroken: () => void said.push("broken") };
  const scene = createScene(root as unknown as HTMLElement, events)!;
  scene.setStage(stage, null);
  const el = () => new FakeElement() as unknown as HTMLElement;
  const layers: Layers = { sky: el(), panel: el(), night: el(), over: el(), stars: air as unknown as HTMLElement };
  const crew: Crew = {
    stars: [
      { id: "a", x: 300, y: 200, size: 20, alpha: 1, look: "#88aaff" },
      { id: "b", x: 900, y: 500, size: 20, alpha: 1, look: "#ffaa88" },
    ],
    stage,
    homeOf: (id) => (loaded ? (id === "a" ? 1 : 2) : null),
    known: null,
  };
  return { scene, layers, crew, said, root, air, flying: () => (layers.panel as unknown as FakeElement).dataset.flight !== undefined };
}
/** Whether the cities are in, and so who lives where. */
let loaded = false;
async function arrive({ scene }: Setup) {
  loaded = true;
  scene.setData(data, null);
  await settle();
}
/** Until everyone has landed. How long that took. */
function fly(s: Setup, gap = 16) {
  const from = now;
  for (let i = 0; i < 2000 && s.flying(); i++) frames(1, gap);
  return now - from;
}
const start = () => ((loaded = false), (queue = []), (looks = []), setUp());

/** Has to come first: the long flights and the glide down are for the first time in a visit. */
async function theFirstTime() {
  console.log("\nThe first time, with the cities coming in after you had gone back");
  const s = start();
  s.scene.go("earth", s.crew, s.layers);
  frames(9);
  s.scene.turn("sky");
  fly(s);
  await arrive(s);
  frames(30);
  s.scene.go("earth", s.crew, s.layers);
  const out = fly(s);
  frames(5);
  check("the Earth opens over your cities", near(s.scene.view(), opens), { is: s.scene.view(), opens });
  check("a flight that nobody left on isn't one", out > 1700, out);
  s.scene.go("sky", s.crew, s.layers);
  const back = fly(s);
  check("so the first time back is the long one too", back > 1300, back);
  s.scene.go("earth", s.crew, s.layers);
  const again = fly(s);
  s.scene.go("sky", s.crew, s.layers);
  const againBack = fly(s);
  check("and after that both are short", again < 1300 && againBack < 1100, [again, againBack]);
  s.scene.destroy();
}

async function whereItLooks() {
  console.log("\nWhere the Earth is when you get there");
  {
    const s = start();
    s.scene.go("earth", null, s.layers);
    await arrive(s);
    frames(200);
    s.scene.lookAt({ lat: 35.7, lon: 139.7 });
    const wanted = s.scene.view();
    looks = [];
    frames(12); // part of the way there
    s.scene.go("sky", s.crew, s.layers);
    frames(12);
    // It is turning all along, so a jump is a sudden change of pace.
    const pace = looks.slice(1).map((l, i) => (((l.lon - looks[i].lon) % 360) + 540) % 360 - 180);
    const jerk = Math.max(...pace.slice(1).map((v, i) => Math.abs(v - pace[i])));
    check("leaving on the way to a city, the Earth turns on without a jump", looks.length > 20 && jerk < 1.5, jerk);
    fly(s);
    s.scene.go("earth", s.crew, s.layers);
    fly(s);
    frames(5);
    check("and next time it is at that city, not on the way there", near(s.scene.view(), wanted), { is: s.scene.view(), wanted });
    s.scene.destroy();
  }
  {
    const s = start();
    s.scene.go("earth", null, s.layers);
    await arrive(s);
    frames(200);
    s.scene.zoomBy(1);
    const wanted = s.scene.view();
    frames(8);
    s.scene.go("sky", s.crew, s.layers);
    frames(20);
    s.scene.turn("earth");
    fly(s);
    frames(100);
    check("turned round on the way, it still gets where it was going", near(s.scene.view(), wanted), { is: s.scene.view(), wanted });
    s.scene.destroy();
  }
}

async function twiceWhileWaiting() {
  console.log("\nThe switch pressed twice before the cities are in");
  const s = start();
  s.scene.go("earth", s.crew, s.layers);
  frames(20);
  s.scene.turn("sky");
  frames(3);
  s.scene.turn("earth");
  frames(20);
  check("everyone waits", s.flying());
  await arrive(s);
  const air = s.air.children[0];
  air.stamped.length = 0;
  fly(s);
  const spots = new Set(air.stamped.map((p) => `${Math.round(p.x / 10)}/${Math.round(p.y / 10)}`));
  check("and then flies, and doesn't fade where they are", spots.size > 30, spots.size);
  s.scene.destroy();
}

async function slowMachines() {
  console.log("\nA machine that can hardly keep up");
  const s = start();
  await arrive(s);
  s.scene.go("earth", s.crew, s.layers);
  let softest = Infinity;
  const from = now;
  for (let i = 0; i < 200 && s.flying(); i++) {
    frames(1, 300);
    if (s.flying()) softest = Math.min(softest, Number(s.root.children[1].width));
  }
  check("three frames a second: it is drawn softer while it moves", softest < stage.w, softest);
  check("and it does arrive", now - from < 5000, now - from);
  s.scene.go("sky", s.crew, s.layers);
  fly(s);
  s.scene.go("earth", s.crew, s.layers);
  const slow = fly(s, 200);
  check("five frames a second: it takes longer, not for ever", slow < 3500, slow);
  s.scene.go("sky", s.crew, s.layers);
  const back = fly(s, 200);
  check("and so does the way back", back < 3000, back);
  s.scene.go("earth", s.crew, s.layers);
  frames(20);
  const at = s.air.children[0];
  at.stamped.length = 0;
  frames(1);
  const before = at.stamped[0];
  at.stamped.length = 0;
  frames(1, 400);
  const after = at.stamped[0];
  check("one long frame on a good one still doesn't make anyone skip ahead", Math.hypot(after.x - before.x, after.y - before.y) < 60, { before, after });
  fly(s);
  s.scene.destroy();
}

async function neverLinks() {
  console.log("\nA graphics card that won't take the program");
  links = false;
  const s = start();
  s.scene.go("earth", s.crew, s.layers);
  await arrive(s);
  frames(3);
  check("it says so, and the list of cities stands in", s.said.includes("broken") && !s.said.includes("ready"), s.said);
  s.scene.destroy();
  links = true;
}

async function aNewCity() {
  console.log("\nSomeone you add a city for");
  const more = (...added: EarthSpotlight[]): EarthData => ({ ...data, places: [...data.places, ...added] as EarthPlace[] });
  const [chicago, tokyo] = [city(3, "Chicago", 41.9, -87.6, 1), city(4, "Tokyo", 35.7, 139.7, 1)];
  const opened = async () => {
    const s = start();
    s.scene.go("earth", null, s.layers);
    await arrive(s);
    frames(300);
    const canvas = s.root.children[2];
    /** How bright a city's light is in the next frame. */
    const shines = (at: EarthSpotlight) => {
      canvas.stamped.length = 0;
      frames(1);
      const p = see(earthAt(s.scene.view(), stage), at);
      return Math.max(0, ...canvas.stamped.filter((d) => Math.hypot(d.x - p.x, d.y - p.y) < 1).map((d) => d.alpha));
    };
    return { s, canvas, shines };
  };
  {
    const { s, shines } = await opened();
    s.scene.setData(data, null);
    const austin = shines(data.places[0]);
    s.scene.setData(more(chicago), null);
    s.scene.lookAt(chicago);
    const first = shines(chicago);
    check("their light starts dark, and the others stay lit", first < 0.1 && austin > 0.5 && Math.abs(shines(data.places[0]) - austin) < 0.01, { first, austin });
    frames(18);
    const half = shines(chicago);
    frames(30);
    s.scene.setData(more(chicago), null);
    const full = shines(chicago);
    check("and comes on in under a second", half > first && half < full && Math.abs(full - austin) < 0.35 && full > 0.5, { half, full });
    frames(3);
    check("then the Earth rests", queue.length === 0, queue.length);
    const durham = city(5, "Durham", 36, -78.9, 4);
    s.scene.setData(more(durham), null);
    frames(60);
    s.scene.setData(more({ ...city(6, "Durham area", 35.9, -78.8, 5) }), null);
    check("a town joining the light next door doesn't put it out", shines(city(6, "", 35.9, -78.8, 5)) > 0.5);
    s.scene.destroy();
  }
  {
    const { s, canvas, shines } = await opened();
    const was = s.scene.view();
    s.scene.setData(more(tokyo), null);
    s.scene.lookAt(tokyo);
    check("out of sight, the Earth turns to them", !near(s.scene.view(), was) && Math.abs(s.scene.view().lon - tokyo.lon) < 0.01);
    canvas.stamped.length = 0;
    frames(58); // the turn there takes 57
    const early = shines(tokyo);
    frames(48);
    s.scene.setData(more(tokyo), null);
    check("and their light comes on once it is there", early < 0.35 && shines(tokyo) > 0.5, early);
    s.scene.destroy();
  }
  {
    calm = true;
    const { s, shines } = await opened();
    s.scene.setData(more(chicago), null);
    check("with less movement asked for it is simply there", shines(chicago) > 0.5);
    s.scene.destroy();
    calm = false;
  }
  {
    const s = start();
    s.scene.go("earth", null, s.layers);
    s.scene.setData({ ...data, places: [] }, null);
    await settle();
    frames(300);
    s.scene.setData({ ...data, places: [tokyo] as EarthPlace[] }, null);
    s.scene.lookAt(tokyo);
    frames(200);
    s.scene.zoomBy(1);
    s.scene.home();
    check("the first city of all is where Home is from then on", Math.abs(s.scene.view().lon - tokyo.lon) < 0.01, s.scene.view());
    s.scene.destroy();
  }

  console.log("\nWhere you turned it");
  {
    const early = start();
    check("nowhere, before it knows your cities", early.scene.turned() === null, early.scene.turned());
    early.scene.destroy();
  }
  const { s } = await opened();
  check("nowhere, as it opened", s.scene.turned() === null, s.scene.turned());
  s.scene.zoomBy(1);
  check("closer is somewhere", s.scene.turned() !== null);
  frames(100);
  s.scene.home();
  frames(100);
  check("Home is nowhere again", s.scene.turned() === null, s.scene.turned());
  s.scene.lookAt(tokyo);
  frames(100);
  check("a city out of sight is where you turned", near(s.scene.turned()!, s.scene.view()) && Math.abs(s.scene.turned()!.lon - tokyo.lon) < 0.01);
  s.scene.destroy();
}

async function main() {
  await theFirstTime();
  await whereItLooks();
  await twiceWhileWaiting();
  await slowMachines();
  await neverLinks();
  await aNewCity();
  if (failures) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nIt ends where it should, whatever you press.");
  process.exit(0);
}
void main();

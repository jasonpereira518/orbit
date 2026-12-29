/**
 * The Earth's map: which squares a view asks for, that Orbit really has the ones it says it has,
 * and the one address that passes NASA's closer ones along.
 *
 * A square that is listed and missing is a hole in the ground; one that is asked for and never
 * needed is someone's data plan. And the pass-along address is public, so it must not be a way to
 * fetch anything else, or to tell NASA who is looking.
 *
 * Run: npx tsx scripts/smoke-earth-map.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { CLOSEST, LOW_ORBIT, WHOLE, earthAt, groundAt, stageFor, type View } from "../src/lib/earth/camera";
import { BASE_LEVEL, CLOSEST_LEVEL, EARTH_MAP, NEAR, STORED, TILE, density, gridOf, hasTile, levelFor, needFor, sheetSize, squaresFor, tileUrl, type Layer } from "../src/lib/earth/map-tiles";
import { nasaTile } from "../src/lib/earth/nasa-tile";
import { GET } from "../src/app/earth-tiles/[layer]/[level]/[square]/route";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}
const LAYERS: Layer[] = ["day", "night"];
/** The square a place is in. */
const squareOf = (lat: number, lon: number, level: number): [number, number] => [Math.floor((90 - lat) / gridOf(level).deg), Math.floor((lon + 180) / gridOf(level).deg)];

async function stored() {
  console.log("\nWhat Orbit keeps");
  let bytes = 0;
  for (const layer of LAYERS) {
    const base = await sharp(join("public", EARTH_MAP, `${layer}.webp`)).metadata();
    check(`the whole Earth by ${layer}`, base.width === 2560 && base.height === 1280, base.width);
    const listed: string[] = [];
    const kept: string[] = [];
    for (let level = STORED[layer].from; level <= STORED[layer].to; level++) {
      const { rows, cols } = gridOf(level);
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (hasTile(layer, level, r, c)) listed.push(tileUrl(layer, level, r, c));
      const dir = join("public", EARTH_MAP, layer, String(level));
      for (const f of readdirSync(dir)) {
        kept.push(`${EARTH_MAP}/${layer}/${level}/${f}`);
        bytes += statSync(join(dir, f)).size;
      }
    }
    check(`every ${layer} square it lists is there, and nothing else`, listed.length > 100 && listed.sort().join() === kept.sort().join(), { listed: listed.length, kept: kept.length });
  }
  check("under 8 MB in all", bytes < 8e6, bytes);
  const first = LAYERS.reduce((n, l) => n + statSync(join("public", EARTH_MAP, `${l}.webp`)).size, 0);
  check("and 300 KB before anything shows", first < 300_000, first);
  check("the old map is gone", !existsSync("public/graph/earth-night-1.webp"));
  const one = await sharp(join("public", tileUrl("day", 5, ...squareOf(40.71, -74.01, 5)))).metadata();
  check("squares are the size they should be", one.width === TILE && one.height === TILE);

  const cities = { "New York": [40.71, -74.01], Honolulu: [21.31, -157.86], Suva: [-18.14, 178.44], Reykjavik: [64.13, -21.9], Singapore: [1.29, 103.85], Malé: [4.17, 73.51], Ushuaia: [-54.8, -68.3] };
  for (const [name, [lat, lon]] of Object.entries(cities)) check(`${name} has its own ground, all the way in`, [3, 4, 5, 6, 7].every((l) => hasTile("day", l, ...squareOf(lat, lon, l))), [3, 4, 5, 6, 7].map((l) => hasTile("day", l, ...squareOf(lat, lon, l))));
  check("the middle of the Pacific has none", !hasTile("day", 5, ...squareOf(-40, -130, 5)) && !hasTile("day", 7, ...squareOf(-40, -130, 7)));
  check("nor any lights", !hasTile("night", 6, ...squareOf(-40, -130, 6)) && hasTile("night", 6, ...squareOf(40.71, -74.01, 6)));
  check("off the map is not a square", !hasTile("day", 5, -1, 3) && !hasTile("day", 5, 20, 3) && !hasTile("day", 5, 3, 40) && !hasTile("day", 8, 3, 3));
}

function choosing() {
  console.log("\nHow sharp");
  check("a level is twice as sharp as the last", density(5) === density(4) * 2 && Math.abs(density(5) - 56.9) < 0.1);
  let was = BASE_LEVEL;
  let jumps = 0;
  for (let need = 3; need < 900; need *= 1.02) {
    const level = levelFor(need, was);
    if (level < was || level > was + 1) jumps++;
    was = level;
  }
  check("coming closer goes up one at a time, to the last", jumps === 0 && was === CLOSEST_LEVEL, { jumps, was });
  check("never stretched more than half again while there is a sharper one", [10, 20, 40, 80, 160, 320].every((n) => density(levelFor(n, BASE_LEVEL)) >= n / 1.5));
  const edge = Array.from({ length: 200 }, (_, i) => 60 + i * 0.2).find((n) => levelFor(n, 5) === 6)!;
  check("a hand trembling at the edge doesn't flip it back and forth", levelFor(edge * 0.96, 6) === 6 && levelFor(edge * 0.5, 6) === 5, edge);
  check("without NASA it stops at the last one Orbit has", levelFor(900, 5, STORED.day.to) === 5);

  console.log("\nWhich squares");
  const stage = stageFor(1300, 760, false);
  const size = sheetSize(1300, 760);
  const ask = (view: View, level: number, was?: number) => squaresFor(earthAt(view, stage), stage, level, size, was);
  const covers = (view: View) => {
    const level = levelFor(needFor(earthAt(view, stage), 1), BASE_LEVEL);
    const at = ask(view, level);
    const { deg, cols } = gridOf(level);
    const e = earthAt(view, stage);
    let missed = 0;
    for (let x = 60; x < 1300; x += 118) for (let y = 60; y < 760; y += 71) {
      const g = groundAt(e, { x, y });
      if (!g) continue;
      const u = (g.lon + 180) / deg - at.col;
      const v = (90 - g.lat) / deg - at.row;
      if (u - cols * Math.floor(u / cols) > size.cols || v < 0 || v > size.rows) missed++;
    }
    return missed;
  };
  for (const [name, view] of [
    ["low orbit over the US", { lat: 38, lon: -95, zoom: LOW_ORBIT }],
    ["New York, close", { lat: 40.7, lon: -74, zoom: 4 }],
    ["New York, closest", { lat: 40.7, lon: -74, zoom: CLOSEST }],
    ["Fiji, on the date line", { lat: -17.8, lon: 179.4, zoom: CLOSEST }],
    ["Helsinki, where squares are narrow", { lat: 60.2, lon: 24.9, zoom: 4 }],
  ] as const) check(`the sheet covers the screen: ${name}`, covers(view) <= (name.startsWith("low") ? 12 : 0), covers(view));
  const ny = ask({ lat: 40.7, lon: -74, zoom: 4 }, 6);
  check("nearest the middle comes first", ny.squares.length > 0 && Math.abs(ny.squares[0].row - squareOf(40.7, -74, 6)[0]) <= 1 && Math.abs(ny.squares[0].col - squareOf(40.7, -74, 6)[1]) <= 1, ny.squares[0]);
  check("no more than the sheet holds", ny.squares.length <= size.cols * size.rows);
  const [west, east] = [ask({ lat: 0, lon: 179.9, zoom: 4 }, 6, 70), ask({ lat: 0, lon: -179.9, zoom: 4 }, 6)];
  const over = ask({ lat: 0, lon: -179.9, zoom: 4 }, 6, west.col);
  check("crossing the date line keeps what is loaded", Math.abs(over.col - west.col) <= 1 && Math.abs(east.col - west.col) > 40, { west: west.col, east: east.col, over: over.col });
  const total = gridOf(6).cols;
  check("and every square is still a real one", over.squares.every((s) => s.col >= 0 && s.col < total && s.at >= over.col), over.squares.find((s) => s.col < 0 || s.col >= total));
  check("the whole globe needs no squares at all", levelFor(density(BASE_LEVEL) * 0.9, BASE_LEVEL) === BASE_LEVEL && WHOLE === 0);
  check("a phone keeps a smaller sheet than a big screen", sheetSize(780, 1200).cols < sheetSize(2880, 1660).cols && sheetSize(5000, 5000).cols <= 8 && sheetSize(5000, 5000).rows <= 6);
}

async function passedAlong() {
  console.log("\nNASA's closer squares");
  const [row, col] = squareOf(40.71, -74.01, 7);
  check("come through Orbit's own address", tileUrl("day", 7, row, col) === `/earth-tiles/day/7/${row}-${col}.jpg`, tileUrl("day", 7, row, col));
  const asked: { url: string; init?: RequestInit }[] = [];
  const real = globalThis.fetch;
  let answer: () => Promise<Response> = async () => new Response(new Uint8Array([255, 216, 255]), { headers: { "content-type": "image/jpeg", "set-cookie": "a=b" } });
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), init });
    return answer();
  }) as typeof fetch;
  const get = (layer: string, level: string, square: string, spelled = `${layer}/${level}/${square}`) => GET(new Request(`https://orbit.test/earth-tiles/${spelled}`, { headers: { cookie: "__session=secret", "x-forwarded-for": "203.0.113.9" } }), { params: Promise.resolve({ layer, level, square }) });
  try {
    const ok = await get("day", "7", `${row}-${col}.jpg`);
    check("a real one arrives", ok.status === 200 && ok.headers.get("content-type") === "image/jpeg" && (await ok.arrayBuffer()).byteLength === 3);
    check("kept for a year, so NASA is asked once", /immutable/.test(ok.headers.get("cache-control") ?? "") && /s-maxage=31536000/.test(ok.headers.get("cache-control") ?? ""), ok.headers.get("cache-control"));
    check("with nothing else NASA sent", ok.headers.get("set-cookie") === null);
    check("from NASA, by its own numbering", asked[0]?.url === nasaTile("day", 7, row, col) && asked[0].url.startsWith("https://gibs.earthdata.nasa.gov/") && asked[0].url.endsWith(`/7/${row}/${col}.jpeg`), asked[0]?.url);
    const sent = JSON.stringify([...new Headers(asked[0]?.init?.headers)]);
    check("and NASA learns nothing about who asked", !/secret|203\.0\.113/.test(sent) && sent.length < 80, sent);
    check("it gives up rather than hang", asked[0]?.init?.signal instanceof AbortSignal);

    const before = asked.length;
    const odd: [string, string, string][] = [
      ["day", "3", "1-2.jpg"], ["day", "8", "1-2.jpg"], ["night", "7", "1-2.jpg"], ["moon", "7", "1-2.jpg"], ["day", "7", "99-2.jpg"], ["day", "7", "1-160.jpg"],
      ["day", "7", "1-2.png"], ["day", "7", "../../x.jpg"], ["day", "7", "01-2.jpg"], ["day", "7", "1-2-3.jpg"], ["day", "7.0", "21-47.jpg"], ["day", "7", "-1-2.jpg"], ["__proto__", "7", "1-2.jpg"],
      ["day", "7", squareOf(-40, -130, 7).join("-") + ".jpg"], // open sea
    ];
    const answers = await Promise.all(odd.map((o) => get(...o)));
    check("anything else is not found, and NASA isn't asked", answers.every((r) => r.status === 404) && asked.length === before, answers.map((r) => r.status));

    // Each spelling is a page of its own to the CDN, so one square could be asked for without end.
    const again = await Promise.all([`day/7/${row}-${col}.jpg?x=1`, `day/%37/${row}-${col}.jpg`].map((s) => get("day", "7", `${row}-${col}.jpg`, s)));
    check("a square has one address, so nobody can make NASA be asked for it twice", again.every((r) => r.status === 404) && asked.length === before, again.map((r) => r.status));

    for (const [what, make] of [
      ["NASA is down", async () => { throw new Error("no route"); }],
      ["NASA says no", async () => new Response("busy", { status: 503 })],
      ["NASA sends a page instead", async () => new Response("<html>", { headers: { "content-type": "text/html" } })],
    ] as [string, () => Promise<Response>][]) {
      answer = make;
      const r = await get("day", "7", `${row}-${col}.jpg`);
      check(`${what}: says so, and nobody remembers it`, r.status === 502 && r.headers.get("cache-control") === "no-store", { status: r.status, cache: r.headers.get("cache-control") });
    }
  } finally {
    globalThis.fetch = real;
  }
  check("only the levels Orbit doesn't keep", NEAR.day.from === STORED.day.to + 1 && NEAR.night.from === STORED.night.to + 1 && NEAR.day.to === CLOSEST_LEVEL);

  const config = readFileSync("next.config.ts", "utf8");
  check("the kept squares are remembered by browsers too", config.includes(`${EARTH_MAP}/:file`) && /immutable/.test(config));
}

async function main() {
  await stored();
  choosing();
  await passedAlong();
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll checks passed.");
}
void main();

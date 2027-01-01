/**
 * The Earth's map: which squares a view asks for, that Orbit really has the ones it says it has,
 * and the one address that passes NASA's closer ones along.
 *
 * A square that is listed and missing is a hole in the ground; one that is asked for and never
 * needed is someone's data plan. And the pass-along address is public, so it must not be a way to
 * fetch anything else, to tell NASA or Europe who is looking, or to ask Europe for too much at once.
 *
 * Run: npx tsx scripts/smoke-earth-map.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { CLOSEST, LOW_ORBIT, WHOLE, earthAt, groundAt, stageFor, type View } from "../src/lib/earth/camera";
import { atMost } from "../src/lib/earth/at-most";
import { europeTile } from "../src/lib/earth/europe-tile";
import { BASE_LEVEL, CLOSEST_LEVEL, EARTH_MAP, NASA_LEVEL, NEAR, STORED, TILE, closestShare, density, gridOf, hasTile, levelFor, needFor, sheetSize, squaresFor, tileUrl, wantsClosest, type Layer } from "../src/lib/earth/map-tiles";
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
  for (const [name, [lat, lon]] of Object.entries(cities)) check(`${name} has its own ground, all the way in`, [3, 4, 5, 6, 7, 8].every((l) => hasTile("day", l, ...squareOf(lat, lon, l))), [3, 4, 5, 6, 7, 8].map((l) => hasTile("day", l, ...squareOf(lat, lon, l))));
  check("the middle of the Pacific has none", !hasTile("day", 5, ...squareOf(-40, -130, 5)) && !hasTile("day", 7, ...squareOf(-40, -130, 7)));
  check("nor any lights", !hasTile("night", 6, ...squareOf(-40, -130, 6)) && hasTile("night", 6, ...squareOf(40.71, -74.01, 6)));
  check("off the map is not a square", !hasTile("day", 5, -1, 3) && !hasTile("day", 5, 20, 3) && !hasTile("day", 5, 3, 40) && !hasTile("day", 9, 3, 3));
  check("Europe's map has no far south or far north", hasTile("day", 7, ...squareOf(-70, -65, 7)) && !hasTile("day", 8, ...squareOf(-70, -65, 8)) && hasTile("day", 7, ...squareOf(83.4, -35, 7)) && !hasTile("day", 8, ...squareOf(83.4, -35, 8)));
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
  check("coming closer goes up one at a time, to NASA's last", jumps === 0 && was === NASA_LEVEL, { jumps, was });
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

  console.log("\nEurope's, closest of all");
  const screens = { phone: [366, 601, 2], "small window": [788, 640, 1.5], laptop: [1048, 733, 1.5], "sharp laptop": [1200, 760, 2], "big screen": [2000, 1100, 1] } as const;
  const at = (screen: keyof typeof screens, lat: number, zoom: number, was = false) => {
    const [w, h, scale] = screens[screen];
    const st = stageFor(w, h, false);
    const e = earthAt({ lat, lon: 10, zoom }, st);
    return { e, st, scale, wants: wantsClosest(e, st, scale, was) };
  };
  for (const name of Object.keys(screens) as (keyof typeof screens)[]) check(`the closest zoom has it: ${name}`, [0, 35.8, 51.5, 60].every((lat) => at(name, lat, CLOSEST).wants), [0, 35.8, 51.5, 60].map((lat) => at(name, lat, CLOSEST).wants));
  check("and further out nobody pays for it", (Object.keys(screens) as (keyof typeof screens)[]).every((n) => !at(n, 35.8, 3).wants && !at(n, 35.8, LOW_ORBIT).wants));
  let [holes, tried] = [0, 0];
  for (const name of Object.keys(screens) as (keyof typeof screens)[])
    for (const lat of [0, 35.8, 51.5, 60, -33.9])
      for (let zoom = 3.4; zoom <= CLOSEST; zoom += 0.1) {
        const { e, st, scale, wants } = at(name, lat, zoom);
        // Plainly stretched, it takes what fits: NASA's is under the edges.
        if (!wants || density(NASA_LEVEL) < needFor(e, scale) * 0.7) continue;
        tried++;
        const n = sheetSize(st.w * scale, st.h * scale, CLOSEST_LEVEL);
        const { col, row, squares } = squaresFor(e, st, CLOSEST_LEVEL, n);
        const { deg, cols } = gridOf(CLOSEST_LEVEL);
        for (const [i, j] of [[0.125, 0.125], [0.875, 0.125], [0.125, 0.875], [0.875, 0.875], [0.5, 0.5]]) {
          const [x, y] = [st.w * i, st.h * j];
          const g = groundAt(e, { x, y })!;
          const u = (g.lon + 180) / deg - col;
          if (u - cols * Math.floor(u / cols) > n.cols || (90 - g.lat) / deg < row || (90 - g.lat) / deg > row + n.rows || squares.length === 0) holes++;
        }
      }
  check("before it has to, it only comes when it covers all but the edges", tried > 20 && holes === 0, { tried, holes });
  // Below full size NASA's is as sharp, so Europe's comes and goes with the zoom and never pops.
  const share = (zoom: number) => closestShare(at("laptop", 35.8, zoom).e, 1.5);
  check("it fades in on the way", share(CLOSEST) === 1 && share(3.8) === 0 && Array.from({ length: 140 }, (_, i) => share(3.8 + i * 0.01) - share(3.79 + i * 0.01)).every((d) => d >= 0 && d < 0.12));
  check("a hand trembling anywhere never makes it come and go", (Object.keys(screens) as (keyof typeof screens)[]).every((name) => [0, 35.8, 51.5, 60, 66].every((lat) => {
    for (let zoom = 3.4; zoom < CLOSEST - 0.02; zoom += 0.02) if (at(name, lat, zoom + 0.02).wants && !at(name, lat, zoom, true).wants) return false;
    return true;
  })));
  const flip = Array.from({ length: 200 }, (_, i) => 3.4 + i * 0.009).find((zoom) => at("laptop", 35.8, zoom).wants)!;
  check("and it doesn't flicker at the edge", at("laptop", 35.8, flip - 0.05, true).wants && !at("laptop", 35.8, flip - 0.05).wants && !at("laptop", 35.8, flip - 0.4, true).wants, flip);
  check("a sheet of it fits what the painter can hold", Object.values(screens).every(([w, h, k]) => { const n = sheetSize(w * k, h * k, CLOSEST_LEVEL); return n.cols * n.rows <= 48; }));
}

async function takingTurns() {
  console.log("\nA few at a time");
  const take = atMost(3);
  let [now, most, done] = [0, 0, 0];
  const job = (ms: number, fails = false) => take(async () => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, ms));
    now--;
    done++;
    if (fails) throw new Error("no");
    return ms;
  });
  const all = await Promise.allSettled([job(5), job(1, true), job(3), job(1), job(2, true), job(1), job(4)]);
  check("never more than three", most === 3, most);
  check("everyone gets a turn, whatever happened to the last one", done === 7 && all.filter((r) => r.status === "rejected").length === 2, { done });
  const short = atMost(1, 1);
  const three = await Promise.allSettled([1, 2, 3].map((n) => short(async () => n)));
  check("a full line turns the next one away, and still serves the rest", three.map((r) => r.status).join() === "fulfilled,fulfilled,rejected", three);
  check("and their own answer", all[0].status === "fulfilled" && all[0].value === 5 && all[6].status === "fulfilled" && all[6].value === 4);
}

async function passedAlong() {
  console.log("\nNASA's and Europe's squares");
  const [row, col] = squareOf(40.71, -74.01, 7);
  check("come through Orbit's own address", tileUrl("day", 7, row, col) === `/earth-tiles/day/7/${row}-${col}.jpg`, tileUrl("day", 7, row, col));
  const asked: { url: string; init?: RequestInit }[] = [];
  const real = globalThis.fetch;
  const jpeg = (bytes: number) => new Uint8Array(bytes).fill(1).map((b, i) => [255, 216, 255][i] ?? b);
  let answer: () => Promise<Response> = async () => new Response(jpeg(60_000), { headers: { "content-type": "image/jpeg", "set-cookie": "a=b" } });
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), init });
    return answer();
  }) as typeof fetch;
  const get = (layer: string, level: string, square: string, spelled = `${layer}/${level}/${square}`) => GET(new Request(`https://orbit.test/earth-tiles/${spelled}`, { headers: { cookie: "__session=secret", "x-forwarded-for": "203.0.113.9" } }), { params: Promise.resolve({ layer, level, square }) });
  try {
    const ok = await get("day", "7", `${row}-${col}.jpg`);
    check("a real one arrives", ok.status === 200 && ok.headers.get("content-type") === "image/jpeg" && (await ok.arrayBuffer()).byteLength === 60_000);
    check("kept for a year, so NASA is asked once", /immutable/.test(ok.headers.get("cache-control") ?? "") && /s-maxage=31536000/.test(ok.headers.get("cache-control") ?? ""), ok.headers.get("cache-control"));
    check("with nothing else NASA sent", ok.headers.get("set-cookie") === null);
    check("from NASA, by its own numbering", asked[0]?.url === nasaTile("day", 7, row, col) && asked[0].url.startsWith("https://gibs.earthdata.nasa.gov/") && asked[0].url.endsWith(`/7/${row}/${col}.jpeg`), asked[0]?.url);
    const sent = JSON.stringify([...new Headers(asked[0]?.init?.headers)]);
    check("and NASA learns nothing about who asked", !/secret|203\.0\.113/.test(sent) && sent.length < 80, sent);
    check("it gives up rather than hang", asked[0]?.init?.signal instanceof AbortSignal);

    const eu = squareOf(40.71, -74.01, 8);
    const near = await get("day", "8", `${eu.join("-")}.jpg`);
    const url = new URL(asked.at(-1)!.url);
    const [south, west, north, east] = (url.searchParams.get("BBOX") ?? "").split(",").map(Number);
    check("the closest one is Europe's", near.status === 200 && url.href === europeTile(...eu) && url.origin === "https://titiler.terrascope.be" && url.searchParams.get("LAYERS") === "esa-worldcover-s2rgbnir-10m-2021-v2_tcc", url.href);
    check("the very square asked for, at the size it is drawn", south < 40.71 && north > 40.71 && west < -74.01 && east > -74.01 && Math.abs(north - south - gridOf(8).deg) < 1e-9 && Math.abs(east - west - gridOf(8).deg) < 1e-9 && url.searchParams.get("WIDTH") === String(TILE) && url.searchParams.get("HEIGHT") === String(TILE), [south, west, north, east]);
    check("kept as long, and as private", /immutable/.test(near.headers.get("cache-control") ?? "") && !/secret|203\.0\.113/.test(JSON.stringify([...new Headers(asked.at(-1)?.init?.headers)])));

    // Black is nothing there, which is right at sea and may be a slip on land. It must not be kept for a year.
    const usual = answer;
    answer = async () => new Response(jpeg(1_800), { headers: { "content-type": "image/jpeg" } });
    const black = await get("day", "8", `${eu.join("-")}.jpg`);
    check("a nearly empty one is asked for again the next day", black.status === 200 && black.headers.get("cache-control") === "public, max-age=86400, s-maxage=86400", black.headers.get("cache-control"));
    answer = usual;
    const seen = asked.length;
    const left = await GET(new Request(`https://orbit.test/earth-tiles/day/8/${eu.join("-")}.jpg`, { signal: AbortSignal.abort() }), { params: Promise.resolve({ layer: "day", level: "8", square: `${eu.join("-")}.jpg` }) });
    check("someone who has left isn't kept a place in line", left.status === 502 && asked.length === seen);

    // Someone could ask for squares all day long; Europe's server only ever sees three at once.
    let [open, most] = [0, 0];
    const quick = answer;
    answer = async () => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 4));
      open--;
      return quick();
    };
    const many = await Promise.all(Array.from({ length: 10 }, (_, i) => get("day", "8", `${eu[0]}-${eu[1] - 9 + i}.jpg`)));
    check("Europe is asked for three at a time, however many want one", most === 3 && many.every((r) => r.status === 200), { most, got: many.map((r) => r.status) });
    answer = quick;

    const before = asked.length;
    const odd: [string, string, string][] = [
      ["day", "3", "1-2.jpg"], ["day", "9", "1-2.jpg"], ["night", "8", "1-2.jpg"], ["moon", "7", "1-2.jpg"], ["day", "7", "99-2.jpg"], ["day", "7", "1-160.jpg"],
      ["day", "7", "1-2.png"], ["day", "7", "../../x.jpg"], ["day", "7", "01-2.jpg"], ["day", "7", "1-2-3.jpg"], ["day", "7.0", "21-47.jpg"], ["day", "7", "-1-2.jpg"], ["__proto__", "7", "1-2.jpg"],
      ["day", "7", squareOf(-40, -130, 7).join("-") + ".jpg"], ["day", "8", squareOf(-40, -130, 8).join("-") + ".jpg"], // open sea
    ];
    const answers = await Promise.all(odd.map((o) => get(...o)));
    check("anything else is not found, and NASA isn't asked", answers.every((r) => r.status === 404) && asked.length === before, answers.map((r) => r.status));

    // Each spelling is a page of its own to the CDN, so one square could be asked for without end.
    const again = await Promise.all([`day/7/${row}-${col}.jpg?x=1`, `day/%37/${row}-${col}.jpg`].map((s) => get("day", "7", `${row}-${col}.jpg`, s)));
    check("a square has one address, so nobody can make NASA be asked for it twice", again.every((r) => r.status === 404) && asked.length === before, again.map((r) => r.status));

    for (const [what, make] of [
      ["the map is down", async () => { throw new Error("no route"); }],
      ["the map says no", async () => new Response("busy", { status: 503 })],
      ["the map calls something else a picture", async () => new Response("<html>", { headers: { "content-type": "image/jpeg" } })],
      ["the map sends a page instead", async () => new Response("<html>", { headers: { "content-type": "text/html" } })],
    ] as [string, () => Promise<Response>][]) {
      answer = make;
      const r = await get("day", "7", `${row}-${col}.jpg`);
      const e = await get("day", "8", `${eu.join("-")}.jpg`);
      check(`${what}: says so, and nobody remembers it`, [r, e].every((x) => x.status === 502 && x.headers.get("cache-control") === "no-store"), { status: r.status, cache: r.headers.get("cache-control") });
    }
  } finally {
    globalThis.fetch = real;
  }
  check("only the levels Orbit doesn't keep", NEAR.day.from === STORED.day.to + 1 && NEAR.night.from === STORED.night.to + 1 && NEAR.day.to === CLOSEST_LEVEL && NEAR.night.to === NASA_LEVEL);

  const config = readFileSync("next.config.ts", "utf8");
  check("the kept squares are remembered by browsers too", config.includes(`${EARTH_MAP}/:file`) && /immutable/.test(config));
}

async function main() {
  await stored();
  choosing();
  await takingTurns();
  await passedAlong();
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll checks passed.");
}
void main();

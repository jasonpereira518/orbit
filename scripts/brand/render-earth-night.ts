/**
 * Makes the Earth's night map (`public/graph/earth-night-1.webp`) from Orbit's own picture of
 * the Earth by day, so it can be made again.
 *
 * The day picture has clouds, sea glare and polar ice in it, none of which belong on a plain
 * dark map. So each pixel is called land, sea or cloud by its color; clouds are filled from
 * what is around them; and the result keeps only two things: red is how much of a spot is land,
 * green is how light that land is. The shader (`components/graph/earth/earth-painter.ts`) picks
 * the actual colors.
 *
 * A changed map needs a new number in its name: browsers keep the old one.
 *
 * Run: npx tsx scripts/brand/render-earth-night.ts [out.webp]
 */
import { statSync } from "node:fs";
import sharp from "sharp";

const FROM = "public/landing/earth/earth-color-4096.webp";
const OUT = process.argv[2] ?? "public/graph/earth-night-1.webp";
const W = 2048;
const H = 1024;
const N = W * H;
const [LAND, SEA, CLOUD] = [1, 2, 3];
const latOf = (i: number) => 90 - ((((i / W) | 0) + 0.5) / H) * 180;
const lonOf = (i: number) => (((i % W) + 0.5) / W) * 360 - 180;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smooth = (a: number, b: number, v: number) => ((t) => t * t * (3 - 2 * t))(clamp01((v - a) / (b - a)));

/**
 * The land north of 70°, roughly, as longitude and latitude. The day picture shows it under the
 * same white ice as the sea around it, so color can't say which is which. Seen from low orbit
 * these are a few soft shapes near the horizon, and the outlines are no finer than that.
 */
const FAR_NORTH: [number, number][][] = [
  [[-58, 74], [-69, 76], [-72, 78], [-66, 80], [-52, 82], [-38, 83.4], [-30, 83.4], [-21, 82], [-14, 80], [-18, 77], [-21, 74], [-22, 68], [-54, 68]], // Greenland
  [[-90, 76.3], [-88, 77.5], [-95, 79], [-96, 80.6], [-91, 81.6], [-83, 82.6], [-72, 83.1], [-62, 82.4], [-65, 81], [-75, 79], [-76, 78], [-79, 76.2]], // Ellesmere, Axel Heiberg
  [[-96, 75], [-96, 76.6], [-89, 76.3], [-80, 75.6], [-80, 74.7], [-91, 74.7]], // Devon
  [[-117, 75.3], [-115, 76.2], [-109, 76.6], [-106, 75.9], [-106, 75], [-112, 74.5]], // Melville
  [[-125, 72], [-124, 74], [-119, 74.2], [-115, 73.3], [-120, 71.3], [-123, 71.2]], // Banks
  [[-118, 69.5], [-117, 72.8], [-111, 73], [-105, 73.6], [-101, 69.5]], // Victoria
  [[-102, 71.6], [-101, 73.8], [-97, 73.9], [-96, 72.7], [-95, 74], [-90.5, 73.9], [-92, 72.7], [-95, 71.9]], // Prince of Wales, Somerset
  [[-89.5, 73.6], [-85, 73.9], [-81, 73.7], [-78, 72.9], [-73, 71.6], [-68, 69.5], [-87, 69.5]], // Baffin
  [[11, 79.2], [14, 77.2], [17, 76.6], [19, 78.2], [24, 78], [27, 80], [20, 80.4], [12, 79.8]], // Svalbard
  [[52, 71.5], [54, 73.2], [56, 74.6], [60, 76], [66, 77], [69, 76.7], [63, 75.6], [58, 74], [57, 72], [57, 70.7], [54, 70.7]], // Novaya Zemlya
  [[67, 69.5], [69, 73], [74, 72.8], [80, 72.3], [82, 73.6], [87, 75], [95, 76.1], [104, 77.7], [113, 75.9], [113, 74], [120, 73.2], [127, 73.6], [130, 71.2], [140, 72.5], [150, 71.4], [160, 69.5]], // Siberia
  [[96, 79.2], [96, 81], [101, 79.8], [105, 78.4], [100, 78]], // Severnaya Zemlya
  [[137, 75.5], [142, 76.1], [150, 75.2], [143, 73.2], [139, 74.4]], // New Siberian Islands
];
function farNorth(lat: number, lon: number): boolean {
  return FAR_NORTH.some((shape) => {
    let inside = false;
    for (let i = 0, j = shape.length - 1; i < shape.length; j = i++) {
      const [[x, y], [u, v]] = [shape[i], shape[j]];
      if (y > lat !== v > lat && lon < ((u - x) * (lat - y)) / (v - y) + x) inside = !inside;
    }
    return inside;
  });
}

/** One bank of cloud over the Norwegian Sea is as white as the ice beside it. */
const cloudbank = (lat: number, lon: number) => lat > 63.5 && lat < 69.5 && lon > -12.5 && lon < 9;

/** Averages of `values` where `known`, with the gaps filled from further and further around. */
function fill(values: Float32Array, known: Uint8Array): Float32Array {
  type Level = { v: Float32Array; k: Float32Array; w: number; h: number };
  const top: Level = { v: new Float32Array(N), k: new Float32Array(N), w: W, h: H };
  for (let i = 0; i < N; i++) if (known[i]) [top.v[i], top.k[i]] = [values[i], 1];
  const levels = [top];
  while (levels[levels.length - 1].h > 4) {
    const big = levels[levels.length - 1];
    const [w, h] = [big.w / 2, big.h / 2];
    const small: Level = { v: new Float32Array(w * h), k: new Float32Array(w * h), w, h };
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        for (const [c, d] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const j = (2 * y + d) * big.w + 2 * x + c;
          small.v[y * w + x] += big.v[j] / 4;
          small.k[y * w + x] += big.k[j] / 4;
        }
    levels.push(small);
  }
  const last = levels[levels.length - 1];
  let out = last.v.map((x, i) => x / Math.max(last.k[i], 1e-6));
  for (let n = levels.length - 2; n >= 0; n--) {
    const [{ v, k, w, h }, { w: w2, h: h2 }] = [levels[n], levels[n + 1]];
    const next = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const fy = Math.max(0, Math.min(h2 - 1, (y + 0.5) / 2 - 0.5));
      const y0 = fy | 0;
      const y1 = Math.min(h2 - 1, y0 + 1);
      for (let x = 0; x < w; x++) {
        const fx = (x + 0.5) / 2 - 0.5;
        const x0 = Math.floor(fx);
        const [a, b] = [(x0 + w2) % w2, (x0 + 1) % w2]; // the map wraps round
        const row = (r: number) => out[r * w2 + a] * (1 - (fx - x0)) + out[r * w2 + b] * (fx - x0);
        const i = y * w + x;
        next[i] = v[i] + (row(y0) * (1 - (fy - y0)) + row(y1) * (fy - y0)) * (1 - k[i]);
      }
    }
    out = next;
  }
  return out;
}

/** Every pixel within `r` of each, the map wrapping round. */
function around(i: number, r: number, see: (j: number) => void) {
  const [x, y] = [i % W, (i / W) | 0];
  for (let dy = -r; dy <= r; dy++) {
    if (y + dy < 0 || y + dy >= H) continue;
    for (let dx = -r; dx <= r; dx++) see((y + dy) * W + ((x + dx + W) % W));
  }
}

async function main() {
  const day = await sharp(FROM).resize(W, H).removeAlpha().raw().toBuffer();
  const kind = new Uint8Array(N);
  const light = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const [r, g, b] = [day[i * 3] / 255, day[i * 3 + 1] / 255, day[i * 3 + 2] / 255];
    const l = (light[i] = 0.3 * r + 0.59 * g + 0.11 * b);
    const [lat, lon] = [latOf(i), lonOf(i)];
    const icy = lat > 66 || lat < -61 || (lat > 59 && Math.abs(lon + 42) < 14);
    const blue = b - r;
    if (cloudbank(lat, lon)) kind[i] = SEA;
    else if (icy && l > 0.74) kind[i] = LAND;
    else if (blue > 0.035 && Math.abs(l - (1 - 1.19 * blue)) < 0.13) kind[i] = SEA;
    else if (!icy && l > 0.7 && Math.max(r, g, b) - Math.min(r, g, b) < 0.1) kind[i] = CLOUD;
    else kind[i] = LAND;
  }
  // Specks go to whatever surrounds them.
  for (let pass = 0; pass < 2; pass++) {
    const was = Uint8Array.from(kind);
    for (let i = 0; i < N; i++) {
      let n = 0;
      around(i, 2, (j) => void (was[j] === LAND && n++));
      if (was[i] === LAND && n < 8) kind[i] = SEA;
      else if (was[i] === SEA && n > 17) kind[i] = LAND;
    }
  }
  // A cloud's soft edge goes with it.
  const wide = Uint8Array.from(kind);
  for (let i = 0; i < N; i++) if (kind[i] === CLOUD) around(i, 3, (j) => void (kind[j] === LAND && light[j] > 0.6 && (wide[j] = CLOUD)));

  const land = fill(Float32Array.from(kind, (k) => (k === LAND ? 1 : 0)), Uint8Array.from(wide, (k) => (k === CLOUD ? 0 : 1)));
  const tone = fill(light, Uint8Array.from(wide, (k) => (k === LAND ? 1 : 0)));

  // By color alone the frozen Arctic Ocean is land all the way to the pole. Past the mainland
  // coasts it fades into sea, except where there is ground under the ice.
  const ground = new Float32Array(N);
  for (let i = 0; i < N && latOf(i) > 66; i++) ground[i] = farNorth(latOf(i), lonOf(i)) ? 1 : 0;
  const px = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) {
    const lat = latOf(i);
    let here = clamp01((land[i] - 0.42) / 0.16);
    if (lat > 69) {
      let [sum, n] = [0, 0];
      around(i, 4, (j) => ((sum += ground[j]), n++));
      here *= Math.max(1 - smooth(70, 72.5, lat), smooth(0.2, 0.8, sum / n));
    }
    px[i * 3] = here * 255;
    px[i * 3 + 1] = Math.min(1, tone[i] * (1 - 0.35 * clamp01((Math.abs(lat) - 56) / 14))) * 255;
  }
  await sharp(px, { raw: { width: W, height: H, channels: 3 } }).webp({ quality: 80 }).toFile(OUT);
  console.log(`${OUT}: ${Math.round(statSync(OUT).size / 1024)} KB`);
}

void main();

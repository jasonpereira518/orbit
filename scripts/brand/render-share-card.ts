/**
 * Draws the picture that apps show when someone shares an Orbit link: sunrise over the US East
 * Coast from low orbit, with thin gold arcs joining the city lights.
 *
 *   npx tsx scripts/brand/render-share-card.ts --out public/brand/orbit-share-1.jpg
 *   npx tsx scripts/brand/render-share-card.ts --draft --out <file.png>   # quick, for trying things
 *   npx tsx scripts/brand/render-share-card.ts --mail public/brand        # the email header's pictures
 *
 * `--mail` draws the same scene without the words and keeps the sunrise, fading into the night blue
 * of an email's header, and draws the faint stars that sit behind the header's words.
 *
 * Everything is computed here, from things already in the repo: the Earth is the landing page's own
 * map, the words are set in the Fraunces files the waitlist card uses. No Blender, no browser, no
 * download, and the same input always gives the same picture.
 *
 * Give a changed picture a new number (orbit-share-2.jpg) and update `src/lib/share-card.ts`: apps
 * keep the picture they fetched for an address, some of them for good. The email's two pictures are
 * numbered the same way (mail-sunrise-2.jpg): mail apps cache them too, and sent emails still ask.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import sharp from "sharp";

const arg = (name: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? undefined : process.argv[at + 1];
};
const OUT = arg("out");
const MAIL = arg("mail");
if (!OUT && !MAIL) {
  console.error("usage: npx tsx scripts/brand/render-share-card.ts (--out <file.jpg|png> | --mail <folder>) [--draft]");
  process.exit(1);
}

/** The size every app asks for, drawn at twice that and reduced (`--draft` skips that, for speed). */
const WIDTH = 1200;
const HEIGHT = 630;
const S = process.argv.includes("--draft") ? 1 : 2;
const W = WIDTH * S;
const H = HEIGHT * S;
/** Some apps refuse a heavier picture; WhatsApp is the strictest. */
const BUDGET_KB = 300;

/* ---------------------------------------------------------------- maths */

type Vec = readonly [number, number, number];
const { PI, abs, asin, cos, exp, hypot, max, min, round, sin, sqrt } = Math;
const rad = (deg: number) => (deg * PI) / 180;
const clamp = (v: number, lo = 0, hi = 1) => min(hi, max(lo, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => t * t * (3 - 2 * t);
const step = (a: number, b: number, v: number) => ease(clamp((v - a) / (b - a)));
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec, b: Vec, k = 1): Vec => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const scale = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec) => scale(a, 1 / sqrt(dot(a, a)));

function hash(x: number, y: number, z: number, seed: number): number {
  let h =
    Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function noise(x: number, y: number, z: number, seed: number): number {
  const X = Math.floor(x);
  const Y = Math.floor(y);
  const Z = Math.floor(z);
  const u = ease(x - X);
  const v = ease(y - Y);
  const at = (a: number, b: number, c: number) => hash(X + a, Y + b, Z + c, seed);
  const face = (c: number) => lerp(lerp(at(0, 0, c), at(1, 0, c), u), lerp(at(0, 1, c), at(1, 1, c), u), v);
  return lerp(face(0), face(1), ease(z - Z));
}
function fbm(x: number, y: number, z: number, seed: number, octaves: number): number {
  let amp = 0.5;
  let sum = 0;
  let total = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise(x, y, z, seed + i);
    total += amp;
    amp *= 0.52;
    x *= 2.03;
    y *= 2.03;
    z *= 2.03;
  }
  return sum / total;
}
/** Repeatable random numbers, one stream per seed. */
function stream(seed: number) {
  let n = 0;
  const next = () => hash(n++, 7, 3, seed);
  const normal = () => sqrt(-2 * Math.log(max(1e-9, next()))) * cos(2 * PI * next());
  return { next, normal };
}

/* --------------------------------------------------------------- colours */

const linear = (hex: string): Vec => {
  const c = [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2);
  return [c[0], c[1], c[2]];
};
const NIGHT = linear("#020309");
const NAVY = linear("#0a1a4a");
const GOLD = linear("#f2c14e");
const EMBER = linear("#ff8c1f");
const PALE = linear("#fff0cc");
const CHAMPAGNE = linear("#f7c766");
const ROSE = linear("#e87a4e");
const INDIGO = linear("#2c62d6");

/* ---------------------------------------------------------------- camera */

/**
 * High over Southern California, looking east. That lays the whole seaboard across the view, New
 * York on the left and Miami in the middle, with Chicago and Atlanta in front, South America off to
 * the right and the Atlantic running to the horizon. Lengths are in Earth radii.
 */
const VIEW = { lat: 34, lon: -118, heading: 79, height: 0.7, focal: 1306, horizon: 408 };

const onSphere = (lat: number, lon: number): Vec => [
  cos(rad(lat)) * cos(rad(lon)),
  cos(rad(lat)) * sin(rad(lon)),
  sin(rad(lat)),
];
const zenith = onSphere(VIEW.lat, VIEW.lon);
const east = unit(cross([0, 0, 1], zenith));
const north = cross(zenith, east);
const ahead = add(scale(north, cos(rad(VIEW.heading))), east, sin(rad(VIEW.heading)));
const eye = scale(zenith, 1 + VIEW.height);
const eye2 = dot(eye, eye);
/** Angle between straight down and the horizon. */
const nadir = asin(1 / (1 + VIEW.height));
/** The view points at the horizon, which sits at (CX, CY); the sun is right there. */
const forward = add(scale(ahead, sin(nadir)), zenith, -cos(nadir));
const upward = add(scale(ahead, cos(nadir)), zenith, sin(nadir));
const right = cross(ahead, zenith);
const CX = W / 2;
const CY = VIEW.horizon * S;
const F = VIEW.focal * S;
const horizonDistance = sqrt(eye2 - 1);

function project(p: Vec): { x: number; y: number; depth: number } {
  const d = add(p, eye, -1);
  const depth = dot(d, forward);
  return { x: CX + (dot(d, right) / depth) * F, y: CY - (dot(d, upward) / depth) * F, depth };
}
/** Is a point on the ground on this side of the horizon? */
const facing = (p: Vec) => dot(p, eye) > 1.0004;

/* ----------------------------------------------------------------- cities */

/** Name, latitude, longitude, people in the wider city (millions). */
const CITIES: ReadonlyArray<readonly [string, number, number, number]> = [
  ["New York", 40.71, -74.0, 19.6], ["Philadelphia", 39.95, -75.17, 6.2], ["Washington", 38.9, -77.04, 6.3],
  ["Baltimore", 39.29, -76.61, 2.8], ["Boston", 42.36, -71.06, 4.9], ["Providence", 41.82, -71.41, 1.6],
  ["Hartford", 41.76, -72.68, 1.2], ["New Haven", 41.31, -72.92, 0.8], ["Albany", 42.65, -73.75, 0.9],
  ["Syracuse", 43.05, -76.15, 0.6], ["Rochester", 43.16, -77.61, 1.0], ["Buffalo", 42.89, -78.88, 1.1],
  ["Pittsburgh", 40.44, -79.99, 2.3], ["Cleveland", 41.5, -81.69, 2.0], ["Columbus", 39.96, -83.0, 2.1],
  ["Cincinnati", 39.1, -84.51, 2.2], ["Dayton", 39.76, -84.19, 0.8], ["Akron", 41.08, -81.52, 0.7],
  ["Toledo", 41.65, -83.54, 0.6], ["Detroit", 42.33, -83.05, 4.3], ["Grand Rapids", 42.96, -85.66, 1.1],
  ["Lansing", 42.73, -84.56, 0.5], ["Chicago", 41.88, -87.63, 9.3], ["Milwaukee", 43.04, -87.91, 1.6],
  ["Madison", 43.07, -89.4, 0.7], ["Green Bay", 44.51, -88.01, 0.3], ["Minneapolis", 44.98, -93.27, 3.7],
  ["Indianapolis", 39.77, -86.16, 2.1], ["Fort Wayne", 41.08, -85.14, 0.4], ["South Bend", 41.68, -86.25, 0.3],
  ["Louisville", 38.25, -85.76, 1.3], ["Lexington", 38.04, -84.5, 0.5], ["Evansville", 37.97, -87.57, 0.3],
  ["St. Louis", 38.63, -90.2, 2.8], ["Springfield", 39.78, -89.65, 0.2], ["Peoria", 40.69, -89.59, 0.4],
  ["Des Moines", 41.59, -93.62, 0.7], ["Quad Cities", 41.52, -90.58, 0.4], ["Kansas City", 39.1, -94.58, 2.2],
  ["Memphis", 35.15, -90.05, 1.3], ["Nashville", 36.16, -86.78, 2.0], ["Knoxville", 35.96, -83.92, 0.9],
  ["Chattanooga", 35.05, -85.31, 0.6], ["Huntsville", 34.73, -86.59, 0.5], ["Birmingham", 33.52, -86.8, 1.1],
  ["Montgomery", 32.37, -86.3, 0.4], ["Mobile", 30.69, -88.04, 0.4], ["Jackson", 32.3, -90.18, 0.6],
  ["New Orleans", 29.95, -90.07, 1.3], ["Baton Rouge", 30.45, -91.19, 0.9], ["Little Rock", 34.75, -92.29, 0.7],
  ["Atlanta", 33.75, -84.39, 6.2], ["Augusta", 33.47, -81.97, 0.6], ["Macon", 32.84, -83.63, 0.2],
  ["Savannah", 32.08, -81.09, 0.4], ["Columbia", 34.0, -81.03, 0.8], ["Charleston", 32.78, -79.93, 0.8],
  ["Greenville", 34.85, -82.4, 0.9], ["Charlotte", 35.23, -80.84, 2.7], ["Greensboro", 36.07, -79.79, 0.8],
  ["Winston-Salem", 36.1, -80.24, 0.7], ["Raleigh", 35.78, -78.64, 1.5], ["Durham", 35.99, -78.9, 0.7],
  ["Fayetteville", 35.05, -78.88, 0.5], ["Wilmington", 34.23, -77.94, 0.3], ["Myrtle Beach", 33.69, -78.89, 0.5],
  ["Norfolk", 36.85, -76.29, 1.8], ["Richmond", 37.54, -77.44, 1.3], ["Roanoke", 37.27, -79.94, 0.3],
  ["Charleston WV", 38.35, -81.63, 0.2], ["Huntington", 38.42, -82.45, 0.3], ["Harrisburg", 40.27, -76.88, 0.6],
  ["Scranton", 41.41, -75.66, 0.6], ["Allentown", 40.6, -75.49, 0.9], ["Atlantic City", 39.36, -74.42, 0.3],
  ["Miami", 25.76, -80.19, 6.1], ["West Palm Beach", 26.71, -80.05, 1.5], ["Orlando", 28.54, -81.38, 2.7],
  ["Tampa", 27.95, -82.46, 3.2], ["Fort Myers", 26.64, -81.87, 0.8], ["Sarasota", 27.34, -82.53, 0.9],
  ["Jacksonville", 30.33, -81.66, 1.6], ["Daytona Beach", 29.21, -81.02, 0.7], ["Tallahassee", 30.44, -84.28, 0.4],
  ["Pensacola", 30.42, -87.22, 0.5], ["Portland ME", 43.66, -70.26, 0.5], ["Manchester", 42.99, -71.46, 0.4],
  ["Burlington", 44.48, -73.21, 0.2], ["Bangor", 44.8, -68.77, 0.1], ["Montreal", 45.5, -73.57, 4.3],
  ["Ottawa", 45.42, -75.7, 1.5], ["Toronto", 43.65, -79.38, 6.4], ["Hamilton", 43.26, -79.87, 0.8],
  ["London ON", 42.98, -81.25, 0.5], ["Quebec City", 46.81, -71.21, 0.8], ["Halifax", 44.65, -63.58, 0.5],
  ["Saint John", 45.27, -66.06, 0.1], ["Havana", 23.11, -82.37, 2.1], ["Nassau", 25.05, -77.36, 0.3],
  ["Houston", 29.76, -95.37, 7.3], ["Dallas", 32.78, -96.8, 7.9], ["Tulsa", 36.15, -95.99, 1.0],
  ["Shreveport", 32.53, -93.75, 0.4], ["Holguin", 20.89, -76.26, 0.4], ["Santiago", 20.02, -75.82, 0.5],
  ["Kingston", 18.0, -76.79, 1.2], ["Port-au-Prince", 18.59, -72.31, 2.8], ["Santo Domingo", 18.49, -69.93, 3.6],
  ["Santiago DR", 19.45, -70.7, 1.0], ["San Juan", 18.47, -66.11, 2.1], ["Cancun", 21.16, -86.85, 0.9],
  ["Merida", 20.97, -89.62, 1.2], ["Villahermosa", 17.99, -92.93, 0.8], ["Guatemala City", 14.63, -90.51, 3.0],
  ["San Salvador", 13.69, -89.22, 1.8], ["Tegucigalpa", 14.07, -87.19, 1.4], ["San Pedro Sula", 15.5, -88.03, 1.2],
  ["Managua", 12.11, -86.24, 1.4], ["San Jose", 9.93, -84.08, 2.2], ["Panama City", 8.98, -79.52, 1.9],
  ["Bogota", 4.71, -74.07, 10.7], ["Medellin", 6.25, -75.56, 4.0], ["Cali", 3.45, -76.53, 2.8],
  ["Barranquilla", 10.97, -74.78, 2.2], ["Cartagena", 10.39, -75.51, 1.1], ["Bucaramanga", 7.12, -73.12, 1.3],
  ["Maracaibo", 10.65, -71.65, 2.7], ["Barquisimeto", 10.07, -69.32, 1.3], ["Valencia", 10.16, -68.0, 1.9],
  ["Caracas", 10.48, -66.9, 3.0], ["Barcelona VE", 10.13, -64.69, 0.8], ["Ciudad Guayana", 8.3, -62.72, 0.9],
  ["Port of Spain", 10.65, -61.5, 0.6], ["Quito", -0.18, -78.47, 1.9], ["Guayaquil", -2.19, -79.89, 3.0],
];
/** Where the longest arcs are headed. Both are past the horizon, so only the way there shows. */
const BEYOND: Record<string, Vec> = { London: onSphere(51.5, -0.13), "Sao Paulo": onSphere(-23.55, -46.63) };
const place = (name: string): Vec => {
  const city = CITIES.find(([n]) => n === name);
  if (!city && !BEYOND[name]) throw new Error(`no city called ${name}`);
  return city ? onSphere(city[1], city[2]) : BEYOND[name];
};

/** Which cities the arcs join, and how high each rises (in Earth radii). Long reaches, few of them. */
const LINKS: ReadonlyArray<readonly [string, string, number]> = [
  ["New York", "London", 0.045],
  ["Miami", "Sao Paulo", 0.05],
  ["New York", "San Juan", 0.007],
  ["Chicago", "Miami", 0.034],
  ["Atlanta", "Caracas", 0.032],
  ["Toronto", "Atlanta", 0.026],
  ["New York", "Atlanta", 0.02],
];

/* ------------------------------------------------------------- the picture */

/** One value per pixel. Lights and arcs are gathered here, then tinted and laid on. */
type Layer = Float32Array;
const layer = (): Layer => new Float32Array(W * H);

/** Adds a soft round dot, brighter than one pixel can hold when it is small. */
function dab(to: Layer, x: number, y: number, r: number, level: number) {
  const reach = Math.ceil(r * 3);
  const x0 = round(x);
  const y0 = round(y);
  for (let j = -reach; j <= reach; j++) {
    for (let i = -reach; i <= reach; i++) {
      const X = x0 + i;
      const Y = y0 + j;
      if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
      const d2 = (X - x) ** 2 + (Y - y) ** 2;
      to[Y * W + X] += level * exp(-d2 / (2 * r * r));
    }
  }
}

/** A Gaussian blur, along rows then columns. */
function blurred(from: Layer, sigma: number): Layer {
  const reach = Math.ceil(sigma * 2.6);
  const kernel = Array.from({ length: reach + 1 }, (_, i) => exp(-(i * i) / (2 * sigma * sigma)));
  const total = kernel.reduce((sum, k, i) => sum + (i ? 2 * k : k), 0);
  const pass = (src: Layer, dx: number, dy: number) => {
    const out = layer();
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let v = src[y * W + x] * kernel[0];
        for (let i = 1; i <= reach; i++) {
          const a = clamp(x - i * dx, 0, W - 1) + clamp(y - i * dy, 0, H - 1) * W;
          const b = clamp(x + i * dx, 0, W - 1) + clamp(y + i * dy, 0, H - 1) * W;
          v += (src[a] + src[b]) * kernel[i];
        }
        out[y * W + x] = v / total;
      }
    }
    return out;
  };
  return pass(pass(from, 1, 0), 0, 1);
}

async function readMap() {
  const { data, info } = await sharp(join("public", "landing", "earth", "earth-color-4096.webp"))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  /** Red, green and blue (0 to 1) at a place, blended between the map's own pixels. */
  return (lat: number, lon: number): Vec => {
    const u = (((lon + 180) / 360) % 1) * info.width - 0.5;
    const v = clamp((90 - lat) / 180, 0, 0.9999) * info.height - 0.5;
    const X = Math.floor(u);
    const Y = Math.floor(v);
    const at = (i: number, j: number, c: number) =>
      data[(clamp(Y + j, 0, info.height - 1) * info.width + ((X + i + info.width) % info.width)) * 3 + c];
    const mix = (c: number) =>
      lerp(lerp(at(0, 0, c), at(1, 0, c), u - X), lerp(at(0, 1, c), at(1, 1, c), u - X), v - Y) / 255;
    return [mix(0), mix(1), mix(2)];
  };
}
type Sample = Awaited<ReturnType<typeof readMap>>;

/** The map's open water has almost no red, and land has more red than blue. */
const dryness = ([r]: Vec) => step(0.16, 0.3, r);
const landness = ([r, , b]: Vec) => step(-0.05, 0.07, r - b);

/** Night sky: close to black, with a breath of blue low down where dawn is coming. No star may sit
 * on an arc, where it would look like a bead. */
function paintSky(px: Float32Array, arcs: Layer) {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const X = x / S;
      const Y = y / S;
      const low = exp(-(((X - 600) / 520) ** 2) - ((Y - 470) / 150) ** 2);
      const drift = 0.55 + 0.9 * fbm(X / 260, Y / 260, 4.2, 32, 4);
      for (let c = 0; c < 3; c++) px[i + c] = NIGHT[c] + NAVY[c] * (0.05 + 0.5 * low) * drift;
    }
  }
  const { next } = stream(113);
  for (let k = 0; k < 1500; k++) {
    const x = next() * W;
    const y = next() * H;
    const size = next() ** 12;
    const tint = next();
    const level = 0.035 + 0.3 * next() ** 2.4 + size * 1.1;
    const r = (0.36 + size * 0.6) * S;
    const X = x / S;
    const Y = y / S;
    if (X > 285 && X < 915 && Y > 34 && Y < 345) continue;
    if (hypot(X - 600, Y - VIEW.horizon) < 130 || y > horizonAt(x) - 12 * S) continue;
    if (arcs[Math.floor(y) * W + Math.floor(x)] > 0.004) continue;
    const colour: Vec = tint < 0.1 ? GOLD : tint < 0.4 ? [0.75, 0.86, 1] : [1, 1, 1];
    const reach = Math.ceil(r * 6);
    for (let j = -reach; j <= reach; j++) {
      for (let i = -reach; i <= reach; i++) {
        const PX = round(x) + i;
        const PY = round(y) + j;
        if (PX < 0 || PY < 0 || PX >= W || PY >= H) continue;
        const d = hypot(PX - x, PY - y);
        const halo = size * 0.12 * exp(-d / (r * 1.8)) * ease(clamp(1 - d / reach));
        const g = level * (exp(-(d * d) / (2 * r * r)) + halo);
        const q = (PY * W + PX) * 3;
        for (let c = 0; c < 3; c++) px[q + c] += colour[c] * g;
      }
    }
  }
}

/** Night lights: cities that thin out into suburbs, the roads between them, and small towns. */
function paintLights(sample: Sample): Layer {
  const lights = layer();
  const { next, normal } = stream(431);
  const light = (lat: number, lon: number, r: number, level: number) => {
    const p = onSphere(lat, lon);
    if (!facing(p)) return;
    const s = project(p);
    if (s.x < -20 || s.x > W + 20 || s.y > H + 20) return;
    if (dryness(sample(lat, lon)) < 0.5) return;
    // Seen through more and more air towards the horizon.
    const air = clamp((s.y - horizonAt(s.x)) / (30 * S));
    const veil = 1 - 0.85 * cloudAt(p, lat, lon);
    dab(lights, s.x, s.y, r * S, level * ease(air) * veil);
  };
  const weight = CITIES.map(([, , , people]) => people ** 0.6);
  const total = weight.reduce((a, b) => a + b, 0);
  for (const [, lat, lon, people] of CITIES) {
    const across = 1 / cos(rad(lat));
    const spread = 0.07 + 0.085 * sqrt(people);
    /** Small cities stay quiet, so New York and Chicago read as New York and Chicago. */
    const rank = clamp(0.4 + 0.27 * sqrt(people), 0.4, 1.45);
    // Main roads leave a city in a few directions, so its lights make a ragged star, not a disc.
    const spokes = Array.from({ length: 5 + round(next() * 3) }, () => next() * 2 * PI);
    for (let k = 0; k < 90 + people * 150; k++) {
      const far = -Math.log(max(1e-6, next())) * 0.62;
      const onRoad = next() < 0.34;
      const turn = onRoad ? spokes[Math.floor(next() * spokes.length)] + normal() * 0.09 : next() * 2 * PI;
      const away = spread * min(far, 2.4) * (onRoad ? 1.55 : 1);
      const level = (0.12 + 0.62 * next() ** 3) * exp(-far * 0.6) * rank;
      light(lat + sin(turn) * away, lon + cos(turn) * away * across, 0.34 + 0.22 * next(), level);
    }
  }
  CITIES.forEach(([, lat, lon, people], at) => {
    const gap = (o: (typeof CITIES)[number]) => hypot(o[1] - lat, (o[2] - lon) * cos(rad(lat)));
    const nearest = CITIES.filter((_, k) => k !== at).sort((a, b) => gap(a) - gap(b)).slice(0, 4);
    for (const to of nearest) {
      const long = gap(to);
      if (long > 5.5) continue;
      const busy = 0.055 + 0.032 * sqrt(sqrt(people * to[3]));
      const bends = [normal() * 0.05 * long, normal() * 0.035 * long, normal() * 0.02 * long];
      for (let k = 0; k < long * 34; k++) {
        const t = next();
        const off = bends.reduce((sum, bend, n) => sum + bend * sin((n + 1) * PI * t), normal() * 0.018);
        light(lerp(lat, to[1], t) + off, lerp(lon, to[2], t) - off, 0.3 + 0.12 * next(), busy * (0.35 + next()));
      }
    }
  });
  for (let k = 0; k < 17000; k++) {
    let pick = next() * total;
    const at = weight.findIndex((w) => (pick -= w) <= 0);
    const [, lat, lon] = CITIES[max(0, at)];
    const reach = 0.35 + 2.3 * next();
    light(lat + normal() * reach, lon + normal() * reach * 1.25, 0.3 + 0.16 * next(), 0.035 + 0.24 * next() ** 5);
  }
  return lights;
}

/** The horizon's height in the picture at a given x, found once per column. */
const horizonColumn = (() => {
  const ys = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    let lo = CY - 4;
    let hi = H + 400 * S;
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2;
      const d = unit(add(add(scale(forward, F), right, x - CX), upward, CY - mid));
      const b = dot(eye, d);
      if (b * b - eye2 + 1 > 0) hi = mid;
      else lo = mid;
    }
    ys[x] = (lo + hi) / 2;
  }
  return ys;
})();
const horizonAt = (x: number) => horizonColumn[clamp(round(x), 0, W - 1)];

/** 1 at the sun, falling smoothly to 0 towards the sides of the picture. */
const taper = (along: number) => exp(-((along / (330 * S)) ** 1.7));

/**
 * The edge of the Earth, drawn like the last sliver of an eclipse: one hairline of champagne gold,
 * widest and whitest at the sun and fining away to the corners. `high` is the height above it.
 */
function rimAt(along: number, high: number): Vec {
  const near = taper(along);
  const width = lerp(0.62, 1.9, near) * S;
  const line = lerp(0.62, 1.7, near) * exp(-((high / width) ** 1.35));
  const sheen = lerp(0.1, 0.42, near) * exp(-high / (width * 3.2));
  const mix = (c: number) =>
    lerp(CHAMPAGNE[c], PALE[c], near ** 5) * line + lerp(CHAMPAGNE[c], GOLD[c], 0.6) * sheen;
  return [mix(0), mix(1), mix(2)];
}

/** Dawn in the air above the edge: gold, then rose, then indigo, each thinner than the last. */
function dawnAt(along: number, high: number): Vec {
  const near = taper(along);
  const gold = lerp(0.01, 0.24, near ** 1.4) * exp(-high / (lerp(6, 19, near) * S));
  const rose = lerp(0.004, 0.045, near ** 2) * exp(-high / (lerp(12, 34, near) * S));
  const blue = lerp(0.085, 0.03, near) * exp(-high / (lerp(20, 60, near) * S));
  // Airglow: seen from orbit, a second line hangs just above the first, almost too faint to notice.
  const veil = lerp(0.013, 0.034, near) * exp(-(((high - 9.5 * S) / (1.15 * S)) ** 2));
  const mix = (c: number) => GOLD[c] * gold + ROSE[c] * rose + INDIGO[c] * blue + CHAMPAGNE[c] * veil;
  return [mix(0), mix(1), mix(2)];
}

/** Air above the edge, laid over the night sky. */
function airOver(sky: Vec, dir: Vec, along: number, q: number): Vec {
  const b = dot(eye, dir);
  const high = (max(0, sqrt(max(1, eye2 - b * b)) - 1) / horizonDistance) * F;
  const line = rimAt(along, high);
  const air = dawnAt(along, high);
  // Near the sun the night blue gives way first, or gold laid over it turns to mud.
  const clear = 1 - 0.7 * exp(-q / (80 * S));
  return [sky[0] * clear + line[0] + air[0], sky[1] * clear + line[1] + air[1], sky[2] * clear + line[2] + air[2]];
}

/** Weather: soft fields of cloud, kept thin over the cities so their lights show. */
function cloudAt(p: Vec, lat: number, lon: number): number {
  const warp = fbm(p[0] * 2.4, p[1] * 2.4, p[2] * 2.4, 141, 3);
  const body = fbm(p[0] * 7 + warp * 2.6, p[1] * 7 - warp * 1.8, p[2] * 9.5 + warp, 152, 6);
  const where = step(0.36, 0.62, fbm(p[0] * 3.1, p[1] * 3.1, p[2] * 3.1 + 7, 163, 3));
  const open = 0.93 * exp(-(((lat - 36) / 9) ** 2) - ((lon + 82) / 11) ** 2);
  return step(0.43, 0.7, body) * (0.3 + 0.7 * where) * (1 - open);
}

/**
 * The Earth as it looks from orbit before sunrise: near-black sea and moonlit land, turning blue and
 * then gold towards the edge where day is arriving, with clouds that catch the light first.
 */
function groundAt(sample: Sample, dir: Vec, along: number, deep: number): Vec {
  const b = dot(eye, dir);
  const p = add(eye, dir, -b - sqrt(max(0, b * b - eye2 + 1)));
  const lat = (asin(clamp(p[2], -1, 1)) * 180) / PI;
  const lon = (Math.atan2(p[1], p[0]) * 180) / PI;
  const seen = sample(lat, lon);
  const land = landness(seen);
  const cloud = cloudAt(p, lat, lon);
  // The side of a cloud that faces the sun is the side with less cloud between it and the sun.
  const lit = clamp(0.5 + 3.2 * (cloud - cloudAt(unit(add(p, forward, 0.012)), lat, lon)));
  /** 0 in full night, 1 where the sun is just rising. */
  const day = step(-0.62, 0.02, dot(p, forward));
  const reach = taper(along);
  const inner = rimAt(along, deep * 1.7);
  const wide = exp(-deep / (54 * S));
  const terrain = clamp(0.25 + 2.1 * (0.3 * seen[0] + 0.55 * seen[1] + 0.15 * seen[2] - 0.32), 0.12, 1.5);
  // Sunlight on the water: a soft sheen, broken into fine level glints that spread as they near us.
  const path = exp(-((along / (7 * S + deep * 0.34)) ** 2)) * exp(-deep / (40 * S));
  const across = (dot(dir, right) / dot(dir, forward)) * (F / S);
  const row = (deep / S) ** 0.8 * 1.5;
  const sparkle = step(0.6, 0.92, noise(across / 4.4, row * 1.15, 2.5, 91)) + 0.7 * step(0.66, 0.95, noise(across / 2, row * 2.3, 6.5, 97));
  const glint = (1 - land) * (1 - 0.8 * cloud) * path * (0.045 + 1.5 * sparkle);
  const early = day * day;
  const mix = (c: number) => {
    const sea = [0.0007, 0.0022, 0.0078][c] + [0.005, 0.04, 0.135][c] * early;
    const soil = ([0.0052, 0.0072, 0.0125][c] + [0.02, 0.028, 0.05][c] * early) * terrain * (0.6 + 0.8 * seen[c]);
    const under = lerp(sea, soil, land);
    const vapour = [0.0085, 0.013, 0.025][c] * (0.4 + lit) + [0.075, 0.105, 0.185][c] * early * (0.25 + 1.2 * lit);
    const glow = lerp(GOLD[c], ROSE[c], 0.35) * wide * reach * lit * 0.42;
    return (
      lerp(under, vapour + glow, clamp(cloud * 0.92)) +
      inner[c] * 0.8 +
      lerp(CHAMPAGNE[c], GOLD[c], 0.4) * glint * 0.62
    );
  };
  return [mix(0), mix(1), mix(2)];
}

function paintEarth(px: Float32Array, sample: Sample) {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const dir = unit(add(add(scale(forward, F), right, x - CX), upward, CY - y));
      const along = abs(x - CX);
      const q = hypot(along, (y - CY) * 1.1);
      const deep = y - horizonAt(x);
      /** How much of this pixel is ground, so the edge is smooth instead of stepped. */
      const cover = clamp(deep + 0.5);
      const air = cover < 1 ? airOver([px[i], px[i + 1], px[i + 2]], dir, along, q) : null;
      const ground = cover > 0 ? groundAt(sample, dir, along, max(0, deep)) : null;
      // The sun: one brilliant point, like the diamond on an eclipse's ring. A white heart, a close
      // gold halo, and rays so fine they read as brilliance rather than as lines.
      const under = deep > 0 ? exp(-deep / (4 * S)) : 1;
      const angle = Math.atan2(CY - y, x - CX);
      const facet = noise(angle * 24, 2.5, 0.5, 205) * 0.5 + noise(angle * 52, 4.5, 0.5, 206) * 0.5;
      const rays = 0.17 * step(0.4, 0.8, facet) * exp(-q / (23 * S)) * step(5 * S, 18 * S, q);
      const core = 2.6 * exp(-((q / (6 * S)) ** 2)) + 1.1 / (1 + (q / (8 * S)) ** 2.6);
      const bloom = 0.42 * exp(-q / (17 * S)) + 0.05 * exp(-((q / (58 * S)) ** 1.4)) + rays;
      const spread = clamp(q / (90 * S));
      for (let c = 0; c < 3; c++) {
        const sun = (lerp(PALE[c], 1, 0.5) * core + lerp(GOLD[c], ROSE[c], spread) * bloom) * under;
        px[i + c] = (air ? air[c] * (1 - cover) : 0) + (ground ? ground[c] * cover : 0) + sun;
      }
    }
  }
}

/** Is this point hidden behind the Earth? */
function hidden(p: Vec): boolean {
  const d = add(p, eye, -1);
  const long = sqrt(dot(d, d));
  const b = dot(eye, d) / long;
  const cut = b * b - eye2 + 1;
  return cut > 0 && -b - sqrt(cut) < long - 1e-4;
}

/** Fine great-circle arcs lifted off the ground, with a small bright dot where each one lands. */
function paintArcs(): { line: Layer; ends: Layer } {
  const line = layer();
  const ends = layer();
  const lit = new Set<string>();
  const thin = 0.5 * S;
  for (const [from, to, lift] of LINKS) {
    const a = place(from);
    const b = place(to);
    const angle = Math.acos(clamp(dot(a, b), -1, 1));
    const at = (t: number) => {
      const p = scale(add(scale(a, sin((1 - t) * angle)), b, sin(t * angle)), 1 / sin(angle));
      return scale(p, 1 + lift * 4 * t * (1 - t));
    };
    let last = project(at(0));
    for (let k = 1; k <= 2200; k++) {
      const t = k / 2200;
      const point = at(t);
      const s = project(point);
      const long = hypot(s.x - last.x, s.y - last.y);
      last = s;
      if (k > 12 && k < 2188 && hidden(point)) continue;
      // Brightest at the two cities, all but dissolving over the top.
      const body = 0.3 + 0.7 * abs(2 * t - 1) ** 1.7;
      dab(line, s.x, s.y, thin, (long / (thin * 2.5066)) * body);
    }
    lit.add(from).add(to);
  }
  for (const name of lit) {
    if (BEYOND[name]) continue;
    const s = project(place(name));
    dab(ends, s.x, s.y, 1.55 * S, 1.5);
  }
  return { line, ends };
}

/** Brings the working values into 0 to 255: straight up to 0.6, then easing towards white. */
function develop(px: Float32Array): Buffer {
  const out = Buffer.alloc(W * H * 3);
  for (let i = 0; i < out.length; i++) {
    const v = px[i] < 0.6 ? px[i] : 0.6 + 0.4 * (1 - exp(-(px[i] - 0.6) / 0.4));
    out[i] = round(clamp(max(0, v) ** (1 / 2.2) + (hash(i, 1, 1, 5) - 0.5) / 170) * 255);
  }
  return out;
}

/* --------------------------------------------------------------- the words */

/**
 * Two lines under the name, all inside the middle square, because some apps crop to it. Set twice
 * the size, like the picture.
 */
async function setWords(): Promise<Buffer> {
  const font = readFileSync(join("src", "app", "api", "interest-list", "ticket-image", "fonts", "Fraunces-Regular.ttf"));
  const el = (style: Record<string, unknown>, children: unknown) => ({
    type: "div",
    key: null,
    props: { style: { display: "flex", ...style }, children },
  });
  const card = el(
    { width: W, height: H, flexDirection: "column", alignItems: "center", fontFamily: "Fraunces", color: "#ffffff" },
    [
      el({ marginTop: 34 * S, fontSize: 172 * S, lineHeight: 1, letterSpacing: -6 * S }, "Orbit"),
      el({ marginTop: 14 * S, fontSize: 54 * S, lineHeight: 1.12, letterSpacing: -0.7 * S, color: "#f1f6fc" }, "Keep your connections"),
      el({ fontSize: 54 * S, lineHeight: 1.12, letterSpacing: -0.7 * S, color: "#f8d987" }, "in Orbit."),
    ],
  );
  const image = new ImageResponse(card as unknown as ConstructorParameters<typeof ImageResponse>[0], {
    width: W,
    height: H,
    fonts: [{ name: "Fraunces", data: font.buffer.slice(font.byteOffset, font.byteOffset + font.byteLength) as ArrayBuffer, weight: 400, style: "normal" }],
  });
  return Buffer.from(await image.arrayBuffer());
}

/** Where the words' own pixels start and end, in the finished picture's coordinates. */
async function extent(words: Buffer) {
  const { data, info } = await sharp(words).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  const box = { left: info.width, right: 0, top: info.height, bottom: 0 };
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[y * info.width + x] < 40) continue;
      box.left = min(box.left, x);
      box.right = max(box.right, x);
      box.top = min(box.top, y);
      box.bottom = max(box.bottom, y);
    }
  }
  return { left: box.left / S, right: box.right / S, top: box.top / S, bottom: box.bottom / S };
}

/* ------------------------------------------------------- the email header */

/** The header's night, `#050a1c`. The email paints its headline's cell with it. */
const MAIL_NIGHT = [5, 10, 28] as const;

/**
 * The email's sunrise: the sun and the coast, cut from the full-size drawing and reduced to twice the
 * 600px it is shown at. The top fades into the header's colour, because the headline's cell sits
 * right above it. The fade is eased at both ends, so neither shows as a line.
 */
async function drawSunrise(px: Float32Array, to: string) {
  const width = 1200;
  const height = 344;
  const data = await sharp(develop(px), { raw: { width: W, height: H, channels: 3 } })
    .extract({ left: 200 * S, top: 349 * S, width: 800 * S, height: 229 * S })
    .resize(width, height, { fit: "fill", kernel: "lanczos3" })
    .raw()
    .toBuffer();
  for (let y = 0; y < height; y++) {
    const cover = 1 - step(0.03, 0.27, y / height);
    for (let i = y * width * 3; i < (y + 1) * width * 3; i++) data[i] = round(lerp(data[i], MAIL_NIGHT[i % 3], cover));
  }
  await sharp(data, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 86, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toFile(to);
}

/**
 * A few faint stars on nothing, laid over the colour of the cell that holds the headline. They are
 * see-through because Gmail on iPhone is reported to turn light text dark in dark mode and leave
 * pictures alone: on a dark picture that headline could not be read.
 */
async function drawStars(to: string) {
  const width = 620;
  const height = 260;
  const star = [0xe6, 0xee, 0xff];
  const alpha = new Float32Array(width * height);
  const { next } = stream(620);
  for (let k = 0; k < 70; k++) {
    const x = next() * width;
    const y = next() * height;
    const r = lerp(0.5, 1.1, next());
    const level = lerp(0.25, 0.8, next());
    for (let Y = max(0, Math.floor(y - 2)); Y < min(height, y + 2); Y++) {
      for (let X = max(0, Math.floor(x - 2)); X < min(width, x + 2); X++) {
        // How much of this pixel the dot covers, so a dot this small still comes out round.
        const cover = clamp(r + 0.5 - hypot(X + 0.5 - x, Y + 0.5 - y)) * level;
        const at = Y * width + X;
        alpha[at] = lerp(alpha[at], 1, cover);
      }
    }
  }
  const data = Buffer.alloc(width * height * 4);
  alpha.forEach((a, i) => a > 0 && data.set([...star, round(a * 255)], i * 4));
  await sharp(data, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9 }).toFile(to);
}

/** Both of the email header's pictures, under the names the email asks for. */
async function drawMail(px: Float32Array, folder: string) {
  const sunrise = join(folder, "mail-sunrise-1.jpg");
  const stars = join(folder, "mail-stars-1.png");
  await drawSunrise(px, sunrise);
  await drawStars(stars);
  for (const file of [sunrise, stars]) console.log(`${file}: ${(statSync(file).size / 1024).toFixed(0)} KB`);
}

/* ------------------------------------------------------------------- run */

async function main() {
  const sample = await readMap();
  const px = new Float32Array(W * H * 3);
  const { line, ends } = paintArcs();
  const lineGlow = blurred(line, 2.6 * S);
  paintSky(px, lineGlow);
  paintEarth(px, sample);
  const lights = paintLights(sample);
  const near = blurred(lights, 1.9 * S);
  const endGlow = blurred(ends, 4 * S);
  for (let i = 0; i < W * H; i++) {
    // Bright cities level off at warm cream instead of burning out to white.
    const raw = lights[i] * 0.85 + near[i] * 0.42;
    const city = 1.12 * (1 - exp(-raw * 0.95));
    const arc = line[i] * 0.34 + lineGlow[i] * 0.05;
    const end = ends[i] * 0.4 + endGlow[i] * 0.16;
    // Amber where a light is faint, champagne where it is strong.
    const heat = clamp((city - 0.12) * 0.95);
    // Gold laid on blue turns olive, so the sea steps back under a line before the gold goes on.
    const back = 1 - 0.6 * clamp(line[i]);
    const bottom = 1 - 0.62 * ease(clamp((Math.floor(i / W) / S - 545) / 85));
    for (let c = 0; c < 3; c++) {
      const town = lerp(lerp(EMBER[c], GOLD[c], 0.62), lerp(CHAMPAGNE[c], PALE[c], 0.6), heat) * city;
      px[i * 3 + c] = (px[i * 3 + c] * back + town) * bottom + CHAMPAGNE[c] * arc + PALE[c] * end;
    }
  }
  if (MAIL) return drawMail(px, MAIL);
  const words = await setWords();
  const box = await extent(words);
  const square = { left: (WIDTH - HEIGHT) / 2, right: (WIDTH + HEIGHT) / 2 };
  if (box.left < square.left + 12 || box.right > square.right - 12) {
    throw new Error(`the words run past the middle square: ${JSON.stringify(box)}`);
  }
  const picture = await sharp(develop(px), { raw: { width: W, height: H, channels: 3 } })
    .composite([{ input: words }])
    .png()
    .toBuffer();
  const small = sharp(picture).resize(WIDTH, HEIGHT, { kernel: "lanczos3" });
  await (OUT!.endsWith(".png") ? small.png() : small.jpeg({ quality: 86, chromaSubsampling: "4:4:4", mozjpeg: true })).toFile(OUT!);
  const kb = statSync(OUT!).size / 1024;
  console.log(`${OUT}: ${kb.toFixed(0)} KB, words ${JSON.stringify(box)}`);
  if (!OUT!.endsWith(".png") && kb > BUDGET_KB) throw new Error(`over the ${BUDGET_KB} KB budget`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);

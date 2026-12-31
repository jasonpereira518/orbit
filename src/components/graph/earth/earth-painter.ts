import type { Earth, Stage } from "@/lib/earth/camera";
import type { LatLon } from "@/lib/earth/earth-types";
import { BASE_LEVEL, CLOSEST_AT_ONCE, CLOSEST_LEVEL, EARTH_MAP, NASA_LEVEL, STORED, TILE, closestShare, gridOf, hasTile, levelFor, needFor, sheetSize, squaresFor, tileUrl, wantsClosest, type Layer, type Square } from "@/lib/earth/map-tiles";

/**
 * Draws the Earth, lit by the sun where it really is. A ball is simple enough to work out per
 * pixel from flat maps, so there is no 3D library here: a few KB instead of a few hundred.
 *
 * The whole Earth is one small picture. Over it lie at most two sheets of sharper squares: the one
 * this view wants, and the best of what was there before, which shows until the new one is in.
 * Closest of all they are NASA's last and, over it, Europe's: far crisper, but slow to arrive, land
 * only, and in colors of their own. So NASA's is always there first, and always the sea.
 */
export type EarthPainter = {
  /** This browser won't take the drawing program after all. Known once `load` has failed. */
  readonly broken: boolean;
  /** The last frame had everything this view will get: nothing on its way, or waiting for its turn. */
  readonly settled: boolean;
  /** The whole Earth, by day and by night. */
  load(): Promise<void>;
  /** `true` while squares are still fading in, and another frame is wanted. */
  draw(earth: Earth, stage: Stage, how: Drawing): boolean;
  destroy(): void;
};

export type Drawing = {
  sun: LatLon;
  /** 0 in orbit, 1 right down over a city. */
  close: number;
  /** Canvas pixels per CSS pixel: this frame's, and what it will be when nothing moves. */
  scale: number;
  atRest: number;
  /** For someone who asked for less motion: squares appear, and don't fade in. */
  still: boolean;
  /** Where it will be in a moment, when that is the only ground worth fetching. */
  bound?: Earth;
};

/** A map still on its way after this long is given up on: the lights are shown without it. */
const MAP_WAIT_MS = 20_000;
/** NASA, or Europe, didn't answer this many times in a row: leave it alone a while, and show what's under it. */
const MISSES = 3;
const REST_MS = 60_000;
const FADE_MS = 260;
/** Squares put on the graphics card in one frame. More, and a turning Earth would stutter. */
const PER_FRAME = 3;
/** And asked for in one frame, nearest the middle first. A new level can want forty at once. */
const ASKS_PER_FRAME = 6;
const MOST_SQUARES = 48;

const VERT = `#version 300 es
in vec2 at;
void main() { gl_Position = vec4(at, 0., 1.); }`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D dayMap, nightMap;   // the whole Earth
uniform sampler2D dayA, nightA, dayB, nightB; // sheets of squares; B lies over A
uniform vec4 whereA, whereB;          // first column, first row, columns across the whole map, 1 if there, 2 if Europe's
uniform vec4 whereNightA, whereNightB;
uniform vec4 sizeA, sizeB;            // columns and rows by day, then by night
uniform vec4 shown[${MOST_SQUARES}]; // how far each square has faded in: day and night of A, then of B
uniform vec2 size;
uniform float scale;
uniform vec3 ball;      // x, y, radius
uniform vec2 look;      // longitude, latitude
uniform vec3 sun;       // which way it is
uniform float close;    // 0 in orbit, 1 right down
out vec4 color;
const float PI = 3.14159265;
const vec2 GLOW = vec2(.25, .97); // where the gold on the edge is strongest

// A sheet is a window on an endless map: square 9 of a sheet 8 wide goes where square 1 was, so
// moving along only ever loads the new edge. Gives where to look, how much of it to show, and
// which square that is.
vec4 spot(vec4 where, vec2 n, vec2 at) {
  if (where.w == 0.) return vec4(0.);
  vec2 p = vec2(at.x * where.z, at.y * where.z * .5) - where.xy;
  p.x -= where.z * floor(p.x / where.z);
  if (p.x >= n.x || p.y < 0. || p.y >= n.y) return vec4(0.);
  vec2 edge = smoothstep(vec2(0.), vec2(.25), p) * smoothstep(vec2(0.), vec2(.25), n - p);
  vec2 slot = mod(floor(p) + where.xy, n);
  return vec4((p + where.xy) / n, edge.x * edge.y, slot.y * n.x + slot.x);
}
#define LAY(c, sheet, where, n, part) { \
  vec4 s = spot(where, n, at); \
  float k = s.z * shown[int(s.w + .5)].part; \
  vec2 grow = vec2(where.z, where.z * .5) / n; \
  if (k > 0.) c = mix(c, textureGrad(sheet, s.xy, dx * grow, dy * grow).rgb, k); }

const vec3 LIGHT = vec3(.30, .59, .11);
// Water is blue for how bright it is: the deep sea is nearly black, and ice nearly white.
float wet(vec3 g) {
  float blueness = g.b - max(g.r, g.g * .86);
  return max(smoothstep(.02, .16, blueness), smoothstep(.25, .5, blueness / (g.b + .01)));
}
// Europe's squares over NASA's ground. Black is nothing there, so NASA's stays; so does its sea,
// up to where the photograph has land. The rest is calmed, or names could not be read over it, and
// pulled toward the colors under it, so that coming closer changes the detail and not the color.
vec3 photograph(vec3 c, vec4 s, float k, vec2 gx, vec2 gy) {
  vec3 t = textureGrad(dayB, s.xy, gx, gy).rgb, around = textureLod(dayB, s.xy, 3.).rgb;
  float dry = min(1., smoothstep(0., .05, t.r - t.b * .92) + smoothstep(.30, .45, t.r));
  k *= (1. - wet(c) * (1. - dry)) * smoothstep(.03, .10, max(around.r, max(around.g, around.b)));
  t = mix(t, around, .22);
  t = mix(vec3(dot(t, LIGHT)), t, 1.05) * vec3(.80, .92, .70);
  t = mix(t, t * (c + .05) / (dot(c, LIGHT) + .05), .35);
  return mix(c, max(t, 0.), k); // pow() of a negative number is undefined
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y * scale - gl_FragCoord.y) / scale;
  vec2 q = (p - ball.xy) / ball.z * vec2(1., -1.);
  float r = length(q), px = 1. / (ball.z * scale);
  float inside = 1. - smoothstep(1. - 1.2 * px, 1. + .4 * px, r);
  float z = sqrt(max(0., 1. - r * r));

  float up = q.y * cos(look.y) + z * sin(look.y);
  float ahead = z * cos(look.y) - q.y * sin(look.y);
  float lon = look.x + atan(q.x, ahead), lat = asin(clamp(up, -1., 1.));
  vec2 at = vec2(fract(lon / (2. * PI) + .5), .5 - lat / PI);
  // Where the map's two edges meet, the step from one to the other is not a real one: without
  // this it would draw a line of specks down the Pacific.
  vec2 dx = dFdx(at), dy = dFdy(at);
  dx.x -= round(dx.x);
  dy.x -= round(dy.x);

  float high = dot(vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat)), sun); // the sun: 1 overhead
  float day = smoothstep(-.09, .22, high);

  vec3 ground = textureGrad(dayMap, at, dx, dy).rgb;
  LAY(ground, dayA, whereA, sizeA.xy, x)
  if (whereB.w > 1.5) {
    vec4 s = spot(whereB, sizeB.xy, at);
    float k = s.z * shown[int(s.w + .5)].z;
    vec2 grow = vec2(whereB.z, whereB.z * .5) / sizeB.xy;
    if (k > 0.) ground = photograph(ground, s, k, dx * grow, dy * grow);
  } else LAY(ground, dayB, whereB, sizeB.xy, z)
  float light = dot(ground, LIGHT);
  float water = max(wet(ground), 1. - smoothstep(.03, .06, light)); // the deepest lakes are drawn black outright

  vec3 c = vec3(0.);
  if (day > 0.) {
    float noon = smoothstep(0., .75, high);
    vec3 land = pow(ground, vec3(mix(1.02, .70, close))) * (.70 + .42 * noon) * mix(1., .92, close) * vec3(1.05, .975, .95);
    vec3 sea = mix(vec3(.010, .036, .080), vec3(.040, .150, .225), smoothstep(.02, .34, light)) * (.55 + .55 * noon);
    c = mix(land, sea, water * .9);
  }
  if (day < 1.) {
    float tone = clamp((light - .10) / .5, 0., 1.);
    vec3 dark = mix(vec3(.040, .060, .094) + tone * vec3(.085, .115, .16), vec3(.012, .021, .040), water);
    // Everyone's lights are a quiet blue. Gold is only ever for people you know.
    vec3 lamps = textureGrad(nightMap, at, dx, dy).rgb;
    LAY(lamps, nightA, whereNightA, sizeA.zw, y)
    LAY(lamps, nightB, whereNightB, sizeB.zw, w)
    dark += (1. - exp(-1.5 * max(0., lamps.r - .14))) * vec3(.17, .215, .29) * mix(.75, 1., close);
    c = mix(dark, c, day);
  }
  // Multiplied out: pow() of a negative number is undefined, and on some phones that is black.
  float dusk = (high - .045) / .075, low = exp(-dusk * dusk);
  c = mix(c, c * vec3(1.42, 1.02, .70) + vec3(.085, .040, .008) * (1. - .75 * water), low * .62);
  c *= mix(.80, 1.22, pow(z, .6));

  // The air at the edge: blue where the sun is up, gold where it is low, and Orbit's gold line all round.
  float edge = (high - .02) / .16, glow = exp(-edge * edge), lit = smoothstep(-.12, .25, high);
  float side = max(0., .5 + .5 * dot(q / max(r, .001), normalize(GLOW)));
  float warm = pow(side, 2.4);
  vec3 blue = vec3(.30, .55, 1.), gold = vec3(1., .74, .36);
  c += blue * pow(1. - z, 3.2) * (.16 + .55 * lit) * (.45 + .55 * side);
  c += gold * pow(1. - z, 9.) * .36 * warm * (1. - .55 * lit + .5 * glow);

  float d = (r - 1.) * ball.z;
  float line = exp(-d * d / 1.1) * (.20 + .80 * warm);
  float air = exp(-max(0., d) / (5. + ball.z * .012)) * step(-1., d);
  vec3 a = mix(vec3(1., .87, .60), vec3(.96, .94, .86), lit * .6) * line
    + (gold * warm * (.34 - .2 * lit + .12 * glow) + blue * (.10 * (1. - warm) + .34 * lit * side)) * air * (1. - inside);
  color = vec4((r < 1. + px ? clamp(c, 0., 1.) * inside : vec3(0.)) + a, clamp(inside + max(a.r, a.b), 0., 1.));
}`;

/** `since` is when it came, or failed to. */
type Cell = { key: string; state: "coming" | "here" | "never"; since: number; stop?: AbortController };
/** One layer of a sheet: a texture, and what is in each of its places. */
type Pane = { layer: Layer; cols: number; rows: number; col: number; row: number; level: number; texture: WebGLTexture; cells: (Cell | null)[]; shown: Float32Array; touched: boolean };
type Sheet = { level: number; day: Pane; night: Pane };
/** Every square on screen is there; or at least none is still to come. */
type Filled = { here: boolean; settled: boolean };
/** Whose server a square is on. Not Orbit's own. */
type Source = "nasa" | "europe";
const isEuropes = (p: Pane) => p.layer === "day" && p.level === CLOSEST_LEVEL;

const mod = (n: number, by: number) => ((n % by) + by) % by;
const RAD = Math.PI / 180;

/** null when the browser can't draw it. `onChange` is called when there is more to show. */
export function earthPainter(canvas: HTMLCanvasElement, onChange: () => void): EarthPainter | null {
  const context = canvas.getContext("webgl2", { antialias: false, powerPreference: "low-power" });
  if (!context) return null;
  const gl = context;
  const at = new Map<string, WebGLUniformLocation | null>();
  let program: WebGLProgram | null = null;
  /** The program is made, and can be used. */
  let made = false;
  let broken = false;
  const base: Partial<Record<Layer, ImageBitmap>> = {};
  const baseAt: Partial<Record<Layer, WebGLTexture>> = {};
  let sheets: Sheet[] = [];
  let level = BASE_LEVEL;
  const missed: Record<Source, number> = { nasa: 0, europe: 0 };
  const restUntil: Record<Source, number> = { nasa: 0, europe: 0 };
  /** How many of Europe's are on their way, and how much of it shows. */
  let coming = 0;
  let europes = 0;
  let asks = 0;
  /** There was more to ask for than one frame allows. */
  let hungry = false;
  let gone = false;
  let small: CanvasRenderingContext2D | null = null;
  const shown = new Float32Array(MOST_SQUARES * 4);
  /** Arrived, and waiting for a frame to go on the card in. */
  let waiting: { pane: Pane; cell: Cell; slot: number; picture: ImageBitmap }[] = [];

  const uniform = (name: string) => {
    if (!at.has(name)) at.set(name, gl.getUniformLocation(program!, name));
    return at.get(name)!;
  };

  /** Starts making the program. The browser does it on the side, as long as nobody asks for the result. */
  function setUp(): boolean {
    program = gl.createProgram();
    made = false;
    at.clear();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERT],
      [gl.FRAGMENT_SHADER, FRAG],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) return false;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); // the shader's only input
    // Every one of them has to point at something, or nothing is drawn.
    for (let unit = 0; unit < 6; unit++) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    gl.activeTexture(gl.TEXTURE7); // where textures are made and filled, away from the ones in use
    return true;
  }
  /** Waits for the program, a tenth of a second or so the first time. Asking sooner would freeze the page for as long. */
  async function finish() {
    const ours = program;
    const aside = gl.getExtension("KHR_parallel_shader_compile");
    while (aside && !gl.isContextLost() && !gl.getProgramParameter(ours!, aside.COMPLETION_STATUS_KHR)) {
      await new Promise((r) => setTimeout(r, 8));
      if (gone || program !== ours) return;
    }
    if (gl.isContextLost()) return; // it is made again when the context comes back
    if (!gl.getProgramParameter(ours!, gl.LINK_STATUS)) {
      broken = true;
      throw new Error("The Earth's drawing program didn't link");
    }
    gl.useProgram(ours);
    ["dayMap", "nightMap", "dayA", "nightA", "dayB", "nightB"].forEach((name, unit) => gl.uniform1i(uniform(name), unit));
    made = true;
    onChange();
  }
  function soften() {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const sharp = gl.getExtension("EXT_texture_filter_anisotropic");
    if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }
  function hang(layer: Layer) {
    const picture = base[layer];
    if (!picture) return;
    gl.activeTexture(gl.TEXTURE7);
    baseAt[layer] = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, baseAt[layer]);
    gl.texImage2D(gl.TEXTURE_2D, 0, layer === "day" ? gl.RGB : gl.R8, layer === "day" ? gl.RGB : gl.RED, gl.UNSIGNED_BYTE, picture);
    gl.generateMipmap(gl.TEXTURE_2D);
    soften();
    // Round the Earth it joins up. Over a pole it doesn't: the ice of one end would show at the other.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  if (!setUp()) return null;

  function pane(layer: Layer, level: number, cols: number, rows: number): Pane {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    // Enough smaller copies for the slant toward the horizon, and none so small that squares run together.
    gl.texStorage2D(gl.TEXTURE_2D, 5, layer === "day" ? gl.RGB8 : gl.R8, cols * TILE, rows * TILE);
    soften();
    return { layer, level, cols, rows, col: 0, row: 0, texture, cells: Array<Cell | null>(cols * rows).fill(null), shown: new Float32Array(MOST_SQUARES), touched: false };
  }
  function drop(sheet: Sheet) {
    for (const p of [sheet.day, sheet.night]) {
      p.cells.forEach((c) => c?.stop?.abort());
      // A picture being unpacked can't be stopped. Emptied, its place is no longer its own, so it is
      // let go when it arrives. Kept, it would be written into whichever sheet was touched last.
      p.cells.fill(null);
      gl.deleteTexture(p.texture);
    }
    waiting = waiting.filter((w) => {
      const ours = w.pane === sheet.day || w.pane === sheet.night;
      if (ours) w.picture.close();
      return !ours;
    });
  }

  /** The same ground from the whole-Earth picture, for a square with nothing of its own to say. Europe's are see-through where they are black. */
  function plain(p: Pane, square: Square): TexImageSource | null {
    const picture = base[p.layer];
    if (!picture) return null;
    if (!small) {
      const c = document.createElement("canvas");
      c.width = c.height = TILE;
      small = c.getContext("2d", { alpha: false });
    }
    if (!small) return null;
    if (isEuropes(p)) {
      small.clearRect(0, 0, TILE, TILE);
      return small.canvas;
    }
    const { deg } = gridOf(p.level);
    const k = picture.width / 360;
    small.drawImage(picture, square.col * deg * k, square.row * deg * k, deg * k, deg * k, 0, 0, TILE, TILE);
    return small.canvas;
  }
  function put(p: Pane, slot: number, picture: TexImageSource) {
    gl.bindTexture(gl.TEXTURE_2D, p.texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, (slot % p.cols) * TILE, Math.floor(slot / p.cols) * TILE, p.layer === "day" ? gl.RGB : gl.RED, gl.UNSIGNED_BYTE, picture);
    p.touched = true;
  }

  async function fetchSquare(p: Pane, cell: Cell, slot: number, square: Square) {
    const from: Source | null = isEuropes(p) ? "europe" : p.level > STORED[p.layer].to ? "nasa" : null;
    try {
      const res = await fetch(tileUrl(p.layer, p.level, square.row, square.col), { signal: cell.stop?.signal, priority: "low" });
      if (!res.ok) throw new Error(`The Earth's map answered ${res.status}`);
      const picture = await createImageBitmap(await res.blob());
      if (from) missed[from] = 0;
      if (gone || p.cells[slot] !== cell) return picture.close();
      waiting.push({ pane: p, cell, slot, picture });
      onChange();
    } catch {
      if (cell.stop?.signal.aborted) return;
      if (from && ++missed[from] >= MISSES) [missed[from], restUntil[from]] = [0, performance.now() + REST_MS];
      if (p.cells[slot] !== cell) return;
      // Whatever is under it shows instead. Moving away and back asks again, and so does time.
      [cell.state, cell.since] = ["never", performance.now()];
      onChange();
    } finally {
      if (from === "europe") {
        coming--;
        if (!gone) onChange(); // there is room to ask for the next
      }
    }
  }

  /** Points a pane at what is on screen, and asks for what it doesn't have. */
  function aim(p: Pane, earth: Earth, stage: Stage, asking: boolean): Filled {
    const { col, row, squares } = squaresFor(earth, stage, p.level, p, p.col);
    [p.col, p.row] = [col, row];
    const now = performance.now();
    for (const square of squares) {
      const slot = mod(square.row, p.rows) * p.cols + mod(square.at, p.cols);
      const key = `${square.row}/${square.at}`;
      const was = p.cells[slot];
      if (was?.key === key && !(was.state === "never" && now - was.since > REST_MS)) continue;
      // What was here is the wrong ground, or none, so it goes, whether or not the right one is asked for now.
      was?.stop?.abort();
      p.cells[slot] = null;
      p.shown[slot] = 0;
      if (!asking) continue;
      const real = hasTile(p.layer, p.level, square.row, square.col);
      // The next one is asked for when one of these is done, so there is no need of a frame until then.
      if (real && isEuropes(p) && coming >= CLOSEST_AT_ONCE) continue;
      if (asks === 0) {
        hungry = true;
        continue;
      }
      asks--;
      const cell: Cell = { key, state: "coming", since: now };
      p.cells[slot] = cell;
      if (real) {
        // One of Europe's is let finish, wanted or not: they have drawn it by then, and it is kept.
        if (isEuropes(p)) coming++;
        else cell.stop = new AbortController();
        void fetchSquare(p, cell, slot, square);
      } else {
        // Nothing is not the same as empty: its neighbors blur into it at the seam.
        const picture = plain(p, square);
        if (picture) put(p, slot, picture);
        [cell.state, cell.since] = picture ? ["here", -Infinity] : ["never", Infinity];
      }
    }
    // A place that has moved out of the sheet holds the wrong ground until it is filled again.
    p.cells.forEach((cell, slot) => {
      if (!cell) return;
      const [r, a] = cell.key.split("/").map(Number);
      if (r >= row && r < row + p.rows && a >= col && a < col + p.cols) return;
      cell.stop?.abort();
      p.cells[slot] = null;
      p.shown[slot] = 0;
    });
    const on = squares.map((s) => p.cells[mod(s.row, p.rows) * p.cols + mod(s.at, p.cols)]?.state ?? "coming");
    return { here: on.every((s) => s === "here"), settled: !on.includes("coming") };
  }

  /** Both halves of a sheet. City lights below the first level are in the whole-Earth picture. */
  function aimSheet(s: Sheet, earth: Earth, stage: Stage): Filled {
    // One finer than wanted is on its way out, and NASA's are only asked for while they are wanted,
    // which they always are under Europe's.
    const asking = s.level === level || (s.level < level && (s.level <= STORED.day.to || level === CLOSEST_LEVEL));
    const all = aim(s.day, earth, stage, asking);
    if (s.night.level > BASE_LEVEL) aim(s.night, earth, stage, asking);
    return all;
  }
  function choose(earth: Earth, stage: Stage, atRest: number) {
    [asks, hungry] = [ASKS_PER_FRAME, false];
    const now = performance.now();
    const most = now < restUntil.nasa ? STORED.day.to : NASA_LEVEL;
    const nasas = levelFor(needFor(earth, atRest), Math.min(level, most), most);
    const wanted = nasas === NASA_LEVEL && wantsClosest(earth, stage, atRest, sheets.some((s) => s.level === CLOSEST_LEVEL));
    level = wanted && now >= restUntil.europe ? CLOSEST_LEVEL : nasas;
    europes = closestShare(earth, atRest);
    const sizeAt = (l: number) => sheetSize(stage.w * atRest, stage.h * atRest, l);
    const drop1 = (s: Sheet) => {
      drop(s);
      sheets = sheets.filter((o) => o !== s);
    };
    // Europe's goes when it isn't wanted, or it would be left behind as one sharp patch. What there
    // is of it stays while its server is left alone.
    const fits = ({ level: l, day }: Sheet) => day.cols === sizeAt(l).cols && day.rows === sizeAt(l).rows && (l === CLOSEST_LEVEL ? wanted : l <= most);
    for (const s of sheets) if (!fits(s)) drop1(s);
    // Europe's never lies on anything but NASA's last.
    const under = sheets.findIndex((s) => s.level === NASA_LEVEL);
    if (under < 0) for (const s of sheets) if (s.level === CLOSEST_LEVEL) drop1(s);
    const full = sheets.map((s) => aimSheet(s, earth, stage));
    if (level === BASE_LEVEL || sheets.some((s) => s.level === level)) return;
    const next = level === CLOSEST_LEVEL && under < 0 ? NASA_LEVEL : level;
    if (next === CLOSEST_LEVEL && !full[under].settled) return;
    // Room for one more. Coming closer, keep the sharper if it is all there; otherwise the coarser,
    // which covers more and will be whole sooner.
    if (sheets.length === 2) drop1(next > sheets[1].level && (next === CLOSEST_LEVEL || full[1].here) ? sheets[0] : sheets[1]);
    const size = sizeAt(next);
    const made: Sheet = { level: next, day: pane("day", next, size.cols, size.rows), night: pane("night", next - 1, Math.ceil(size.cols / 2) + 1, Math.ceil(size.rows / 2) + 1) };
    sheets = [...sheets, made].sort((a, b) => a.level - b.level);
    aimSheet(made, earth, stage);
  }

  /** Puts what has arrived on the card, and says whether anything is still fading in. */
  function settle(still: boolean): boolean {
    const now = performance.now();
    // One that arrives can be what the next sheet was waiting for, and that is chosen a frame later.
    let fading = waiting.length > 0 || hungry;
    for (const { pane: p, cell, slot, picture } of waiting.splice(0, PER_FRAME)) {
      if (p.cells[slot] === cell) {
        put(p, slot, picture);
        [cell.state, cell.since] = ["here", still ? -Infinity : now];
      }
      picture.close();
    }
    for (const s of sheets)
      for (const p of [s.day, s.night]) {
        if (p.touched) {
          gl.bindTexture(gl.TEXTURE_2D, p.texture);
          gl.generateMipmap(gl.TEXTURE_2D);
          p.touched = false;
        }
        p.cells.forEach((cell, slot) => {
          const k = cell?.state === "here" ? Math.min(1, (now - cell.since) / FADE_MS) : 0;
          p.shown[slot] = isEuropes(p) ? k * europes : k;
          if (cell?.state === "here" && k < 1) fading = true;
        });
      }
    return fading;
  }

  function bind(unit: number, texture: WebGLTexture | undefined) {
    if (!texture) return;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  }
  function showSheet(sheet: Sheet | undefined, name: "A" | "B", unit: number) {
    if (!sheet) {
      gl.uniform4f(uniform(`where${name}`), 0, 0, 1, 0);
      gl.uniform4f(uniform(`whereNight${name}`), 0, 0, 1, 0);
      return;
    }
    const { day, night } = sheet;
    const across = (p: Pane) => 360 / gridOf(p.level).deg;
    bind(unit, day.texture);
    bind(unit + 1, night.texture);
    gl.uniform4f(uniform(`where${name}`), day.col, day.row, across(day), isEuropes(day) ? 2 : 1);
    gl.uniform4f(uniform(`whereNight${name}`), night.col, night.row, across(night), night.level > BASE_LEVEL ? 1 : 0);
    gl.uniform4f(uniform(`size${name}`), day.cols, day.rows, night.cols, night.rows);
  }

  // A phone takes the graphics memory back from a tab it has put aside, then returns it empty.
  const lost = (e: Event) => {
    e.preventDefault();
    sheets.forEach(drop);
    sheets = [];
  };
  const restored = () => {
    if (!setUp()) return;
    hang("day");
    hang("night");
    finish().catch(() => {});
  };
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restored);

  const giveUp = new AbortController();
  async function loadBase(layer: Layer) {
    const res = await fetch(`${EARTH_MAP}/${layer}.webp`, { signal: giveUp.signal });
    if (!res.ok) throw new Error(`The Earth's map answered ${res.status}`);
    const map = await createImageBitmap(await res.blob());
    if (giveUp.signal.aborted) return map.close();
    base[layer] = map;
    hang(layer);
    onChange();
  }

  return {
    get broken() {
      return broken;
    },
    get settled() {
      if (!made || !base.day || hungry || waiting.length > 0) return false;
      if (level > BASE_LEVEL && !sheets.some((s) => s.level === level)) return false;
      return !sheets.some((s) => [s.day, s.night].some((p) => p.cells.some((c) => c?.state === "coming")));
    },
    async load() {
      const late = setTimeout(() => giveUp.abort(), MAP_WAIT_MS);
      try {
        // Without the night's lights it is still the Earth; without the ground it isn't.
        const night = loadBase("night").catch(() => {});
        await Promise.all([loadBase("day"), finish()]);
        await night;
      } finally {
        clearTimeout(late);
      }
    },
    draw(earth, stage, { sun, close, scale, atRest, still, bound = earth }) {
      if (!made || !base.day || gl.isContextLost()) return false;
      const { w, h } = stage;
      gl.activeTexture(gl.TEXTURE7);
      choose(bound, stage, atRest);
      const fading = settle(still);

      const [cw, ch] = [Math.round(w * scale), Math.round(h * scale)];
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      gl.viewport(0, 0, cw, ch);
      bind(0, baseAt.day);
      bind(1, baseAt.night);
      showSheet(sheets[0], "A", 2);
      showSheet(sheets[1], "B", 4);
      sheets.flatMap((s) => [s.day, s.night]).forEach((p, part) => p.shown.forEach((k, slot) => (shown[slot * 4 + part] = k)));
      gl.uniform4fv(uniform("shown[0]"), shown);
      gl.uniform2f(uniform("size"), w, h);
      gl.uniform1f(uniform("scale"), scale);
      gl.uniform3f(uniform("ball"), earth.x, earth.y, earth.r);
      gl.uniform2f(uniform("look"), earth.lon * RAD, earth.lat * RAD);
      gl.uniform3f(uniform("sun"), Math.cos(sun.lat * RAD) * Math.cos(sun.lon * RAD), Math.cos(sun.lat * RAD) * Math.sin(sun.lon * RAD), Math.sin(sun.lat * RAD));
      gl.uniform1f(uniform("close"), close);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return fading;
    },
    destroy() {
      gone = true;
      giveUp.abort();
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restored);
      sheets.forEach(drop);
      sheets = [];
      base.day?.close();
      base.night?.close();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

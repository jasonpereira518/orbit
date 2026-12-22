/**
 * Draws the comet's tails and the dust around it (comet-flight.ts decides what they do). The
 * tails start as the pictures from scripts/brand/landing-comet-tails.py; the shader makes them
 * stream away from the head, ripple, bend and stretch. Plain WebGL: two textured quads and one
 * set of points do not need three.
 */

import dust from "@/components/landing/comet/dust.webp";
import gas from "@/components/landing/comet/gas.webp";

export type Grain = { x: number; y: number; size: number; light: number; tone: number };

export type CometFrame = {
  x: number;
  y: number;
  unit: number;
  light: number;
  /** The way it is heading, in radians down from level. The tails lie straight back along it. */
  tilt: number;
  /** Tails fade out left of this, so they never run behind the words. 0 = no words there. */
  copyEdge: number;
  /** How far the end of the tail hangs back from its line, in units. */
  bend: number;
  stretch: number;
  /** 0 cruising, 1 flat out. */
  rush: number;
  /** Distance the material in each tail has streamed, in units. */
  dustRun: number;
  gasRun: number;
  grains: Grain[];
};

export type CometPainter = { resize(w: number, h: number): void; draw(f: CometFrame): void };

/** Where each picture sits from the head, untilted: left, top, width, height (as in comet-streak.css). */
const DUST = { src: dust.src, box: [-45.94, -5.9, 46.88, 13.28] };
const GAS = { src: gas.src, box: [-55.86, -1.68, 56.99, 3.52] };
const MAX_POINTS = 1400;

const TAIL_VERT = `
attribute vec2 at;
uniform vec2 size, head;
uniform float unit, tilt;
uniform vec4 box;
varying vec2 p, px;
void main() {
  // Room around the picture for it to bend and stretch into.
  p = box.xy - vec2(14., 12.) + at * (box.zw + vec2(18., 24.));
  px = head + mat2(cos(tilt), sin(tilt), -sin(tilt), cos(tilt)) * p * unit;
  gl_Position = vec4(px / size * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`;

const TAIL_FRAG = `
precision highp float;
varying vec2 p, px;
uniform sampler2D art, noise;
uniform vec2 size;
uniform vec4 box;
uniform float unit, light, copyEdge, bend, stretch, rush, run, ripple, knots, fan, grain;

vec4 look(vec2 q) {
  vec2 uv = (q - box.xy) / box.zw;
  vec2 inside = step(0., uv) * step(uv, vec2(1.));
  return texture2D(art, uv) * inside.x * inside.y;
}
float n(vec2 q) { return texture2D(noise, q).r - .5; }

void main() {
  // The tails run to the left of the head; the quad is what is tilted.
  float far = clamp(-p.x / 46., 0., 1.);
  vec2 q = p;
  q.y -= bend * pow(far, 1.6);
  // Kinks that start at the head and travel down the tail.
  float along = -q.x;
  q.y += ripple * (.6 + .7 * rush) * pow(far, .8) *
       (n(vec2((along - run) * .011, .21)) * 5. + n(vec2((along - run) * .031, .63)) * 1.);
  float across = q.y;
  q = vec2(q.x / stretch, across * (1. + .3 * (stretch - 1.)));
  // The picture itself moves outward: two copies half a turn apart, each faded out as it resets.
  float a = fract(run * .035), b = fract(run * .035 + .5);
  vec4 c = look(q / mix(.93, 1.07, a)) * (1. - abs(2. * a - 1.)) + look(q / mix(.93, 1.07, b)) * (1. - abs(2. * b - 1.));
  // Knots and clumps streaming along the lines of the tail, which fan out from the head.
  float line = across / (max(along, 0.) + 7.);
  float k = n(vec2((along - run) * grain, line * fan)) + .6 * n(vec2((along - run) * grain * 2.4 + .37, line * fan * 2.3 + .5));
  float lit = 1. + knots * k * smoothstep(.02, .22, far);
  // Never a hard edge at the section's top and bottom.
  float edge = smoothstep(0., 90., px.y) * smoothstep(0., 60., size.y - px.y);
  float clear = copyEdge > 0. ? smoothstep(copyEdge - 10., copyEdge + 16. * unit, px.x) : 1.;
  gl_FragColor = c * clamp(lit * (1. + .25 * rush), 0., 1.7) * light * edge * clear;
}`;

const DOT_VERT = `
attribute vec4 dot;
attribute float tone;
uniform vec2 size;
uniform float dpr;
varying float v, t;
void main() {
  v = dot.w; t = tone;
  gl_PointSize = max(dot.z * 2.6, 1.6) * dpr;
  gl_Position = vec4(dot.xy / size * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`;

const DOT_FRAG = `
precision mediump float;
varying float v, t;
void main() {
  float d = length(gl_PointCoord - .5) * 2.;
  float a = v * (1. - smoothstep(.15, 1., d));
  gl_FragColor = vec4(mix(vec3(.96, .74, .42), vec3(1., .95, .84), t) * a, a);
}`;

export async function createCometPainter(canvas: HTMLCanvasElement): Promise<CometPainter> {
  const gl = canvas.getContext("webgl", { alpha: true, antialias: false, depth: false, powerPreference: "low-power" });
  if (!gl) throw new Error("no WebGL");

  const program = (vert: string, frag: string) => {
    const prog = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(prog, shader);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? "comet shader");
    const uniforms = new Map<string, WebGLUniformLocation | null>();
    const at = (key: string) => {
      if (!uniforms.has(key)) uniforms.set(key, gl.getUniformLocation(prog, key));
      return uniforms.get(key)!;
    };
    return { prog, at };
  };

  const texture = (source: HTMLImageElement | ImageData, wrap: number) => {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  };
  const picture = async (src: string) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    return texture(img, gl.CLAMP_TO_EDGE);
  };
  const [dustArt, gasArt] = await Promise.all([picture(DUST.src), picture(GAS.src)]);
  const noise = texture(smoothNoise(256, 7), gl.REPEAT);

  const tail = program(TAIL_VERT, TAIL_FRAG);
  const dot = program(DOT_VERT, DOT_FRAG);
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  const points = gl.createBuffer();
  const data = new Float32Array(MAX_POINTS * 5);
  gl.bindBuffer(gl.ARRAY_BUFFER, points);
  gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
  gl.enable(gl.BLEND);

  let w = 1, h = 1, dpr = 1;

  const drawTail = (
    art: WebGLTexture, { box }: typeof DUST, f: CometFrame,
    look: { run: number; ripple: number; knots: number; fan: number; grain: number }
  ) => {
    const { at } = tail;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, art);
    gl.uniform4f(at("box"), box[0], box[1], box[2], box[3]);
    for (const [key, value] of Object.entries(look)) gl.uniform1f(at(key), value);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  return {
    resize(width, height) {
      w = width;
      h = height;
      dpr = Math.min(window.devicePixelRatio || 1, 1.6); // the pictures hold no more detail
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    },
    draw(f) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);

      gl.useProgram(tail.prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      const corner = gl.getAttribLocation(tail.prog, "at");
      gl.enableVertexAttribArray(corner);
      gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, noise);
      const { at } = tail;
      gl.uniform1i(at("art"), 0);
      gl.uniform1i(at("noise"), 1);
      gl.uniform2f(at("size"), w, h);
      gl.uniform2f(at("head"), f.x, f.y);
      for (const key of ["unit", "tilt", "light", "copyEdge", "bend", "stretch", "rush"] as const) {
        gl.uniform1f(at(key), f[key]);
      }
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      drawTail(dustArt, DUST, f, { run: f.dustRun, ripple: 0.25, knots: 1.05, fan: 1.6, grain: 0.0042 });
      drawTail(gasArt, GAS, f, { run: f.gasRun, ripple: 0.45, knots: 2, fan: 1.6, grain: 0.013 });
      gl.disableVertexAttribArray(corner);

      const count = Math.min(MAX_POINTS, f.grains.length);
      for (let i = 0; i < count; i++) {
        const g = f.grains[i];
        data.set([g.x, g.y, g.size, g.light, g.tone], i * 5);
      }
      gl.useProgram(dot.prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, points);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, count * 5));
      const place = gl.getAttribLocation(dot.prog, "dot");
      const tone = gl.getAttribLocation(dot.prog, "tone");
      gl.enableVertexAttribArray(place);
      gl.enableVertexAttribArray(tone);
      gl.vertexAttribPointer(place, 4, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(tone, 1, gl.FLOAT, false, 20, 16);
      gl.uniform2f(dot.at("size"), w, h);
      gl.uniform1f(dot.at("dpr"), dpr);
      gl.drawArrays(gl.POINTS, 0, count);
      gl.disableVertexAttribArray(place);
      gl.disableVertexAttribArray(tone);
    },
  };
}

/** Soft grey noise that tiles: random values, blurred with wrap-around, spread to full contrast. */
function smoothNoise(n: number, blur: number) {
  let a = Float32Array.from({ length: n * n }, () => Math.random());
  for (let pass = 0; pass < 2; pass++) {
    for (const step of [1, n]) {
      const b = new Float32Array(n * n);
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          let sum = 0;
          for (let k = -blur >> 1; k <= blur >> 1; k++) {
            sum += step === 1 ? a[y * n + ((x + k + n) % n)] : a[((y + k + n) % n) * n + x];
          }
          b[y * n + x] = sum;
        }
      }
      a = b;
    }
  }
  const lo = a.reduce((m, v) => Math.min(m, v), Infinity);
  const hi = a.reduce((m, v) => Math.max(m, v), -Infinity);
  const out = new ImageData(n, n);
  a.forEach((v, i) => out.data.fill(((v - lo) / (hi - lo)) * 255, i * 4, i * 4 + 3));
  for (let i = 3; i < out.data.length; i += 4) out.data[i] = 255;
  return out;
}

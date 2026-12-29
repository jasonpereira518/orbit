import type { Earth } from "@/components/landing/earth-place";

/**
 * Draws the Earth for "How it works" (earth-story.ts decides where it is and which way it faces).
 * A ball is simple enough to work out per pixel from one flat map, so there is no 3D library here.
 */

export type EarthPainter = {
  /** Loads a map to draw with; until the first one is in, nothing is drawn. */
  load(url: string): Promise<void>;
  /** `sun` is the way to the light: right, up, towards you. */
  draw(earth: Earth, sun: readonly [number, number, number]): void;
  /** Gives back the memory the map took. */
  unload(): void;
};

const VERT = `#version 300 es
in vec2 at;
void main() { gl_Position = vec4(at, 0., 1.); }`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D map;
uniform vec2 size;   // the canvas, in CSS px
uniform float scale; // canvas px per CSS px
uniform vec3 ball;   // x, y, radius
uniform vec2 look;   // longitude, latitude
uniform vec3 sun;
out vec4 color;
const float PI = 3.14159265;
const float NIGHT = .5; // how much of the dark side shows

void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y * scale - gl_FragCoord.y) / scale;
  vec2 q = (p - ball.xy) / ball.z * vec2(1., -1.);
  float r = length(q);
  float px = 1. / (ball.z * scale);
  float inside = 1. - smoothstep(1. - 1.2 * px, 1. + .4 * px, r);
  float z = sqrt(max(0., 1. - r * r));
  vec3 light = normalize(sun);

  float up = q.y * cos(look.y) + z * sin(look.y);
  float out_ = z * cos(look.y) - q.y * sin(look.y);
  float lat = asin(clamp(up, -1., 1.));
  vec2 at = vec2(fract((look.x + atan(q.x, out_)) / (2. * PI) + .5), .5 - lat / PI);
  // Where the map's two edges meet, the step from one to the other is not a real one: without
  // this it would draw a line of specks.
  vec2 dx = dFdx(at), dy = dFdy(at);
  dx.x -= round(dx.x);
  dy.x -= round(dy.x);
  vec3 land = textureGrad(map, at, dx, dy).rgb;
  float sea = smoothstep(.06, .3, land.b - land.r) * (1. - smoothstep(.5, .85, land.r));
  land = mix(land, land * vec3(.5, .64, .74), sea * .8);
  land = mix(vec3(dot(land, vec3(.3, .59, .11))), land, .86);

  vec3 n = vec3(q, z);
  float facing = dot(n, light);
  float day = smoothstep(-.1, .62, facing);
  float glint = pow(max(dot(n, normalize(light + vec3(0., 0., 1.))), 0.), 60.) * sea * .32 * day;
  vec3 warm = mix(vec3(1., .72, .5), vec3(1.), smoothstep(0., .4, facing));
  vec3 c = land * day * 1.16 * warm + glint + land * vec3(.34, .5, .86) * NIGHT * (1. - day);
  float rim = pow(1. - z, 3.2);
  c = mix(c, vec3(.42, .68, 1.) * (.48 * NIGHT + day * .95), rim * .5 * max(day, NIGHT * 2.2));

  // The thin blue air around it, on the lit side.
  float side = smoothstep(-.35, .7, dot(vec3(q / max(r, .001), 0.), light) + .25 * light.z);
  float air = exp(-max(0., r - 1.) * ball.z / (2.2 + ball.z * .014)) * (.03 + .42 * side) * (1. - inside);
  color = vec4(c * inside + vec3(.36, .62, 1.) * air, inside + air * .5);
}`;

/** The most pixels to draw: a big sharp screen gets a slightly softer Earth, not a slow one. */
const MAX_PIXELS = 6e6;

/** null when the browser cannot draw it. */
export function earthPainter(canvas: HTMLCanvasElement): EarthPainter | null {
  const gl = canvas.getContext("webgl2", { antialias: false });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERT],
    [gl.FRAGMENT_SHADER, FRAG],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); // the shader's only input
  const at = (name: string) => gl.getUniformLocation(program, name);
  const [size, scale, ball, look, sunAt] = ["size", "scale", "ball", "look", "sun"].map(at);
  let map: WebGLTexture | null = null;
  let wanted = "";

  return {
    async load(url) {
      wanted = url;
      const reply = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      const picture = await createImageBitmap(await reply.blob());
      if (wanted === url) {
        gl.deleteTexture(map);
        map = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, map);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        const sharp = gl.getExtension("EXT_texture_filter_anisotropic");
        if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      }
      picture.close();
    },
    draw(earth, sun) {
      if (!map) return;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const s = Math.min(2, window.devicePixelRatio, Math.sqrt(MAX_PIXELS / (w * h)));
      if (canvas.width !== Math.round(w * s) || canvas.height !== Math.round(h * s)) {
        canvas.width = Math.round(w * s);
        canvas.height = Math.round(h * s);
        gl.viewport(0, 0, canvas.width, canvas.height);
      }
      gl.disable(gl.SCISSOR_TEST);
      gl.clear(gl.COLOR_BUFFER_BIT);
      // Only the Earth and the air around it, not the empty sky.
      const m = earth.r * 1.15 + 30;
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor((earth.x - m) * s, (h - earth.y - m) * s, 2 * m * s, 2 * m * s);
      gl.uniform2f(size, w, h);
      gl.uniform1f(scale, s);
      gl.uniform3f(ball, earth.x, earth.y, earth.r);
      gl.uniform2f(look, (earth.lon * Math.PI) / 180, (earth.lat * Math.PI) / 180);
      gl.uniform3f(sunAt, ...sun);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    unload() {
      wanted = "";
      gl.deleteTexture(map);
      map = null;
    },
  };
}

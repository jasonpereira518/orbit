import type { Earth } from "@/lib/earth/camera";

/**
 * Draws the Earth at night. A ball is simple enough to work out per pixel from one flat map, so
 * there is no 3D library here: a few KB instead of a few hundred.
 */
export type EarthPainter = {
  load(url: string): Promise<void>;
  /** `scale` is canvas pixels per CSS pixel; `w` and `h` are the stage in CSS pixels. */
  draw(earth: Earth, w: number, h: number, scale: number): void;
  destroy(): void;
};

/** A map still on its way after this long is given up on: the lights are shown without it. */
const MAP_WAIT_MS = 20_000;

const VERT = `#version 300 es
in vec2 at;
void main() { gl_Position = vec4(at, 0., 1.); }`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D map;  // red: land; green: how light that land is
uniform vec2 size;
uniform float scale;
uniform vec3 ball;      // x, y, radius
uniform vec2 look;      // longitude, latitude
out vec4 color;
const float PI = 3.14159265;
const vec2 GLOW = vec2(.25, .97); // where the gold on the edge is strongest

void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y * scale - gl_FragCoord.y) / scale;
  vec2 q = (p - ball.xy) / ball.z * vec2(1., -1.);
  float r = length(q), px = 1. / (ball.z * scale);
  float inside = 1. - smoothstep(1. - 1.2 * px, 1. + .4 * px, r);
  float z = sqrt(max(0., 1. - r * r));

  float up = q.y * cos(look.y) + z * sin(look.y);
  float ahead = z * cos(look.y) - q.y * sin(look.y);
  vec2 at = vec2(fract((look.x + atan(q.x, ahead)) / (2. * PI) + .5), .5 - asin(clamp(up, -1., 1.)) / PI);
  // Where the map's two edges meet, the step from one to the other is not a real one: without
  // this it would draw a line of specks down the Pacific.
  vec2 dx = dFdx(at), dy = dFdy(at);
  dx.x -= round(dx.x);
  dy.x -= round(dy.x);
  vec3 land = textureGrad(map, at, dx, dy).rgb;

  float tone = clamp((land.g - .28) / .5, 0., 1.);
  vec3 c = mix(vec3(.012, .021, .040), vec3(.040, .060, .094) + tone * vec3(.072, .098, .135), land.r);
  c *= mix(.75, 1.35, pow(z, .6));

  float side = .5 + .5 * dot(q / max(r, .001), normalize(GLOW));
  float warm = pow(side, 2.4);
  c += vec3(.16, .26, .46) * pow(1. - z, 3.4) * .55 * (.45 + .55 * side);
  c += vec3(.95, .70, .34) * pow(1. - z, 9.) * .42 * warm;

  float d = (r - 1.) * ball.z;
  float line = exp(-d * d / 1.1) * (.20 + .80 * warm);
  float air = exp(-max(0., d) / (5. + ball.z * .012)) * step(-1., d);
  vec3 a = vec3(1., .87, .60) * line
    + (vec3(.98, .74, .38) * warm * .34 + vec3(.25, .42, .80) * .16 * (1. - warm)) * air * (1. - inside);
  color = vec4(c * inside + a, clamp(inside + max(a.r, a.b), 0., 1.));
}`;

/** null when the browser can't draw it. */
export function earthPainter(canvas: HTMLCanvasElement, onRestored: () => void): EarthPainter | null {
  const gl = canvas.getContext("webgl2", { antialias: false, powerPreference: "low-power" });
  if (!gl) return null;
  let at: Record<"size" | "scale" | "ball" | "look", WebGLUniformLocation | null>;
  let picture: ImageBitmap | null = null;

  function setUp(gl: WebGL2RenderingContext): boolean {
    const program = gl.createProgram();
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
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); // the shader's only input
    const find = (name: string) => gl.getUniformLocation(program, name);
    at = { size: find("size"), scale: find("scale"), ball: find("ball"), look: find("look") };
    return true;
  }
  function hang(gl: WebGL2RenderingContext) {
    if (!picture) return;
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const sharp = gl.getExtension("EXT_texture_filter_anisotropic");
    if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }
  if (!setUp(gl)) return null;

  // A phone takes the graphics memory back from a tab it has put aside, then returns it empty.
  const lost = (e: Event) => e.preventDefault();
  const restored = () => {
    if (!setUp(gl)) return;
    hang(gl);
    onRestored();
  };
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restored);

  const giveUp = new AbortController();

  return {
    async load(url) {
      const late = setTimeout(() => giveUp.abort(), MAP_WAIT_MS);
      try {
        const res = await fetch(url, { signal: giveUp.signal });
        if (!res.ok) throw new Error(`The Earth's map answered ${res.status}`);
        const map = await createImageBitmap(await res.blob());
        if (giveUp.signal.aborted) return map.close();
        picture = map;
        hang(gl);
      } finally {
        clearTimeout(late);
      }
    },
    draw(earth, w, h, scale) {
      if (!picture || gl.isContextLost()) return;
      const [cw, ch] = [Math.round(w * scale), Math.round(h * scale)];
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      gl.viewport(0, 0, cw, ch);
      gl.uniform2f(at.size, w, h);
      gl.uniform1f(at.scale, scale);
      gl.uniform3f(at.ball, earth.x, earth.y, earth.r);
      gl.uniform2f(at.look, (earth.lon * Math.PI) / 180, (earth.lat * Math.PI) / 180);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    destroy() {
      giveUp.abort();
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restored);
      picture?.close();
      picture = null;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

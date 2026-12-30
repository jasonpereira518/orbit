/** Where things are on the Earth in "How it works" (landing-how-it-works.tsx, earth-story.ts). */

/** A ball at x, y with radius r, seen from above this longitude and latitude (degrees). */
export type Earth = { x: number; y: number; r: number; lon: number; lat: number };
/** Latitude, longitude. */
export type Spot = readonly [number, number];

/** You, in San Francisco, and Owen, home in New York. */
export const YOU: Spot = [37.8, -122.4];
export const OWEN: Spot = [40.7, -74];

/** The Earth at the end of the story. The still picture (how-it-works/earth.webp) is what
 * earth-gl.ts draws for this one, in a 100 by 100 box. */
export const STILL: Earth = { x: 50, y: 50, r: 46, lon: -97, lat: 26 };

const RAD = Math.PI / 180;

/** Where a place shows on screen. `z` is above 0 on the side that faces you. `lift` raises it off
 * the ground: 1 is on it. */
export function see(e: Earth, [lat, lon]: Spot, lift = 1) {
  const a = lat * RAD;
  const b = (lon - e.lon) * RAD;
  const c = e.lat * RAD;
  const out = Math.cos(a) * Math.cos(b);
  return {
    x: e.x + e.r * lift * Math.cos(a) * Math.sin(b),
    y: e.y - e.r * lift * (Math.sin(a) * Math.cos(c) - out * Math.sin(c)),
    z: Math.sin(a) * Math.sin(c) + out * Math.cos(c),
  };
}

/** A point `k` of the way (0 to 1) along the shortest path from a to b, in an arc over the ground. */
export function along(e: Earth, a: Spot, b: Spot, k: number) {
  const [A, B] = [a, b].map(([lat, lon]) => [
    Math.cos(lat * RAD) * Math.cos(lon * RAD),
    Math.cos(lat * RAD) * Math.sin(lon * RAD),
    Math.sin(lat * RAD),
  ]);
  const apart = Math.acos(A[0] * B[0] + A[1] * B[1] + A[2] * B[2]);
  const p = Math.sin((1 - k) * apart) / Math.sin(apart);
  const q = Math.sin(k * apart) / Math.sin(apart);
  const [x, y, z] = A.map((v, i) => v * p + B[i] * q);
  return see(e, [Math.asin(z) / RAD, Math.atan2(y, x) / RAD], 1 + 0.2 * Math.sin(k * Math.PI));
}

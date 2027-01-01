/**
 * The closest map squares, NASA's and Europe's, passed along for someone zoomed right in on the Earth.
 *
 * The browser could ask them itself, but then they would see whose computer is looking at which
 * city. This asks with nothing of theirs attached. (A rewrite would not do: it sends the whole
 * request on, cookies included.) The CDN keeps each square for a year, or until the next deploy.
 *
 * Public on purpose, like the squares in `public/`: the address ends in `.jpg`, so the proxy and its
 * session check never run. What it can fetch is only the squares `hasTile` knows, from two hosts.
 *
 * No maxDuration: a distinct value makes its own Vercel function, and Hobby caps a deployment.
 */
import { atMost } from "@/lib/earth/at-most";
import { europeTile } from "@/lib/earth/europe-tile";
import { CLOSEST_AT_ONCE, CLOSEST_LEVEL, NEAR, hasTile, tileUrl, type Layer } from "@/lib/earth/map-tiles";
import { nasaTile } from "@/lib/earth/nasa-tile";

const GIVE_UP_MS = 8_000;
/** Europe's server draws each square when asked. */
const EUROPE_GIVE_UP_MS = 15_000;
const takeTurns = atMost(CLOSEST_AT_ONCE, 24);
const YEAR = "public, max-age=31536000, s-maxage=31536000, immutable";
/** Black: nothing there. Right at sea, but on land it may be a slip of theirs, so it is asked for again. */
const NEARLY_EMPTY = 6_000;
const DAY = "public, max-age=86400, s-maxage=86400";
/** Ten times the largest there is. */
const MOST_BYTES = 1_000_000;

const none = (status: number) => new Response(null, { status, headers: { "Cache-Control": status === 404 ? "public, max-age=86400" : "no-store" } });

export async function GET(req: Request, { params }: { params: Promise<{ layer: string; level: string; square: string }> }) {
  // The CDN keeps every spelling of an address apart, so `?1`, `?2` and on would each be asked for again.
  if (/[?%]/.test(req.url)) return none(404);
  const asked = await params;
  if (!Object.hasOwn(NEAR, asked.layer)) return none(404);
  const layer = asked.layer as Layer;
  const [level, row, col] = [asked.level, ...asked.square.replace(/\.jpg$/, "").split("-")].map(Number);
  // One address for each square: anything that isn't spelled the way the app spells it is nothing.
  if (![level, row, col].every(Number.isInteger) || level < NEAR[layer].from || !hasTile(layer, level, row, col) || tileUrl(layer, level, row, col) !== `/earth-tiles/${layer}/${asked.level}/${asked.square}`) return none(404);

  try {
    const ask = async (url: string, ms: number) => {
      const res = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(ms) });
      return res.ok && res.headers.get("content-type") === "image/jpeg" ? res.arrayBuffer() : null;
    };
    const europe = layer === "day" && level === CLOSEST_LEVEL;
    const picture = await (europe ? takeTurns(async () => (req.signal.aborted ? null : ask(europeTile(row, col), EUROPE_GIVE_UP_MS))) : ask(nasaTile(layer, level, row, col), GIVE_UP_MS));
    if (!picture) return none(502);
    const [a, b] = new Uint8Array(picture);
    if (a !== 0xff || b !== 0xd8 || picture.byteLength > MOST_BYTES) return none(502);
    return new Response(picture, { headers: { "Content-Type": "image/jpeg", "Cache-Control": europe && picture.byteLength < NEARLY_EMPTY ? DAY : YEAR } });
  } catch {
    // The Earth shows the softer map it already has there instead.
    return none(502);
  }
}

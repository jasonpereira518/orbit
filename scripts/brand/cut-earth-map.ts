/**
 * Cuts NASA's two whole-Earth pictures into the map behind "Your people on Earth":
 * `public/graph/earth-2/` and the list of what is in it, `src/lib/earth/map-tiles.json`.
 *
 * The pictures are free to use with credit, and too big to keep here:
 *   day.jpg    https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/july/world.topo.bathy.200407.3x21600x10800.jpg
 *   night.jpg  https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144897/BlackMarble_2016_3km_gray.jpg
 *
 *   npx tsx scripts/brand/cut-earth-map.ts <folder with day.jpg and night.jpg>
 *
 * The squares are NASA's own grid (`src/lib/earth/map-tiles.ts`), so its closer ones, which the
 * app asks for when someone zooms right in, line up with these. Open sea and unlit ground get no
 * square: the whole-Earth picture underneath already says all there is to say about them.
 *
 * A changed map needs a new number in its folder: browsers keep the old one for a year.
 */
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { EARTH_MAP, STORED, TILE, gridOf, type Layer } from "../../src/lib/earth/map-tiles";

const from = process.argv[2];
if (!from) throw new Error("Say which folder holds day.jpg and night.jpg.");
const out = join("public", EARTH_MAP);
const QUALITY = { day: 58, night: 60 };
/** The camera never looks past these, so finer ground there would only ever be a sliver at the edge. */
const NORTH = 81;
const SOUTH = -63;

/** Pixels worth a square of their own: ground by day, light by night. */
function worth(layer: Layer, px: Buffer): number {
  let n = 0;
  if (layer === "night") {
    for (let i = 0; i < px.length; i++) if (px[i] > 46) n++;
    return n;
  }
  for (let i = 0; i < px.length; i += 3) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
    if (Math.max(r, g) > 14 && b - Math.max(r, g * 0.86) < 5) n++;
  }
  return n;
}

async function cut(layer: Layer) {
  const level = STORED[layer].to;
  const { cols, rows } = gridOf(level);
  // Uncompressed and in squares, so each one below is read straight out of it.
  const whole = join(tmpdir(), `orbit-earth-${layer}-${process.pid}.tif`);
  const read = sharp(join(from, `${layer}.jpg`)).resize(cols * TILE, rows * TILE, { fit: "fill" });
  await (layer === "night" ? read.toColourspace("b-w") : read).tiff({ compression: "none", tile: true, tileWidth: TILE, tileHeight: TILE }).toFile(whole);

  const kept: Record<string, string> = {};
  let [files, bytes] = [0, 0];
  try {
    const base = join(out, `${layer}.webp`);
    await sharp(whole).resize(2560, 1280).webp({ quality: 66, effort: 6 }).toFile(base);
    console.log(`${base}: ${Math.round(statSync(base).size / 1024)} KB`);
    for (let l = STORED[layer].from; l <= level; l++) {
      const g = gridOf(l);
      const step = 2 ** (level - l) * TILE;
      const has = new Uint8Array(g.cols * g.rows);
      mkdirSync(join(out, layer, String(l)), { recursive: true });
      const all = Array.from({ length: has.length }, (_, i) => i);
      const work = async () => {
        for (let i = all.pop(); i !== undefined; i = all.pop()) {
          const [row, col] = [Math.floor(i / g.cols), i % g.cols];
          if (90 - row * g.deg < SOUTH || 90 - (row + 1) * g.deg > NORTH) continue;
          const left = col * step;
          const top = row * step;
          // Level 3's last row runs off the bottom of the world.
          const height = Math.min(step, rows * TILE - top);
          const px = await sharp(whole).extract({ left, top, width: step, height }).resize(TILE, Math.round((height / step) * TILE)).extend({ bottom: TILE - Math.round((height / step) * TILE), background: "#000" }).raw().toBuffer({ resolveWithObject: true });
          if (worth(layer, px.data) < 40) continue;
          const file = join(out, layer, String(l), `${row}-${col}.webp`);
          await sharp(px.data, { raw: px.info }).webp({ quality: QUALITY[layer], effort: 6 }).toFile(file);
          has[i] = 1;
          files++;
          bytes += statSync(file).size;
        }
      };
      await Promise.all(Array.from({ length: 6 }, work));
      kept[l] = Array.from({ length: Math.ceil(has.length / 4) }, (_, n) => [0, 1, 2, 3].reduce((v, b) => v | ((has[n * 4 + b] ?? 0) << b), 0).toString(16)).join("");
      console.log(`${layer} level ${l}: ${has.reduce((a, b) => a + b, 0)} of ${has.length}`);
    }
  } finally {
    rmSync(whole, { force: true });
  }
  console.log(`${layer}: ${files} squares, ${(bytes / 1e6).toFixed(1)} MB`);
  return kept;
}

async function main() {
  sharp.cache(false); // or Windows won't let go of the big file to delete it
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const [day, night] = [await cut("day"), await cut("night")];
  writeFileSync("src/lib/earth/map-tiles.json", `${JSON.stringify({ day, night })}\n`);
}

void main();

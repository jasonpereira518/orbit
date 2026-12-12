/**
 * Packs the planet mark's rendered frames into one horizontal WebP strip per theme and size,
 * for `src/components/brand/planet-mark-sprite.tsx` to step through with CSS.
 *
 * Render the frames first (see `scripts/brand/render-planet-mark.py`), all four into one dir:
 *   for t in light dark; do for v in lg sm; do
 *     /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
 *       -P scripts/brand/render-planet-mark.py -- --theme $t --variant $v --out <dir>
 *   done; done
 * Then: npx tsx scripts/brand/pack-planet-mark.ts <dir>
 *
 * Writes public/brand/planet-mark-{light,dark}-{lg,sm}.webp and prints each strip's frame count
 * and rest ("park") frame; if those changed, update STRIPS in planet-mark-sprite.tsx.
 */
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: npx tsx scripts/brand/pack-planet-mark.ts <frames dir>");
  process.exit(1);
}
const OUT = join("public", "brand");
/** Strips over these sizes are worth a look (fewer frames or a lower quality). */
const BUDGET_KB = { lg: 350, sm: 50 } as const;

async function main() {
  mkdirSync(OUT, { recursive: true });
  let over = false;
  for (const theme of ["light", "dark"] as const) {
    for (const variant of ["lg", "sm"] as const) {
      const tag = `${theme}-${variant}`;
      const { frames, px, park } = JSON.parse(readFileSync(join(dir, `${tag}.json`), "utf8")) as {
        frames: number;
        px: number;
        park: number;
      };
      const tiles = Array.from({ length: frames }, (_, i) => ({
        input: join(dir, `${tag}-${String(i + 1).padStart(4, "0")}.png`),
        left: i * px,
        top: 0,
      }));
      const file = join(OUT, `planet-mark-${tag}.webp`);
      await sharp({ create: { width: frames * px, height: px, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .composite(tiles)
        .webp({ quality: 82, alphaQuality: 90, effort: 6 })
        .toFile(file);
      const kb = Math.round(statSync(file).size / 1024);
      over ||= kb > BUDGET_KB[variant];
      console.log(`${file}: ${frames} frames × ${px}px, park ${park}, ${kb} KB${kb > BUDGET_KB[variant] ? "  OVER BUDGET" : ""}`);
    }
  }
  process.exit(over ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

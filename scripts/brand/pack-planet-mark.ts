/**
 * Converts the planet mark's rendered stills to WebP for
 * `src/components/brand/planet-mark-sprite.tsx`.
 *
 * Render them first (see `scripts/brand/render-planet-mark.py`), all four into one dir:
 *   for t in light dark; do for v in lg sm; do
 *     /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
 *       -P scripts/brand/render-planet-mark.py -- --theme $t --variant $v --out <dir>
 *   done; done
 * Then: npx tsx scripts/brand/pack-planet-mark.ts <dir>
 *
 * Writes public/brand/planet-mark-{body,moon}-{light,dark}-{lg,sm}.webp and prints each size's
 * orbit radius and moon width; if those changed, update --pm-orbit and --pm-moon in theme.css.
 */
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: npx tsx scripts/brand/pack-planet-mark.ts <stills dir>");
  process.exit(1);
}
const OUT = join("public", "brand");
/** Planet + moon for one theme, which is what a page downloads. */
const BUDGET_KB = { lg: 90, sm: 18 } as const;

async function main() {
  mkdirSync(OUT, { recursive: true });
  let over = false;
  for (const theme of ["light", "dark"] as const) {
    for (const variant of ["lg", "sm"] as const) {
      const tag = `${theme}-${variant}`;
      const { orbit, moon } = JSON.parse(readFileSync(join(dir, `${tag}.json`), "utf8")) as { orbit: number; moon: number };
      let bytes = 0;
      for (const part of ["body", "moon"] as const) {
        const file = join(OUT, `planet-mark-${part}-${tag}.webp`);
        await sharp(join(dir, `${part}-${tag}.png`)).webp({ quality: 86, alphaQuality: 95, effort: 6 }).toFile(file);
        bytes += statSync(file).size;
      }
      const kb = Math.round(bytes / 1024);
      over ||= kb > BUDGET_KB[variant];
      console.log(`${tag}: orbit ${orbit}%, moon ${moon}%, ${kb} KB${kb > BUDGET_KB[variant] ? "  OVER BUDGET" : ""}`);
    }
  }
  process.exit(over ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

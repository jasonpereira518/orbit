/**
 * Converts the solar system renders to WebP, at the size they were rendered.
 *
 * Render them first (see `scripts/brand/render-solar-system.py`), then:
 *   npx tsx scripts/brand/pack-solar-system.ts <dir>
 *
 * Writes public/brand/solar-system/<name>.webp. Fails if the set, which is what a page
 * downloads, is over budget.
 */
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: npx tsx scripts/brand/pack-solar-system.ts <renders dir>");
  process.exit(1);
}
const NAMES = ["sun", "earth", "moon", "mars", "jupiter", "saturn", "saturn-ring", "neptune"];
const OUT = join("public", "brand", "solar-system");
/** Kept in step with scripts/smoke-solar-system.ts. */
const BUDGET_KB = 60;

async function main() {
  mkdirSync(OUT, { recursive: true });
  let bytes = 0;
  for (const name of NAMES) {
    const file = join(OUT, `${name}.webp`);
    await sharp(join(dir, `${name}.png`)).webp({ quality: 84, alphaQuality: 80, effort: 6 }).toFile(file);
    bytes += statSync(file).size;
  }
  const kb = bytes / 1024;
  console.log(`solar system: ${kb.toFixed(1)} KB${kb > BUDGET_KB ? "  OVER BUDGET" : ""}`);
  process.exit(kb > BUDGET_KB ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

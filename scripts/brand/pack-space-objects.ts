/**
 * Converts the space objects' rendered layers to WebP for `src/components/brand/orbit-art.tsx`.
 *
 * Render them first (see `scripts/brand/render-space-objects.py`), all into one dir:
 *   for o in comet moon dish telescope cluster satellite rocket black_hole asteroid; do
 *     for z in md lg; do for t in light dark; do
 *       /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
 *         -P scripts/brand/render-space-objects.py -- --object $o --theme $t --size $z --out <dir>
 *     done; done; done
 * Then: npx tsx scripts/brand/pack-space-objects.ts <dir>
 *
 * Writes public/brand/art/<object>-<layer>-<theme>-<size>.webp and the layer manifest,
 * src/components/brand/orbit-art.json. Fails if any one theme's set (body plus parts, which is
 * what a page downloads) is over budget.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: npx tsx scripts/brand/pack-space-objects.ts <renders dir>");
  process.exit(1);
}
const OBJECTS = ["comet", "moon", "dish", "telescope", "cluster", "satellite", "rocket", "black_hole", "asteroid"] as const;
const OUT = join("public", "brand", "art");
const MANIFEST = join("src", "components", "brand", "orbit-art.json");
const BUDGET_KB = { md: 30, lg: 90 } as const;
/** Layers that need more squeezing to fit: the black hole's disc only ever shows spinning and
 * squashed to half its height, and soft glows (its own, the cluster's) hide a lower quality. */
const SQUEEZE: Record<string, { scale?: number; quality?: number; alpha?: number }> = {
  "black_hole-disc": { scale: 0.5, quality: 75, alpha: 65 },
  "black_hole-body": { quality: 80, alpha: 80 },
  "cluster-body": { quality: 72 },
};

type Layer = { name: string } & Record<string, unknown>;

async function main() {
  mkdirSync(OUT, { recursive: true });
  const manifest: Record<string, { root: string | null; layers: Layer[] }> = {};
  let over = false;
  for (const object of OBJECTS) {
    const read = (size: string) => JSON.parse(readFileSync(join(dir, `${object}-${size}.json`), "utf8")) as { root: string | null; layers: Layer[] };
    const lg = read("lg");
    // One manifest serves both sizes, so their layouts must agree.
    if (JSON.stringify(read("md").layers) !== JSON.stringify(lg.layers)) throw new Error(`${object}: md and lg layouts differ`);
    manifest[object] = { root: lg.root, layers: lg.layers };
    for (const size of ["md", "lg"] as const) {
      for (const theme of ["light", "dark"] as const) {
        let bytes = 0;
        for (const { name } of lg.layers) {
          const file = join(OUT, `${object}-${name}-${theme}-${size}.webp`);
          const { scale = 1, quality = 86, alpha = 95 } = SQUEEZE[`${object}-${name}`] ?? {};
          const png = sharp(join(dir, `${object}-${theme}-${size}-${name}.png`));
          const { width = 0 } = await png.metadata();
          await png.resize(Math.round(width * scale)).webp({ quality, alphaQuality: alpha, effort: 6 }).toFile(file);
          bytes += statSync(file).size;
        }
        const kb = Math.round(bytes / 1024);
        const fat = kb > BUDGET_KB[size];
        over ||= fat;
        console.log(`${object} ${theme}-${size}: ${kb} KB${fat ? "  OVER BUDGET" : ""}`);
      }
    }
  }
  writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 1)}\n`);
  process.exit(over ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

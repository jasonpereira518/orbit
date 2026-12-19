/**
 * The space objects (`src/components/brand/orbit-art.tsx`) have every image their manifest
 * names, each theme's set fits its budget, and no stray image sits in public/brand/art.
 * Names used in `src` need no check here: `OrbitArtName` is the manifest's keys, so tsc
 * rejects an unknown one. Pure: no database, no network.
 * Run: npx tsx scripts/smoke-orbit-art.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const DIR = join("public", "brand", "art");
const manifest = JSON.parse(readFileSync(join("src", "components", "brand", "orbit-art.json"), "utf8")) as Record<
  string,
  { layers: { name: string }[] }
>;
/** Kept in step with scripts/brand/pack-space-objects.ts: what one theme's set may weigh. */
const BUDGET_KB = { md: 30, lg: 90 } as const;

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
    failures++;
  }
}

const expected = new Set<string>();
console.log("every layer has its images, within budget");
for (const [object, { layers }] of Object.entries(manifest)) {
  for (const size of ["md", "lg"] as const) {
    for (const theme of ["light", "dark"] as const) {
      const files = layers.map(({ name }) => `${object}-${name}-${theme}-${size}.webp`);
      files.forEach((f) => expected.add(f));
      const missing = files.filter((f) => !existsSync(join(DIR, f)));
      check(`${object} ${theme}-${size} has all ${files.length} layers`, missing.length === 0, missing.join(", "));
      if (missing.length) continue;
      const kb = Math.round(files.reduce((sum, f) => sum + statSync(join(DIR, f)).size, 0) / 1024); // as the pack rounds
      check(`${object} ${theme}-${size} is ${kb} KB, within ${BUDGET_KB[size]}`, kb <= BUDGET_KB[size]);
    }
  }
}

console.log("no stray images");
const stray = readdirSync(DIR).filter((f) => !expected.has(f));
check("public/brand/art holds only manifest layers", stray.length === 0, stray.join(", "));

console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);

/**
 * The solar system art (public/brand/solar-system) is all there and light enough for an empty
 * card. Pure: no database, no network.
 * Run: npx tsx scripts/smoke-solar-system.ts
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const DIR = join("public", "brand", "solar-system");
const NAMES = ["sun", "earth", "moon", "mars", "jupiter", "saturn", "saturn-ring", "neptune"];

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
    failures++;
  }
}

const files = existsSync(DIR) ? readdirSync(DIR).sort() : [];
check("exactly the eight images", files.join() === NAMES.map((n) => `${n}.webp`).sort().join(), files.join(", "));
const kb = files.reduce((sum, f) => sum + statSync(join(DIR, f)).size, 0) / 1024;
check(`images total ${kb.toFixed(1)} KB, within 60`, kb > 0 && kb <= 60);

console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);

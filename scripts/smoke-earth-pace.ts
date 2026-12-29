/**
 * How sharp the Earth is drawn while it turns: softer on a machine that can't keep up, and sharp
 * again on one that only stumbled. It must not flicker between the two.
 *
 * Run: npx tsx scripts/smoke-earth-pace.ts
 */
import { pacer } from "../src/lib/earth/pace";

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${!ok && detail !== "" ? ` (${JSON.stringify(detail)})` : ""}`);
  if (!ok) failures++;
}
/** A minute and a half of turning, on a machine whose frames take `cost(sharpness)` ms. */
function turn(cost: (soft: number, frame: number) => number) {
  const pace = pacer();
  let [changes, was, least] = [0, pace.soft, pace.soft];
  for (let i = 0; i < 5400; i++) {
    pace.frame(cost(pace.soft, i));
    if (pace.soft !== was) changes++;
    [was, least] = [pace.soft, Math.min(least, pace.soft)];
  }
  return { soft: pace.soft, changes, least };
}

const quick = turn(() => 16.7);
check("a machine that keeps up stays sharp", quick.soft === 1 && quick.changes === 0, quick);
const hiccups = turn((_, i) => (i % 300 === 299 ? 90 : 16.7));
check("a stumble now and then costs nothing", hiccups.least === 1, hiccups);
const once = turn((_, i) => (i < 40 ? 45 : 16.7));
check("a slow start is softer", once.least < 0.8, once);
check("and is forgotten once it keeps up", once.soft === 1, once);
const weak = turn((soft) => Math.max(16.7, 60 * soft * soft));
check("a machine that can't keep up settles on softer", weak.soft <= 0.76 && weak.soft >= 0.3, weak);
check("without flickering between the two", weak.changes < 16, weak);
const hopeless = turn(() => 60);
check("it never goes softer than a third", hopeless.least >= 0.3, hopeless);
check("and stops trying", hopeless.changes <= 5, hopeless);

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAs sharp as the machine allows.");
process.exit(0);

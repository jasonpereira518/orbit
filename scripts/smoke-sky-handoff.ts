/**
 * The sky that carries over from one page to the next (docs/superpowers/specs/
 * 2026-12-22-sign-in-glide-design.md): a note is used once, by the very next page, and a
 * solar system starts its glide exactly where the last one stood.
 *
 * Pure: no database, no browser. Run: npx tsx scripts/smoke-sky-handoff.ts
 */
import { createHandoff, glideStart, HANDOFF_FRESH_MS, onScreen } from "../src/lib/sky-handoff";

let failures = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail === undefined ? "" : `\n       ${JSON.stringify(detail)}`}`);
  }
}

console.log("A note between two pages");
const note = createHandoff<string>();
check("nothing was left, nothing is taken", note.take(0) === null);
note.leave("sky", 1_000);
check("the next page takes it", note.take(1_016) === "sky");
check("it is taken only once", note.take(1_017) === null);
note.leave("sky", 2_000);
check("a slow page still gets it", note.take(2_000 + HANDOFF_FRESH_MS - 1) === "sky");
note.leave("sky", 5_000);
check("an old one is not used", note.take(5_000 + HANDOFF_FRESH_MS) === null);
note.leave("first", 9_000);
note.leave("second", 9_001);
check("the latest one wins", note.take(9_002) === "second");
const other = createHandoff<string>();
note.leave("planets", 10_000);
check("planets and stars do not mix", other.take(10_001) === null);

console.log("\nWhere the glide starts");
const landing = { x: 1016, y: 453, width: 560 };
const signIn = { x: 424, y: 451, width: 560 };
check("right to left", glideStart(landing, signIn) === "translate(592px, 2px) scale(1)", glideStart(landing, signIn));
check("and back", glideStart(signIn, landing) === "translate(-592px, -2px) scale(1)", glideStart(signIn, landing));
check("at the size it was", glideStart({ x: 100, y: 100, width: 280 }, { x: 100, y: 100, width: 560 }).endsWith("scale(0.5)"));
check("nowhere to go when there is no box", glideStart(landing, { x: 0, y: 0, width: 0 }) === "none");

console.log("\nWhat counts as on screen");
const screen = { width: 1440, height: 900 };
check("in the middle", onScreen({ left: 736, right: 1296, top: 173, bottom: 733 }, screen));
check("half scrolled away", onScreen({ left: 736, right: 1296, top: -300, bottom: 260 }, screen));
check("scrolled past", !onScreen({ left: 736, right: 1296, top: -4200, bottom: -3640 }, screen));
check("below the fold", !onScreen({ left: 736, right: 1296, top: 900, bottom: 1460 }, screen));
check("not drawn", !onScreen({ left: 0, right: 0, top: 0, bottom: 0 }, screen));

if (failures) {
  console.error(`\nFAILED: ${failures} check(s).`);
  process.exit(1);
}
console.log("\nThe sky carries over.");
process.exit(0);

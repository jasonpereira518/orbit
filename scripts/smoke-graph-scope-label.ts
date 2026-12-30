/**
 * The constellation's scope switch words itself from the counts, and either view can be
 * capped at the draw limit. It must never say "all 20,000" over a chart that draws 5,000.
 *
 * Pure. Run: npx tsx scripts/smoke-graph-scope-label.ts
 */
import { scopeToggleLabel } from "../src/lib/graph/scope-signal";

let failures = 0;
function expectLabel(label: string, got: string, want: string) {
  const ok = got === want;
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${ok ? "" : `\n        got:  ${got}\n        want: ${want}`}`);
  if (!ok) failures++;
}

const base = { loading: false, limit: 5000 };

console.log("Under the cap (unchanged wording)");
expectLabel("engaged", scopeToggleLabel({ ...base, scope: "engaged", shown: 300, total: 1200 }),
  "Showing 300 of 1,200 — the people you have engaged with. Show all 1,200 connections.");
expectLabel("show all", scopeToggleLabel({ ...base, scope: "all", shown: 300, total: 1200 }),
  "Showing all 1,200 connections. Show only the people you have engaged with.");
expectLabel("loading", scopeToggleLabel({ ...base, loading: true, scope: "engaged", shown: 300, total: 1200 }),
  "Loading all 1,200 connections…");

console.log("Everyone is past the cap, the engaged set is not");
expectLabel("engaged", scopeToggleLabel({ ...base, scope: "engaged", shown: 3000, total: 20000 }),
  "Showing 3,000 of 20,000 — the people you have engaged with. Show your closest 5,000 of all 20,000 connections.");
expectLabel("show all", scopeToggleLabel({ ...base, scope: "all", shown: 3000, total: 20000 }),
  "Showing your closest 5,000 of all 20,000 connections. Show only the people you have engaged with.");
expectLabel("loading", scopeToggleLabel({ ...base, loading: true, scope: "engaged", shown: 3000, total: 20000 }),
  "Loading your closest 5,000 of 20,000 connections…");

console.log("Both past the cap");
expectLabel("engaged", scopeToggleLabel({ ...base, scope: "engaged", shown: 12000, total: 20000 }),
  "Showing your closest 5,000 of the 12,000 people you have engaged with. Show your closest 5,000 of all 20,000 connections.");

console.log("Exactly at the cap is not capped");
expectLabel("show all", scopeToggleLabel({ ...base, scope: "all", shown: 10, total: 5000 }),
  "Showing all 5,000 connections. Show only the people you have engaged with.");

if (failures) {
  console.error(`\n${failures} label check(s) failed`);
  process.exit(1);
}
console.log("\nScope label checks passed.");

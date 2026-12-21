/**
 * The shared full-width progress bar, and the in-page surfaces that use it. Pure tier.
 *
 * Pins: a value only when one is known, a sliding segment that stops under reduced motion,
 * the job's color on the import panel, and Capture's reading screen moving without a number.
 *
 * Run: npx tsx scripts/smoke-wide-progress-bar.ts
 */
import "./lib/css-modules-stub";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WideProgressBar } from "../src/components/jobs/wide-progress-bar";
import { ImportProgress } from "../src/components/imports/import-utils";
import { ExtractingStage } from "../src/components/capture/extracting-stage";
import { readFileSync } from "node:fs";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const bar = (props: Partial<React.ComponentProps<typeof WideProgressBar>>) =>
  renderToStaticMarkup(React.createElement(WideProgressBar, { pct: null, tone: "primary", label: "Importing", ...props }));

const known = bar({ pct: 49, tone: "gold" });
check("a known value is a progressbar at 49", known.includes('role="progressbar"') && known.includes('aria-valuenow="49"'));
check("the fill is as wide as the value", known.includes("width:49%"));
check("the fill takes the tone", known.includes("bg-gold"));
check("the fill eases, and holds still under reduced motion", known.includes("motion-reduce:transition-none"));
check("a value over 100 clamps", bar({ pct: 130 }).includes('aria-valuenow="100"'));

const unknown = bar({ pct: null, tone: "scan" });
check("no value: a sliding segment", unknown.includes("job-bar-slide"));
check("no value: the slide stops under reduced motion", unknown.includes("motion-reduce:animate-none"));
check("no value: no made-up number", !unknown.includes("aria-valuenow"));
check("no value: still the job's tone", unknown.includes("bg-import-scan"));

check("on the night sky: a light track", bar({ pct: 20, tone: "gold", onDark: true }).includes("bg-white/10"));

const calendar = renderToStaticMarkup(
  React.createElement(ImportProgress, { done: 3, total: 10, label: "events", startedAt: Date.now() - 5000, kind: "calendar" })
);
check("the import panel wears the job's color", calendar.includes("bg-import-calendar"));
check("the import panel keeps one progressbar", (calendar.match(/role="progressbar"/g) ?? []).length === 1);
const noKind = renderToStaticMarkup(
  React.createElement(ImportProgress, { done: 3, total: 10, label: "connections", startedAt: Date.now() - 5000 })
);
check("an import with no kind reads as a contact import", noKind.includes("bg-import-connections"));

const estimating = renderToStaticMarkup(
  React.createElement(ImportProgress, { done: 0, total: 10, label: "connections", startedAt: Date.now(), kind: "connections" })
);
check("an import still estimating moves rather than sitting empty", estimating.includes("job-bar-slide") && !estimating.includes("aria-valuenow"));

for (const file of [
  "src/components/imports/import-hub.tsx",
  "src/components/imports/import-queue-card.tsx",
  "src/components/imports/calendar-import-section.tsx",
  "src/components/settings/integrations-dialog.tsx",
]) {
  const src = readFileSync(file, "utf8");
  const calls = [...src.matchAll(/<ImportProgress\b[^>]*>/g)].map((m) => m[0]);
  check(`${file}: every import panel names its kind`, calls.length > 0 && calls.every((c) => /\bkind=/.test(c)), String(calls.length));
}

const graph = readFileSync("src/components/graph/network-graph.tsx", "utf8");
const graphPct = graph.match(/<WideProgressBar pct=\{([^}]*)\} tone="gold" label="Refreshing constellation"/)?.[1] ?? "";
check("the constellation refresh has no number before its total", /total > 0 \? progressPct : null/.test(graphPct), graphPct);

const reading = renderToStaticMarkup(React.createElement(ExtractingStage, { phase: "reading", meta: "notes.docx" }));
check("reading: the bar moves without a number", reading.includes("job-bar-slide") && !reading.includes("aria-valuenow"));
check("reading: in the notes color", reading.includes("bg-import-scan"));
const found = renderToStaticMarkup(React.createElement(ExtractingStage, { phase: "found", foundCount: 3 }));
check("found: no bar", !found.includes("job-bar-slide"));

if (failures) {
  console.error(`\n${failures} wide progress bar check(s) failed`);
  process.exit(1);
}
console.log("\nwide progress bar smoke tests passed");

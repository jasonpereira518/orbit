/**
 * The progress ring around a job's icon, and the job icons themselves. Pure tier.
 *
 * Pins: a percentage only when one is known (clamped to 0–100), an indeterminate arc that
 * stops under reduced motion, shared outcome colors, and decorative icons.
 *
 * Run: npx tsx scripts/smoke-progress-ring.ts
 */
import "./lib/css-modules-stub";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { ProgressRing } from "../src/components/jobs/progress-ring";
import { JobIcon } from "../src/components/jobs/job-icon";
import { NoteSourceMark } from "../src/components/capture/note-source-mark";
import type { JobIconKey } from "../src/lib/jobs/job-visual";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const icon = React.createElement("span", { "data-icon": "x" });
const ring = (props: Partial<Omit<React.ComponentProps<typeof ProgressRing>, "children">>) =>
  renderToStaticMarkup(
    React.createElement(ProgressRing, { pct: null, phase: "running", tone: "connections", label: "Importing", ...props }, icon)
  );

const counted = ring({ pct: 35 });
check("running with a count is a progressbar at 35", counted.includes('role="progressbar"') && counted.includes('aria-valuenow="35"'));
check("running with a count fills in the job's tone", counted.includes("stroke-import-connections"));
check("the fill eases and stops easing under reduced motion", counted.includes("motion-reduce:transition-none"));
check("the icon sits inside the ring", counted.includes('data-icon="x"'));

const over = ring({ pct: 140 });
check("a percentage over 100 clamps to 100", over.includes('aria-valuenow="100"'));
const under = ring({ pct: -5 });
check("a negative percentage clamps to 0", under.includes('aria-valuenow="0"'));

const unknown = ring({ pct: null });
check("no count: an arc that turns", unknown.includes("animate-spin"));
check("no count: the arc stops under reduced motion", unknown.includes("motion-reduce:animate-none"));
check("no count: no made-up value", !unknown.includes("aria-valuenow"));

const done = ring({ pct: 100, phase: "done" });
check("done: a gold ring", done.includes("stroke-gold"));
check("done: a check badge", done.includes("data-ring-check"));
check("done: not a running progressbar", !done.includes("animate-spin"));

const needsYou = ring({ pct: null, phase: "needs-you" });
check("needs you: gold too", needsYou.includes("stroke-gold") && needsYou.includes("data-ring-check"));

const failed = ring({ pct: 40, phase: "failed" });
check("failed: the destructive color", failed.includes("stroke-destructive"));
const stopped = ring({ pct: 40, phase: "stopped" });
check("stopped: grey, not red", stopped.includes("stroke-muted-foreground") && !stopped.includes("stroke-destructive"));

const keys: JobIconKey[] = [
  "linkedin",
  "google",
  "microsoft",
  "drive",
  "contacts-file",
  "messages",
  "mail",
  "calendar",
  "page",
  "people",
  "planet",
  "orbit",
];
for (const key of keys) {
  let html = "";
  try {
    html = renderToStaticMarkup(React.createElement(JobIcon, { icon: key, className: "size-4" }));
  } catch (err) {
    html = `threw: ${String(err)}`;
  }
  check(`icon ${key} renders, decorative`, html.length > 0 && !html.startsWith("threw") && html.includes('aria-hidden'), html.slice(0, 80));
}

// Drive's own triangle, drawn here. Looking it up by domain returns Google's "G" instead.
const drive = renderToStaticMarkup(React.createElement(JobIcon, { icon: "drive" }));
check("Drive wears its own logo, not a looked-up favicon", drive.includes('data-mark="drive"') && !drive.includes("/api/logos/"));

const driveNote = renderToStaticMarkup(React.createElement(NoteSourceMark, { source: "drive", className: "size-4" }));
check(
  "notes from Drive wear the same logo on Capture and Meetings",
  driveNote.includes('data-mark="drive"') && !driveNote.includes("/api/logos/") && driveNote.includes("size-4")
);

for (const file of ["src/components/capture/drive-capture-button.tsx", "src/components/imports/import-hub.tsx"]) {
  const src = readFileSync(file, "utf8");
  check(`${file}: the Google Drive button wears the logo`, src.includes("<DriveMark") && !src.includes("<HardDrive"));
}

if (failures) {
  console.error(`\n${failures} progress-ring check(s) failed`);
  process.exit(1);
}
console.log("\nprogress ring smoke tests passed");

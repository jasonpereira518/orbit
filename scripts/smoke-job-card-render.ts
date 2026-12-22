/**
 * The shared job card, rendered in both densities. Pure tier: no database.
 *
 * Pins: the ring never fakes a value for an unknown total, wears the job's color, ends gold,
 * red or grey; a long title truncates with Stop still reachable, and the corner caps at three.
 *
 * Run: npx tsx scripts/smoke-job-card-render.ts
 */
import "./lib/css-modules-stub";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { JobCard, MoreInBell, bellJobs, cornerJobs } from "../src/components/jobs/job-card";
import type { JobView } from "../src/lib/jobs/job-view";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const running: JobView = {
  id: "job-1",
  kind: "client",
  title: "Importing contacts",
  phase: "running",
  counts: { done: 2, total: 50 },
  startedAt: "2026-12-20T10:00:00.000Z",
  canStop: true,
  canUndo: false,
  inCorner: true,
  inBell: true,
  attended: true,
};

function j(n: number, over: Partial<JobView> = {}): JobView {
  return {
    ...running,
    id: `job-${n}`,
    startedAt: new Date(Date.UTC(2026, 11, 20, 10, n)).toISOString(),
    ...over,
  };
}

const densities = ["corner", "bell"] as const;
function html(job: JobView, density: "corner" | "bell") {
  return renderToStaticMarkup(React.createElement(JobCard, { job, density }));
}

for (const d of densities) {
  console.log(`Density: ${d}`);
  const unknown = html({ ...running, counts: undefined, detail: "2 people so far" }, d);
  check("unknown total: the ring turns", unknown.includes("animate-spin"));
  check("unknown total: no made-up value", !unknown.includes("aria-valuenow"));
  check("unknown total: no pulsing placeholder", !unknown.includes("animate-pulse"));
  check("unknown total: says what it is doing", unknown.includes("2 people so far"));
  const zero = html({ ...running, counts: { done: 0, total: 50 } }, d);
  check("known total at 0: an empty ring", zero.includes('role="progressbar"') && zero.includes('aria-valuenow="0"'));
  check("known total at 0: 0 of 50", zero.includes("0 of 50"));
  const counted = html({ ...running, counts: { done: 120, total: 340 } }, d);
  check("counted: one progressbar, the ring", (counted.match(/role="progressbar"/g) ?? []).length === 1);
  check("counted: no linear bar", !counted.includes("h-2 overflow-hidden"));
  check("counted: one status line with count and percent", counted.includes("120 of 340 · 35%"));
  const calendar = html({ ...running, sourceKind: "calendar-import" }, d);
  check("the ring wears the job's color", calendar.includes("stroke-import-calendar"));
  const unknownKind = html({ ...running, sourceKind: "k" }, d);
  check("an unknown job wears primary", unknownKind.includes("stroke-primary"));
  const stopped = html({ ...running, phase: "stopped", title: "Stopped" }, d);
  check(
    "stopped is grey, not red",
    stopped.includes("stroke-muted-foreground") && !stopped.includes("stroke-destructive"),
  );
  const failed = html({ ...running, phase: "failed", title: "Couldn’t finish importing" }, d);
  check("failed is red", failed.includes("stroke-destructive"));
  const finishedRing = html({ ...running, phase: "done", title: "All set" }, d);
  check("done ends gold with a check", finishedRing.includes("stroke-gold") && finishedRing.includes("data-ring-check"));
  const finishedDetail = html(
    { ...running, phase: "done", counts: undefined, detail: "48 contacts imported" },
    d,
  );
  check("finished job with unknown total keeps its detail", finishedDetail.includes("48 contacts imported"));
  const long = html({ ...running, title: "x".repeat(120) }, d);
  check("long title truncates", long.includes("truncate"));
  check("stop stays reachable", long.includes("Stop "));
  const done = html({ ...running, phase: "done", title: "All set" }, d);
  check("finished job offers Dismiss, not Stop", done.includes("Dismiss ") && !done.includes("Stop "));
  const linked = html({ ...running, phase: "done", title: "Saved", href: "/capture?job=x" }, d);
  check("a done job with an href links its headline", /<a [^>]*href="\/capture\?job=x"[^>]*>Saved<\/a>/.test(linked));
  // The corner plays the entrance once, when a card lands; the bell re-mounts its rows on
  // every open, so an entrance there would replay each time.
  const entrance = d === "corner";
  check(
    `a finished headline ${entrance ? "plays" : "does not replay"} its entrance`,
    done.includes("action-done-in") === entrance,
  );
}

console.log("The corner");
const many = cornerJobs([j(1), j(2), j(3), j(4), j(5, { inCorner: false })], "/contacts");
check("corner caps at 3, hidden ones excluded from more", many.shown.length === 3 && many.more === 1);
const onCapture = cornerJobs([j(1, { id: "capture-extract-abc" }), j(2)], "/capture");
check(
  "capture job hidden on /capture",
  onCapture.shown.length === 1 && onCapture.shown[0].id !== "capture-extract-abc",
);
const elsewhere = cornerJobs([j(1, { id: "capture-extract-abc" }), j(2)], "/contacts");
check("capture job shown elsewhere", elsewhere.shown.length === 2);
const scan = cornerJobs([j(1, { id: "capture-ingest-123" }), j(2)], "/capture");
check("a scan on /capture is the page's to show", scan.shown.length === 1 && scan.shown[0].id === "job-2");
check(
  "a scan shown elsewhere",
  cornerJobs([j(1, { id: "capture-ingest-123" }), j(2)], "/contacts").shown.length === 2,
);
const more = renderToStaticMarkup(React.createElement(MoreInBell, { count: 2 }));
check(
  "“N more in the bell” is a right-aligned pill",
  more.includes("2 more in the bell") &&
    ["self-end", "rounded-full", "bg-card/95", "border-border/70", "px-2.5", "py-1", "shadow-sm"].every((c) =>
      more.includes(c),
    ),
  more,
);
const order = cornerJobs([j(1, { phase: "done" }), j(2), j(3, { phase: "done" })], "/");
check(
  "running first, then newest",
  order.shown[0].id === "job-2" && order.shown[1].id === "job-3",
);

console.log("The bell");
const bell = bellJobs([j(1), j(2, { id: "capture-extract-abc", phase: "needs-you", inBell: false })]);
check(
  "lists only what inBell allows",
  bell.listed.length === 1 && bell.listed[0].id === "job-1",
  bell.listed.map((v) => v.id).join(", "),
);
check("heading is In progress while one runs", bell.title === "In progress", bell.title);
const settled = bellJobs([j(1, { phase: "done" }), j(2, { phase: "failed" }), j(3, { phase: "running", inBell: false })]);
check("heading is Recent when nothing listed runs", settled.title === "Recent", settled.title);
const panel = readFileSync("src/components/notifications/notifications-panel-body.tsx", "utf8");
check(
  "the bell's job headline closes the panel",
  /<JobCard[^>]*\bonOpen=\{onClose\}/.test(panel) || /<JobCard[^>]*\bonOpen=\{onNavigate\}/.test(panel),
);

if (failures) {
  console.error(`\n${failures} job card check${failures === 1 ? "" : "s"} failed`);
  process.exit(1);
}
console.log("\njob card render smoke tests passed");
process.exit(0);

/**
 * The shared job card, rendered in both densities. Pure tier: no database.
 *
 * Pins: no fake bar for an unknown total, a stopped job reads grey not red, a long title
 * truncates with Stop still reachable, and the corner caps at three.
 *
 * Run: npx tsx scripts/smoke-job-card-render.ts
 */
import "./lib/css-modules-stub";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JobCard, JobStatusIcon, bellJobs, cornerJobs } from "../src/components/jobs/job-card";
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
  check("unknown total: no progressbar", !unknown.includes('role="progressbar"'));
  check("unknown total: no pulsing placeholder", !unknown.includes("animate-pulse"));
  check("unknown total: says what it is doing", unknown.includes("2 people so far"));
  const zero = html({ ...running, counts: { done: 0, total: 50 } }, d);
  check(
    "known total at 0: empty bar shown",
    zero.includes('role="progressbar"') && zero.includes('aria-valuenow="0"'),
  );
  check("known total at 0: 0 of 50", zero.includes("0 of 50"));
  // The icon is rendered by each row beside the card, so render both, as the rows do.
  const withIcon = (job: JobView) =>
    renderToStaticMarkup(
      React.createElement(
        "div",
        null,
        React.createElement(JobStatusIcon, { phase: job.phase, density: d }),
        React.createElement(JobCard, { job, density: d }),
      ),
    );
  const stopped = withIcon({ ...running, phase: "stopped", title: "Stopped" });
  check(
    "stopped is grey, not red",
    stopped.includes("text-muted-foreground") && !stopped.includes("text-destructive"),
  );
  const failed = withIcon({ ...running, phase: "failed", title: "Couldn’t finish importing" });
  check("failed is red", failed.includes("text-destructive"));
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

if (failures) {
  console.error(`\n${failures} job card check${failures === 1 ? "" : "s"} failed`);
  process.exit(1);
}
console.log("\njob card render smoke tests passed");
process.exit(0);

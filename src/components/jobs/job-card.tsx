"use client";

import Link from "next/link";
import { CheckCircle2, Loader2, X, XCircle } from "lucide-react";
import { SuccessCheck } from "@/components/motion/success-check";
import { Button } from "@/components/ui/button";
import { RowBubble } from "@/components/notifications/row-bubble";
import { cn } from "@/lib/utils";
import { countsLine, type JobPhase } from "@/lib/jobs/job-copy";
import type { JobView } from "@/lib/jobs/job-view";
import { jobVisualFor } from "@/lib/jobs/job-visual";
import { JobIcon } from "@/components/jobs/job-icon";
import { ProgressRing } from "@/components/jobs/progress-ring";

// The list rules live apart from the cards, so the shell can use them without loading these.
export { CORNER_MAX, CORNER_MAX_PHONE, bellJobs, cornerJobs } from "@/lib/jobs/job-lists";

/** The corner's last row when it holds more than `CORNER_MAX`: a pill pointing to the bell. */
export function MoreInBell({ count }: { count: number }) {
  return (
    <p className="self-end rounded-full border border-border/70 bg-card/95 px-2.5 py-1 text-xs text-muted-foreground shadow-sm">
      {count} more in the bell
    </p>
  );
}

export function JobStatusIcon({
  phase,
  size = "sm",
  density = "corner",
}: {
  phase: JobPhase;
  size?: "sm" | "md";
  density?: "corner" | "bell";
}) {
  const box = size === "md" ? "size-5" : "size-4";
  // The swap plays where a card lands and stays mounted, the corner. The bell re-mounts its
  // rows on every open, so there it would replay each time.
  const swap = density === "corner" && "recorder-swap";
  if (phase === "running") return <Loader2 className={cn(box, "animate-spin text-primary")} />;
  if (phase === "failed") return <XCircle className={cn(box, swap, "text-destructive")} />;
  if (phase === "stopped") {
    return <XCircle className={cn(box, swap, "text-muted-foreground")} />;
  }
  return density === "bell" ? (
    <CheckCircle2 className={cn(box, "text-primary")} />
  ) : (
    <SuccessCheck className={box} />
  );
}

function pctOf(job: JobView): number | null {
  const total = job.counts?.total;
  if (!total) return null;
  return Math.min(100, Math.round((job.counts!.done / total) * 100));
}

export function JobCard({
  job,
  density,
  etaLabel,
  onStop,
  onDismiss,
  onOpen,
}: {
  job: JobView;
  density: "corner" | "bell";
  etaLabel?: string | null;
  onStop?: () => void;
  onDismiss?: () => void;
  onOpen?: () => void;
}) {
  const running = job.phase === "running";
  const pct = pctOf(job);
  const known = job.counts?.total ? job.counts : null;

  // One status line: the count while it runs, otherwise what it is doing or how it ended.
  const statusLine =
    running && known
      ? [countsLine(known.done, known.total), `${pct}%`, etaLabel].filter(Boolean).join(" · ")
      : (job.detail ?? (running ? job.step?.label : null) ?? null);

  const linked = !!job.href && (job.phase === "needs-you" || job.phase === "done");
  const headlineClass = cn(
    "block truncate text-sm font-medium text-ink",
    // Corner only, as with the icon's swap: the bell would replay it on every open.
    !running && density === "corner" && "action-done-in",
    linked && "hover:underline"
  );
  const headline = linked ? (
    <Link key={job.phase} href={job.href!} onClick={onOpen} className={headlineClass}>
      {job.title}
    </Link>
  ) : (
    <p key={job.phase} className={headlineClass}>
      {job.title}
    </p>
  );

  const visual = jobVisualFor(job.sourceKind ?? "");
  const ring = (
    <ProgressRing
      pct={pct}
      phase={job.phase}
      tone={visual.tone}
      label={`${job.title} progress`}
      size={density === "corner" ? 38 : 34}
    >
      <JobIcon icon={visual.icon} className="size-full" />
    </ProgressRing>
  );

  const body = (
    <>
      {headline}
      {statusLine ? (
        <p className="mt-0.5 truncate text-xs tabular-nums text-muted-foreground">{statusLine}</p>
      ) : null}
    </>
  );

  const action =
    running && job.canStop ? (
      <Button
        type="button"
        variant="ghost"
        size={density === "corner" ? "icon-sm" : "sm"}
        className={cn(
          "shrink-0 text-muted-foreground hover:text-foreground",
          density === "bell" && "h-6 px-2 text-xs"
        )}
        disabled={job.stopping}
        onClick={onStop}
        aria-label={`Stop ${job.title}`}
        title="Stop"
      >
        {density === "corner" ? <X className="size-3.5" /> : "Stop"}
      </Button>
    ) : !running ? (
      <Button
        type="button"
        variant="ghost"
        size={density === "corner" ? "icon-sm" : "icon"}
        className={cn(
          "shrink-0 text-muted-foreground hover:text-foreground",
          density === "bell" && "size-7"
        )}
        onClick={onDismiss}
        aria-label={`Dismiss ${job.title}`}
        title="Dismiss"
      >
        <X className={density === "corner" ? "size-3.5" : "h-3.5 w-3.5"} />
      </Button>
    ) : null;

  return (
    <>
      {ring}
      {density === "bell" ? (
        <RowBubble
          lines={[job.title, job.detail ?? ""]}
          render={<div className="min-w-0 flex-1" />}
        >
          {body}
        </RowBubble>
      ) : (
        <div className="min-w-0 flex-1">{body}</div>
      )}
      {action}
    </>
  );
}

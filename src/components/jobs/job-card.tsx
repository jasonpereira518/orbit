"use client";

import Link from "next/link";
import { CheckCircle2, Loader2, X, XCircle } from "lucide-react";
import { SuccessCheck } from "@/components/motion/success-check";
import { Button } from "@/components/ui/button";
import { RowBubble } from "@/components/notifications/row-bubble";
import { cn } from "@/lib/utils";
import { countsLine, type JobPhase } from "@/lib/jobs/job-copy";
import type { JobView } from "@/lib/jobs/job-view";

/** The corner never stacks more than this many cards; the rest wait in the bell. */
export const CORNER_MAX = 3;

/**
 * Which jobs the corner shows, and how many more are waiting in the bell.
 * Running first, then newest. A capture job, or a scan being transcribed into the notes
 * box, is hidden while the capture page is open, because that page already shows it.
 */
export function cornerJobs(
  jobs: JobView[],
  pathname: string
): { shown: JobView[]; more: number } {
  const onCapture = pathname.startsWith("/capture");
  const visible = jobs
    .filter((j) => j.inCorner)
    .filter(
      (j) =>
        !(
          onCapture &&
          (j.id.startsWith("capture-extract-") ||
            j.id.startsWith("capture-save-") ||
            j.id.startsWith("capture-ingest-"))
        )
    )
    .sort((a, b) => {
      const ar = a.phase === "running" ? 0 : 1;
      const br = b.phase === "running" ? 0 : 1;
      if (ar !== br) return ar - br;
      return new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime();
    });
  return { shown: visible.slice(0, CORNER_MAX), more: Math.max(0, visible.length - CORNER_MAX) };
}

/**
 * Which jobs the bell lists, the ones `inBell` allows in the store's order, and the
 * heading over them: "In progress" while any of them runs, "Recent" once none does.
 */
export function bellJobs(jobs: JobView[]): { listed: JobView[]; title: "In progress" | "Recent" } {
  const listed = jobs.filter((j) => j.inBell);
  return { listed, title: listed.some((j) => j.phase === "running") ? "In progress" : "Recent" };
}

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

/**
 * A determinate bar, only when the total is known. With no total there is no bar at all:
 * a made-up fraction would say more than we know. `keep` holds it on screen for the fold
 * after a job ends.
 */
export function JobBar({
  job,
  label,
  keep = false,
}: {
  job: JobView;
  label: string;
  keep?: boolean;
}) {
  if (job.phase !== "running" && !keep) return null;
  const pct = pctOf(job);
  if (pct === null) return null;
  return (
    <div
      className="h-2 overflow-hidden rounded-full bg-border/80"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <div
        className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

export function JobCard({
  job,
  density,
  etaLabel,
  foldProgress = false,
  onStop,
  onDismiss,
  onOpen,
}: {
  job: JobView;
  density: "corner" | "bell";
  etaLabel?: string | null;
  /** Corner only: keep the progress block mounted so it can fold away when the job ends. */
  foldProgress?: boolean;
  onStop?: () => void;
  onDismiss?: () => void;
  onOpen?: () => void;
}) {
  const running = job.phase === "running";
  const pct = pctOf(job);
  const known = job.counts?.total ? job.counts : null;

  const statusLine = known
    ? [countsLine(known.done, known.total), `${pct}%`, etaLabel].filter(Boolean).join(" · ")
    : (job.detail ?? job.step?.label ?? null);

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

  const showProgress = running || foldProgress;
  // The detail gets its own line unless the running status line is already saying it.
  const detailLine = job.detail && !(showProgress && job.detail === statusLine) ? job.detail : null;
  const progress = showProgress ? (
    <div
      className={cn("grid grid-rows-[1fr]", !running && "job-fold")}
      aria-hidden={running ? undefined : true}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="space-y-1 pt-1.5">
          <JobBar job={job} label={`${job.title} progress`} keep={!running} />
          {statusLine ? (
            <p className="text-xs tabular-nums text-muted-foreground">{statusLine}</p>
          ) : null}
        </div>
      </div>
    </div>
  ) : null;

  const body = (
    <>
      {headline}
      {progress}
      {detailLine ? (
        <p className="mt-0.5 truncate text-xs tabular-nums text-muted-foreground">{detailLine}</p>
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

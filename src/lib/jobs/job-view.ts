import type { BackgroundJob } from "@/lib/background-jobs";
import { jobHeadline, type JobPhase } from "@/lib/jobs/job-copy";

export type JobKind =
  | "capture"
  | "capture-group"
  | "import"
  | "radar"
  | "recruiter-scan"
  | "contacts-refresh"
  | "constellation-refresh"
  | "client";

/** The one shape every surface renders. Spec §1. */
export type JobView = {
  id: string;
  kind: JobKind;
  /** The background-job store's own `kind` ("calendar-import"), for the job's icon and color. */
  sourceKind?: string;
  title: string;
  phase: JobPhase;
  step?: { index: number; count: number; label: string };
  counts?: { done: number; total: number | null };
  detail?: string;
  etaSeconds?: number | null;
  startedAt: string;
  finishedAt?: string;
  href?: string;
  outcome?: { added: number; updated: number; followUps: number; planets: string[] };
  canStop: boolean;
  canUndo: boolean;
  stopping?: boolean;
  inCorner: boolean;
  inBell: boolean;
  attended: boolean;
};

function phaseOf(job: BackgroundJob): JobPhase {
  switch (job.status) {
    case "running":
      return "running";
    case "completed":
      return job.kind === "capture-extract" ? "needs-you" : "done";
    case "failed":
      return "failed";
    case "cancelled":
      return "stopped";
  }
}

/** Adapt an in-tab BackgroundJob to the shared JobView. */
export function fromBackgroundJob(job: BackgroundJob): JobView {
  const phase = phaseOf(job);
  return {
    id: job.id,
    kind: "client",
    sourceKind: job.kind,
    title: jobHeadline({
      label: job.label,
      phase,
      resultMessage: job.resultMessage,
      error: job.error,
      stopping: job.cancelling,
    }),
    phase,
    counts:
      job.done === 0 && job.total === 0
        ? undefined
        : { done: job.done, total: job.total > 0 ? job.total : null },
    detail:
      job.imported != null
        ? `${job.imported.toLocaleString()} ${job.importedLabel ?? "imported"}`
        : undefined,
    startedAt: new Date(job.startedAt).toISOString(),
    href: job.href,
    canStop: !!job.onCancel,
    canUndo: false,
    stopping: job.cancelling,
    inCorner: !job.hiddenFromWidget && !job.ephemeral,
    // A capture read and waiting on you, or one that couldn't be read, is already in the
    // bell as the server's "Waiting on you" row; a second row would say it twice.
    inBell: !(job.kind === "capture-extract" && job.status !== "running"),
    attended: true,
  };
}

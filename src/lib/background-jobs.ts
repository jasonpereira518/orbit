"use client";

import { useSyncExternalStore } from "react";
import { createExternalStore } from "@/lib/create-external-store";

export type BackgroundJobStatus = "running" | "completed" | "failed" | "cancelled";

export type BackgroundJob = {
  id: string;
  /** Stable category for icons/grouping, e.g. "connections-import", "avatar-backfill". */
  kind: string;
  /** Short human label, e.g. "Importing LinkedIn connections". */
  label: string;
  status: BackgroundJobStatus;
  /** Set both to 0 for an indeterminate (spinner-only) job. */
  done: number;
  total: number;
  startedAt: number;
  /**
   * Records actually written so far, when that differs from `done` (an import's `done`
   * counts source rows, including duplicates — this is what the user actually got). Omit
   * for jobs where the two are the same thing.
   */
  imported?: number;
  /** Caption for `imported`, e.g. "contacts imported". */
  importedLabel?: string;
  resultMessage?: string;
  error?: string;
  cancelling?: boolean;
  onCancel?: () => void;
  /** Swiped away from the bottom-right widget. It is still tracked, and still shown in
   * the notification center, for as long as it would have stayed in the corner. */
  hiddenFromWidget?: boolean;
  /** Where the job's card links to ("Open"). */
  href?: string;
  /** When it reached a terminal state (ms), set by `finishBackgroundJob`. */
  finishedAt?: number;
  /** Housekeeping that clears itself 6 s after finishing. Every other finished job stays:
   * a success until the person moves on (`retireSettledJobs`), anything else until it is
   * dismissed. */
  ephemeral?: boolean;
};

const AUTO_REMOVE_MS = 6000;

const jobs = new Map<string, BackgroundJob>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

let cachedList: BackgroundJob[] = [];

function recompute() {
  cachedList = Array.from(jobs.values()).sort((a, b) => b.startedAt - a.startedAt);
}

function emit() {
  recompute();
  store.emit();
}

function clearAutoRemove(id: string) {
  const timer = timers.get(id);
  if (timer != null) {
    clearTimeout(timer);
    timers.delete(id);
  }
}

/** Register a new running job. Returns the job id for convenience (same as job.id). */
export function startBackgroundJob(
  job: Omit<BackgroundJob, "status" | "done" | "total"> & {
    done?: number;
    total?: number;
  }
) {
  clearAutoRemove(job.id);
  jobs.set(job.id, {
    status: "running",
    done: job.done ?? 0,
    total: job.total ?? 0,
    ...job,
  });
  emit();
  return job.id;
}

/** Patch a running job's progress/label without changing its status. */
export function updateBackgroundJob(id: string, patch: Partial<BackgroundJob>) {
  const existing = jobs.get(id);
  if (!existing) return;
  jobs.set(id, { ...existing, ...patch });
  emit();
}

/** Move a job to a terminal state. A success stays until the person moves on
 * (`retireSettledJobs`), anything else until it is dismissed; only `ephemeral` jobs
 * auto-remove, after a short grace period. */
export function finishBackgroundJob(
  id: string,
  patch: Omit<Partial<BackgroundJob>, "status" | "finishedAt"> & {
    status: Exclude<BackgroundJobStatus, "running">;
  }
) {
  const existing = jobs.get(id);
  if (!existing) return;
  jobs.set(id, { ...existing, ...patch, cancelling: false, finishedAt: Date.now() });
  emit();

  clearAutoRemove(id);
  if (!jobs.get(id)?.ephemeral) return;
  timers.set(
    id,
    setTimeout(() => {
      timers.delete(id);
      dismissBackgroundJob(id);
    }, AUTO_REMOVE_MS)
  );
}

export function dismissBackgroundJob(id: string) {
  clearAutoRemove(id);
  if (!jobs.has(id)) return;
  jobs.delete(id);
  emit();
}

/**
 * The person moved on (`GlobalJobProgressBar` calls this on each route change, with the
 * time of the navigation): every success that finished before `now` leaves the corner and
 * the bell. One that finishes after it stays until the next navigation.
 *
 * Only successes. A failure or a stop stays until it is dismissed, a needs-you capture
 * (`capture-extract`) is retired by its own rules (`capture-job-cards.ts`), and an
 * `ephemeral` job keeps its own timer.
 */
export function retireSettledJobs(now: number) {
  let retired = false;
  for (const [id, job] of jobs) {
    if (job.status !== "completed" || job.kind === "capture-extract" || job.ephemeral) continue;
    if ((job.finishedAt ?? 0) >= now) continue;
    clearAutoRemove(id);
    jobs.delete(id);
    retired = true;
  }
  if (retired) emit();
}

/** Swipe-dismiss from the bottom-right widget only. The job keeps running (or stays in its
 * terminal state) and stays in the notification center for as long as it would have
 * stayed in the corner. */
export function hideBackgroundJobFromWidget(id: string) {
  updateBackgroundJob(id, { hiddenFromWidget: true });
}

export function getBackgroundJob(id: string) {
  return jobs.get(id) ?? null;
}

const EMPTY_JOBS: BackgroundJob[] = [];

const store = createExternalStore<BackgroundJob[]>({
  getSnapshot: () => cachedList,
  getServerSnapshot: () => EMPTY_JOBS,
});

/** All tracked jobs, newest first: running ones, and finished ones not yet retired or
 * dismissed. */
export function useBackgroundJobs(): BackgroundJob[] {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
}

export function useActiveBackgroundJobCount(): number {
  const list = useBackgroundJobs();
  return list.filter((job) => job.status === "running").length;
}

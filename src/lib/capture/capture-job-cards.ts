/**
 * What a capture's corner and bell cards should do when its job moves. `CaptureJobWatcher`
 * reads the job store and the cards, asks `captureCardOps`, and applies what comes back.
 *
 * Each capture has up to two cards: `capture-extract-<id>` while its notes are read (then
 * "N people ready to review", which is needs-you), and `capture-save-<id>` while it saves.
 *
 *   1. Saved: the save card finishes, and the extract card goes, because the person has
 *      reviewed. Saved on /capture, the save card also leaves the corner: the page shows
 *      the result, and the bell keeps it.
 *   2. The store was cleared (Stop, Start over): the previous job's running cards read
 *      "Stopped", and its needs-you card goes. It moved to another job: the previous job's
 *      cards leave quietly, because its server job keeps going.
 *   3. Try again: a card that is missing or not running starts again, which clears its old
 *      error and puts it back in the corner.
 *   4. Failed: only a card still running fails.
 *   5. Discarded: a running extract card reads "Capture cleared"; a needs-you one goes.
 *
 * A finished or stopped card is never rewritten into something it was not: a failure stays
 * until it is dismissed or tried again, and a done save stays until the person moves on.
 */
import {
  dismissBackgroundJob,
  finishBackgroundJob,
  getBackgroundJob,
  hideBackgroundJobFromWidget,
  startBackgroundJob,
  type BackgroundJobStatus,
} from "@/lib/background-jobs";
import type { CaptureJobView } from "@/lib/capture-jobs";
import { countDecisions } from "@/lib/capture/review-reducer";
import { STOPPED, couldnt } from "@/lib/jobs/job-copy";

export type CardOp =
  | { op: "start"; id: string; kind: "capture-extract" | "capture-save"; label: string; href: string }
  | { op: "finish"; id: string; status: "completed" | "failed" | "cancelled"; resultMessage?: string; error?: string }
  | { op: "dismiss"; id: string }
  | { op: "hide-from-corner"; id: string };

/** The statuses of one capture's two cards; absent when the card is not in the store. */
export type CaptureCardStatuses = { extract?: BackgroundJobStatus; save?: BackgroundJobStatus };

export const extractCardId = (jobId: string) => `capture-extract-${jobId}`;
export const saveCardId = (jobId: string) => `capture-save-${jobId}`;

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

export function captureCardOps(input: {
  /** The last job the watcher saw. */
  previous: { id: string; status: string } | null;
  /** Null when the store was cleared. */
  job: CaptureJobView | null;
  /** The current job's cards. */
  cards: CaptureCardStatuses;
  /**
   * The previous job's cards. A cleared store reads "Stopped"; a move to another job leaves
   * them quietly, because that job's server work keeps going.
   */
  previousCards: CaptureCardStatuses;
  onCapturePage: boolean;
}): CardOp[] {
  const { previous, job, cards, onCapturePage } = input;
  const ops: CardOp[] = [];

  // Rule 2: the previous job left the store without finishing here.
  if (previous && previous.id !== job?.id) {
    const before = input.previousCards;
    // Only a cleared store is a Stop. On a switch the server keeps working on the previous
    // job, so its cards leave quietly rather than claim something was stopped.
    const stopped = job === null;
    if (before.extract === "running") {
      if (stopped) {
        ops.push({ op: "finish", id: extractCardId(previous.id), status: "cancelled", resultMessage: STOPPED });
      } else {
        ops.push({ op: "dismiss", id: extractCardId(previous.id) });
      }
    } else if (before.extract === "completed") {
      ops.push({ op: "dismiss", id: extractCardId(previous.id) });
    }
    if (before.save === "running") {
      if (stopped) {
        ops.push({ op: "finish", id: saveCardId(previous.id), status: "cancelled", resultMessage: STOPPED });
      } else {
        ops.push({ op: "dismiss", id: saveCardId(previous.id) });
      }
    }
  }

  if (!job) return ops;
  if (previous?.id === job.id && previous.status === job.status) return ops;

  const extractId = extractCardId(job.id);
  const saveId = saveCardId(job.id);
  const href = `/capture?job=${job.id}`;

  switch (job.status) {
    case "queued":
    case "extracting":
      // Rule 3: a retry re-queues the same row, so a failed card starts again.
      if (cards.extract !== "running") {
        ops.push({ op: "start", id: extractId, kind: "capture-extract", label: "Reading your notes", href });
      }
      break;
    case "ready":
    case "reviewing":
      // "reviewing" too: the store can move past "ready" between two renders.
      if (cards.extract === "running") {
        const n = job.result?.items.length ?? 0;
        ops.push({
          op: "finish",
          id: extractId,
          status: "completed",
          resultMessage: n === 0 ? "Nothing to review — just dates" : `${plural(n, "person", "people")} ready to review`,
        });
      }
      break;
    case "saving":
      if (cards.save !== "running") {
        const { accepted } = countDecisions(job.result?.items ?? [], job.decisions);
        ops.push({
          op: "start",
          id: saveId,
          kind: "capture-save",
          label: accepted ? `Saving ${plural(accepted, "contact", "contacts")}` : "Saving your capture",
          href,
        });
      }
      break;
    case "saved": {
      // Rule 1.
      if (cards.save === "running") {
        const saved = job.result?.saved;
        ops.push({
          op: "finish",
          id: saveId,
          status: "completed",
          resultMessage: saved
            ? `Saved: ${saved.created} created, ${saved.updated} updated, ${plural(saved.remindersCreated, "reminder", "reminders")}`
            : "Saved",
        });
        if (onCapturePage) ops.push({ op: "hide-from-corner", id: saveId });
      }
      if (cards.extract) ops.push({ op: "dismiss", id: extractId });
      break;
    }
    case "failed":
      // Rule 4: a finished extract card ("N people ready to review") survives a later save
      // failure. The fallback is the capture page's own banner.
      if (cards.extract === "running") {
        ops.push({ op: "finish", id: extractId, status: "failed", error: job.error ?? couldnt("read your notes") });
      }
      if (cards.save === "running") {
        ops.push({ op: "finish", id: saveId, status: "failed", error: job.error ?? couldnt("save your capture") });
      }
      break;
    case "discarded":
      // Rule 5.
      if (cards.extract === "running") {
        ops.push({ op: "finish", id: extractId, status: "cancelled", resultMessage: "Capture cleared" });
      } else if (cards.extract === "completed") {
        ops.push({ op: "dismiss", id: extractId });
      }
      break;
    case "ingesting":
    case "transcribed":
    case "merged":
      // Before reading starts there is no card yet, and a merged part's review is its
      // combined row's.
      break;
  }
  return ops;
}

/** The store's current statuses for one capture's cards. */
export function captureCardStatuses(jobId: string): CaptureCardStatuses {
  return {
    extract: getBackgroundJob(extractCardId(jobId))?.status,
    save: getBackgroundJob(saveCardId(jobId))?.status,
  };
}

/** Apply `captureCardOps` to the in-tab job store. */
export function applyCaptureCardOps(ops: CardOp[]) {
  for (const o of ops) {
    switch (o.op) {
      case "start":
        // Replaces the whole entry: an old error, a finish time and a swipe-away all go.
        startBackgroundJob({ id: o.id, kind: o.kind, label: o.label, startedAt: Date.now(), done: 0, total: 0, href: o.href });
        break;
      case "finish":
        finishBackgroundJob(o.id, { status: o.status, resultMessage: o.resultMessage, error: o.error });
        break;
      case "dismiss":
        dismissBackgroundJob(o.id);
        break;
      case "hide-from-corner":
        hideBackgroundJobFromWidget(o.id);
        break;
    }
  }
}

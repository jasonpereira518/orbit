/**
 * The one vocabulary for job progress and status.
 * Spec: docs/superpowers/specs/2026-12-20-progress-status-design.md §3.
 *
 * Every job card, notification, toast and busy hint words a job's state through
 * here, so the same thing is never said two ways.
 *
 *   - Running: the present-tense label ("Importing contacts"), or "Stopping…" once
 *     a stop was asked for.
 *   - Needs you / done: the result message, falling back to the label.
 *   - Failed: say what did not happen, "Couldn’t finish importing contacts".
 *     Never "failed", never "Failed".
 *   - Stopped: "Stopped".
 *   - Never "— done" glued to a label, never "Didn’t finish", never "Parsing…".
 *   - Counts read "3 of 120", never "3/120".
 *
 * scripts/smoke-job-copy.ts scans call sites for the forbidden shapes.
 */

export type JobPhase = "running" | "needs-you" | "done" | "failed" | "stopped";

export const STOPPED = "Stopped";
export const STOPPING = "Stopping…";

/** "Couldn’t read your notes": `phrase` is the verb phrase without "Couldn’t". */
export function couldnt(phrase: string): string {
  return `Couldn’t ${phrase}`;
}

function lowerFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/** The one-line headline every job card shows. Never contains "failed" or "— done". */
export function jobHeadline(j: {
  label: string;
  phase: JobPhase;
  resultMessage?: string;
  error?: string;
  stopping?: boolean;
}): string {
  switch (j.phase) {
    case "running":
      return j.stopping ? STOPPING : j.label;
    case "needs-you":
    case "done":
      return j.resultMessage ?? j.label;
    case "failed":
      return j.error ?? couldnt("finish " + lowerFirst(j.label));
    case "stopped":
      return j.resultMessage ?? STOPPED;
  }
}

/** "3 of 120" for known totals, null when total is null/0. */
export function countsLine(done: number, total: number | null): string | null {
  if (!total) return null;
  return `${done.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`;
}

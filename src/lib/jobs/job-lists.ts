/**
 * Which jobs the corner and the bell list. Pure, and apart from the card components, so the
 * app shell can decide whether there is anything to show without loading the cards: they
 * are fetched only once a job exists (`corner-job-rows.tsx`).
 */
import type { JobView } from "@/lib/jobs/job-view";

/** The corner never stacks more than this many cards; the rest wait in the bell. */
export const CORNER_MAX = 3;
/** Below `md`: a phone has room for two before the cards cover what the page is for. */
export const CORNER_MAX_PHONE = 2;

/**
 * Which jobs the corner shows, and how many more are waiting in the bell.
 * Running first, then newest. A capture job, or a scan being transcribed into the notes
 * box, is hidden while the capture page is open, because that page already shows it.
 */
export function cornerJobs(
  jobs: JobView[],
  pathname: string,
  max: number = CORNER_MAX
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
  return { shown: visible.slice(0, max), more: Math.max(0, visible.length - max) };
}

/**
 * Which jobs the bell lists, the ones `inBell` allows in the store's order, and the
 * heading over them: "In progress" while any of them runs, "Recent" once none does.
 */
export function bellJobs(jobs: JobView[]): { listed: JobView[]; title: "In progress" | "Recent" } {
  const listed = jobs.filter((j) => j.inBell);
  return { listed, title: listed.some((j) => j.phase === "running") ? "In progress" : "Recent" };
}

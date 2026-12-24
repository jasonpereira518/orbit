"use client";

/**
 * Lives in the app shell, above the route template, so a capture that finishes while you
 * are on another page still lands in the notification center — and a save that lands
 * refreshes the contacts you are looking at.
 *
 * What each card does is decided by `captureCardOps` (`src/lib/capture/capture-job-cards.ts`);
 * this only reads the store and applies the answer.
 */
import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useCaptureJob } from "@/lib/capture/job-store";
import {
  applyCaptureCardOps,
  captureCardOps,
  captureCardStatuses,
} from "@/lib/capture/capture-job-cards";

export function CaptureJobWatcher() {
  const router = useRouter();
  const pathname = usePathname();
  const { job } = useCaptureJob();
  const seen = useRef<{ id: string; status: string } | null>(null);
  const onCapturePage = pathname.startsWith("/capture");

  useEffect(() => {
    const previous = seen.current;
    if (previous?.id === job?.id && previous?.status === job?.status) return;
    seen.current = job ? { id: job.id, status: job.status } : null;

    applyCaptureCardOps(
      captureCardOps({
        previous,
        job,
        cards: job ? captureCardStatuses(job.id) : {},
        previousCards: previous ? captureCardStatuses(previous.id) : {},
        onCapturePage,
      })
    );
    if (job?.status === "saved" && previous?.id === job.id && previous.status === "saving") router.refresh();
    // A walk off /capture re-runs this with the job unchanged, and the guard above makes it a
    // no-op: only a moving job changes a card.
  }, [job, router, onCapturePage]);

  return null;
}

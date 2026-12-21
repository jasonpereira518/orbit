"use client";

/**
 * The corner's job cards: swipeable rows, each a `JobCard` with its status icon, and the
 * "N more in the bell" pill. Split out of `GlobalJobProgressBar` and loaded only once a job
 * exists, so the cards, their icons and their copy stay out of every page's first load.
 */
import { useState } from "react";
import { AnimatePresence, motion, type PanInfo } from "motion/react";
import { DUR, EASE_HOUSE } from "@/lib/motion";
import { useEtaCountdown } from "@/lib/use-eta-countdown";
import { toast } from "@/lib/toast";
import { dismissBackgroundJob, hideBackgroundJobFromWidget, type BackgroundJob } from "@/lib/background-jobs";
import { fromBackgroundJob } from "@/lib/jobs/job-view";
import { JobCard, JobStatusIcon, MoreInBell } from "@/components/jobs/job-card";

export function CornerJobRows({ jobs, more }: { jobs: BackgroundJob[]; more: number }) {
  return (
    <>
      {/* A card dismissed with its X, or retired when the person moves on, leaves before the
          rest close up. */}
      <AnimatePresence>
        {jobs.map((job) => (
          <JobRow key={job.id} job={job} />
        ))}
      </AnimatePresence>
      {more > 0 && <MoreInBell count={more} />}
    </>
  );
}

// How far (px) or how fast (px/s) a swipe has to travel before it counts as
// a dismiss rather than a tap or an aborted drag.
const SWIPE_DISMISS_DISTANCE = 90;
const SWIPE_DISMISS_VELOCITY = 500;

function JobRow({ job }: { job: BackgroundJob }) {
  const view = fromBackgroundJob(job);
  const etaLabel = useJobEtaLabel(job);
  const [dismiss, setDismiss] = useState<{ exitX: number } | null>(null);
  // A card that was running when it appeared keeps its progress block to fold it away when
  // the job ends, rather than dropping it in one frame. One that arrives finished has none.
  const [mountedRunning] = useState(job.status === "running");

  function handleDragEnd(_event: unknown, info: PanInfo) {
    const past =
      Math.abs(info.offset.x) > SWIPE_DISMISS_DISTANCE ||
      Math.abs(info.velocity.x) > SWIPE_DISMISS_VELOCITY;
    if (!past) return;
    setDismiss({ exitX: info.offset.x >= 0 ? 320 : -320 });
  }

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 12, scale: 0.98 }}
      animate={
        dismiss
          ? { opacity: 0, x: dismiss.exitX }
          : { opacity: 1, y: 0, scale: 1, x: 0 }
      }
      transition={
        dismiss
          ? { duration: 0.22, ease: "easeIn" }
          : { layout: { duration: DUR.slow, ease: EASE_HOUSE } }
      }
      // The swipe already carried it off; anything else leaves through the right edge, ease-in.
      exit={dismiss ? undefined : { opacity: 0, x: 16, transition: { duration: DUR.fast, ease: "easeIn" } }}
      onAnimationComplete={() => {
        if (!dismiss) return;
        hideBackgroundJobFromWidget(job.id);
        toast.success("Moved to notifications");
      }}
      drag={dismiss ? false : "x"}
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.7}
      onDragEnd={handleDragEnd}
      style={{ touchAction: "pan-y" }}
      className="flex items-start gap-2.5 rounded-xl border border-border/70 bg-card/95 p-3 shadow-lg backdrop-blur-md active:cursor-grabbing"
    >
      <div className="mt-0.5 shrink-0">
        <JobStatusIcon phase={view.phase} density="corner" />
      </div>
      <JobCard
        job={view}
        density="corner"
        etaLabel={etaLabel}
        foldProgress={mountedRunning}
        onStop={job.onCancel}
        onDismiss={() => dismissBackgroundJob(job.id)}
        onOpen={() => dismissBackgroundJob(job.id)}
      />
    </motion.div>
  );
}

/** Estimated time remaining for a running job, formatted for display. Guaranteed to never
 * tick upward — see `useEtaCountdown`, which this and the in-page import progress card share
 * so there's exactly one countdown algorithm in the codebase. */
function useJobEtaLabel(job: BackgroundJob): string | null {
  return useEtaCountdown({
    active: job.status === "running" && job.total > 0 && job.done > 0 && job.done < job.total,
    done: job.done,
    total: job.total,
    startedAt: job.startedAt,
  });
}

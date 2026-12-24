"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, type PanInfo } from "motion/react";
import { Loader2, X, XCircle } from "lucide-react";
import { SuccessCheck } from "@/components/motion/success-check";
import { DUR, EASE_HOUSE } from "@/lib/motion";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useEtaCountdown } from "@/lib/use-eta-countdown";
import { toast } from "@/lib/toast";
import { useMeetingPrepCard } from "@/lib/use-meeting-prep-card";
import {
  useEventNoteCard,
  useMeetingNoteCard,
  useMeetingNudgeCard,
} from "@/components/jobs/job-stack-hooks";
import { useMeetingFlow } from "@/components/capture/meeting-session";

// Lazy-loaded: on almost every page load none of these cards are active, so keeping their UI,
// actions (`calendar-prep`) and helpers out of the shared shell chunk saves bytes on every route.
const MeetingNudgeCard = dynamic(
  () => import("@/components/capture/meeting-nudge").then((m) => m.MeetingNudgeCard),
  { ssr: false }
);
const MeetingWidget = dynamic(
  () => import("@/components/capture/meeting-widget").then((m) => m.MeetingWidget),
  { ssr: false }
);
const MeetingPrepCard = dynamic(
  () => import("@/components/calendar/meeting-prep-card").then((m) => m.MeetingPrepCard),
  { ssr: false }
);
const EventNoteCard = dynamic(
  () => import("@/components/calendar/meeting-note-card").then((m) => m.EventNoteCard),
  { ssr: false }
);
const MeetingNoteCard = dynamic(
  () => import("@/components/calendar/meeting-note-card").then((m) => m.MeetingNoteCard),
  { ssr: false }
);
import {
  dismissBackgroundJob,
  hideBackgroundJobFromWidget,
  useBackgroundJobs,
  type BackgroundJob,
} from "@/lib/background-jobs";

/**
 * Persistent, page-independent progress list for large imports/batches/
 * background tasks — mounted once in the app shell so it stays visible
 * across navigation. Mirrors the same jobs shown in the notification panel,
 * except avatar-backfill, which stays silent.
 */
export function GlobalJobProgressBar() {
  // avatar-backfill runs silently on every page load, unasked, and has no
  // progress display anywhere: photos simply appear. Jobs swiped away stay in
  // the store (and the notification center) but drop out of this widget.
  const jobs = useBackgroundJobs().filter(
    (job) => job.kind !== "avatar-backfill" && !job.hiddenFromWidget
  );
  const stackRef = useRef<HTMLDivElement | null>(null);
  // A meeting recording on another page lives in this same corner — see `MeetingWidget`.
  const showMeeting = useMeetingFlow()?.widgetVisible ?? false;
  // The offer to record a meeting that is about to start — see `MeetingNudgeCard`.
  const nudge = useMeetingNudgeCard();
  const showNudge = nudge !== null;
  // Fifteen minutes out, before the nudge's five: what to know about who is on it.
  const prep = useMeetingPrepCard();
  const showPrep = prep !== null;
  // After a meeting nobody recorded or wrote up: "How did it go?".
  const note = useMeetingNoteCard();
  // The morning after an event nobody has logged yet: "How was it?".
  const eventNote = useEventNoteCard();
  const showNote = note !== null || eventNote !== null;

  // Publish how much of the corner this widget occupies so the toast stack can
  // sit above it instead of painting over it. On <html>, because the toaster is
  // portalled to <body> and would never see a variable set on a wrapper here.
  //
  // Above the early return on purpose: the effect has to run on the render that
  // drops the widget too, or the reserved band would outlive the last job and
  // leave toasts floating in empty space.
  useEffect(() => {
    const root = document.documentElement;
    const el = stackRef.current;
    if (!el) {
      root.style.setProperty("--orbit-job-stack-height", "0px");
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      // Plus the gap a toast should keep off this widget's top edge.
      root.style.setProperty(
        "--orbit-job-stack-height",
        `${entry.contentRect.height + 8}px`
      );
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.setProperty("--orbit-job-stack-height", "0px");
    };
  }, [jobs.length, showMeeting, showNudge, showPrep, showNote]);

  if (jobs.length === 0 && !showMeeting && !showNudge && !showPrep && !showNote) return null;

  return (
    <div
      ref={stackRef}
      // Only the cards take presses: the column is as wide as its widest card could be, and a
      // folded note is a small pill at its right edge with the page showing beside it.
      className="pointer-events-none fixed bottom-(--orbit-stack-bottom) right-(--orbit-toast-right) z-40 flex transition-[right] duration-slow ease-house w-[min(20rem,calc(100vw-1.5rem))] flex-col gap-2 *:pointer-events-auto"
      role="status"
      aria-live="polite"
    >
      {eventNote && <EventNoteCard offer={eventNote} />}
      {note && <MeetingNoteCard offer={note} />}
      {prep && <MeetingPrepCard offer={prep} />}
      {nudge && <MeetingNudgeCard snap={nudge} />}
      {showMeeting && <MeetingWidget />}
      {/* A card dismissed with its X, or by the auto-remove, leaves before the rest close up. */}
      <AnimatePresence>
        {jobs.map((job) => (
          <JobRow key={job.id} job={job} />
        ))}
      </AnimatePresence>
    </div>
  );
}

// How far (px) or how fast (px/s) a swipe has to travel before it counts as
// a dismiss rather than a tap or an aborted drag.
const SWIPE_DISMISS_DISTANCE = 90;
const SWIPE_DISMISS_VELOCITY = 500;

function JobRow({ job }: { job: BackgroundJob }) {
  const determinate = job.total > 0;
  const pct = determinate ? Math.min(100, Math.round((job.done / job.total) * 100)) : null;
  const etaLabel = useJobEtaLabel(job);
  const [dismiss, setDismiss] = useState<{ exitX: number } | null>(null);
  // A card that was running when it appeared keeps its progress block to fold it away when
  // the job ends, rather than dropping it in one frame. One that arrives finished has none.
  const [mountedRunning] = useState(job.status === "running");
  const running = job.status === "running";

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
        {running ? (
          <Loader2 className="size-4 animate-spin text-primary" />
        ) : job.status === "completed" ? (
          <SuccessCheck />
        ) : job.status === "failed" ? (
          <XCircle className="recorder-swap size-4 text-destructive" />
        ) : (
          <XCircle className="recorder-swap size-4 text-muted-foreground" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <p
          key={job.status}
          className={cn("truncate text-sm font-medium text-ink", !running && "action-done-in")}
        >
          {job.status === "running"
            ? job.cancelling
              ? "Stopping…"
              : job.label
            : job.status === "completed"
              ? job.resultMessage || `${job.label} — done`
              : job.status === "failed"
                ? job.error || `${job.label} failed`
                : job.resultMessage || `${job.label} stopped`}
        </p>

        {(running || mountedRunning) && (
          <div
            className={cn("grid grid-rows-[1fr]", !running && "job-fold")}
            aria-hidden={running ? undefined : true}
          >
          <div className="min-h-0 overflow-hidden">
          <div className="space-y-1 pt-1.5">
            <div
              className="h-2 overflow-hidden rounded-full bg-border/80"
              role="progressbar"
              aria-label={`${job.label} progress`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={determinate ? pct! : undefined}
            >
              <div
                className={cn(
                  "h-full rounded-full bg-primary transition-[width] duration-300 ease-out",
                  !determinate && "w-1/3 animate-pulse"
                )}
                style={determinate ? { width: `${pct}%` } : undefined}
              />
            </div>
            <p className="text-xs tabular-nums text-muted-foreground">
              {determinate
                ? `${job.done.toLocaleString()} of ${job.total.toLocaleString()} · ${pct}%${etaLabel ? ` · ${etaLabel}` : ""}`
                : "Working…"}
            </p>
            {job.imported != null ? (
              <p className="text-xs tabular-nums text-muted-foreground">
                {job.imported.toLocaleString()} {job.importedLabel ?? "imported"}
              </p>
            ) : null}
          </div>
          </div>
          </div>
        )}
      </div>

      {running && job.onCancel ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          disabled={job.cancelling}
          onClick={job.onCancel}
          aria-label={`Stop ${job.label}`}
          title="Stop"
        >
          <X className="size-3.5" />
        </Button>
      ) : job.status !== "running" ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          onClick={() => dismissBackgroundJob(job.id)}
          aria-label={`Dismiss ${job.label}`}
          title="Dismiss"
        >
          <X className="size-3.5" />
        </Button>
      ) : null}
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

"use client";

import { useEffect, useRef } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { DUR_MS } from "@/lib/motion";
import { MeetingNudgeCard, useMeetingNudgeCard } from "@/components/capture/meeting-nudge";
import { MeetingWidget } from "@/components/capture/meeting-widget";
import { MeetingPrepCard, useMeetingPrepCard } from "@/components/calendar/meeting-prep-card";
import { EventNoteCard, MeetingNoteCard, useEventNoteCard, useMeetingNoteCard } from "@/components/calendar/meeting-note-card";
import { useMeetingFlow } from "@/components/capture/meeting-session";
import { retireSettledJobs, useBackgroundJobs } from "@/lib/background-jobs";
import { fromBackgroundJob } from "@/lib/jobs/job-view";
import { CORNER_MAX, CORNER_MAX_PHONE, cornerJobs } from "@/lib/jobs/job-lists";
import { useMediaQuery } from "@/lib/use-media-query";

// The cards load once a job exists: most visits have none, and the card code (icons, copy,
// the swipe) would otherwise sit in every page's first load.
const CornerJobRows = dynamic(
  () => import("@/components/jobs/corner-job-rows").then((m) => m.CornerJobRows),
  { ssr: false }
);

/** A card's layout move is `DUR.slow`; the page's reserve follows once it has landed. */
const STACK_SETTLE_MS = DUR_MS.slow + 80;
/** The longest a resizing stack keeps pages waiting for its settled height. */
const STACK_SETTLE_MAX_MS = 3 * STACK_SETTLE_MS;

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
  const pathname = usePathname();
  // A success stays until the person moves on: the next route change after it finished
  // takes it out of the corner and the bell (`retireSettledJobs`). The time is the
  // navigation's, so a job that finishes after it stays until the next one.
  const lastPathname = useRef(pathname);
  useEffect(() => {
    if (lastPathname.current === pathname) return;
    lastPathname.current = pathname;
    retireSettledJobs(Date.now());
  }, [pathname]);
  const all = useBackgroundJobs().filter((job) => job.kind !== "avatar-backfill");
  const byId = new Map(all.map((job) => [job.id, job]));
  // Two cards on a phone, three from `md`: the rest wait behind "N more in the bell".
  const isDesktop = useMediaQuery("(min-width: 48rem)");
  const { shown, more } = cornerJobs(all.map(fromBackgroundJob), pathname, isDesktop ? CORNER_MAX : CORNER_MAX_PHONE);
  const jobs = shown.flatMap((view) => {
    const job = byId.get(view.id);
    return job ? [job] : [];
  });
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
  //
  // Twice: live, for the toasts sitting right on top of it, and settled — a beat after the
  // last resize — for the room pages reserve below their content, so a card sliding in or
  // out does not re-lay the page out on every frame of its animation.
  useEffect(() => {
    const root = document.documentElement;
    const el = stackRef.current;
    if (!el) {
      root.style.setProperty("--orbit-job-stack-height", "0px");
      root.style.setProperty("--orbit-job-stack-settled", "0px");
      return;
    }
    let settle = 0;
    // When the first resize of the current burst came in, so a card that keeps resizing
    // (a recorder, a ticking timer) cannot hold the settled height back for good.
    let burstStart = 0;
    const observer = new ResizeObserver(([entry]) => {
      // Plus the gap a toast should keep off this widget's top edge.
      const height = `${entry.contentRect.height + 8}px`;
      root.style.setProperty("--orbit-job-stack-height", height);
      window.clearTimeout(settle);
      const now = performance.now();
      if (!burstStart) burstStart = now;
      const settleNow = () => {
        burstStart = 0;
        root.style.setProperty("--orbit-job-stack-settled", height);
      };
      if (now - burstStart >= STACK_SETTLE_MAX_MS) settleNow();
      else settle = window.setTimeout(settleNow, STACK_SETTLE_MS);
    });
    observer.observe(el);
    // Both heights are left as they are: this runs again whenever a job starts or ends, and
    // the observer of the next run republishes them straight away. Zeroing here dropped the
    // pages' reserve for a beat on every change, so a page scrolled to its end jumped. The
    // `!el` branch above and the unmount effect below clear them when the widget really goes.
    return () => {
      observer.disconnect();
      window.clearTimeout(settle);
    };
  }, [jobs.length, more, showMeeting, showNudge, showPrep, showNote]);

  useEffect(
    () => () => {
      const root = document.documentElement;
      root.style.setProperty("--orbit-job-stack-height", "0px");
      root.style.setProperty("--orbit-job-stack-settled", "0px");
    },
    []
  );

  if (jobs.length === 0 && more === 0 && !showMeeting && !showNudge && !showPrep && !showNote) return null;

  return (
    <div
      ref={stackRef}
      // Only the cards take presses: the column is as wide as its widest card could be, and a
      // folded note is a small pill at its right edge with the page showing beside it.
      className="pointer-events-none fixed bottom-(--orbit-stack-bottom) right-(--orbit-toast-right) z-40 flex transition-[right] duration-slow ease-house w-(--orbit-corner-width) flex-col gap-2 *:pointer-events-auto"
      role="status"
      aria-live="polite"
    >
      {eventNote && <EventNoteCard offer={eventNote} />}
      {note && <MeetingNoteCard offer={note} />}
      {prep && <MeetingPrepCard offer={prep} />}
      {nudge && <MeetingNudgeCard snap={nudge} />}
      {showMeeting && <MeetingWidget />}
      {(jobs.length > 0 || more > 0) && <CornerJobRows jobs={jobs} more={more} />}
    </div>
  );
}

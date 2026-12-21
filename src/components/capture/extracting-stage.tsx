"use client";

/**
 * What the page shows between Extract and the first card: a small orbit, the words for
 * what is happening, and — once the result is in — a beat of "Found 3 people" before the
 * deck slides in. Pure CSS for the orbit so it keeps turning pre-hydration and in a hidden
 * tab; `motion-reduce:animate-none` is the whole reduced-motion story.
 *
 * While reading, `onStop` renders a Stop. The host decides what stopping means (capture-flow
 * discards the job and hands the notes back untouched); this only offers it.
 */
import { motion } from "motion/react";
import { DUR, EASE_HOUSE } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { JobIcon } from "@/components/jobs/job-icon";
import { JobTile, WideProgressBar } from "@/components/jobs/wide-progress-bar";

export function ExtractingStage({
  phase,
  foundCount,
  meta,
  error,
  onRetry,
  onStartOver,
  onStop,
}: {
  phase: "reading" | "found" | "failed";
  foundCount?: number | null;
  /** What is being read — a filename, "3 pages", "Voice note · 1:24". */
  meta?: string | null;
  error?: string | null;
  onRetry?: () => void;
  onStartOver?: () => void;
  /** Stop reading and go back to the notes. Shown only while `phase` is "reading". */
  onStop?: () => void;
}) {
  const heading =
    phase === "failed"
      ? "Couldn’t read those notes"
      : phase === "found"
        ? foundCount === 0
          ? "No one to review"
          : `Found ${foundCount} ${foundCount === 1 ? "person" : "people"}`
        : "Reading your notes…";
  return (
    <motion.div
      role="status"
      aria-live="polite"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={{ duration: DUR.base, ease: EASE_HOUSE }}
      className="flex min-h-[22rem] flex-col items-center justify-center gap-5 rounded-2xl border border-border/70 bg-card p-8 text-center"
    >
      <OrbitSpinner done={phase !== "reading"} failed={phase === "failed"} />
      <div className="space-y-1.5">
        <h2 className="font-[family-name:var(--font-display)] text-2xl text-ink">{heading}</h2>
        <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
          {phase === "reading" ? (
            <JobTile tone="scan" className="size-6 rounded-md">
              <JobIcon icon="page" className="size-3.5" />
            </JobTile>
          ) : null}
          {phase === "failed"
            ? error
            : phase === "found"
              ? "Setting up your cards"
              : meta
                ? `Reading ${meta}`
                : "Pulling out each person, and anything with a date on it"}
        </p>
      </div>
      {phase === "reading" && (
        // Extraction has no steps to count yet, so the bar moves without a number.
        <WideProgressBar pct={null} tone="scan" label="Reading your notes" className="max-w-xs" />
      )}
      {phase === "reading" && (
        <p className="max-w-sm text-xs text-muted-foreground">
          This keeps going if you leave the page — you can come back to it from the bell.
        </p>
      )}
      {phase === "reading" && onStop && (
        <button type="button" onClick={onStop} className="rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted">
          Stop
        </button>
      )}
      {phase === "failed" && (
        <div className="flex flex-wrap justify-center gap-2">
          {onRetry && (
            <button type="button" onClick={onRetry} className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90">
              Try again
            </button>
          )}
          {onStartOver && (
            <button type="button" onClick={onStartOver} className="rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted">
              Start over
            </button>
          )}
        </div>
      )}
    </motion.div>
  );
}

function OrbitSpinner({ done, failed }: { done: boolean; failed: boolean }) {
  return (
    <div className="relative size-14" aria-hidden>
      <div className={cn("absolute inset-0 rounded-full border border-border/70", failed && "border-destructive/40")} />
      <div className={cn("absolute inset-[38%] rounded-full bg-primary/80", failed && "bg-destructive/70")} />
      <div className={cn("absolute inset-0 motion-reduce:animate-none", !done && "animate-spin [animation-duration:1.8s]")}>
        <div className={cn("absolute -top-1 left-1/2 size-2.5 -translate-x-1/2 rounded-full bg-primary shadow-[0_0_8px_var(--color-primary)]", failed && "bg-destructive shadow-none")} />
      </div>
    </div>
  );
}

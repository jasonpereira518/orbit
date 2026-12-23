"use client";

/**
 * What the page shows between Extract and the first card: the planet (`OrbitLoader`'s, drawn
 * here at the same size because this stage has its own heading), the words for what is
 * happening, and — once the result is in — a beat of "Found 3 people" before the deck slides
 * in. The lap is CSS, so it keeps turning pre-hydration and in a hidden tab; the global
 * reduced-motion clamp rests it.
 *
 * While reading, `onStop` renders a Stop. The host decides what stopping means (capture-flow
 * discards the job and hands the notes back untouched); this only offers it.
 */
import { motion } from "motion/react";
import { DUR, EASE_HOUSE } from "@/lib/motion";
import { PlanetMarkSprite } from "@/components/brand/planet-mark-sprite";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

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
      className="flex min-h-[22rem] flex-col items-center justify-center gap-5 rounded-[1.375rem] border border-border/70 bg-card p-8 shadow-md text-center"
    >
      <PlanetMarkSprite
        variant="lg"
        lapSeconds={3}
        paused={phase !== "reading"}
        className={cn("size-14", phase === "failed" && "opacity-50 grayscale")}
      />
      <div className="space-y-1.5">
        <h2 className="type-lead text-balance">{heading}</h2>
        <p className="text-sm text-muted-foreground">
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
        <p className="max-w-sm text-xs text-muted-foreground">
          This keeps going if you leave the page — you can come back to it from the bell.
        </p>
      )}
      {phase === "reading" && onStop && (
        <Button variant="outline" className="rounded-full" onClick={onStop}>
          Stop
        </Button>
      )}
      {phase === "failed" && (
        <div className="flex flex-wrap justify-center gap-2">
          {onRetry && (
            <Button className="rounded-full" onClick={onRetry}>
              Try again
            </Button>
          )}
          {onStartOver && (
            <Button variant="outline" className="rounded-full" onClick={onStartOver}>
              Start over
            </Button>
          )}
        </div>
      )}
    </motion.div>
  );
}

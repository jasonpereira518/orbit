"use client";

import type { ReactNode } from "react";
import { Check } from "lucide-react";
import type { JobPhase } from "@/lib/jobs/job-copy";
import { toneClasses, type JobTone } from "@/lib/jobs/job-visual";
import { cn } from "@/lib/utils";

const STROKE = 3;

/**
 * A job's progress as a ring around its icon. Running with a known percentage, the arc
 * fills to it in the job's tone; running without one, a short arc turns, so it never claims
 * a fraction it doesn't know. Done and waiting-on-you end gold with a check; a failure stops
 * red where it failed; a stop is grey. Under reduced motion the arc holds still and the fill
 * jumps to its value.
 */
export function ProgressRing({
  pct,
  phase,
  tone,
  label,
  size = 40,
  children,
}: {
  pct: number | null;
  phase: JobPhase;
  tone: JobTone;
  label: string;
  size?: number;
  /** The job's icon, centred in the ring. */
  children?: ReactNode;
}) {
  const r = size / 2 - STROKE;
  const c = 2 * Math.PI * r;
  const known = pct === null ? null : Math.min(100, Math.max(0, Math.round(pct)));
  const running = phase === "running";
  const ended = phase === "done" || phase === "needs-you";
  const colors = toneClasses(ended ? "done" : phase === "failed" ? "failed" : phase === "stopped" ? "stopped" : tone);
  const turning = running && known === null;
  // Where the arc ends: ended jobs are whole; a stopped or failed one stays where it got to.
  const shown = ended ? 100 : turning ? 25 : (known ?? 100);

  return (
    <div
      className="relative shrink-0"
      style={{ width: size, height: size }}
      {...(running
        ? {
            role: "progressbar",
            "aria-label": label,
            "aria-valuemin": 0,
            "aria-valuemax": 100,
            ...(known !== null ? { "aria-valuenow": known } : {}),
          }
        : {})}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        aria-hidden="true"
        className={cn("absolute inset-0 -rotate-90", turning && "animate-spin motion-reduce:animate-none")}
      >
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={STROKE} className={colors.track} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - shown / 100)}
          className={cn(
            colors.stroke,
            "transition-[stroke-dashoffset] duration-slow ease-house motion-reduce:transition-none"
          )}
        />
      </svg>
      <div className={cn("absolute inset-[28%] flex items-center justify-center", ended ? "text-primary" : toneClasses(tone).text)}>
        {children}
      </div>
      {ended ? (
        <span
          data-ring-check
          aria-hidden="true"
          className="absolute -right-0.5 -bottom-0.5 flex size-4 items-center justify-center rounded-full border-2 border-card bg-gold text-ink"
        >
          <Check className="size-2.5" strokeWidth={4} />
        </span>
      ) : null}
    </div>
  );
}

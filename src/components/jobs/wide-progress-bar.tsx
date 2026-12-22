import type { ReactNode } from "react";
import { toneClasses, type JobTone } from "@/lib/jobs/job-visual";
import { cn } from "@/lib/utils";

/**
 * The full-width bar for progress shown inside a page (the import panel, Capture's reading
 * screen, the constellation refresh). With a known value it fills to it in the job's tone;
 * without one a segment slides across, so it never claims a fraction it doesn't know. Under
 * reduced motion the fill jumps and the segment holds still in the middle.
 */
export function WideProgressBar({
  pct,
  tone,
  label,
  onDark = false,
  className,
}: {
  pct: number | null;
  tone: JobTone;
  label: string;
  /** On the night sky: a light track instead of the tone's tint. */
  onDark?: boolean;
  className?: string;
}) {
  const colors = toneClasses(tone);
  const known = pct === null ? null : Math.min(100, Math.max(0, Math.round(pct)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(known !== null ? { "aria-valuenow": known } : {})}
      className={cn("relative h-1.5 w-full overflow-hidden rounded-full", onDark ? "bg-white/10" : colors.tile, className)}
    >
      {known !== null ? (
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-slow ease-house motion-reduce:transition-none",
            colors.fill
          )}
          style={{ width: `${known}%` }}
        />
      ) : (
        <div
          className={cn(
            "absolute inset-y-0 left-[32%] w-[35%] rounded-full animate-[job-bar-slide_1.6s_ease-in-out_infinite] motion-reduce:animate-none",
            colors.fill
          )}
        />
      )}
    </div>
  );
}

/** The job's icon on a tile tinted with its tone, for the wide surfaces' headings. */
export function JobTile({ tone, children, className }: { tone: JobTone; children: ReactNode; className?: string }) {
  const colors = toneClasses(tone);
  return (
    <span
      aria-hidden="true"
      className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", colors.tile, colors.text, className)}
    >
      {children}
    </span>
  );
}

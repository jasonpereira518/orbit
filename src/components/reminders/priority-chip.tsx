import { cn } from "@/lib/utils";

/**
 * The one mark for a reminder's priority, wherever a reminder is listed. Critical and high
 * get a chip; anything else draws nothing.
 */
export function PriorityChip({ priority, className }: { priority?: string | null; className?: string }) {
  if (priority !== "critical" && priority !== "high") return null;
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-2 py-0.5 text-3xs font-semibold uppercase tracking-wide",
        priority === "critical" ? "bg-destructive/10 text-destructive" : "bg-warning-surface text-warning ring-1 ring-warning-border ring-inset",
        className
      )}
    >
      {priority === "critical" ? "Critical" : "High"}
    </span>
  );
}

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
        priority === "critical" ? "bg-destructive/10 text-destructive" : "bg-warning/15 text-warning",
        className
      )}
    >
      {priority === "critical" ? "Critical" : "High"}
    </span>
  );
}

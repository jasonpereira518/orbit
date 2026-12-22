import { LoadingRegion } from "@/components/ui/loading-region";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * A panel's rows while they load: grey lines where the rows will be, never the word
 * "Loading…" on its own (docs/brand.md, "Loading"). `label` is what a screen reader hears.
 * Its own file so `ui/skeleton.tsx` stays leaf-light: the marketing bundle budget is tight.
 */
export function ListSkeleton({ rows = 3, label, className }: { rows?: number; label?: string; className?: string }) {
  return (
    <LoadingRegion label={label} className={cn("space-y-2.5", className)}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className={cn("h-4", i % 3 === 2 ? "w-2/3" : "w-full")} />
      ))}
    </LoadingRegion>
  );
}

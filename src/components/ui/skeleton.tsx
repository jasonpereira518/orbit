import { LoadingRegion } from "@/components/ui/loading-region";
import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      // Read by `src/lib/nav-timing.ts`: "no visible skeleton" is how page-load timing
      // knows a page has stopped being a placeholder. Keep it on every skeleton.
      data-slot="skeleton"
      // Decoration: the surrounding `LoadingRegion` is what announces "Loading…".
      aria-hidden
      className={cn("animate-pulse rounded-md bg-muted", className)}
      {...props}
    />
  );
}

/**
 * A panel's rows while they load: grey lines where the rows will be, never the word
 * "Loading…" on its own (docs/brand.md, "Loading"). `label` is what a screen reader hears.
 */
function ListSkeleton({ rows = 3, label, className }: { rows?: number; label?: string; className?: string }) {
  return (
    <LoadingRegion label={label} className={cn("space-y-2.5", className)}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className={cn("h-4", i % 3 === 2 ? "w-2/3" : "w-full")} />
      ))}
    </LoadingRegion>
  );
}

export { Skeleton, ListSkeleton };

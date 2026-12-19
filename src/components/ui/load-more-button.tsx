import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";

/**
 * The one "Load more" control. A load that didn't work turns the button into the retry,
 * instead of a toast that leaves the list looking finished.
 */
export function LoadMoreButton({
  pending,
  failed = false,
  ...button
}: { pending: boolean; failed?: boolean } & Omit<ComponentProps<typeof Button>, "children" | "disabled">) {
  return (
    <Button type="button" variant="outline" size="sm" {...button} disabled={pending}>
      {failed ? "Couldn’t load more — retry" : pending ? "Loading…" : "Load more"}
    </Button>
  );
}

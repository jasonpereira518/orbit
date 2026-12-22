"use client";

import Link from "next/link";
import type { ComponentProps, FocusEvent, PointerEvent, TouchEvent } from "react";
import { useIntentPrefetchHandlers } from "@/lib/intent-prefetch";

/**
 * `<Link>` that prefetches the whole destination route — data included — as soon as the
 * pointer reaches it or it takes focus, so the click lands with no skeleton. Same props and
 * behavior as `<Link>` otherwise. See `@/lib/intent-prefetch` for why.
 *
 * Asked of the router, not by raising the link's own `prefetch`: Next prefetches every visible
 * link again after a save, a refresh or a navigation, so a link left at `true` would be
 * rendered in full on the server each time, long after the pointer had moved on.
 */
export function IntentLink({
  href,
  prefetch,
  onPointerEnter,
  onFocus,
  onTouchStart,
  ...props
}: ComponentProps<typeof Link>) {
  // A caller's boolean stands: `false` is never, and at `true` Next's own hover and touch
  // handlers already fetch the whole route.
  const intent = useIntentPrefetchHandlers(
    typeof href === "string" && typeof prefetch !== "boolean" ? href : null
  );
  return (
    <Link
      {...props}
      href={href}
      prefetch={prefetch}
      onPointerEnter={(e: PointerEvent<HTMLAnchorElement>) => {
        intent.onPointerEnter();
        onPointerEnter?.(e);
      }}
      onFocus={(e: FocusEvent<HTMLAnchorElement>) => {
        intent.onFocus();
        onFocus?.(e);
      }}
      onTouchStart={(e: TouchEvent<HTMLAnchorElement>) => {
        intent.onTouchStart();
        onTouchStart?.(e);
      }}
    />
  );
}

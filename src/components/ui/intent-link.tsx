"use client";

import Link from "next/link";
import type { ComponentProps, FocusEvent, PointerEvent, TouchEvent } from "react";
import { LIST_INTENT_DELAY_MS, useIntentPrefetchHandlers } from "@/lib/intent-prefetch";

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
  prefetchOnRest = false,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onTouchStart,
  ...props
}: ComponentProps<typeof Link> & {
  /**
   * For a card or row the pointer crosses on its way to another: a hover prefetches only once
   * it has rested `LIST_INTENT_DELAY_MS`. Focus and touch still start at once. A flag, not the
   * number, because a server component cannot read a constant out of a client module.
   */
  prefetchOnRest?: boolean;
}) {
  // A caller's boolean stands: `false` is never, and at `true` Next's own hover and touch
  // handlers already fetch the whole route. An object `href` gets no hover prefetch; no caller
  // passes one.
  const intent = useIntentPrefetchHandlers(
    typeof href === "string" && typeof prefetch !== "boolean" ? href : null,
    prefetchOnRest ? LIST_INTENT_DELAY_MS : 0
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
      onPointerLeave={(e: PointerEvent<HTMLAnchorElement>) => {
        intent.onPointerLeave();
        onPointerLeave?.(e);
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

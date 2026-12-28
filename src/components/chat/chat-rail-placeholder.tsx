"use client";

import { useSyncExternalStore } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { RAIL_CLOSED_WIDTH, RAIL_OPEN_WIDTH } from "@/lib/chat-rail-pref";
import { readRailOpen } from "@/lib/chat-rail-pref";

/** The history rail's place while the chat panel loads, at the width the person left it. */
export function ChatRailPlaceholder() {
  // Server and hydration render the open rail (the default); the stored choice takes over
  // straight after, without a hydration mismatch.
  const open = useSyncExternalStore(
    () => () => {},
    readRailOpen,
    () => true
  );
  return (
    <div
      aria-hidden
      className="hidden shrink-0 border-r border-border/60 md:block"
      style={{ width: open ? RAIL_OPEN_WIDTH : RAIL_CLOSED_WIDTH }}
    >
      {open ? (
        <div className="px-3.5 pt-4">
          <Skeleton className="h-9.5 w-full rounded-[10px]" />
          <Skeleton className="mt-3 h-9.5 w-full rounded-[10px]" />
          <Skeleton className="mt-6 mb-3 ml-2.75 h-3 w-12" />
          <div className="space-y-0.5">
            <Skeleton className="h-9.5 w-full rounded-[10px]" />
            <Skeleton className="h-9.5 w-full rounded-[10px]" />
            <Skeleton className="h-9.5 w-full rounded-[10px]" />
          </div>
        </div>
      ) : (
        <div className="flex justify-center pt-4">
          <Skeleton className="size-8.5 rounded-[10px]" />
        </div>
      )}
    </div>
  );
}

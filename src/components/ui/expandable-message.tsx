"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const EXPAND_THRESHOLD = 100;

/** Whether a pop-up's title is long enough to be cut short behind a "See more". */
export function needsSeeMore(message: string): boolean {
  return message.length > EXPAND_THRESHOLD || message.includes("\n");
}

/** A pop-up's title, cut at two lines with a "See more" when it is long. */
export function ExpandableMessage({
  message,
  onLayoutChange,
}: {
  message: string;
  /** Sonner has to be told when this changes height: see `send` in lib/toast.tsx. */
  onLayoutChange?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const onLayoutChangeRef = useRef(onLayoutChange);
  useEffect(() => {
    onLayoutChangeRef.current = onLayoutChange;
  });
  const hasRendered = useRef(false);
  useEffect(() => {
    if (!hasRendered.current) {
      hasRendered.current = true;
      return;
    }
    onLayoutChangeRef.current?.();
  }, [expanded]);

  if (!needsSeeMore(message)) {
    return (
      <span className="whitespace-pre-wrap break-words">{message}</span>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span
        className={cn(
          "whitespace-pre-wrap break-words",
          !expanded && "line-clamp-2"
        )}
      >
        {message}
      </span>
      <button
        type="button"
        className="self-start text-xs font-medium text-primary underline-offset-2 hover:underline"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setExpanded((v) => !v);
        }}
      >
        {expanded ? "See less" : "See more"}
      </button>
    </div>
  );
}

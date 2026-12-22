"use client";

import { createContext, useContext } from "react";
import { Play } from "lucide-react";
import { ctaGhostClass } from "@/components/landing/landing-auth-controls";
import { cn } from "@/lib/utils";

/**
 * Opens the trailer player, which lives in the header (landing-trailer.tsx), and hands focus
 * back to `trigger` when it closes. Provided by LandingPageShell. Call it straight from the
 * click handler: browsers only start a video with sound inside the click itself.
 */
export const OpenTrailerContext = createContext<((trigger: HTMLElement) => void) | null>(null);

export function WatchDemoButton() {
  const openTrailer = useContext(OpenTrailerContext);

  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className={cn(ctaGhostClass, "cursor-pointer gap-2 whitespace-nowrap")}
      onClick={(event) => openTrailer?.(event.currentTarget)}
    >
      <Play aria-hidden size={14} fill="currentColor" />
      Watch demo
    </button>
  );
}

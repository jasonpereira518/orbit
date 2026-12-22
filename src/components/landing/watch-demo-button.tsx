"use client";

import { createContext, useContext } from "react";
import { Play } from "lucide-react";

/**
 * Opens the trailer player, which lives in the header (landing-trailer.tsx), and hands focus
 * back to `trigger` when it closes. Provided by LandingPageShell. Call it straight from the
 * click handler: browsers only start a video with sound inside the click itself.
 */
export const OpenTrailerContext = createContext<((trigger: HTMLElement) => void) | null>(null);

// Bare text beside the solid pill, coloured like the header's Sign in. The radius only shapes the
// focus ring.
const watchDemoClass =
  "inline-flex cursor-pointer items-center justify-center gap-2 rounded-full px-3 py-3 text-sm whitespace-nowrap text-[#c5d4d1] transition-colors hover:text-white";

export function WatchDemoButton() {
  const openTrailer = useContext(OpenTrailerContext);

  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className={watchDemoClass}
      onClick={(event) => openTrailer?.(event.currentTarget)}
    >
      <Play aria-hidden size={14} fill="currentColor" />
      Watch demo
    </button>
  );
}

"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Text Orbit writes on request (a contact's summary and brief, a Knowledge dossier). When it
 * changes while on screen, after a Refresh, the new text rises 4px into place (`.brief-in`).
 * The first render never plays, so opening a page or a person stays still.
 *
 * While its Refresh runs the old text dims: any element marked `data-refreshing` inside the
 * nearest `.fresh-scope` does that in CSS, so the button needs no wiring to this.
 */
export function FreshText({ text, className }: { text: string; className?: string }) {
  // Render-time previous value: bumping the key on a change remounts the paragraph, which
  // replays its entrance.
  const [seen, setSeen] = useState({ text, changes: 0 });
  if (seen.text !== text) setSeen({ text, changes: seen.changes + 1 });
  return (
    <p key={seen.changes} className={cn("fresh-text", seen.changes > 0 && "brief-in", className)}>
      {text}
    </p>
  );
}

"use client";

/** Your notes, beside the person they were read into, with that person's parts marked. */
import { useEffect, useRef } from "react";
import { markNote } from "@/lib/capture/note-marks";

export function NotePanel({ text, slice, who }: { text: string; slice: string; who: string }) {
  // No one text to show (a meeting, several files folded together): this person's own part.
  const parts = markNote(text.trim() || slice, slice);
  const first = parts.findIndex((p) => p.marked);
  const boxRef = useRef<HTMLDivElement>(null);
  const markRef = useRef<HTMLElement>(null);
  // A long note opens on the first part about them. Only the box moves, never the page.
  useEffect(() => {
    if (boxRef.current && markRef.current) boxRef.current.scrollTop = markRef.current.offsetTop - 32;
  }, []);
  if (!text.trim() && !slice.trim()) return null;
  return (
    <section aria-labelledby="capture-note-title" className="rounded-[1.875rem] border border-border/70 bg-card p-5 shadow-md @2xl:rounded-[2.25rem] sm:p-7 @min-[52rem]:sticky @min-[52rem]:top-4">
      <h3 id="capture-note-title" className="type-section">
        Your notes
      </h3>
      {first >= 0 && <p className="type-support mt-0.5">Marked parts are about {who}</p>}
      <div
        ref={boxRef}
        role="region"
        aria-labelledby="capture-note-title"
        tabIndex={0}
        className="relative mt-4 max-h-[min(32rem,60dvh)] overflow-y-auto rounded-lg text-[1.0625rem] leading-[1.82] break-words whitespace-pre-wrap text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        dir="auto"
      >
        {parts.map((p, i) =>
          p.marked ? (
            <mark key={i} ref={i === first ? markRef : undefined} className="rounded-lg bg-accent box-decoration-clone px-1.5 py-0.5 text-accent-foreground">
              {p.text}
            </mark>
          ) : (
            p.text
          )
        )}
      </div>
    </section>
  );
}

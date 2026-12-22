"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { BookOpen, NotebookPen, Sparkles } from "lucide-react";
import { toast } from "@/lib/toast";
import { saveEventNotes } from "@/actions/events";
import { friendlyError } from "@/lib/errors";

export function EventNotesPanel({
  eventId,
  initialNotes,
}: {
  eventId: string;
  initialNotes?: string | null;
}) {
  const [notes, setNotes] = useState(initialNotes ?? "");
  const [, start] = useTransition();
  const [syncStatus, setSyncStatus] = useState<"idle" | "saving" | "synced" | "dirty">("idle");
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);

  function executeSave(content: string) {
    setSyncStatus("saving");
    start(async () => {
      try {
        const result = await saveEventNotes(eventId, content);
        if (!result.ok) {
          setSyncStatus("dirty");
          toast.error(friendlyError(result.error, "Couldn’t save notes"));
          return;
        }
        setSyncStatus("synced");
      } catch (err) {
        setSyncStatus("dirty");
        toast.error(friendlyError(err, "Couldn’t save notes"));
      }
    });
  }

  function handleNotesChange(newText: string) {
    setNotes(newText);
    setSyncStatus("dirty");

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(() => {
      executeSave(newText);
    }, 1200);
  }

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, []);

  return (
    <div className="rounded-2xl border border-border/70 bg-card p-5 shadow-sm transition-all">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex size-8 items-center justify-center rounded-lg bg-[var(--event-tint,theme(colors.primary.DEFAULT/10))] text-[var(--event-accent,theme(colors.primary.DEFAULT))]">
            <NotebookPen className="size-4" />
          </div>
          <div>
            <h3 className="font-medium text-ink">Event notes and learnings</h3>
            <p className="text-xs text-muted-foreground">
              Jot down key takeaways, impressions, and action items. They show up in Knowledge.
            </p>
          </div>
        </div>

        {/* Saved like meeting notes: after a pause in typing and on leaving the box. */}
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {syncStatus === "saving" ? "Saving…" : syncStatus === "synced" ? "Saved" : null}
        </span>
      </div>

      <div className="mt-3">
        <textarea
          {...tourAnchor("event.notes")}
          value={notes}
          onChange={(e) => handleNotesChange(e.target.value)}
          onBlur={() => {
            if (syncStatus !== "dirty") return;
            if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
            executeSave(notes);
          }}
          placeholder="Take notes: who you spoke to, what you learned, follow-up promises, interesting ideas… (you can ask about these notes in Chat)"
          className="min-h-[140px] w-full resize-y rounded-xl border border-border/60 bg-background/50 p-3 text-sm text-ink placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
        />
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <Sparkles className="size-3.5 text-primary" />
          <span>Searchable in <strong>Chat</strong> and listed under <strong>Knowledge</strong>.</span>
        </div>

        <Link
          href={`/capture?eventId=${eventId}`}
          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
        >
          <BookOpen className="size-3.5" />
          Log who you met from notes
        </Link>
      </div>
    </div>
  );
}

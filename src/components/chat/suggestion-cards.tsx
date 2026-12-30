"use client";

/**
 * The suggested questions under a new chat's composer: three at most, as plain pills.
 *
 * Presentation only: it holds no state and fetches nothing. The reason behind a personalised
 * suggestion is its tooltip, so the row stays three questions and nothing else.
 */

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { ChatSuggestion } from "@/lib/chat-suggestions";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { cn } from "@/lib/utils";

const SHOWN = 3;
const ROW = "flex flex-wrap justify-center gap-2 pt-1";
/** The placeholders share it, so the row measures the same before and after the fetch. */
const PILL = "h-9 max-w-full rounded-full";
/** globals.css caps the cascade around 240ms; 30ms is the house step. */
const STAGGER_STEP_MS = 30;

export function SuggestionCards({
  items,
  disabled,
  onPick,
}: {
  items: readonly ChatSuggestion[];
  disabled?: boolean;
  onPick: (suggestion: ChatSuggestion) => void;
}) {
  if (!items.length) return null;
  return (
    // One provider for the row, so moving between pills does not re-pay the open delay.
    <TooltipProvider>
      <div data-slot="chat-suggestions" {...tourAnchor("chat.suggestions")} className={ROW}>
        {items.slice(0, SHOWN).map((s, i) => {
          const pill = (
            <button
              key={s.id}
              type="button"
              disabled={disabled}
              style={{ "--reveal-delay": `${i * STAGGER_STEP_MS}ms` } as React.CSSProperties}
              onClick={() => onPick(s)}
              className={cn(
                PILL,
                "reveal-mount truncate border px-3.25 text-sm text-foreground transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50 dark:hover:bg-foreground/5"
              )}
            >
              {s.question}
            </button>
          );
          // A generic suggestion has no reason to give — it is what shows when nothing
          // specific fired — so it gets no tooltip rather than an invented one.
          if (!s.basis) return pill;
          return (
            <Tooltip key={s.id}>
              <TooltipTrigger render={pill} />
              <TooltipContent>{s.basis}</TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </TooltipProvider>
  );
}

export function SuggestionCardsSkeleton() {
  return (
    <div className={ROW} aria-hidden>
      {["w-52", "w-44", "w-48"].map((w) => (
        <div key={w} className={cn("animate-pulse bg-muted", PILL, w)} />
      ))}
    </div>
  );
}

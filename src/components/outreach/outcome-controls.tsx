"use client";

import { useState, useTransition } from "react";
import { toast } from "@/lib/toast";
import { logMessageOutcome } from "@/actions/outreach";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  OUTCOME_LABELS,
  type OutreachMessageOutcome,
} from "@/lib/outreach-types";
import { friendlyError } from "@/lib/errors";
import { SuccessCheck } from "@/components/motion/success-check";
import { cn } from "@/lib/utils";

const QUICK_OUTCOMES: OutreachMessageOutcome[] = [
  "positive_reply",
  "negative_reply",
  "neutral_reply",
  "bounced",
];

export function OutcomeControls({
  messageId,
  currentOutcome,
  onUpdated,
}: {
  messageId: string;
  currentOutcome?: string | null;
  onUpdated?: () => void;
}) {
  const [pending, start] = useTransition();
  const [notes, setNotes] = useState("");
  const [showNotes, setShowNotes] = useState(false);
  // Moment 12: the logged choice stays while the others fade, then becomes the outcome chip.
  const [chosen, setChosen] = useState<OutreachMessageOutcome | null>(null);
  const [landed, setLanded] = useState<OutreachMessageOutcome | null>(null);

  function log(outcome: OutreachMessageOutcome) {
    start(async () => {
      try {
        await logMessageOutcome({
          messageId,
          outcome,
          notes: notes.trim() || null,
        });
        toast.success(OUTCOME_LABELS[outcome]);
        setNotes("");
        setShowNotes(false);
        setChosen(outcome);
        onUpdated?.();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t log that outcome — try again?"));
      }
    });
  }

  if (landed) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        Outcome:
        <span className="outcome-chip inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 font-medium text-foreground">
          <SuccessCheck className="size-3" delayMs={60} />
          {OUTCOME_LABELS[landed]}
        </span>
      </div>
    );
  }

  if (currentOutcome && !chosen) {
    return (
      <div className="text-xs text-muted-foreground">
        Outcome:{" "}
        <span className="text-foreground">
          {OUTCOME_LABELS[currentOutcome as OutreachMessageOutcome] ||
            currentOutcome}
        </span>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div
        className="flex flex-wrap gap-1"
        // The others' fade ending (or the reduced-motion clamp's instant end) lands the chip.
        onAnimationEnd={() => chosen && setLanded(chosen)}
      >
        {QUICK_OUTCOMES.map((outcome) => (
          <Button
            key={outcome}
            size="xs"
            variant={outcome === "positive_reply" ? "default" : "outline"}
            disabled={pending || chosen !== null}
            className={cn(chosen && outcome !== chosen && "outcome-fade")}
            onClick={() => log(outcome)}
          >
            {outcome === "positive_reply"
              ? "Positive"
              : outcome === "negative_reply"
                ? "Negative"
                : outcome === "neutral_reply"
                  ? "Neutral"
                  : "Bounced"}
          </Button>
        ))}
        <Button
          size="xs"
          variant="ghost"
          disabled={pending || chosen !== null}
          className={cn(chosen && "outcome-fade")}
          onClick={() => setShowNotes((v) => !v)}
        >
          Notes
        </Button>
      </div>
      {showNotes && (
        <div className="space-y-2">
          <Textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            placeholder="Optional notes about the reply"
          />
        </div>
      )}
    </div>
  );
}

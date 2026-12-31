"use client";

import { useState, useTransition } from "react";
import { formatDay } from "@/lib/dates";
import { endReminderSaves, runEdit } from "@/lib/toast";
import { setActionItemStatus } from "@/actions/action-items";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { SuccessCheck } from "@/components/motion/success-check";
import { cn } from "@/lib/utils";

export type OpenActionItem = {
  id: string;
  text: string;
  interactionId: string;
  interactionDate: string;
  reminderId: string | null;
};

const without = (set: ReadonlySet<string>, id: string) => {
  const next = new Set(set);
  next.delete(id);
  return next;
};

/**
 * Checking one off: the box fills, its check draws, the text strikes through, and after a
 * beat the row folds away (`.step-leave`), then it is hidden until the refresh drops it.
 * The global reduced-motion clamp makes the fold 0.01ms, so `animationend` still comes.
 */
export function ContactNextSteps({ items }: { items: OpenActionItem[] }) {
  const [pending, start] = useTransition();
  const [doneIds, setDoneIds] = useState<ReadonlySet<string>>(() => new Set());
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(() => new Set());
  // "Nothing open" rises only when the last one was checked off here.
  const [emptiedHere, setEmptiedHere] = useState(false);

  const visible = items.filter((item) => !hiddenIds.has(item.id));

  function checkItem(id: string) {
    // Outside `start`, or React would hold the check back until the save is done.
    const saving = runEdit({
      key: `action-item:${id}`,
      failure: "Couldn’t update that action item — try again?",
      save: async () => {
        setDoneIds((prev) => new Set(prev).add(id));
        setEmptiedHere(true);
        // The reminder that came with it, if any, is done too.
        endReminderSaves("any");
        await setActionItemStatus(id, "done");
      },
      onFailure: () => {
        setDoneIds((prev) => without(prev, id));
        setHiddenIds((prev) => without(prev, id));
      },
    });
    start(async () => void (await saving));
  }

  if (visible.length === 0) {
    return (
      <p className={cn("text-sm text-muted-foreground", emptiedHere && "reveal-mount")}>
        Nothing open — everything from your notes is done.
      </p>
    );
  }

  return (
    // The gap is padding inside each row's fold, so it closes with the row.
    <div className="-mb-2">
      {visible.map((item) => {
        const done = doneIds.has(item.id);
        return (
          <div
            key={item.id}
            className={cn("grid grid-rows-[1fr]", done && "step-leave")}
            onAnimationEnd={(e) => {
              if (e.target === e.currentTarget && e.animationName === "pair-fold") {
                setHiddenIds((prev) => new Set(prev).add(item.id));
              }
            }}
          >
            <div className="min-h-0 overflow-hidden">
              <div className="pb-2">
                <label className="group flex items-start gap-3 rounded-xl border border-border/60 p-3">
                  <span className="relative mt-0.5 flex">
                    <Checkbox
                      // The drawn check below stands in for the box's own static one.
                      className="[&>[data-slot=checkbox-indicator]]:invisible"
                      disabled={pending || done}
                      checked={done}
                      onCheckedChange={() => checkItem(item.id)}
                      aria-label={`Mark "${item.text}" done`}
                    />
                    {done ? (
                      <SuccessCheck
                        color="var(--primary-foreground)"
                        className="pointer-events-none absolute inset-0 m-auto size-3"
                      />
                    ) : null}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p
                      className={cn(
                        "text-sm text-ink line-through decoration-transparent transition-[color,text-decoration-color] duration-base ease-house",
                        done && "text-muted-foreground decoration-current"
                      )}
                    >
                      {item.text}
                    </p>
                    <div className="mt-1 flex items-center gap-2">
                      <p className="text-xs text-muted-foreground">
                        {formatDay(item.interactionDate)}
                      </p>
                      {item.reminderId ? (
                        <Badge variant="outline" className="text-3xs">
                          reminder set
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </label>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

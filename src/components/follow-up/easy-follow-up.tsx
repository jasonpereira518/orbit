"use client";

import { formatDay } from "@/lib/dates";
import { useEffect, useState, type MouseEvent } from "react";
import { useGuardedTransition } from "@/lib/single-flight";
import { useRouter } from "next/navigation";
import { endReminderSaves, toast } from "@/lib/toast";
import {
  clearContactFollowUp,
  scheduleContactFollowUp,
} from "@/actions/reminders";
import { Button } from "@/components/ui/button";
import { preloadComposer } from "@/components/email/compose-host";
import { useComposeLive } from "@/components/email/use-compose-live";
import { openCompose } from "@/lib/compose-events";
import { promptNotificationsAfterFollowUpAction } from "@/lib/browser-notifications";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";

const PRESETS = [
  { days: 3, label: "3d" },
  { days: 7, label: "7d" },
  { days: 14, label: "14d" },
  { days: 30, label: "30d" },
] as const;

export function EasyFollowUp({
  contactId,
  nextFollowUpAt,
  compact = false,
  className,
  onScheduled,
  onCleared,
  onFollowUpClick,
}: {
  contactId: string;
  nextFollowUpAt?: string | Date | null;
  compact?: boolean;
  className?: string;
  onScheduled?: (dueDate: string) => void;
  onCleared?: () => void;
  /** Runs just before the composer opens, so a popover holding this can close first. */
  onFollowUpClick?: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useGuardedTransition();
  const [confirmClear, setConfirmClear] = useState(false);
  const composeLive = useComposeLive();

  // An armed confirm is a question, and an unanswered question should expire rather
  // than sit there waiting to catch a later, unrelated click on the same spot.
  useEffect(() => {
    if (!confirmClear) return;
    const t = window.setTimeout(() => setConfirmClear(false), 4000);
    return () => window.clearTimeout(t);
  }, [confirmClear]);

  const dueLabel = nextFollowUpAt
    ? (() => {
        try {
          return formatDay(nextFollowUpAt);
        } catch {
          return null;
        }
      })()
    : null;

  const overdue =
    nextFollowUpAt && !Number.isNaN(new Date(nextFollowUpAt).getTime())
      ? new Date(nextFollowUpAt) <= new Date()
      : false;

  function schedule(days: number) {
    start(async () => {
      endReminderSaves("any");
      try {
        const res = await scheduleContactFollowUp(contactId, days);
        onScheduled?.(res.dueDate);
        const permission = await promptNotificationsAfterFollowUpAction();
        if (permission === "granted") {
          // `${days} days` read "1 days" — and the same action's other caller, in
          // contact-follow-up-section, called it a "Reminder". One wording for one action.
          toast.success(`Follow-up set for ${days} ${days === 1 ? "day" : "days"} from now — desktop alerts are on`);
        } else {
          toast.success(`Follow-up set for ${days} ${days === 1 ? "day" : "days"} from now`);
        }
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t set that follow-up — try again?"));
      }
    });
  }

  function openFollowUp(e: MouseEvent<HTMLButtonElement>) {
    e.preventDefault();
    e.stopPropagation();
    onFollowUpClick?.();
    openCompose({
      contactId,
      origin: "follow_up",
      reason: dueLabel ? `Follow-up due ${dueLabel}` : undefined,
    });
  }

  return (
    <div className={cn("space-y-2", className)}>
      {!compact && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Easy follow-up
          </p>
          {dueLabel && (
            <p
              className={cn(
                "text-xs",
                overdue ? "font-medium text-warning" : "text-muted-foreground"
              )}
            >
              {overdue ? "Overdue" : "Due"} {dueLabel}
            </p>
          )}
        </div>
      )}

      {/* Hierarchy, in the order a user actually wants them:
          1. Follow-up  — the goal. Doing the thing. Was the WEAKEST control here.
          2. Remind in… — postpone. Lowest stakes, and was the LOUDEST (outline).
          3. Clear      — destructive: it also closes every pending reminder for
                          this contact. Was a ghost button with no confirmation. */}
      <div className="flex flex-wrap items-center gap-1.5">
        {nextFollowUpAt && composeLive && (
          <Button
            type="button"
            size="sm"
            disabled={pending}
            className="h-8 px-2.5"
            onPointerEnter={preloadComposer}
            onFocus={preloadComposer}
            onClick={openFollowUp}
          >
            Follow up
          </Button>
        )}

        {/* "3d" alone reads as "3 days from the due date", which is not what these
            do — they schedule N days from TODAY. On a row saying "Overdue 31 days"
            those are opposite outcomes, so the group is labelled rather than left
            to be guessed at. */}
        <span className="ml-0.5 text-xs text-muted-foreground">Remind in</span>
        {PRESETS.map((p) => (
          <Button
            key={p.days}
            type="button"
            size="sm"
            variant="ghost"
            disabled={pending}
            className="h-8 px-2.5"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              schedule(p.days);
            }}
          >
            {p.label}
          </Button>
        ))}

        {nextFollowUpAt && (
          <Button
            type="button"
            size="sm"
            variant={confirmClear ? "destructive" : "ghost"}
            disabled={pending}
            className="h-8 px-2.5 text-muted-foreground aria-pressed:text-destructive"
            aria-pressed={confirmClear}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              // Two-step, because this is not just "clear the date": it marks every
              // pending reminder for the contact done and completes their linked
              // action items. One stray click used to do all of that silently.
              if (!confirmClear) {
                setConfirmClear(true);
                return;
              }
              start(async () => {
                endReminderSaves("any");
                const res = await clearContactFollowUp(contactId);
                setConfirmClear(false);
                onCleared?.();
                toast.success(
                  res.remindersClosed > 0
                    ? `Follow-up cleared · ${res.remindersClosed} reminder${
                        res.remindersClosed === 1 ? "" : "s"
                      } closed`
                    : "Follow-up cleared"
                );
                router.refresh();
              });
            }}
          >
            {confirmClear ? "Clear it?" : "Clear"}
          </Button>
        )}
      </div>
    </div>
  );
}

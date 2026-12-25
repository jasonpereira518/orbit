"use client";

import { useEffect, useRef, useState, type Ref } from "react";
import { CalendarDays, Check, Mail } from "lucide-react";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { preloadFollowUpDraftSheet } from "@/components/follow-up/follow-up-draft-sheet-lazy";
import { PriorityChip } from "@/components/reminders/priority-chip";
import { ReminderSnoozeMenu } from "@/components/reminders/reminder-snooze-menu";
import { Button } from "@/components/ui/button";
import { rowAction } from "@/lib/dashboard-today";
import { firstNameOf } from "@/lib/names/parse";
import { dueLabelFor } from "@/lib/reminder-due-bucket";
import type { ReminderRow } from "@/lib/reminders-page";
import { leadStory, unnamed } from "@/lib/reminders-view";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { cn } from "@/lib/utils";

/** Long enough for the second press of a double-click, too short to notice. */
const SETTLE_MS = 500;

const LEAD_BUTTON = "h-11 gap-2 px-4 text-[0.9375rem] sm:h-9.5 [&_svg:not([class*='size-'])]:size-[1.0625rem]";

/**
 * The most overdue reminder, on its own card above the list in every view. The sentence at the
 * top of the page is about this one.
 */
export function ReminderLeadCard({
  ref,
  titleRef,
  onFocusChange,
  item,
  today,
  listName,
  snoozeOpen,
  onSnoozeOpenChange,
  onOpen,
  onWrite,
  onDone,
  onSnooze,
}: {
  ref?: Ref<HTMLElement>;
  /** Where the keyboard lands on the card. */
  titleRef?: Ref<HTMLButtonElement>;
  onFocusChange?: (inside: boolean) => void;
  item: ReminderRow;
  today: string;
  listName: string | null;
  snoozeOpen: boolean;
  onSnoozeOpenChange: (open: boolean) => void;
  onOpen: () => void;
  onWrite: (button: HTMLElement) => void;
  onDone: () => void;
  onSnooze: (ymd: string, label: string) => void;
}) {
  const writes = rowAction({ kind: "reminder", contactId: item.contactId, actionKind: item.actionKind }) === "write";
  const who = unnamed(item);
  const story = leadStory(item, listName);
  // The next one fades in where the last one was. Not on the way in with the page.
  const [firstShown] = useState(item.id);
  // It also lands under the pointer that dealt with the last one, and a double-click must not
  // deal with both.
  const settledAt = useRef(0);
  useEffect(() => {
    if (item.id !== firstShown) settledAt.current = performance.now() + SETTLE_MS;
  }, [item.id, firstShown]);

  return (
    <section
      ref={ref}
      aria-label="Most overdue"
      onFocus={() => onFocusChange?.(true)}
      onBlur={(e) => onFocusChange?.(e.currentTarget.contains(e.relatedTarget))}
      className="panel @container/lead"
    >
      <div className="flex flex-col gap-4 p-4.5 sm:gap-5.5 sm:p-6 @3xl/lead:flex-row @3xl/lead:items-center">
        <div
          key={item.id}
          className={cn("flex min-w-0 flex-1 items-center gap-3.5 sm:gap-5.5", item.id !== firstShown && "animate-in fade-in-0 duration-slow")}
        >
          {item.contactId ? (
            <span aria-hidden className="shrink-0">
              <ContactAvatar
                contactId={item.contactId}
                fullName={item.contactName ?? ""}
                profileImageUrl={item.contactPhoto}
                className="size-14 sm:size-17"
              />
            </span>
          ) : (
            <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground sm:size-17">
              <CalendarDays className="size-6" />
            </span>
          )}
          <div className="min-w-0">
            <h2 className="text-[1.0625rem] leading-snug font-medium sm:text-lg">
              <button
                ref={titleRef}
                type="button"
                onClick={onOpen}
                className="line-clamp-3 rounded-sm text-left underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {item.title}
              </button>
            </h2>
            <p className="mt-0.5 line-clamp-2 text-[0.9375rem] leading-normal text-muted-foreground">
              <PriorityChip priority={item.priority} className="mr-2 inline-block align-[0.1em]" />
              <span className="font-medium whitespace-nowrap text-warning">{dueLabelFor(item.dueDay, today)?.text}</span>
              {who && <span>. {who}</span>}
              {story && <span className="max-sm:hidden">. {story}</span>}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {writes && (
            <Button
              type="button"
              className={LEAD_BUTTON}
              onPointerEnter={preloadFollowUpDraftSheet}
              onFocus={preloadFollowUpDraftSheet}
              onClick={(e) => onWrite(e.currentTarget)}
            >
              <Mail aria-hidden />
              <span className="max-w-44 truncate">Write to {firstNameOf(item.contactName ?? "them")}</span>
            </Button>
          )}
          <Button
            type="button"
            variant={writes ? "outline" : "default"}
            className={LEAD_BUTTON}
            {...tourAnchor("reminders.row-done")}
            // Enter held down would go through every late reminder there is.
            onKeyDown={(e) => {
              if (e.repeat) e.preventDefault();
            }}
            onClick={() => {
              if (performance.now() >= settledAt.current) onDone();
            }}
          >
            {!writes && <Check aria-hidden />}
            Mark done
          </Button>
          <ReminderSnoozeMenu
            today={today}
            open={snoozeOpen}
            onOpenChange={onSnoozeOpenChange}
            onPick={onSnooze}
            triggerClassName="size-9.5 rounded-lg text-foreground max-sm:hidden [&_svg]:size-4.5"
          />
        </div>
      </div>
    </section>
  );
}

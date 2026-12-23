"use client";

import { Check, FolderInput, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ReminderSnoozeMenu } from "@/components/reminders/reminder-snooze-menu";
import { ListGlyph } from "@/components/reminders/list-glyph";
import type { ListOption } from "@/components/reminders/reminder-row";
import { cn } from "@/lib/utils";

const BAR_BUTTON =
  "tap-target relative inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4";

/**
 * What can be done to the reminders picked. It lies over the row above the list and stays in
 * reach while the list scrolls, taking no height of its own: a bar that pushed the list down
 * would move the second checkbox away from the hand reaching for it.
 */
export function ReminderBulkBar({
  count,
  visibleCount,
  allVisibleSelected,
  onToggleAll,
  onClear,
  canAct,
  today,
  lists,
  busy,
  snoozeOpen,
  onSnoozeOpenChange,
  moveOpen,
  onMoveOpenChange,
  onDone,
  onSnooze,
  onMove,
  onDelete,
}: {
  count: number;
  visibleCount: number;
  allVisibleSelected: boolean;
  onToggleAll: () => void;
  onClear: () => void;
  /** False in Done, where done/snooze make no sense. */
  canAct: boolean;
  today: string;
  lists: Array<ListOption>;
  busy: boolean;
  snoozeOpen: boolean;
  onSnoozeOpenChange: (open: boolean) => void;
  moveOpen: boolean;
  onMoveOpenChange: (open: boolean) => void;
  onDone: () => void;
  onSnooze: (ymd: string, label: string) => void;
  onMove: (listId: string, name: string) => void;
  onDelete: () => void;
}) {
  const nothing = count === 0;
  return (
    <div
      role="group"
      aria-label="Selected reminders"
      className="flex h-11 animate-in items-center gap-0.5 rounded-xl border border-border bg-popover px-2.5 shadow-md fade-in-0 duration-fast sm:gap-1 sm:px-3"
    >
      <Checkbox
        checked={allVisibleSelected && visibleCount > 0}
        indeterminate={count > 0 && !allVisibleSelected}
        disabled={visibleCount === 0}
        onCheckedChange={onToggleAll}
        aria-label={allVisibleSelected ? "Deselect all" : "Select all shown"}
      />
      <span className="mr-1 ml-2.5 shrink-0 text-sm font-medium whitespace-nowrap tabular-nums" aria-live="polite">
        {count}
        <span className="max-sm:sr-only"> selected</span>
      </span>
      {canAct && (
        <button type="button" className={BAR_BUTTON} onClick={onDone} disabled={busy || nothing}>
          <Check /> Done
        </button>
      )}
      {canAct && (
        <ReminderSnoozeMenu
          today={today}
          open={snoozeOpen}
          onOpenChange={onSnoozeOpenChange}
          onPick={onSnooze}
          triggerLabel="Snooze"
          triggerClassName={cn(BAR_BUTTON, "text-foreground")}
          align="start"
          disabled={busy || nothing}
        />
      )}
      {lists.length > 1 && (
        <DropdownMenu open={moveOpen} onOpenChange={onMoveOpenChange}>
          <DropdownMenuTrigger className={BAR_BUTTON} disabled={busy || nothing}>
            <FolderInput /> <span className="max-sm:sr-only">Move</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-48">
            <DropdownMenuLabel>Move {count} to</DropdownMenuLabel>
            {lists.map((l) => (
              <DropdownMenuItem key={l.id} onClick={() => onMove(l.id, l.name)}>
                {l.isInbox !== undefined && (
                  <ListGlyph list={{ icon: l.icon ?? null, color: l.color ?? null, isInbox: l.isInbox }} />
                )}
                <span className="truncate">{l.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <button
        type="button"
        className={cn(BAR_BUTTON, "hover:text-destructive")}
        onClick={onDelete}
        disabled={busy || nothing}
      >
        <Trash2 /> <span className="max-sm:sr-only">Delete</span>
      </button>
      <div className="flex-1" />
      <Button variant="ghost" size="icon-sm" aria-label="Clear selection" title="Clear selection (Esc)" className="tap-target relative" onClick={onClear}>
        <X />
      </Button>
    </div>
  );
}

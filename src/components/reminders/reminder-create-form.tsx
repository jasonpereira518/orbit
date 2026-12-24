"use client";

import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { ReminderFormFields } from "@/components/reminders/reminder-form-dialog";
import { buttonVariants } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { tourAnchor } from "@/lib/tour/tour-anchors";

/**
 * "New reminder" in a popover. Controlled when `open` is passed, so the reminders queue's
 * `c` shortcut can open it; uncontrolled otherwise.
 */
export function ReminderCreateForm({
  listId,
  lists,
  open: openProp,
  onOpenChange,
  defaultDue,
  defaultTitle,
}: {
  listId: string | null;
  lists: Array<{ id: string; name: string }>;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** YYYY-MM-DD to prefill: today, where the view lists what is due (`listsDue`). */
  defaultDue?: string | null;
  /** Prefill for the title: a sentence typed into the palette ("remind me to call Sam friday"). */
  defaultTitle?: string | null;
}) {
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = onOpenChange ?? setOpenState;
  // Memoized: the form re-initializes whenever `initial` changes identity.
  const initial = useMemo(
    () => (defaultDue || defaultTitle ? { dueDate: defaultDue ?? null, title: defaultTitle ?? "" } : null),
    [defaultDue, defaultTitle]
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        {...tourAnchor("reminders.new")}
        type="button"
        aria-label="New reminder"
        title="New reminder (c)"
        className={cn(
          buttonVariants(),
          "h-9.5 shrink-0 gap-2 px-4 text-[0.9375rem]",
          // A phone has the card's own button right below, so this one is a quiet plus there.
          "max-sm:size-11 max-sm:bg-transparent max-sm:px-0 max-sm:text-foreground max-sm:hover:bg-muted"
        )}
      >
        <Plus className="size-4.5 max-sm:size-5" />
        <span className="max-sm:sr-only">New reminder</span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="bottom"
        sideOffset={8}
        className="w-[min(calc(100vw-2rem),28rem)] rounded-xl border border-border/70 bg-card p-4 shadow-lg ring-0"
      >
        <div className="mb-3">
          <p className="font-heading text-base font-medium">New reminder</p>
        </div>
        <ReminderFormFields
          open={open}
          onClose={() => setOpen(false)}
          mode="create"
          lists={lists}
          defaultListId={listId}
          initial={initial}
          idPrefix="reminder-create"
        />
      </PopoverContent>
    </Popover>
  );
}

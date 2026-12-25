"use client";

import { useRef, useState } from "react";
import { format } from "date-fns";
import { CalendarRange } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export type TimelineMonth = {
  /** yyyy-MM */
  key: string;
  /** "Mar 2026" */
  label: string;
  /** Its newest entry: where a jump lands. */
  firstId: string;
};

/** The months a history covers, to go straight to one of them. `onSelect` moves the focus there. */
export function TimelineJumpMenu({
  months,
  onSelect,
  onOpen,
}: {
  months: TimelineMonth[];
  onSelect: (month: TimelineMonth) => void;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  // After a jump the focus belongs on the row it went to, which `onSelect` sees to.
  const jumped = useRef(false);
  if (months.length < 2) return null;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) return;
        jumped.current = false;
        onOpen?.();
      }}
    >
      <PopoverTrigger
        render={
          <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" aria-label="Jump to a month">
            <CalendarRange aria-hidden /> Jump
          </Button>
        }
      />
      <PopoverContent align="end" finalFocus={() => !jumped.current} className="max-h-72 w-44 overflow-y-auto p-1">
        <ul aria-label="Timeline months">
          {months.map((month) => (
            <li key={month.key}>
              <button
                type="button"
                onClick={() => {
                  jumped.current = true;
                  setOpen(false);
                  onSelect(month);
                }}
                className="w-full cursor-pointer rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {month.label}
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export function monthKeyFromDate(d: Date | string) {
  return format(new Date(d), "yyyy-MM");
}

export function monthLabel(d: Date | string) {
  return format(new Date(d), "MMM yyyy");
}

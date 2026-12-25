"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { forwardRef, useId, useState, type ReactNode } from "react";
import { ChevronDown, Loader2, Search, SlidersHorizontal, X } from "lucide-react";
import type { ReminderActionKind } from "@/db/schema";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ReminderContactPicker } from "@/components/reminders/reminder-contact-picker";
import { ACTION_KIND_LABELS, REMINDER_ACTION_KINDS } from "@/lib/reminder-action-kind";
import {
  REMINDER_SOURCES,
  REMINDER_SOURCE_LABELS,
  type ReminderSource,
} from "@/lib/reminders-page";
import { cn } from "@/lib/utils";

export type QueueFilters = {
  q: string;
  kinds: ReminderActionKind[];
  sources: ReminderSource[];
  contact: { id: string; name: string } | null;
};

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/**
 * The search box and what narrows the list. Search text is local and debounced by the caller;
 * the rest applies on change.
 */
export const ReminderFilters = forwardRef<
  HTMLInputElement,
  {
    filters: QueueFilters;
    onQChange: (q: string) => void;
    onChange: (patch: Partial<QueueFilters>) => void;
    /** The list is catching up with a view, a search or a filter. */
    busy?: boolean;
    className?: string;
    /** Beside the search box, whatever the width. */
    children?: ReactNode;
  }
>(function ReminderFilters({ filters, onQChange, onChange, busy = false, className, children }, searchRef) {
  const kindLabel =
    filters.kinds.length === 1
      ? ACTION_KIND_LABELS[filters.kinds[0]]
      : filters.kinds.length > 1
        ? `${filters.kinds.length} types`
        : "Type";
  const sourceLabel =
    filters.sources.length === 1
      ? REMINDER_SOURCE_LABELS[filters.sources[0]]
      : filters.sources.length > 1
        ? `${filters.sources.length} sources`
        : "Source";
  const narrowed = filters.kinds.length > 0 || filters.sources.length > 0 || Boolean(filters.contact);
  // On a phone the three wait behind one button, so the list starts higher up.
  const [unfolded, setUnfolded] = useState(narrowed);
  const rest = useId();

  const button = (active: boolean) =>
    cn(
      buttonVariants({ variant: "outline" }),
      "h-10 gap-2 border-border bg-card px-3.5 text-[0.9375rem] font-normal lg:h-9.5",
      active && "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary dark:bg-primary/15"
    );
  const Glass = busy ? Loader2 : Search;

  return (
    <div role="search" className={cn("flex flex-wrap items-center gap-2.5", className)}>
      <div className="flex h-10 min-w-52 flex-1 items-center gap-2.5 rounded-lg border border-border bg-card pr-1.5 pl-3.5 transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 lg:h-9.5">
        <Glass className={cn("size-[1.0625rem] shrink-0 text-muted-foreground", busy && "animate-spin")} aria-hidden />
        <input
          {...tourAnchor("reminders.search")}
          ref={searchRef}
          type="text"
          value={filters.q}
          onChange={(e) => onQChange(e.target.value)}
          onKeyDown={(e) => {
            // Escape clears, then leaves — back to the queue, where the shortcuts live.
            if (e.key === "Escape") {
              if (filters.q) onQChange("");
              else e.currentTarget.blur();
            }
          }}
          placeholder="Search reminders…"
          aria-label="Search reminders"
          aria-keyshortcuts="/"
          autoComplete="off"
          className="h-full min-w-0 flex-1 bg-transparent text-[0.9375rem] outline-none placeholder:text-muted-foreground"
        />
        {filters.q ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="tap-target relative"
            aria-label="Clear search"
            onClick={() => onQChange("")}
          >
            <X className="size-3.5" />
          </Button>
        ) : null}
      </div>
      <button
        type="button"
        aria-label="Filters"
        aria-expanded={unfolded}
        aria-controls={rest}
        onClick={() => setUnfolded(!unfolded)}
        className={cn(button(narrowed), "w-11 px-0 sm:hidden")}
      >
        <SlidersHorizontal aria-hidden className="size-[1.0625rem]" />
      </button>
      {children}
      <div id={rest} className={cn("flex min-w-0 flex-wrap items-center gap-2 sm:order-none lg:gap-2.5", unfolded ? "max-sm:w-full" : "max-sm:hidden")}>
        <DropdownMenu>
          <DropdownMenuTrigger className={button(filters.kinds.length > 0)}>
            {kindLabel}
            <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuLabel>Action type</DropdownMenuLabel>
            {REMINDER_ACTION_KINDS.map((k) => (
              <DropdownMenuCheckboxItem
                key={k}
                checked={filters.kinds.includes(k)}
                onCheckedChange={() => onChange({ kinds: toggle(filters.kinds, k) })}
              >
                {ACTION_KIND_LABELS[k]}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger className={button(filters.sources.length > 0)}>
            {sourceLabel}
            <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuLabel>Where it came from</DropdownMenuLabel>
            {REMINDER_SOURCES.map((s) => (
              <DropdownMenuCheckboxItem
                key={s}
                checked={filters.sources.includes(s)}
                onCheckedChange={() => onChange({ sources: toggle(filters.sources, s) })}
              >
                {REMINDER_SOURCE_LABELS[s]}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <ReminderContactPicker
          value={filters.contact}
          onChange={(contact) => onChange({ contact })}
          placeholder="Person"
          align="end"
          chevron
          triggerClassName={cn(button(Boolean(filters.contact)), "max-w-44")}
        />
        {narrowed && (
          <Button
            variant="ghost"
            size="icon-lg"
            className="tap-target relative"
            aria-label="Clear filters"
            title="Clear filters"
            onClick={() => onChange({ kinds: [], sources: [], contact: null })}
          >
            <X />
          </Button>
        )}
      </div>
    </div>
  );
});

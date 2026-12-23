"use client";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ROW_HOVER_INSET } from "@/lib/interaction";
import { cn } from "@/lib/utils";

/**
 * A measure that explains itself when pressed. A popover rather than a `title`, so the
 * explanation reaches touch screens too. Closeness and Health sit one above the other and both
 * read as "how are we doing" at a glance: saying what each one measures is the fix.
 */
export function ExplainPopover({
  more = "Show what this means",
  className,
  title,
  body,
  children,
}: {
  /** Said after the trigger's own words, for screen readers: added to them rather than
   * replacing them, so voice control finds the button by what is on screen. */
  more?: string;
  className?: string;
  title: string;
  body: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger className={cn("-mx-2.5 cursor-pointer px-2.5 py-2 text-left", ROW_HOVER_INSET, className)}>
        {children}
        <span className="sr-only">{more}</span>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" className="w-80 space-y-2.5 text-sm leading-relaxed">
        <p className="font-medium text-foreground">{title}</p>
        {body}
      </PopoverContent>
    </Popover>
  );
}

/** Label and value lines inside an explanation. */
export function Facts({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="space-y-1.5 border-y border-border py-2.5">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-4">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right font-medium tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

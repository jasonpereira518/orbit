import { useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * One part of a person's page: a heading, one small control opposite it, and what it holds.
 * No box. The main column is spaced by the page; blocks beside it are divided by a line.
 */
export function ProfileSection({
  title,
  action,
  side = false,
  id,
  className,
  children,
}: {
  title: ReactNode;
  action?: ReactNode;
  /** A block in the side column: a small heading under a line. */
  side?: boolean;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      // `wrap-anywhere`: names, facts and links are shown as written, and one long unbroken
      // word otherwise pushes the page wider than a phone.
      className={cn("scroll-mt-24 wrap-anywhere", side && "border-t border-border pt-4.5 pb-5.5", className)}
    >
      <div className={cn("flex items-center justify-between gap-4", side ? "mb-2.5" : "mb-3 min-h-8")}>
        {/* Focusable by script only: where focus goes when the last thing here is dealt with. */}
        <h2 id={headingId} tabIndex={-1} className={cn("outline-none", side ? "text-[0.9375rem]/5 font-semibold" : "type-section")}>
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A list of things divided by lines, each row's own content laid out by its caller. */
export const PROFILE_ROWS = "divide-y divide-border border-t border-border";

/** The words opposite a heading ("Log interaction"), as a button or a link. */
export const PROFILE_ACTION =
  "tap-target relative inline-flex shrink-0 items-center gap-1.5 rounded-md py-1 text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-4";

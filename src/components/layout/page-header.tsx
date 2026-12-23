import type { ComponentProps, ReactNode } from "react";
import { BackLink } from "@/components/layout/back-link";
import { cn } from "@/lib/utils";

/**
 * The title block a signed-in page opens with: the way back to the list it was opened from
 * (detail pages), the page's one <h1>, a line on what the page is for, and the page's own
 * buttons on the right. Pages draw their title through this (docs/brand.md, "Page frame");
 * scripts/smoke-page-shell.ts counts hand-written <h1>s so they don't come back.
 *
 * Kept out on purpose: the dashboard greeting, the contact and event heroes, the
 * Contacts/Recruiters shell (its title animates between the two), Constellation (smaller
 * on phones to leave the chart its height), and whole-page states (locked, coming soon,
 * not found, errors).
 */
export function PageHeader({
  title,
  lead,
  description,
  actions,
  back,
  children,
  className,
}: {
  title: ReactNode;
  /**
   * The one sentence the page opens with (docs/brand.md, "Text styles"). The title steps back
   * to a small label over it; `null` keeps the small title while there is nothing to say.
   */
  lead?: ReactNode;
  /** One line under the title on what the page is for. */
  description?: ReactNode;
  /** The page's own buttons: on the right, or under the title on a phone. */
  actions?: ReactNode;
  /** The list this page was opened from. */
  back?: ComponentProps<typeof BackLink>;
  /** More under the title, such as a detail page's date and people line. */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      {back && <BackLink {...back} />}
      <div className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-3", back && "mt-2")}>
        <div className="min-w-0">
          <h1 className={lead === undefined ? "font-heading text-3xl text-ink" : "type-row text-muted-foreground"}>{title}</h1>
          {lead && <p className="type-lead mt-2 text-ink">{lead}</p>}
          {description && <p className={cn("text-muted-foreground", lead ? "mt-2" : "mt-1")}>{description}</p>}
          {children}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

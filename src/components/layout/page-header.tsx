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
  description,
  lead,
  actions,
  back,
  children,
  className,
}: {
  title: ReactNode;
  /** One line under the title on what the page is for. */
  description?: ReactNode;
  /**
   * The one sentence the page opens with (`src/lib/page-headline.ts`). The title steps down to a
   * small name above it, and stays the page's heading.
   */
  lead?: ReactNode;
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
          <h1 className={lead ? "text-base leading-11 text-muted-foreground sm:leading-9.5" : "font-heading text-3xl text-ink"}>
            {title}
          </h1>
          {description && <p className="mt-1 text-muted-foreground">{description}</p>}
          {children}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {lead && <p className="type-lead mt-1 text-ink sm:mt-2">{lead}</p>}
    </div>
  );
}

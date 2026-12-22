import Link from "next/link";
import { useId, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";

/** One part of the dashboard: a heading, something small opposite it, and its cards. */
export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3 sm:space-y-4">
      <div className="flex min-h-7 flex-wrap items-end justify-between gap-x-4 gap-y-1">
        {/* Focusable by script only: where focus goes when the last thing here is dealt with. */}
        <h2 id={id} tabIndex={-1} className="type-section outline-none">
          {title}
        </h2>
        {aside}
      </div>
      <div className="space-y-3 sm:space-y-5">{children}</div>
    </section>
  );
}

/** A white card on the dashboard. Lines divide what is inside it; no card goes in another. */
export function DashCard({ className, ...props }: React.ComponentProps<"section">) {
  return <section className={cn("panel min-w-0 px-4 py-4.5 sm:px-6 sm:py-5", className)} {...props} />;
}

export function CardHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pb-3">
      <h3 className="type-row">{title}</h3>
      {children}
    </div>
  );
}

export const MORE_LINK =
  "tap-target relative inline-flex shrink-0 items-center gap-1.5 rounded-md py-1 text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50";

export function MoreLink({ href, arrow, children }: { href: string; arrow?: boolean; children: ReactNode }) {
  return (
    <Link href={href} className={MORE_LINK}>
      {children}
      {arrow && <ArrowRight aria-hidden className="size-4" />}
    </Link>
  );
}

"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Lock, Mail, ExternalLink, Search, Star } from "lucide-react";
import type { PublicRecruiter } from "@/lib/recruiters";
import { CompanyChip } from "@/components/recruiters/company-chip";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

function formatAvg(avgRating: number) {
  if (!avgRating) return "—";
  return (avgRating / 10).toFixed(1);
}

export function RecruiterSearch({
  initialQ,
  className,
}: {
  initialQ: string;
  className?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();

  return (
    <form
      className={cn("relative", className)}
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const q = String(fd.get("q") || "").trim();
        const params = new URLSearchParams();
        if (q) params.set("q", q);
        const tab = new URLSearchParams(window.location.search).get("tab");
        if (tab) params.set("tab", tab);
        start(() => {
          router.push(
            `/recruiters${params.toString() ? `?${params}` : ""}`
          );
        });
      }}
    >
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        name="q"
        defaultValue={initialQ}
        placeholder="Search name, firm, specialty…"
        aria-label="Search recruiters"
        className="pl-9"
        disabled={pending}
      />
    </form>
  );
}

export function RecruiterList({
  recruiters,
  emptyMessage,
  clearHref,
}: {
  recruiters: PublicRecruiter[];
  emptyMessage: string;
  /** Set when a search is what emptied the list: where "Clear search" goes. */
  clearHref?: string;
}) {
  if (!recruiters.length) {
    return clearHref ? (
      <EmptyState
        headingLevel={3}
        title="No recruiters match"
        description="Try a different search, or clear it."
        action={
          <Link href={clearHref} className={buttonVariants({ variant: "outline", size: "sm" })}>
            Clear search
          </Link>
        }
      />
    ) : (
      <EmptyState headingLevel={3} description={emptyMessage} />
    );
  }

  return (
    <ul className="divide-y divide-border/60">
      {recruiters.map((r) => (
        <li key={r.id}>
          <Link
            {...tourAnchor("recruiters.row")}
            href={`/recruiters/${r.id}`}
            className="flex flex-wrap items-start justify-between gap-3 px-5 py-4 transition-colors hover:bg-muted/40"
          >
            <div className="min-w-0">
              <p className="font-medium text-ink">{r.fullName}</p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
                {r.firm ? <CompanyChip name={r.firm} size="sm" className="font-medium" /> : "Unknown firm"}
                {r.role ? <span>· {r.role}</span> : null}
                {r.specialty.length && !r.role ? <span>· {r.specialty.slice(0, 3).join(", ")}</span> : null}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {r.myLink && (
                  <>
                    <Badge variant="secondary" className="text-3xs">
                      {r.myLink.status}
                    </Badge>
                    {r.myLink.sharedToPool === 0 && (
                      <Badge variant="outline" className="text-3xs">
                        Kept private
                      </Badge>
                    )}
                  </>
                )}
                {!r.piiUnlocked && (
                  <Badge variant="outline" className="text-3xs text-muted-foreground">
                    <Lock className="mr-1 h-2.5 w-2.5" />
                    Contact locked (1 credit)
                  </Badge>
                )}
                {r.piiUnlocked && r.email && (
                  <span className="flex items-center gap-1 text-3xs text-muted-foreground">
                    <Mail className="h-2.5 w-2.5" />
                    {r.email}
                  </span>
                )}
                {r.piiUnlocked && r.linkedinUrl && (
                  <span className="flex items-center gap-1 text-3xs text-primary">
                    <ExternalLink className="h-2.5 w-2.5" />
                    LinkedIn
                  </span>
                )}
              </div>
            </div>
            <div className="shrink-0 text-right text-xs text-muted-foreground">
              {/* Aggregates count pool-visible links only, so a recruiter only you have
                  logged legitimately reports zero. Saying so beats rendering "★ — (0)",
                  which reads as a bug rather than as "nobody else has rated them". */}
              {r.ratingCount > 0 ? (
                <>
                  <p>
                    <Star aria-hidden className="mr-1 inline size-3 -translate-y-px fill-current" />
                    <span className="sr-only">Rated </span>
                    {formatAvg(r.avgRating)}
                    <span className="text-muted-foreground-subtle">
                      {" "}
                      ({r.ratingCount})
                    </span>
                  </p>
                  <p className="mt-0.5">{r.logCount} logs</p>
                </>
              ) : (
                <p className="text-muted-foreground-subtle">No community ratings</p>
              )}
              {!r.piiUnlocked && (
                <p className="mt-1 text-3xs uppercase tracking-wide">
                  Contact locked
                </p>
              )}
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

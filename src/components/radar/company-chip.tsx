"use client";

import type { CSSProperties } from "react";
import { companyBrandColor, companyBrandText } from "@/lib/company-brand";
import { cn } from "@/lib/utils";

/**
 * Sets `--card-accent` on a `.radar-bento-card` so its outline, subtle tint, ambient shadow,
 * hover lift, and internal hairline divider all belong to that card's company or kind color.
 */
export function bentoCardStyle(color: string | null | undefined): CSSProperties | undefined {
  if (!color) return undefined;
  return { ["--card-accent" as string]: color };
}

/**
 * Soft bento-style gradient wash tinted by a resolved brand or category hex color.
 * Uses `color-mix` with `transparent` so Light and Dark modes adapt cleanly over `--card`.
 */
export function bentoWellStyle(color: string | null | undefined): CSSProperties | undefined {
  if (!color) return undefined;
  return {
    backgroundImage: `linear-gradient(135deg, color-mix(in oklab, ${color} 11%, transparent), color-mix(in oklab, ${color} 3.5%, transparent))`,
  };
}

function companyInitial(company: string): string {
  const trimmed = company.trim();
  const match = trimmed.match(/[A-Za-z0-9]/);
  return match ? match[0].toUpperCase() : trimmed.slice(0, 1).toUpperCase();
}

/**
 * Compact rounded monogram badge anchored to the corner of a ContactAvatar, tinted with
 * Orbit's resolved company brand color (neutral graphite for monochrome brands like Vercel).
 */
export function CompanyMonogramBadge({
  company,
  className,
}: {
  company: string | null | undefined;
  className?: string;
}) {
  const label = company?.trim();
  if (!label) return null;
  const brand = companyBrandColor(label);
  const style: CSSProperties | undefined = brand ? { backgroundColor: brand } : undefined;
  return (
    <span
      title={label}
      aria-hidden
      style={style}
      className={cn(
        "pointer-events-none inline-flex size-4.5 items-center justify-center rounded-[5px] text-[0.625rem] leading-none font-bold text-white shadow-sm ring-2 ring-card",
        !brand && "bg-zinc-700 text-zinc-100 dark:bg-zinc-600",
        className
      )}
    >
      {companyInitial(label)}
    </span>
  );
}

/**
 * Brand-tinted company label matching `DueFollowUpRow` and `SuggestionRow` (`companyBrandText`
 * inline beside the role), with a crisp brand-color dot so Radar keeps strong visual color cues
 * without adding extra bordered pills next to status chips.
 */
export function CompanyPill({
  company,
  className,
}: {
  company: string | null | undefined;
  className?: string;
}) {
  const label = company?.trim();
  if (!label) return null;
  const rawBrand = companyBrandColor(label);
  const textBrand = companyBrandText(label);

  return (
    <span
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1.5 text-xs leading-tight font-semibold",
        !rawBrand && "text-muted-foreground",
        className
      )}
    >
      <span
        aria-hidden
        style={rawBrand ? { backgroundColor: rawBrand } : undefined}
        className={cn("size-1.5 shrink-0 rounded-full", !rawBrand && "bg-muted-foreground/70")}
      />
      <span className={cn("truncate", textBrand?.className)} style={textBrand?.style}>
        {label}
      </span>
    </span>
  );
}

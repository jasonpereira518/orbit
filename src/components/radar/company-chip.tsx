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
 * Soft bento tint keyed to a resolved brand or category hex color. Kept deliberately quiet
 * (5% → 1.5%) so Radar cards stay within Orbit's calm, flat surface palette in both themes.
 */
export function bentoWellStyle(color: string | null | undefined): CSSProperties | undefined {
  if (!color) return undefined;
  return {
    backgroundImage: `linear-gradient(135deg, color-mix(in oklab, ${color} 5.5%, var(--muted)), color-mix(in oklab, ${color} 1.5%, var(--card)))`,
  };
}

function companyInitial(company: string): string {
  const trimmed = company.trim();
  const match = trimmed.match(/[A-Za-z0-9]/);
  return match ? match[0].toUpperCase() : trimmed.slice(0, 1).toUpperCase();
}

/**
 * Subtle rounded monogram badge anchored to the corner of a ContactAvatar, tinted with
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
        "pointer-events-none inline-flex size-4 items-center justify-center rounded-[5px] text-[0.5625rem] leading-none font-bold text-white ring-2 ring-card",
        !brand && "bg-zinc-700 text-zinc-100 dark:bg-zinc-600",
        className
      )}
    >
      {companyInitial(label)}
    </span>
  );
}

/**
 * Inline brand-tinted company name matching `Contacts` list rows and `DueFollowUpRow`
 * (`companyBrandText`, zero extra dot or pill border).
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
  const textBrand = companyBrandText(label);

  return (
    <span
      style={textBrand?.style}
      className={cn(
        "font-medium",
        !textBrand && "text-muted-foreground",
        textBrand?.className,
        className
      )}
    >
      {label}
    </span>
  );
}

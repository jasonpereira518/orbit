"use client";

import type { CSSProperties } from "react";
import { companyBrandColor, companyBrandText } from "@/lib/company-brand";
import { cn } from "@/lib/utils";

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
 * Brand-tinted company pill: soft color-mix background, crisp brand dot, and WCAG-AA
 * contrast-clamped company name via `companyBrandText` (neutral muted styling for monochrome).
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

  const pillStyle: CSSProperties | undefined = rawBrand
    ? {
        ...textBrand?.style,
        backgroundColor: `color-mix(in oklab, ${rawBrand} 11%, transparent)`,
        borderColor: `color-mix(in oklab, ${rawBrand} 26%, transparent)`,
      }
    : undefined;

  return (
    <span
      style={pillStyle}
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-2xs leading-tight font-medium",
        !rawBrand && "border-border/70 bg-muted/60 text-muted-foreground",
        className
      )}
    >
      <span
        aria-hidden
        style={rawBrand ? { backgroundColor: rawBrand } : undefined}
        className={cn("size-1.5 shrink-0 rounded-full", !rawBrand && "bg-muted-foreground/70")}
      />
      <span className={cn("truncate", textBrand?.className)}>{label}</span>
    </span>
  );
}

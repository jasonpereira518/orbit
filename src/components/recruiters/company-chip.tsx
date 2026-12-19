import { BrandLogo } from "@/components/ui/brand-logo";
import { companyBrandText } from "@/lib/company-brand";
import { companyMarkSpec } from "@/lib/company-mark";
import { cn } from "@/lib/utils";

/**
 * A company, branded: its logo in a tile tinted with its color, beside its name in that color.
 *
 * - The logo shows when Orbit knows the company's website (`companyMarkSpec`); otherwise the
 *   tile holds its initial, in the same color, so every company still reads as itself.
 * - The name's tint goes through `companyBrandText`, which holds it at 4.5:1 or better on every
 *   card in both themes. A monochrome brand (Vercel, Notion) renders in the surrounding color.
 * - The tile is decoration: the name beside it is what a screen reader hears.
 *
 * No hooks and no server-only imports, so a client component may render it too.
 */
// `badge` sits on a person's photo (chat cards); `lg` is a company card's own mark.
const TILE = { badge: "size-4 rounded-[5px]", sm: "size-5 rounded", md: "size-6 rounded-md", lg: "size-9 rounded-[10px]" } as const;
const LOGO = { badge: "size-3", sm: "size-3.5", md: "size-4", lg: "size-5" } as const;
const INITIAL = { badge: "text-[0.5625rem]", sm: "text-xs", md: "text-xs", lg: "text-sm" } as const;

export function CompanyMark({
  name,
  size = "md",
  className,
}: {
  name: string;
  size?: keyof typeof TILE;
  className?: string;
}) {
  const spec = companyMarkSpec(name);
  const text = companyBrandText(name);
  const initial = (
    <span
      className={cn("font-semibold leading-none", INITIAL[size], text ? text.className : "text-muted-foreground")}
      style={text?.style}
    >
      {spec.initial}
    </span>
  );
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden", TILE[size], !spec.color && "bg-muted", className)}
      // A badge sits over a photo, so its tint is mixed into an opaque surface, not into nothing.
      style={spec.color ? { backgroundColor: `color-mix(in srgb, ${spec.color} 14%, ${size === "badge" ? "var(--background)" : "transparent"})` } : undefined}
    >
      {spec.domain ? <BrandLogo key={spec.domain} domain={spec.domain} name="" className={LOGO[size]} fallback={initial} /> : initial}
    </span>
  );
}

export function CompanyChip({
  name,
  size = "md",
  className,
}: {
  name: string;
  size?: keyof typeof TILE;
  className?: string;
}) {
  const text = companyBrandText(name);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-2", className)}>
      <CompanyMark name={name} size={size} />
      <bdi className={cn("truncate", text?.className)} style={text?.style}>
        {name}
      </bdi>
    </span>
  );
}

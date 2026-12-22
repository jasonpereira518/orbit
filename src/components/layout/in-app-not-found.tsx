import Link from "next/link";
import { OrbitArt } from "@/components/brand/orbit-art";
import { buttonVariants } from "@/components/ui/button";

/**
 * What a detail page shows when its record isn't there: a mistyped or cut-off link, or
 * something since deleted. Drawn inside the app shell, unlike the root 404, with one way
 * back to the list. Each detail route's not-found.tsx renders this in its own words. A
 * server component on purpose: Next sends a segment's not-found with every page under it.
 */
export function InAppNotFound({
  title,
  body,
  back,
}: {
  title: string;
  body: string;
  back: { href: string; label: string };
}) {
  return (
    <div className="mx-auto flex min-h-[50dvh] max-w-lg flex-col items-center justify-center gap-4 px-6 py-16 text-center">
      <OrbitArt name="black_hole" size={96} />
      <h1 className="font-heading text-3xl tracking-tight text-ink">{title}</h1>
      <p className="text-muted-foreground">{body}</p>
      <Link href={back.href} className={buttonVariants()}>
        Back to {back.label}
      </Link>
    </div>
  );
}

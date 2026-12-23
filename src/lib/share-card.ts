import type { Metadata } from "next";
import { getAppBaseUrl } from "@/lib/app-url";

/**
 * The picture an app shows when someone shares a link to a public Orbit page: sunrise over the
 * East Coast (docs/brand.md, "Link picture").
 *
 * Spread it into a public page's `metadata`, or a layout's that holds only public pages. It names
 * no title or description on purpose: Next fills both from the page, so each link still says which
 * page it opens.
 *
 * Never put it in the root layout, the `(site)` layout or an `opengraph-image` file. All three
 * would reach the waitlist pages, which must not describe the app (`lib/waitlist-host.ts`).
 *
 * Apps remember a picture by its address, so a changed picture needs a new number.
 */
export const SHARE_CARD = {
  openGraph: {
    type: "website",
    siteName: "Orbit",
    images: [
      {
        url: `${getAppBaseUrl()}/brand/orbit-share-1.jpg`,
        width: 1200,
        height: 630,
        type: "image/jpeg",
        alt: "Sunrise over the East Coast at night, seen from space, with thin gold lines linking cities. Orbit: Keep your connections in Orbit.",
      },
    ],
  },
  twitter: { card: "summary_large_image" },
} satisfies Metadata;

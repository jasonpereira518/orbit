import type { Metadata } from "next";
import { LandingPage } from "@/components/landing/landing-page";
import { isClerkConfigured, isDemoMode } from "@/lib/demo-account"; // not `@/lib/auth`: that loads `@/db`, which queries on load
import { SHARE_CARD } from "@/lib/share-card";
import { areSignUpsClosed } from "@/lib/signup-mode";

/** Title and description are the root layout's defaults, which describe this page. */
export const metadata: Metadata = { ...SHARE_CARD };

/* Remade in the background at most every ten minutes, which is how long the closing button takes to
 * notice sign-ups opening or closing. `force-static` is what lets a static page ask Clerk at all: the
 * question is a `no-store` fetch, and one of those otherwise makes every visit a server render.
 * (`fetchCache = "force-cache"` does not help: it still does.) */
export const revalidate = 600;
export const dynamic = "force-static";

/**
 * Static, and served from the CDN. It used to call `auth()` so a signed-in visitor saw
 * "Open app" from the first frame — which made the most-visited page in the product a
 * server render for everyone. The auth controls now resolve the signed-in variant in the
 * browser after hydration (`LandingAuthControls`); the rare signed-in visitor sees the
 * signed-out buttons for a few hundred milliseconds, and everyone gets a cached page.
 */
export default async function MarketingPage() {
  return (
    <LandingPage
      clerkOn={isClerkConfigured()}
      demoMode={isDemoMode()}
      signUpsClosed={await areSignUpsClosed()}
    />
  );
}

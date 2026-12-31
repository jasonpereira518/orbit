import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { withBotId } from "botid/next/config";
import { buildSecurityHeaders } from "./src/lib/security-headers";
import {
  hostMatchValue,
  localWaitlistRewrites,
  waitlistHost,
  waitlistReferralRewrites,
  waitlistRedirects,
  waitlistRewrites,
} from "./src/lib/waitlist-host";
import { CAPTURE_BODY_SIZE_LIMIT } from "./src/lib/capture-limits";
import { adminRedirects } from "./src/lib/admin-redirects";

/**
 * Cache policy for the images in `public/`. Next serves them `max-age=0` (revalidate on every
 * load), and most are not fingerprinted, so they cannot be `immutable`. Without this, every
 * revisit to the landing page spent a conditional request on each of its ten hero images,
 * and each one is a round trip before the art can paint. A day fresh plus a week of
 * stale-while-revalidate keeps updates flowing: the first view after a change may show the
 * old file, the next shows the new one.
 *
 * Scoped by directory AND extension on purpose. `/waitlist/<slug>` is a page and `/imports`
 * is a redirect, so a bare directory match would cache routes; `orbit-sw.js` and the audio
 * worklet are not listed, because a service worker must always be re-checked.
 */
const STATIC_IMAGE_CACHE = "public, max-age=86400, stale-while-revalidate=604800";
const staticAssetCaching = [
  "/landing/:file(.+\\.(?:avif|png|webp))",
  "/guides/:file(.+\\.png)",
  "/avatars/:file(.+\\.png)",
  "/integrations/:file(.+\\.png)",
  "/imports/:file(.+\\.webp)",
  "/waitlist/:file(.+\\.(?:png|webp|gif))",
  "/orbit-logo.png",
  // The emails' pictures. The emails' font has no version in its name, so it is not here.
  "/brand/:file(mail-.+\\.(?:jpg|png))",
].map((source) => ({ source, headers: [{ key: "Cache-Control", value: STATIC_IMAGE_CACHE }] }));

/**
 * Emails set their headline in Fraunces, loaded from here. A mail app reads the page from an origin
 * of its own, and a browser refuses a font from another origin unless the answer allows it.
 */
const mailFontAccess = {
  source: "/brand/fraunces-500.woff2",
  headers: [{ key: "Access-Control-Allow-Origin", value: "*" }],
};

const realNodeModulesDir = (() => {
  try {
    const target = fs.realpathSync(path.join(import.meta.dirname, "node_modules"));
    if (target !== path.join(import.meta.dirname, "node_modules")) {
      return target;
    }
  } catch {}
  return null;
})();

const nextConfig: NextConfig = {
  // No `X-Powered-By: Next.js`: the exact framework is no one's business but ours.
  poweredByHeader: false,
  // On Vercel the type-check is `npm run typecheck:fast` (TypeScript 7, ~4x faster), run ahead of
  // a production build by scripts/vercel-build.sh (previews leave it to CI), so a type error
  // fails in seconds instead of after the compile, and Next's own pass (~90s on the 2-core build machine, serial after the compile)
  // is skipped. Everywhere else it stays on: CI's required `typecheck · lint · build` job runs
  // tsc and then a full `next build`. Its package is scripts/ts7 (why it is not the root one).
  typescript: { ignoreBuildErrors: Boolean(process.env.VERCEL) },
  // `*.bench.tsx` routes (the constellation benchmark, src/app/bench) exist only in a build
  // made with ORBIT_BENCH=1, so no deployed build ever contains them.
  pageExtensions: [
    "tsx",
    "ts",
    "jsx",
    "js",
    ...(process.env.ORBIT_BENCH === "1" ? ["bench.tsx"] : []),
  ],
  // HSTS, nosniff, referrer and frame policies, and a Content-Security-Policy that starts
  // report-only (CSP_ENFORCE=1 to enforce). See src/lib/security-headers.ts.
  //
  // The waitlist's own domain (WAITLIST_HOST) gets a policy of its own that names no
  // other origin. Stealth's `noindex` is NOT here: stealth is a runtime switch (the admin
  // console's), so the proxy sets it per response. See src/lib/waitlist-host.ts.
  async headers() {
    const base = {
      dev: process.env.NODE_ENV !== "production",
      enforce: process.env.CSP_ENFORCE === "1",
      clerkPublishableKey: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    };
    const appHeaders = buildSecurityHeaders(base);
    const host = waitlistHost();
    if (!host) return [{ source: "/(.*)", headers: appHeaders }, ...staticAssetCaching, mailFontAccess];
    const match = [{ type: "host" as const, value: hostMatchValue(host) }];
    return [
      {
        source: "/(.*)",
        has: match,
        headers: buildSecurityHeaders({ ...base, surface: "waitlist" }),
      },
      { source: "/(.*)", missing: match, headers: appHeaders },
      ...staticAssetCaching,
      mailFontAccess,
    ];
  },
  // The waitlist host serves the waitlist and nothing else. Redirects run before the proxy
  // and before public/ is served, which is why the allowlist lives here rather than in
  // src/proxy.ts. Stealth's redirects on the app host are the proxy's: they change at runtime.
  async redirects() {
    return [
      ...adminRedirects(),
      ...waitlistRedirects(),
      // Imports is the Imports tab on /capture. Here rather than a redirect() in a page: this
      // is a real 307, so the browser keeps an old link's `#import-panel-*` hash (a page's
      // redirect lands after streaming starts and loses it). The query passes through.
      { source: "/imports", destination: "/capture?mode=imports", permanent: false },
      // The setup wizard folded into /onboarding; old bookmarks still land there.
      { source: "/onboarding/wizard", destination: "/onboarding", permanent: false },
      // The page is /graph; people type the product's name for it.
      { source: "/constellation", destination: "/graph", permanent: false },
    ];
  },
  async rewrites() {
    return { beforeFiles: [...waitlistRewrites(), ...waitlistReferralRewrites(), ...localWaitlistRewrites()], afterFiles: [], fallback: [] };
  },
  env: {
    // Inlined at build time; /api/health reports it so "which build is this" has an answer
    // even when the sha is unhelpful (a redeploy of the same commit).
    BUILD_TIME: new Date().toISOString(),
  },
  // drizzle-orm is deliberately NOT here. As an external it loads through Node's ESM loader
  // on every cold instance — its package root re-exports ~440 files, each read, parsed and
  // linked one by one — which measured ~220ms of a 310ms route's module load, before any
  // query. Bundled, Turbopack keeps only what is imported and ships it inside the route's
  // chunks. (`scripts/dev/cold-start-report.cjs` measures this per route.)
  serverExternalPackages: [
    "@electric-sql/pglite",
    "@neondatabase/serverless",
    "@google/genai",
    "sharp",
  ],
  // PGlite is the local-development database and only runs when DATABASE_URL is unset, but
  // it is a serverExternalPackage, so the file tracer copies its 21MB of WASM into every
  // serverless function that touches the db (~96 of 104), and Vercel bills that as Functions
  // Storage per deployment. Gated on VERCEL so a local `next build` + `next start` on PGlite
  // (demo mode) still finds it. `src/db/index.ts` imports it lazily, so nothing loads it here.
  ...(process.env.VERCEL
    ? {
        outputFileTracingExcludes: {
          "/*": [
            "./node_modules/@electric-sql/pglite/**/*",
            "./node_modules/sharp/**/*",
            "./node_modules/@img/**/*",
          ],
        },
      }
    : {}),
  // The photo encoder gets back the `sharp` excluded above. The exclude also stops the tracer
  // from reading `sharp`, so it never sees what `sharp` itself imports: every package it needs
  // must be named here. `detect-libc` was missing at first, and no photo was ever encoded.
  // scripts/smoke-avatar-encode.ts fails when this list is not enough.
  //
  // The ticket-image route reads its fonts and the planet art from disk at request time;
  // without this the deploy bundle omits them and the route 500s only in production.
  outputFileTracingIncludes: {
    ...(process.env.VERCEL
      ? {
          "/api/avatars/encode": [
            "./node_modules/sharp/**/*",
            "./node_modules/@img/**/*",
            "./node_modules/detect-libc/**/*",
          ],
        }
      : {}),
    "/api/interest-list/ticket-image": [
      "./src/app/api/interest-list/ticket-image/fonts/*",
      "./public/landing/planets/*.png",
    ],
  },
  // Dev logs every Server Function call with its arguments by default, which prints the
  // API keys a person saves in Settings (saveAiSettings, saveOutreachSettings) into the
  // terminal verbatim.
  logging: {
    serverFunctions: false,
  },
  experimental: {
    // On Vercel, production only. Changing compile-wide config (`optimizePackageImports`, for one)
    // makes a build on the restored cache peak far higher than one with no cache: 7.2 GB against
    // 4.3 GB, which killed the 8 GB production build on Dec 29 2026. scripts/vercel-build.sh clears
    // production's cache when that config changes; previews, which restore other branches' caches,
    // go without. Simplify both once https://github.com/vercel/next.js/issues/99579 is fixed.
    turbopackFileSystemCacheForBuild: !process.env.VERCEL || process.env.VERCEL_ENV === "production",
    // Route navigations animate via React's <ViewTransition> (route-transition.tsx). Since
    // Next 16.3 the App Router enables it with no flag, and `viewTransition` is no longer a
    // valid experimental key (it fails the build's type check).
    // Client router cache for dynamic pages. The default (0) re-renders a page on the
    // server on every visit, so going back to a tab you left seconds ago showed its
    // skeleton again for ~350ms minimum — React holds a Suspense reveal for 300ms once a
    // fallback is on screen. With 30s, a revisit inside the window is served from the
    // client (measured ~50ms, no skeleton; scripts/dev/nav-timing.mjs).
    //
    // Staleness is bounded by more than the timer: any Server Action that calls
    // revalidatePath/revalidateTag/refresh purges the whole client cache, the import and
    // capture watchers call router.refresh() when a job lands, and notifications come from
    // the app pulse, not from page renders. A NEW mutation path must do one of those, or a
    // quick revisit can show the pre-mutation page for up to this long.
    //
    // `static` is how long a FULL prefetch stays usable — the sidebar's `prefetchFull`
    // links (Dashboard, Contacts and Reminders; see app-nav.ts) render the whole destination
    // ahead of the click. The default is 5 minutes, which would let a click show a page that
    // old; 60s bounds that, and hovering a link whose prefetch has expired fetches it again,
    // so a mouse user still usually lands on warm data. It also covers statically generated
    // pages, which is harmless: those change only on deploy.
    staleTimes: { dynamic: 30, static: 60 },
    // Tree-shake icon/date/motion/clerk imports across the app bundle.
    optimizePackageImports: [
      "lucide-react",
      "date-fns",
      "motion",
      "@clerk/nextjs",
      "@clerk/ui",
    ],
    // Capture media (voice/photos) is sent as base64 through server actions.
    serverActions: {
      bodySizeLimit: CAPTURE_BODY_SIZE_LIMIT,
    },
    // MUST MATCH the server action limit above. `src/proxy.ts` exists and its matcher
    // covers server action POSTs, so Next buffers every non-GET body in memory — and at
    // the 10MB default it silently truncates anything larger and lets the request through
    // with a partial body instead of failing. See src/lib/capture-limits.ts.
    proxyClientMaxBodySize: CAPTURE_BODY_SIZE_LIMIT,
    ...(realNodeModulesDir
      ? {
          turbopackAdditionalRoots: {
            linkedModules: {
              path: path.dirname(realNodeModulesDir),
              ignoreIfMissing: true,
            },
          },
        }
      : {}),
  },
  // Turbopack can fail to resolve @clerk/shared's wildcard `./*` package exports.
  turbopack: {
    // Worktrees live inside the main checkout (.claude/worktrees/*), so without this Next
    // walks up past the worktree's own package-lock.json, picks the main checkout's, and
    // makes THAT the project root: every worktree's dev server then covers all the others.
    // Pinned, a cold .next went from 1.6 GB to 280 MB and first compiles got ~20% faster.
    root: process.env.TURBOPACK_ROOT || import.meta.dirname,
    resolveAlias: {
      "@clerk/shared/apiUrlFromPublishableKey":
        "./node_modules/@clerk/shared/dist/apiUrlFromPublishableKey.mjs",
      "@clerk/shared/underscore":
        "./node_modules/@clerk/shared/dist/underscore.mjs",
    },
  },
};

// Vercel BotID (the waitlist join): proxies its challenge script under BOTID_PATH_PREFIX
// (src/lib/waitlist-host.ts) by appending to `beforeFiles` and adding headers for that path.
//
// Sentry's build plugin: injects the instrumentation and, when SENTRY_AUTH_TOKEN is set,
// uploads source maps. Without org/project/token it is a no-op wrapper, so local builds
// and previews are unaffected. Only Turbopack-safe options are passed.
export default withSentryConfig(withBotId(nextConfig), {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.CI,
  telemetry: false,
  widenClientFileUpload: true,
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
  // Off: the manifest is every dynamic route in the app (`/contacts/:id`, `/capture/:batchId`,
  // `/admin/users/:userId`…), inlined into the client bundle every page loads — the
  // waitlist's own domain included, where the app's page names must not appear. Its only
  // job is grouping browser transactions by route pattern.
  routeManifestInjection: false,
});

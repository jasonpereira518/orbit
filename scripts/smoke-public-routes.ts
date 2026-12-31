/**
 * Asserts that every marketing page is reachable without signing in. Marketing pages live in
 * two places since Clerk was taken off the top of the funnel: `src/app/(site)/` (the landing
 * page, /interest and the docs, which load no Clerk) and `src/app/(clerk)/(marketing)/`
 * (/pricing, which does). Both are scanned — dropping either would silently stop checking
 * the pages in it, and the failure only shows in production.
 *
 * This exists because the failure mode is invisible in development: `proxy.ts` only calls
 * `auth.protect()` when Clerk is configured, so locally (no keys) every route returns 200
 * and a missing entry looks fine. In production the same page 404s for every signed-out
 * visitor — which, for marketing pages, is the entire audience.
 *
 * Run: npx tsx scripts/smoke-public-routes.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createRouteMatcher } from "@clerk/nextjs/server";
import { NextRequest } from "next/server";
import robots from "../src/app/robots";
import sitemap from "../src/app/sitemap";
import { PUBLIC_ROUTES, isAppRoute } from "../src/lib/public-routes";
import { BOTID_PATH_PREFIX, WAITLIST_ALLOWED_PATHS } from "../src/lib/waitlist-host";
import proxy, { config as proxyConfig } from "../src/proxy";

const MARKETING_DIRS = ["src/app/(site)", "src/app/(clerk)/(marketing)"];
const PUBLIC_DIR = "public";

/** Every distinct file extension actually shipped in `public/`. */
function publicAssetExtensions(dir = PUBLIC_DIR): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (current: string, prefix: string) => {
    for (const entry of readdirSync(current)) {
      // Dotfiles are OS/editor junk (.DS_Store, .gitkeep), never assets we ship — and they
      // are gitignored, so CI never sees them. Treating them as shipped made a local run fail.
      if (entry.startsWith(".")) continue;
      const full = join(current, entry);
      if (statSync(full).isDirectory()) {
        walk(full, `${prefix}/${entry}`);
        continue;
      }
      const ext = entry.includes(".") ? entry.split(".").pop()! : "";
      // Remember one real example path per extension so a failure names a real file.
      if (ext && !found.has(ext)) found.set(ext, `${prefix}/${entry}`);
    }
  };
  walk(dir, "");
  return found;
}

/**
 * The matcher entry whose negative lookahead lists the static extensions middleware skips.
 * Next compiles these entries as regexes, so testing it the same way is faithful.
 */
const exclusionEntry = proxyConfig.matcher.find((m) => m.includes("_next"))!;
const exclusionRe = new RegExp(`^${exclusionEntry}$`);

/** Every route a `page.tsx` under the marketing group serves, as a URL path. */
function marketingRoutes(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      // Route groups like (marketing) contribute no path segment.
      const segment = entry.startsWith("(") && entry.endsWith(")") ? "" : `/${entry}`;
      out.push(...marketingRoutes(full, prefix + segment));
    } else if (entry === "page.tsx") {
      out.push(prefix === "" ? "/" : prefix);
    }
  }
  return out;
}

const isPublic = createRouteMatcher([...PUBLIC_ROUTES]);

// The matcher only reads `req.nextUrl.pathname`, so a stub is enough and avoids
// constructing a full NextRequest outside a server runtime.
const check = (path: string) =>
  isPublic({ nextUrl: { pathname: path } } as Parameters<typeof isPublic>[0]);

async function main() {
  const routes = MARKETING_DIRS.flatMap((dir) => marketingRoutes(dir)).sort();
  console.log(`Marketing routes found: ${routes.join(", ")}\n`);

  const missing: string[] = [];
  for (const route of routes) {
    const ok = check(route);
    console.log(`  ${ok ? "ok  " : "FAIL"} ${route} ${ok ? "is public" : "is NOT public"}`);
    if (!ok) missing.push(route);
  }

  // Routes that must stay behind auth. `/upgrade` is the important one: it is a purchase
  // page in the same visual world as the marketing site, so it is easy to mistake for
  // another marketing page and make public — but checkout needs a user to attribute the
  // payment to.
  const mustBeGuarded = ["/dashboard", "/upgrade", "/settings"];
  const leaked: string[] = [];
  for (const route of mustBeGuarded) {
    const ok = !check(route);
    console.log(`  ${ok ? "ok  " : "FAIL"} ${route} stays protected`);
    if (!ok) leaked.push(route);
  }
  // Every non-public page under (clerk) is an app route: the proxy sends signed-out visitors
  // to sign in only for APP_ROUTE_PREFIXES and 404s every other path. A page missing from the
  // list is not leaked (its layout still guards it) but would 404 instead of offering sign-in.
  const appPages = marketingRoutes("src/app/(clerk)").filter((r) => !check(r));
  const unlisted = appPages.filter((r) => !isAppRoute(r));
  const matcherCases: Array<[string, boolean]> = [
    ["/dashboard", true], ["/contacts/c_1", true], ["/admin/users", true],
    ["/&", false], ["/$", false], ["/contactsx", false], ["/nope", false], ["/", false],
  ];
  const wrongMatch = matcherCases.filter(([p, want]) => isAppRoute(p) !== want).map(([p]) => p);
  const appRouteProblems = [
    ...unlisted.map((r) => `${r} is an app page missing from APP_ROUTE_PREFIXES`),
    ...wrongMatch.map((p) => `isAppRoute(${JSON.stringify(p)}) is wrong`),
  ];
  console.log(`  ${appRouteProblems.length === 0 ? "ok  " : "FAIL"} every app page is in APP_ROUTE_PREFIXES; unknown paths are not app routes`);

  // Internal job routes. Vercel Cron, the ops scheduler and the app's own self-continuation
  // `fetch` carry no Clerk session, so these must be exempt from `auth.protect()` — they
  // authenticate with CRON_SECRET via `isInternalRequest()` instead. One missing here means
  // the cron never runs and a long import cannot continue, and it only shows in production.
  const internalRoutes = [
    "/api/imports/process-stalled",
    "/api/email/drain",
    "/api/imports/imp_abc123/continue",
    "/api/capture/jobs/job_abc123/run",
    "/api/avatars/encode",
    "/api/embeddings/backfill",
    "/api/work-history/research",
    "/api/work-history/sweep",
    "/api/contacts/name-sweep",
    "/api/closeness/recalibrate",
    "/api/linkedin/timeline-events/backfill",
    "/api/cron/tick",
    "/api/ops/sweep",
    "/api/ops/rollup",
    "/api/sync/run",
    "/api/radar/run",
    "/api/radar/web",
    "/api/radar/digest",
    // Radar's Monday email's off switch: a mail client (or Gmail's own unsubscribe button)
    // has no session. The signed token in the query is the credential.
    "/api/radar/digest/unsubscribe",
    // Every link in Orbit's emails, often opened signed out; it reads and writes no data.
    "/api/mail/open",
    "/api/webhooks/outbound/drain",
    // The public API and MCP server authenticate with a per-user API key, which Clerk cannot
    // see. They are listed here so an unauthenticated call gets a JSON 401 rather than a 302
    // to a sign-in page — and asserted here because dropping them would silently break every
    // third-party integration with no test failing, exactly the way the job routes broke and
    // stayed broken until Sept 2026.
    "/api/v1/me",
    "/api/v1/events",
    "/api/v1/contacts",
    "/api/mcp",
    // The uptime monitor has no session either.
    "/api/health",
    // Browsers report CSP violations without one.
    "/api/csp-report",
    // Crawlers have no session either. The matcher skips these two now; this list is the net
    // if that ever regresses (a crawler would otherwise be redirected to sign-in).
    "/robots.txt",
    "/sitemap.xml",
    // The phone half of note scanning, authenticated by the opaque token in the path. If
    // these fall out of PUBLIC_ROUTES the QR code leads to a sign-in page in production
    // and nowhere else — the phone has no session and cannot get one usefully.
    "/scan/orb_scan_7f3a9c2b_" + "a".repeat(43),
    "/api/scan/orb_scan_7f3a9c2b_" + "a".repeat(43) + "/pages",
    // Vercel BotID's proxy: the waitlist join's POSTs need its proof, signed out.
    `/${BOTID_PATH_PREFIX}/tl`,
    // The page-view beacon, anonymous by design: at its neutral path (ad-blocker lists match a
    // generic /api/track) and at the old one, kept as an alias for one release.
    "/api/p/v",
    "/api/track",
    // The extension's uninstall page opens in a browser with no Orbit session at all.
    "/api/extension/uninstalled",
  ];
  const blocked: string[] = [];
  for (const route of internalRoutes) {
    const ok = check(route);
    console.log(`  ${ok ? "ok  " : "FAIL"} ${route} ${ok ? "is exempt from Clerk" : "is behind Clerk"}`);
    if (!ok) blocked.push(route);
  }

  // The crawler files: every sitemap entry is a public page, none is disallowed by robots,
  // and robots points at the sitemap. The waitlist host must not serve either file.
  const crawlerProblems: string[] = [];
  const base = new URL(String(robots().sitemap)).origin;
  const disallowed = ([] as string[]).concat((robots().rules as { disallow?: string | string[] }).disallow ?? []);
  for (const { url } of sitemap()) {
    const path = new URL(url).pathname;
    if (!url.startsWith(base)) crawlerProblems.push(`${url} is not on the app origin`);
    if (!check(path)) crawlerProblems.push(`${path} is in the sitemap but not public`);
    if (disallowed.some((d) => path !== "/" && path.startsWith(d))) crawlerProblems.push(`${path} is in the sitemap but disallowed by robots`);
  }
  // /interest still carries waitlist copy on the app domain; it is reachable but not advertised.
  if (sitemap().some(({ url }) => new URL(url).pathname === "/interest")) crawlerProblems.push("/interest is in the sitemap");
  if (String(robots().sitemap) !== `${base}/sitemap.xml`) crawlerProblems.push("robots does not point at /sitemap.xml");
  if (WAITLIST_ALLOWED_PATHS.some((p) => /robots|sitemap/.test(p))) crawlerProblems.push("the waitlist host allows a crawler file");
  console.log(`\n  ${crawlerProblems.length === 0 ? "ok  " : "FAIL"} sitemap entries are public and not disallowed by robots`);

  // The beacon's rename (audit D5): the client posts to the neutral path, the old path still
  // answers for cached clients, and the waitlist host serves both.
  const beaconProblems: string[] = [];
  const beacon = readFileSync("src/components/analytics/pageview-beacon.tsx", "utf8");
  if (!beacon.includes('"/api/p/v"')) beaconProblems.push("the beacon does not post to /api/p/v");
  if (beacon.includes('"/api/track"')) beaconProblems.push("the beacon still posts to /api/track");
  if (!existsSync("src/app/api/p/v/route.ts")) beaconProblems.push("src/app/api/p/v/route.ts is missing");
  if (!/export \{ POST \} from "@\/app\/api\/p\/v\/route"/.test(readFileSync("src/app/api/track/route.ts", "utf8"))) {
    beaconProblems.push("/api/track is no longer a thin alias of /api/p/v");
  }
  if (!WAITLIST_ALLOWED_PATHS.includes("api/p/v$" as never) || !WAITLIST_ALLOWED_PATHS.includes("api/track$" as never)) {
    beaconProblems.push("the waitlist host does not allow both beacon paths");
  }
  console.log(`  ${beaconProblems.length === 0 ? "ok  " : "FAIL"} the beacon posts to /api/p/v; /api/track is an alias; the waitlist host serves both`);
  crawlerProblems.push(...beaconProblems);

  // Static assets in public/. `proxy.ts`'s matcher skips middleware for a fixed list of
  // extensions; anything missing from that list is matched, fails isPublicRoute and gets a
  // 307 to /sign-in instead of its bytes. Invisible in dev for the same reason as above,
  // and for a <picture> it is unrecoverable — once a <source> matches by type the browser
  // commits to that URL and never falls back to the <img>. That is how `avif` blanked every
  // planet on the marketing hero while the .png and .webp siblings served fine.
  console.log("");
  const assets = publicAssetExtensions();
  const gated: string[] = [];
  for (const [ext, example] of [...assets].sort()) {
    const ok = !exclusionRe.test(example);
    console.log(`  ${ok ? "ok  " : "FAIL"} .${ext} bypasses middleware (${example})`);
    if (!ok) gated.push(`.${ext} (e.g. ${example})`);
  }

  // Bots and crawlers: `.txt`, `.xml` and `.json` paths outside /api skip Clerk middleware
  // entirely. Anything an app route could serve (pages, API routes of any extension, Clerk's
  // own proxy) must still run it.
  const proxyEntries = proxyConfig.matcher.map((m) => new RegExp(`^${m}$`));
  const runsProxy = (path: string) => proxyEntries.some((re) => re.test(path));
  const skipped = ["/robots.txt", "/sitemap.xml", "/ads.txt", "/package.json", "/wp-sitemap.xml", "/.env.json"];
  const guarded = [
    "/", "/pricing", "/dashboard", "/contacts/abc", "/sign-in", "/interest/some.name",
    "/api/v1/openapi.json", "/api/x.txt", "/__clerk/v1/client", "/.well-known/oauth-protected-resource",
    "/contacts/john.xmlson", "/robots.txt.bak",
  ];
  const matcherProblems = [
    ...skipped.filter(runsProxy).map((p) => `${p} still runs the proxy`),
    ...guarded.filter((p) => !runsProxy(p)).map((p) => `${p} skips the proxy`),
  ];
  console.log(`\n  ${matcherProblems.length === 0 ? "ok  " : "FAIL"} bot paths skip the proxy; app, API and Clerk paths still run it`);
  crawlerProblems.push(...matcherProblems);

  // The uptime probe passes straight through. Every other request leaves with its pathname
  // forwarded (`withPathname`), which is how to tell that Clerk and the stealth read, a
  // database statement, ran for it: a monitor polling /api/health must not cause either.
  const forwarded = async (path: string) =>
    (await proxy(new NextRequest(`https://app.test${path}`), {} as never))?.headers.has("x-middleware-request-x-pathname") ?? false;
  const probeProblems = [
    ...((await forwarded("/api/health")) ? ["/api/health still runs the full proxy"] : []),
    ...((await forwarded("/api/healthz")) ? [] : ["/api/healthz skips the proxy"]),
    ...((await forwarded("/api/v1/contacts")) ? [] : ["/api/v1/contacts skips the proxy"]),
  ];
  console.log(`  ${probeProblems.length === 0 ? "ok  " : "FAIL"} the health probe passes through the proxy untouched; other API paths do not`);
  crawlerProblems.push(...probeProblems);

  const guardedOk = leaked.length === 0;

  if (gated.length > 0) {
    console.error(
      `\nFAILED: ${gated.join(", ")} in public/ is matched by the proxy matcher, so it will` +
        ` be answered by Clerk in production (a 404 protect-rewrite for a signed-out` +
        ` asset request, or a 307 to /sign-in) instead of serving. Add the extension to the` +
        ` negative lookahead in src/proxy.ts.`
    );
  }

  if (missing.length > 0 || !guardedOk || blocked.length > 0 || gated.length > 0 || crawlerProblems.length > 0 || appRouteProblems.length > 0) {
    if (appRouteProblems.length > 0) {
      console.error(`\nFAILED: ${appRouteProblems.join("; ")} (src/lib/public-routes.ts)`);
    }
    if (missing.length > 0) {
      console.error(
        `\nFAILED: add ${missing.join(", ")} to PUBLIC_ROUTES in src/lib/public-routes.ts`
      );
    }
    if (leaked.length > 0) {
      console.error(
        `\nFAILED: ${leaked.join(", ")} must NOT be in PUBLIC_ROUTES — they require a session`
      );
    }
    if (crawlerProblems.length > 0) {
      console.error(`\nFAILED: ${crawlerProblems.join("; ")}`);
    }
    if (blocked.length > 0) {
      console.error(
        `\nFAILED: ${blocked.join(", ")} must be in PUBLIC_ROUTES — cron and self-continuation calls carry no Clerk session`
      );
    }
    process.exit(1);
  }
  console.log("\nAll marketing routes are publicly reachable.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import { BOTID_PATH_PREFIX } from "@/lib/waitlist-host";

/**
 * Routes reachable without a Clerk session.
 *
 * Kept out of `proxy.ts` so it can be asserted against the filesystem: every page under
 * `src/app/(site)/` and `src/app/(clerk)/(marketing)/` must appear here. A marketing page
 * missing from this list is
 * served only to signed-in users, which means the visitors it exists to convert get a
 * 404 — and only in production, since the middleware skips protection entirely when
 * Clerk is unconfigured locally. `scripts/smoke-public-routes.ts` enforces it.
 */
export const PUBLIC_ROUTES = [
  "/",
  "/pricing",
  // The standalone interest-list page. Its form posts to a server action, which is not
  // matched here — actions POST to the page's own URL, so a public page covers them.
  "/interest",
  // The waitlist's own privacy notice (served at /privacy on the waitlist domain).
  "/interest/privacy",
  // A person's referral link, `/waitlist/<slug>`, which next.config rewrites to /interest.
  // The proxy sees the path as requested, before the rewrite.
  "/waitlist/(.*)",
  "/privacy",
  // How to connect an assistant. A setup guide whose whole audience is people deciding
  // whether to sign up, so it must be readable signed out.
  "/connect",
  "/terms",
  "/contact",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/api/webhooks(.*)",
  // Calendar clients (Google, Apple, Outlook) cannot complete a Clerk session. The feed
  // is authenticated by the opaque token in its path instead.
  "/api/calendar/(.*)",
  // Clicked from an email, by someone who has never signed in. Authenticated by the
  // opaque token in the query string instead, same pattern as the calendar feed above.
  "/api/interest-list/unsubscribe",
  // Radar's Monday email's off switch, clicked from a mail client (and called directly by
  // Gmail's and Yahoo's unsubscribe buttons). Authenticated by the signed token in the query.
  "/api/radar/digest/unsubscribe",
  // The credit emails' off switch (80% and 100% of the monthly AI credits): same shape as
  // Radar's, authenticated by the signed token in the query.
  "/api/credits/email/unsubscribe",
  // Every link in Orbit's emails, opened before anyone has signed in. It reads and writes no
  // data: it sets a cookie that only a signed-in heartbeat acts on, then redirects to a page.
  "/api/mail/open",
  // The boarding-pass link preview. Fetched by X, LinkedIn and iMessage, which carry no
  // session; authenticated by nothing, because it reveals only a number and a planet.
  "/api/interest-list/ticket-image",
  // The referral tracker's poll. The share token in the query is the credential, exactly as
  // on the pass page; the answer is that pass's own referral count and place.
  "/api/interest-list/progress",
  // The feature poll's live tallies: star totals per option and a voter count, nothing about
  // any one voter.
  "/api/waitlist-poll/results",
  // Not actually public: these authenticate via requireExtensionUserId, which reads the
  // Clerk state clerkMiddleware populates. They are exempted from auth.protect() only so
  // an unauthenticated call gets a JSON 401 the extension can act on, rather than a 302
  // to an HTML sign-in page.
  "/api/extension(.*)",
  // Not actually public either: Orbit's internal job routes. Vercel Cron, the ops scheduler
  // and the app's own self-continuation `fetch` carry no Clerk session, so `auth.protect()`
  // would bounce every one of them before the handler ran — which is exactly what happened,
  // silently, until Sept 2026. They authenticate with CRON_SECRET via `isInternalRequest()`
  // (`src/lib/internal-auth.ts`), which is fail-closed in production.
  "/api/imports/process-stalled",
  "/api/imports/(.*)/continue",
  // The capture job runner's internal kick — same gate, same reasons.
  "/api/capture/jobs/(.*)/run",
  // The photo encoder — the one function that carries `sharp`. Called by the app's own
  // `fetch` from other functions, which carry no Clerk session; same CRON_SECRET gate.
  "/api/avatars/encode",
  "/api/embeddings/backfill",
  "/api/work-history/research",
  "/api/work-history/sweep",
  "/api/email-intel/sweep",
  "/api/contacts/monthly-upkeep",
  "/api/avatars/linkedin-queue",
  "/api/contacts/name-sweep",
  "/api/contacts/avatar-sweep",
  "/api/closeness/recalibrate",
  "/api/linkedin/timeline-events/backfill",
  "/api/relationships/run",
  // The one scheduled call (a thirty-minute tick that starts every due job, src/lib/schedules.ts)
  // — same CRON_SECRET gate as the jobs it starts.
  "/api/cron/tick",
  "/api/ops/sweep",
  "/api/ops/speech-usage",
  "/api/ops/billing-reconcile",
  "/api/ops/weekly-digest",
  // The daily metrics rollup (`metrics_daily`) — authenticated by shared secret (CRON_SECRET
  // via `isInternalRequest()`), same gate and reasons as the ops routes above.
  "/api/ops/rollup",
  "/api/sync/run",
  "/api/jobs/feed/sweep",
  // Radar's daily pass, weekly web pass and Monday email — same CRON_SECRET gate, same
  // reasons.
  "/api/radar/run",
  "/api/radar/web",
  "/api/cloud-notes/run",
  "/api/radar/digest",
  // The credit emails, on the ten-minute schedule — same CRON_SECRET gate.
  "/api/credits/notices",
  "/api/webhooks/outbound/drain",
  "/api/connectors/outbox/drain",
  "/api/email/drain",
  // Not public either: the API and MCP surfaces authenticate with a per-user API key
  // (`src/lib/api/auth.ts`), which Clerk knows nothing about. Exempted from
  // auth.protect() only so an unauthenticated call gets a JSON 401 a client can act on
  // rather than a 302 to an HTML sign-in page — the same reason /api/extension is here.
  // The key check is fail-closed and rejects a malformed bearer before any database work.
  "/api/v1(.*)",
  "/api/mcp(.*)",
  // OAuth discovery for the MCP server. These must be readable by a client that has never
  // authenticated — discovering how to sign in is the whole point — and they are fetched
  // before any token exists, so a 302 to /sign-in here stops the connect flow at step one.
  // They expose two public URLs and no user data (`src/lib/mcp/oauth.ts`).
  "/.well-known/(.*)",
  // Genuinely public: browsers POST Content-Security-Policy violation reports here with
  // no session. The handler stores nothing but a directive and a URI, throttled.
  "/api/csp-report",
  // Genuinely public: the traffic beacon. Anonymous marketing visitors are most of what
  // it exists to count, so requiring a session would measure only the people who already
  // converted. It stores no IP and sets no cookie — see src/lib/analytics-visitor.ts.
  "/api/p/v",
  // The same beacon at its old path (an ad-blocker list pattern), kept as a thin alias for one
  // release so a cached client keeps reporting. Remove together with `src/app/api/track`.
  "/api/track",
  // Crawler files (`src/app/robots.ts`, `src/app/sitemap.ts`). The proxy matcher skips
  // `.txt` and `.xml` paths now, so these are a net: if that regresses, a crawler would be
  // redirected to sign-in.
  // Deliberately NOT in WAITLIST_ALLOWED_PATHS: the waitlist host stays unbranded.
  "/robots.txt",
  "/sitemap.xml",
  // Genuinely public: the liveness probe the uptime monitor polls. Its shallow body says
  // only "up or down" plus the deployed sha; the deep view needs HEALTH_TOKEN.
  "/api/health",
  // The phone half of note scanning. A phone that has never signed in opens this from a QR
  // code on a signed-in desktop, and is authenticated solely by the opaque token in the
  // path (`src/lib/scan-handoff.ts`) — the same arrangement as the calendar feed above.
  // Requiring a Clerk session here would defeat the point: the entire feature exists so
  // nobody has to sign into a CRM on a phone keyboard to photograph a page of notes.
  // The token is single-use, expires in ten minutes, is stored only as a SHA-256 hash, and
  // is checked against a shape regex before any query, so malformed traffic costs nothing.
  "/scan/(.*)",
  "/api/scan/(.*)",
  // Vercel BotID's challenge proxy (next.config.ts `withBotId`). The waitlist join's
  // server-action POSTs carry its proof, so a signed-out visitor must reach it.
  `/${BOTID_PATH_PREFIX}/(.*)`,
] as const;

/**
 * The top-level segments of the signed-in app and admin console: the only pages the proxy
 * sends a signed-out visitor to sign in for. Any other path that is not public falls through
 * to Next and 404s. Before this list, every unknown URL (a typo, a dead link, the `"/&"` that
 * crawlers lift out of React's inline streaming script) redirected to /sign-in, which
 * robots.txt disallows, so Search Console filed junk URLs as "Blocked by robots.txt".
 *
 * `robots.ts` disallows exactly these. A page added under `src/app/(clerk)/` must be listed
 * here; `scripts/smoke-public-routes.ts` fails if one is missing. Forgetting it is not a
 * leak: the (app) layout redirects signed-out visitors and the admin layout 404s them.
 */
export const APP_ROUTE_PREFIXES = [
  "/admin",
  "/capture",
  "/chat",
  "/contacts",
  "/dashboard",
  "/events",
  "/feedback",
  "/find",
  "/graph",
  "/imports",
  "/knowledge",
  "/meetings",
  "/onboarding",
  "/outreach",
  "/radar",
  "/recruiters",
  "/reminders",
  "/settings",
  "/suspended",
  "/upgrade",
] as const;

/** Whether `pathname` is one of the app's pages: a listed prefix, exactly or followed by `/`. */
export function isAppRoute(pathname: string): boolean {
  return APP_ROUTE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

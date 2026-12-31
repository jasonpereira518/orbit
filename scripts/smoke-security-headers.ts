/**
 * Pins the security headers Orbit sends (`src/lib/security-headers.ts`).
 *
 * Orbit renders user-supplied contact notes and markdown from a model, embeds Clerk, and
 * redirects to Stripe — and sent no security headers at all. The CSP starts REPORT-ONLY,
 * because a wrong origin in an enforced policy silently breaks sign-in or checkout; it is
 * flipped to enforce with `CSP_ENFORCE=1` once `/api/csp-report` has stayed quiet.
 *
 * Pure: no network, no database. Run: npx tsx scripts/smoke-security-headers.ts
 */
import { readFileSync, readdirSync } from "node:fs";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { buildSecurityHeaders, clerkFrontendApiHost } from "../src/lib/security-headers";

let failures = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) console.log(`  ok   ${label}`);
  else {
    failures++;
    console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
}

const header = (headers: Array<{ key: string; value: string }>, key: string) =>
  headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value ?? null;

function main() {
  console.log("Clerk frontend API host...");
  // A publishable key is `pk_<env>_` + base64("<frontend-api-host>$").
  const pk = "pk_live_" + Buffer.from("clerk.myorbitnetwork.com$").toString("base64");
  check("derived from a live publishable key", clerkFrontendApiHost(pk) === "clerk.myorbitnetwork.com");
  check("a test key resolves its accounts.dev host",
    clerkFrontendApiHost("pk_test_" + Buffer.from("amazing-fox-12.clerk.accounts.dev$").toString("base64")) === "amazing-fox-12.clerk.accounts.dev");
  check("garbage yields null", clerkFrontendApiHost("nope") === null && clerkFrontendApiHost(undefined) === null);

  console.log("\nProduction, report-only (the default)...");
  const prod = buildSecurityHeaders({ dev: false, enforce: false, clerkPublishableKey: pk });
  check("HSTS with a long max-age and subdomains", /max-age=\d{8,}; includeSubDomains/.test(header(prod, "Strict-Transport-Security") ?? ""));
  check("nosniff", header(prod, "X-Content-Type-Options") === "nosniff");
  check("Referrer-Policy strict-origin-when-cross-origin", header(prod, "Referrer-Policy") === "strict-origin-when-cross-origin");
  check("X-Frame-Options DENY", header(prod, "X-Frame-Options") === "DENY");
  check("COOP isolates the window but keeps popups (Clerk, Picker, Google sign-in)", header(prod, "Cross-Origin-Opener-Policy") === "same-origin-allow-popups");
  check("next.config turns off X-Powered-By", /poweredByHeader:\s*false/.test(readFileSync("next.config.ts", "utf8")));
  check("Permissions-Policy allows camera/mic to self only", /camera=\(self\)/.test(header(prod, "Permissions-Policy") ?? "") && /geolocation=\(\)/.test(header(prod, "Permissions-Policy") ?? ""));
  // Meeting capture and the feedback screenshot both need getDisplayMedia on our own origin.
  check("Permissions-Policy allows display-capture to self", /display-capture=\(self\)/.test(header(prod, "Permissions-Policy") ?? ""));
  const csp = header(prod, "Content-Security-Policy-Report-Only");
  check("CSP is report-only by default", Boolean(csp) && header(prod, "Content-Security-Policy") === null);
  check("script-src allows self, inline, Clerk and Turnstile",
    /script-src[^;]*'self'/.test(csp ?? "") && /script-src[^;]*'unsafe-inline'/.test(csp ?? "") && /script-src[^;]*https:\/\/clerk\.myorbitnetwork\.com/.test(csp ?? "") && /script-src[^;]*challenges\.cloudflare\.com/.test(csp ?? ""), csp ?? "");
  check("script-src does not allow eval in production", !/script-src[^;]*unsafe-eval/.test(csp ?? ""));
  check("connect-src allows Clerk, Clerk telemetry, Sentry ingest and Vercel Analytics",
    /connect-src[^;]*clerk\.myorbitnetwork\.com/.test(csp ?? "") && /connect-src[^;]*https:\/\/clerk-telemetry\.com/.test(csp ?? "") && /connect-src[^;]*\*\.ingest\.(us\.)?sentry\.io/.test(csp ?? "") && /connect-src[^;]*va\.vercel-scripts\.com/.test(csp ?? ""), csp ?? "");
  check("img-src allows https, data and blob (avatars come from anywhere)", /img-src[^;]*https:/.test(csp ?? "") && /img-src[^;]*data:/.test(csp ?? "") && /img-src[^;]*blob:/.test(csp ?? ""));
  check("frame-ancestors none, object-src none, base-uri self", /frame-ancestors 'none'/.test(csp ?? "") && /object-src 'none'/.test(csp ?? "") && /base-uri 'self'/.test(csp ?? ""));
  check("reports go to /api/csp-report", /report-uri \/api\/csp-report/.test(csp ?? ""));
  check("frame-src allows Clerk and Turnstile", /frame-src[^;]*clerk\.myorbitnetwork\.com/.test(csp ?? "") && /frame-src[^;]*challenges\.cloudflare\.com/.test(csp ?? ""));
  check("script-src allows Google's Picker loader", /script-src[^;]*https:\/\/apis\.google\.com/.test(csp ?? ""), csp ?? "");
  check("frame-src allows Docs and Drive (the Picker's own frames)", /frame-src[^;]*https:\/\/docs\.google\.com/.test(csp ?? "") && /frame-src[^;]*https:\/\/drive\.google\.com/.test(csp ?? ""), csp ?? "");
  // The Picker's drive.file-only token comes from Google Identity Services in the browser.
  check("script-src allows the Google Identity Services library", /script-src[^;]*https:\/\/accounts\.google\.com\/gsi\/client/.test(csp ?? ""), csp ?? "");
  check("frame-src and connect-src allow Google Identity Services", /frame-src[^;]*https:\/\/accounts\.google\.com/.test(csp ?? "") && /connect-src[^;]*https:\/\/accounts\.google\.com/.test(csp ?? ""), csp ?? "");
  check("connect-src allows the Google APIs the Picker calls", /connect-src[^;]*https:\/\/www\.googleapis\.com/.test(csp ?? ""), csp ?? "");

  console.log("\nEnforced...");
  const enforced = buildSecurityHeaders({ dev: false, enforce: true, clerkPublishableKey: pk });
  check("CSP_ENFORCE moves the policy to the enforcing header", Boolean(header(enforced, "Content-Security-Policy")) && header(enforced, "Content-Security-Policy-Report-Only") === null);
  // Both Orbit Voice SDKs load their microphone AudioWorklet from a blob: URL, and worklet
  // loads answer to script-src. Without blob: every call dies right after connecting.
  check("enforced script-src allows blob: (Orbit Voice audio worklets)",
    /script-src[^;]*blob:/.test(header(enforced, "Content-Security-Policy") ?? ""));

  console.log("\nDevelopment...");
  const dev = buildSecurityHeaders({ dev: true, enforce: false, clerkPublishableKey: undefined });
  const devCsp = header(dev, "Content-Security-Policy-Report-Only") ?? "";
  check("dev allows eval (React refresh) and the Vercel dev scripts", /unsafe-eval/.test(devCsp) && /va\.vercel-scripts\.com/.test(devCsp));
  check("dev without Clerk keys still produces a valid policy", devCsp.length > 0 && !/undefined/.test(devCsp));
  check("no HSTS in development", header(dev, "Strict-Transport-Security") === null);

  console.log("\nWhat mail apps load from outside...");
  const config = readFileSync("next.config.ts", "utf8");
  // A mail app's page is another origin, and a browser refuses its fonts without this.
  check("the email's font may be read from any origin",
    /source: "\/brand\/fraunces-500\.woff2",\s*headers: \[\{ key: "Access-Control-Allow-Origin", value: "\*" \}\]/.test(config));
  // Listed in both answers of `headers()`: with a waitlist domain and without one.
  check("that rule is sent with and without a waitlist domain", (config.match(/(?<!const )\bmailFontAccess\b/g) ?? []).length === 2);
  check("only that one file is opened to other origins", (config.match(/Access-Control-Allow-Origin/g) ?? []).length === 1);
  const mailPictures = config.match(/"(\/brand\/:file[^"]*)",[^\]]*\]\.map\(\(source\) => \(\{ source, headers: \[\{ key: "Cache-Control"/)?.[1];
  const cached = mailPictures ? getPathMatch(mailPictures.replaceAll("\\\\", "\\")) : () => false;
  const brand = readdirSync("public/brand");
  // A cached file must change its name to change, so only those with a number in it are.
  check("the emails' pictures are cached, and every one has a version in its name",
    brand.filter((f) => f.startsWith("mail-")).length === 2 && brand.every((f) => Boolean(cached(`/brand/${f}`)) === /^mail-.*-\d+\.\w+$/.test(f)), mailPictures ?? "no rule");
  // `same-origin` here would leave every picture in a mail app broken.
  check("nothing keeps other origins from loading Orbit's pictures",
    ![config, readFileSync("src/lib/security-headers.ts", "utf8")].some((s) => s.includes("Cross-Origin-Resource-Policy")));

  console.log("\nThe waitlist's own domain...");
  // Response headers are public. The app's policy names its Clerk domain and, origin by
  // origin, what the product does; the waitlist's must name nothing but itself.
  const waitlist = buildSecurityHeaders({ dev: false, enforce: false, clerkPublishableKey: pk, surface: "waitlist" });
  const wCsp = header(waitlist, "Content-Security-Policy-Report-Only") ?? "";
  const wAll = waitlist.map((h) => `${h.key}: ${h.value}`).join("\n");
  check("waitlist COOP is same-origin (it opens no popups)", header(waitlist, "Cross-Origin-Opener-Policy") === "same-origin");
  check("keeps HSTS, nosniff, DENY and frame-ancestors none",
    Boolean(header(waitlist, "Strict-Transport-Security")) && header(waitlist, "X-Content-Type-Options") === "nosniff" &&
    header(waitlist, "X-Frame-Options") === "DENY" && /frame-ancestors 'none'/.test(wCsp));
  check("names no Clerk host", !/clerk/i.test(wAll), wAll);
  for (const hint of ["deepgram", "google", "cloudflare", "jasonpereira", "orbit"]) {
    check(`names nothing matching "${hint}"`, !new RegExp(hint, "i").test(wAll));
  }
  check("grants no camera, microphone or screen capture",
    /camera=\(\)/.test(header(waitlist, "Permissions-Policy") ?? "") &&
    /microphone=\(\)/.test(header(waitlist, "Permissions-Policy") ?? "") &&
    /display-capture=\(\)/.test(header(waitlist, "Permissions-Policy") ?? ""));
  check("still reports to /api/csp-report and allows Vercel Analytics",
    /report-uri \/api\/csp-report/.test(wCsp) && /va\.vercel-scripts\.com/.test(wCsp));
  // Vercel BotID serves its challenge frames same-origin (withBotId marks its path
  // frame-ancestors 'self'), so the join breaks under enforcement if frames are refused.
  check("frames only itself, for BotID", /frame-src 'self'(;|$)/.test(wCsp), wCsp);
  check("follows CSP_ENFORCE like the app's",
    Boolean(header(buildSecurityHeaders({ dev: false, enforce: true, clerkPublishableKey: pk, surface: "waitlist" }), "Content-Security-Policy")));

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll security-header checks passed.");
}

main();

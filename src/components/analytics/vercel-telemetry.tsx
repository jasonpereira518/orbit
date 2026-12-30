"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { redactUrlForVendor } from "@/lib/analytics-redact";

/**
 * Sample 10% of page loads for Vercel Speed Insights (COST_PLAN P2.5): enough for
 * per-route Core Web Vitals trends without paying for every navigation.
 */
export const SPEED_INSIGHTS_SAMPLE_RATE = 0.1;

/**
 * Vercel Web Analytics and Speed Insights, with every event's URL redacted first.
 *
 * A client component only because `beforeSend` is a function, and the server layouts
 * cannot hand one across. The redaction itself lives in `redactUrlForVendor` — see there
 * for what is dropped and why.
 */
function redactAnalytics(event: BeforeSendEvent): BeforeSendEvent | null {
  const url = redactUrlForVendor(event.url);
  return url ? { ...event, url } : null;
}

function redactVital<T extends { url: string; route?: string }>(event: T): T | null {
  const url = redactUrlForVendor(event.url);
  if (!url) return null;
  // `route` is Next's own dynamic pattern and carries no ids; the URL is what leaked.
  return { ...event, url };
}

/** Mounted in `(site)/layout.tsx` only: signed-in pages use Orbit's own `PageviewBeacon`. */
export function VercelAnalytics() {
  return <Analytics beforeSend={redactAnalytics} />;
}

/** Mounted at the root so Core Web Vitals cover both marketing and app routes, sampled. */
export function VercelSpeedInsights() {
  return <SpeedInsights beforeSend={redactVital} sampleRate={SPEED_INSIGHTS_SAMPLE_RATE} />;
}

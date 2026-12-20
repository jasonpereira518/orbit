import { NextResponse, type NextRequest } from "next/server";
import { clientIpFrom } from "@/lib/client-ip";
import { RATE_LIMITS, consumeIpBucket, isRateLimitedError } from "@/lib/rate-limit";
import { cachedPollResults } from "@/lib/waitlist-public-cache";
import { reportError } from "@/lib/report-error";

// Polled by the waitlist's feature poll while a tab is open and visible, so the tallies move
// while someone watches. Public: it answers with star totals per option and a voter count,
// which is what the page already shows every visitor — nothing about any one voter.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
// The tally is the same for everyone, so the CDN answers most polls without invoking the function.
const OK_HEADERS = { ...HEADERS, "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60" };

export async function GET(request: NextRequest) {
  try {
    await consumeIpBucket("poll.results", clientIpFrom(request.headers), RATE_LIMITS.pollResults);
  } catch (err) {
    // A limiter that cannot count is not a reason to run the tally unmetered.
    const limited = isRateLimitedError(err);
    if (!limited) reportError(err, { where: "waitlist.poll.results.limiter", level: "warning" });
    return NextResponse.json({ ok: false }, { status: limited ? 429 : 503, headers: HEADERS });
  }
  try {
    const { counts, voters } = await cachedPollResults();
    return NextResponse.json({ ok: true, counts, voters }, { headers: OK_HEADERS });
  } catch (err) {
    reportError(err, { where: "waitlist.poll.results", level: "warning" });
    return NextResponse.json({ ok: false }, { status: 503, headers: HEADERS });
  }
}

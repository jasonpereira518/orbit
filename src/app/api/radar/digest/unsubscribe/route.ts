import { NextResponse, type NextRequest } from "next/server";
import { escapeHtml } from "@/lib/interest-list-email";
import { noteTurnedOff } from "@/lib/orbit-mail/record";
import {
  readRadarDigestUnsubscribeToken,
  readRadarMomentUnsubscribeToken,
  unsubscribeRadarDigest,
  unsubscribeRadarMoments,
} from "@/lib/radar/digest";
import { reportError } from "@/lib/report-error";
import { recordUnsubscribeMiss, unsubscribeAttemptsExhausted } from "@/lib/unsubscribe-guard";

// Clicked from Radar's Monday email, often in a mail client with no session. Authenticated
// by the signed token in the query string instead (`src/lib/radar/digest.ts`), the same
// shape as the waitlist's leave link.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function page(message: string, action?: { href: string; label: string }) {
  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Radar email</title></head>
  <body style="margin:0;padding:0;background-color:#05070f;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="min-height:100vh;">
      <tr>
        <td align="center" valign="middle" style="padding:40px 20px;">
          <table role="presentation" width="420" cellpadding="0" cellspacing="0" style="max-width:420px;width:100%;text-align:center;">
            <tr><td style="font-size:15px;line-height:1.6;color:#9aada8;">${message}</td></tr>
            ${
              action
                ? `<tr><td style="padding-top:22px;">
              <form method="post" action="${escapeHtml(action.href)}" style="margin:0;">
                <button type="submit" style="font:inherit;font-size:15px;font-weight:600;color:#05070f;background:#f2c14e;border:0;border-radius:10px;padding:12px 24px;cursor:pointer;">${escapeHtml(action.label)}</button>
              </form>
            </td></tr>`
                : ""
            }
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

const HTML_HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" };

function tokenOf(request: NextRequest) {
  return request.nextUrl.searchParams.get("token")?.trim() || null;
}

/** Which email the link came from: the same-day email adds `kind=moment`; the Monday one has none. */
function isMoment(request: NextRequest) {
  return request.nextUrl.searchParams.get("kind") === "moment";
}

/**
 * The footer link opens a one-button confirmation, not an immediate change: link scanners
 * (Outlook Safe Links, corporate gateways) fetch every URL in a message before the person
 * sees it, and a GET that unsubscribed would quietly turn the email off for them. Nothing is
 * read or written on GET, so a bogus token learns nothing either.
 */
export async function GET(request: NextRequest) {
  const token = tokenOf(request);
  if (!token) return new NextResponse(page("This link is missing its token."), { status: 400, headers: HTML_HEADERS });
  const moment = isMoment(request);
  const self = `${request.nextUrl.pathname}?${moment ? "kind=moment&" : ""}token=${encodeURIComponent(token)}`;
  return new NextResponse(
    page(
      moment ? "Stop Radar’s same-day emails? You can turn them back on in Settings." : "Stop Radar’s Monday email? You can turn it back on in Settings.",
      { href: self, label: "Turn it off" }
    ),
    { status: 200, headers: HTML_HEADERS }
  );
}

/**
 * The confirmation button, and RFC 8058 one-click unsubscribe: every digest sets
 * `List-Unsubscribe-Post`, which promises this URL accepts a POST, so Gmail's and Yahoo's own
 * unsubscribe buttons call it directly. The token is the whole request.
 */
export async function POST(request: NextRequest) {
  const token = tokenOf(request);
  if (!token) return new NextResponse(page("This link is missing its token."), { status: 400, headers: HTML_HEADERS });
  if (await unsubscribeAttemptsExhausted(request)) {
    return new NextResponse(page("Too many invalid links from this network. Try again in an hour."), {
      status: 429,
      headers: { ...HTML_HEADERS, "Retry-After": "3600" },
    });
  }
  const moment = isMoment(request);
  if (!(await (moment ? unsubscribeRadarMoments(token) : unsubscribeRadarDigest(token)))) {
    // The same answer whether the token was mistyped, forged or never issued.
    await recordUnsubscribeMiss(request);
    return new NextResponse(page("This link is invalid."), { status: 404, headers: HTML_HEADERS });
  }
  // Counting it is Orbit's business, and never a reason to tell someone it did not work.
  const userId = (moment ? readRadarMomentUnsubscribeToken : readRadarDigestUnsubscribeToken)(token);
  if (userId) {
    await noteTurnedOff(userId, moment ? "radar_same_day" : "radar_monday").catch((err) =>
      reportError(err, { where: "route.radar.unsubscribe", userId })
    );
  }
  return new NextResponse(
    page(
      moment
        ? "Done. Radar won’t email you when something won’t keep. Turn it back on any time in Settings."
        : "Done. Radar won’t email you on Mondays any more. Turn it back on any time in Settings."
    ),
    { status: 200, headers: HTML_HEADERS }
  );
}

import { NextResponse, type NextRequest } from "next/server";
import { MAIL_OPEN_COOKIE, MAIL_OPEN_COOKIE_SECONDS, mailOpenCookieOptions, readMailToken } from "@/lib/orbit-mail/links";
import { safeReturnPath } from "@/lib/safe-return-path";

export const runtime = "nodejs";

/**
 * Where every link in Orbit's emails lands. It reads and writes no data, since anyone, mail
 * scanners included, can fetch it: the token goes into a cookie that only a signed-in tab's
 * heartbeat acts on (`/api/presence`), and the address bar is left showing just the page.
 */
export function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const to = safeReturnPath(searchParams.get("to")) ?? "/dashboard";
  const response = NextResponse.redirect(new URL(to, request.url), 307);
  response.headers.set("Cache-Control", "no-store");
  const token = searchParams.get("t");
  if (token && readMailToken(token)) {
    response.cookies.set(MAIL_OPEN_COOKIE, token, { ...mailOpenCookieOptions(), maxAge: MAIL_OPEN_COOKIE_SECONDS });
  }
  return response;
}

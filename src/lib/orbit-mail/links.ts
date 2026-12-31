/**
 * The links in Orbit's emails, which show whether an email brought its reader back without
 * tracking opens or clicks. A link sets a cookie and redirects; it counts only when a
 * signed-in tab's heartbeat carries that cookie, which a mail scanner fetching links never
 * does. No database import: email templates and their previews use this.
 */
import { getAppBaseUrl } from "@/lib/app-url";
import { isLocalhost } from "@/lib/demo-account";
import { signIdToken, verifyIdToken, type SignedIdTokenSpec } from "@/lib/signed-id-token";

const TOKEN: SignedIdTokenSpec = { label: "orbit:mail-open:v1", devFallback: "orbit-dev-mail-open" };

export const MAIL_OPEN_COOKIE = "orbit_mail";

export const MAIL_OPEN_COOKIE_SECONDS = 24 * 60 * 60;

/** Setting and clearing share these: a browser keeps a cookie cleared with another path. */
export function mailOpenCookieOptions() {
  return { httpOnly: true, secure: !isLocalhost(), sameSite: "lax" as const, path: "/api/presence" };
}

/** `path` behind a link that remembers its email. A preview has no row, so it gets the page itself. */
export function mailLink(rowId: string | null, path: string): string {
  const base = getAppBaseUrl();
  if (rowId === null) return `${base}${path}`;
  const query = new URLSearchParams({ t: signIdToken(TOKEN, rowId), to: path });
  return `${base}/api/mail/open?${query}`;
}

/** The email's row id, or null for a token Orbit didn't sign. */
export function readMailToken(token: string | null | undefined): string | null {
  return verifyIdToken(TOKEN, token)?.id ?? null;
}

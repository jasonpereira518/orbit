import { clerkFrontendApiHost } from "@/lib/security-headers";
import { reportError } from "@/lib/report-error";

/** How long an instance trusts the last answer, so also how long opening sign-ups takes to show. */
const TTL_MS = 60_000;
const TIMEOUT_MS = 2_000;

let last: { closed: boolean; at: number } | null = null;

/**
 * Whether Clerk is refusing new accounts (sign-up mode Restricted or Waitlist), which is when
 * its `<SignUp/>` form shows "Access restricted" to anyone without an invitation.
 *
 * The mode is a Clerk dashboard setting, separate from Orbit's stealth switch, so it is read
 * from Clerk rather than copied into a flag here: opening sign-ups in the dashboard is the one
 * step, and every page that asks this follows. It comes from the Frontend API's public
 * environment document, the one Clerk's own form reads. The Backend API cannot report it.
 *
 * Never throws. Unreachable, it repeats the last answer, else "open", which leaves the visitor
 * with Clerk's form.
 */
export async function areSignUpsClosed(): Promise<boolean> {
  if (last && Date.now() - last.at < TTL_MS) return last.closed;
  const host = clerkFrontendApiHost(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
  if (!host) return false;

  let closed = last?.closed ?? false;
  try {
    const res = await fetch(`https://${host}/v1/environment`, {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Clerk's environment endpoint answered ${res.status}`);
    const body = (await res.json()) as { user_settings?: { sign_up?: { mode?: string } } };
    const mode = body.user_settings?.sign_up?.mode;
    closed = mode === "restricted" || mode === "waitlist";
  } catch (err) {
    reportError(err, { where: "signup.mode", level: "warning" });
  }
  last = { closed, at: Date.now() };
  return closed;
}

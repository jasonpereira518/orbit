import { SignUp } from "@clerk/nextjs";
import { auth, currentUser } from "@clerk/nextjs/server";
import { isClerkConfigured, redirectIfAuthenticated } from "@/lib/auth";
import { InviteSignedInNotice } from "@/components/auth/invite-signed-in-notice";
import { SignUpsClosedNotice } from "@/components/auth/sign-ups-closed-notice";
import { areSignUpsClosed } from "@/lib/signup-mode";
import { clerkAuthAppearance } from "@/lib/clerk-appearance";
import { AuthPageSkeleton } from "@/components/loading/page-skeletons";

export const metadata = { title: "Sign up" };

/**
 * Destinations a `redirect_url` query param may point at after sign-up. A whitelist, not
 * a same-origin check: the value rides in a URL anyone can craft, so only paths where
 * skipping onboarding is deliberate belong here. Pricing qualifies — a visitor who signs
 * up mid-purchase should land back in front of the checkout button, not in onboarding.
 */
const SIGN_UP_REDIRECT_WHITELIST = new Set(["/pricing"]);

export default async function SignUpPage({
  params: path,
  searchParams,
}: {
  params: Promise<{ "sign-up"?: string[] }>;
  searchParams: Promise<{ redirect_url?: string; __clerk_ticket?: string }>;
}) {
  const params = await searchParams;

  // An admin's invitation link (`?__clerk_ticket=`) opened while signed in: offer to sign
  // out and accept it, rather than `redirectIfAuthenticated` carrying the visitor into the
  // account they already have and quietly wasting the invitation.
  if (params.__clerk_ticket && isClerkConfigured()) {
    const { userId } = await auth().catch(() => ({ userId: null }));
    if (userId) {
      const user = await currentUser().catch(() => null);
      return <InviteSignedInNotice email={user?.primaryEmailAddress?.emailAddress ?? null} />;
    }
  }

  // Demo mode never reaches the branch below: `redirectIfAuthenticated` treats it as
  // already signed in and sends the visitor straight into the app. What's left here is
  // the genuine misconfiguration case — Clerk missing outside of demo mode.
  await redirectIfAuthenticated();

  if (!isClerkConfigured()) {
    return (
      <p className="w-full max-w-[25rem] rounded-xl border border-border bg-card p-8 text-center text-muted-foreground">
        Authentication is not configured for this environment.
      </p>
    );
  }

  // An invitation goes to the form, and so do its later steps (`/sign-up/verify-email-address`),
  // whose URLs carry no ticket.
  const { "sign-up": step } = await path;
  if (!params.__clerk_ticket && !step && (await areSignUpsClosed())) {
    return <SignUpsClosedNotice />;
  }

  const { redirect_url: requested } = params;
  const redirectUrl =
    requested && SIGN_UP_REDIRECT_WHITELIST.has(requested)
      ? requested
      : "/onboarding";

  return (
    <SignUp
      appearance={clerkAuthAppearance}
      fallback={<AuthPageSkeleton />}
      forceRedirectUrl={redirectUrl}
      signInForceRedirectUrl="/dashboard"
    />
  );
}

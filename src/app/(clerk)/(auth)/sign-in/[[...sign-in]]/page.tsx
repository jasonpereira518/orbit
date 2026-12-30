import { SignIn } from "@clerk/nextjs";
import { isClerkConfigured, redirectIfAuthenticated } from "@/lib/auth";
import { clerkAuthAppearance } from "@/lib/clerk-appearance";
import { AuthPageSkeleton } from "@/components/loading/page-skeletons";

export const metadata = { title: "Sign in" };

export default async function SignInPage() {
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

  return (
    <SignIn
      appearance={clerkAuthAppearance}
      fallback={<AuthPageSkeleton />}
      forceRedirectUrl="/dashboard"
      signUpForceRedirectUrl="/onboarding"
    />
  );
}

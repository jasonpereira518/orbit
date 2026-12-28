import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { OrbitLogo } from "@/components/orbit-logo";

/**
 * `/sign-up` for someone without an invitation while Clerk has sign-ups closed, in place of
 * Clerk's "Access restricted" card, which leads nowhere.
 */
export function SignUpsClosedNotice() {
  return (
    <div className="flex w-full max-w-[25rem] flex-col items-center gap-5 rounded-xl border border-border bg-card p-8 text-center">
      <OrbitLogo size="lg" />
      <h1 className="font-heading text-2xl text-ink">
        Orbit is opening in waves
      </h1>
      <p className="max-w-sm text-balance text-muted-foreground">
        New accounts are by invitation for now. Join the waitlist and we&apos;ll email you when
        it&apos;s your turn.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Link href="/interest" className={buttonVariants()}>
          Join the waitlist
        </Link>
        <Link href="/sign-in" className={buttonVariants({ variant: "outline" })}>
          Sign in
        </Link>
      </div>
      <p className="max-w-sm text-sm text-muted-foreground">
        Already invited? Open the link in your invitation email.
      </p>
    </div>
  );
}

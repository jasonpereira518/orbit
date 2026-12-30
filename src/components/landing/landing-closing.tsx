import Link from "next/link";
import { LandingAuthControls } from "@/components/landing/landing-auth-controls";
import { ScrollPlay } from "@/components/landing/scroll-play";
import { WaitlistForm } from "@/components/landing/waitlist-form";
import { FREE_CONTACT_LIMIT } from "@/lib/plan-limits";
import "./closing.css";

/** The people from further up the page, and where things stand with them now. closing-rings.ts
 * places them, in this order. */
const PEOPLE = [
  ["Leila Haddad", "Coffee on Thursday"],
  ["Priya Raman", "Talked today"],
  ["Owen Brooks", "Phone screen booked"],
];

const LINK = "underline underline-offset-4 transition-opacity hover:opacity-80";

/**
 * The page's last ask: everyone you met, in rings around the headline, with one button under it,
 * on a screen of its own. The answers and the email line come after it.
 * The stars are drawn by closing-rings.ts, which loads after the page (scroll-play.tsx) and moves
 * them with the scroll; with motion turned down it draws them gathered. The words never wait for
 * it. Its first child is what #cta links to.
 *
 * The button creates a FREE account, so no answer may promise a Pro feature as if it came with it
 * (plan-copy.ts lists what each plan includes). While sign-ups are closed the button leads to the
 * waitlist, and the email line, which would ask for the same thing twice, is left out.
 */
export function LandingClosing({
  signUpsClosed = false,
  ...auth
}: {
  clerkOn: boolean;
  demoMode: boolean;
  signedIn: boolean;
  signUpsClosed?: boolean;
}) {
  return (
    <>
      <ScrollPlay scene="closing" className="closing -mx-6 md:-mx-10">
        <span id="cta" className="closing-anchor" />
        <div data-stage className="closing-stage">
          <canvas aria-hidden className="closing-sky" />
          <h2 id="cta-heading" className="closing-heading">
            Don’t lose the person
            <br />
            who <em className="text-[#f2c14e]">gets you hired.</em>
          </h2>
          <canvas aria-hidden className="closing-sky" />
          {PEOPLE.map(([name, news]) => (
            <p key={name} data-who aria-hidden className="closing-name">
              <span>{name}</span>
              {news}
            </p>
          ))}
          <p className="closing-lead">
            Free for your first {FREE_CONTACT_LIMIT} contacts. Connect LinkedIn and Gmail once, and Orbit
            runs the follow-up loop while you keep interviewing.
          </p>
          <div className="closing-ask">
            <LandingAuthControls
              {...auth}
              variant="hero"
              mobileVisible
              primaryOnly
              primaryLabel={signUpsClosed ? "Join the waitlist" : "Create your free account"}
              primaryHref={signUpsClosed ? "/interest" : undefined}
            />
            <Link href="/pricing" className={`${LINK} inline-flex min-h-11 items-center text-[1.0625rem]`}>
              See pricing
            </Link>
          </div>
        </div>
      </ScrollPlay>
      <div className="closing-more">
        <div className="grid gap-x-20 gap-y-10 md:grid-cols-2">
          <Answer to="Do I need to type everyone in?">
            No. Upload LinkedIn’s Connections.csv and your whole network arrives at once, one page per
            person.
          </Answer>
          <Answer to="What does it read?">
            Your Gmail, Google Contacts and calendar. It sends only when you press send.{" "}
            <Link href="/privacy" className={LINK}>
              Read the privacy policy
            </Link>
          </Answer>
        </div>
        {!signUpsClosed && <WaitlistForm />}
      </div>
    </>
  );
}

function Answer({ to, children }: { to: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="font-[family-name:var(--font-display)] text-xl leading-snug text-[#e8f3f1]">{to}</h3>
      <p className="mt-3 leading-relaxed text-pretty text-[#a9bab6]">{children}</p>
    </div>
  );
}

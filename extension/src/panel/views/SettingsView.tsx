/**
 * Settings — the panel's back of house.
 *
 * Before this the panel had no way to say who it was signed in as, whether AI
 * was on, or which sites it could read once you'd said yes. `/me` returned all
 * of it on every open and the panel used one boolean. The gear icon had a prop
 * waiting for it since the chassis was written.
 *
 * It replaces the body as a view rather than floating as a sheet: the panel's
 * design rules allow three elevated surfaces and none of them is a modal. The
 * view underneath stays mounted while this is open, so a half-written capture
 * is exactly where it was when the user comes back.
 */
import type { ReactNode } from "react";
import { ArrowLeft, ExternalLink } from "lucide-react";
import type { MeResponse } from "@contract";
import { browser } from "@/lib/browser";
import { APP_URL } from "@/lib/env";
import { SiteAccessList } from "../components/SiteAccess";
import { Avatar, Headline, Meta, Section } from "../components/ui";
import { REFUSED } from "../state/headline";

export function SettingsView({
  me,
  signedOut,
  refused,
  outdated,
  onClose,
  signInStep,
  onTurnedOn,
}: {
  /** What `/me` said about whoever is signed in; null until it has. */
  me: MeResponse | null;
  /** Nobody is, or the server refused their session. False while that isn't known. */
  signedOut: boolean;
  /** Which of the two it is. */
  refused: boolean;
  outdated: boolean;
  onClose: () => void;
  /** What to press then. */
  signInStep: ReactNode;
  /** Chrome said yes to following a site. */
  onTurnedOn: () => void;
}) {
  const link = (label: string) => (
    <button
      onClick={() => browser().openTab(`${APP_URL}/settings`)}
      className="inline-flex items-center gap-1 text-[12px] text-[var(--primary)] hover:underline"
    >
      {label}
      <ExternalLink size={11} />
    </button>
  );

  return (
    <section aria-label="Settings" className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-2.5 pt-2">
        <button
          autoFocus
          onClick={onClose}
          className="inline-flex items-center gap-1 rounded-sm px-1.5 py-1 text-[12px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-[var(--ring)]"
        >
          <ArrowLeft size={12} />
          Back
        </button>
      </div>

      <Headline>Settings</Headline>

      <div className="scroll-area flex-1">
        <Section title="Account" hairline={false}>
          {me ? (
            <>
              <div className="flex items-center gap-2.5">
                <Avatar src={me.user.imageUrl} name={me.user.name} size={32} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium">{me.user.name ?? "Signed in"}</p>
                  {me.user.email ? <Meta className="truncate">{me.user.email}</Meta> : null}
                </div>
              </div>
              <Meta className="mt-2">
                {me.plan?.label ? `${me.plan.label} · ` : null}
                {me.stats.contactCount.toLocaleString()}{" "}
                {me.stats.contactCount === 1 ? "person" : "people"} in your orbit
              </Meta>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                {link("Manage account")}
                {/* Signing out lives in the app on purpose. The panel shares the
                    app's session, so "sign out" here would silently sign the
                    user out of every Orbit tab too — better that they do it
                    where that is obvious. */}
                <Meta>Sign out from Orbit&apos;s settings.</Meta>
              </div>
            </>
          ) : signedOut ? (
            <>
              {refused ? (
                <p className="mb-1 text-[13px] font-medium">{REFUSED}</p>
              ) : (
                <Meta className="mb-2">Not signed in. The extension uses your Orbit session.</Meta>
              )}
              {signInStep}
            </>
          ) : (
            // The session or `/me` is still on its way, or Orbit can't be reached.
            <Meta>Your account shows here once Orbit answers.</Meta>
          )}
        </Section>

        {me ? (
          <Section title="AI">
            {me.capabilities.hasAiKey ? (
              <Meta>On. Orbit reads a page with AI only while this panel is open.</Meta>
            ) : (
              <>
                <Meta className="mb-1.5">Off. Orbit still recognizes and saves people.</Meta>
                {link("Turn on AI in Orbit")}
              </>
            )}
          </Section>
        ) : null}

        <Section title="Read these sites without asking">
          <SiteAccessList onTurnedOn={onTurnedOn} />
          <Meta className="mt-2">
            On these sites the open panel reads each page as you arrive, no
            click needed. Anywhere else, click the Orbit icon. Turning a site
            off takes effect immediately.
          </Meta>
        </Section>

        <Section title="About">
          <Meta>
            Orbit extension {browser().extensionVersion()}
            {outdated ? " · a newer version is ready" : ""}
          </Meta>
        </Section>
      </div>
    </section>
  );
}

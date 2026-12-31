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
import { ArrowLeft, ExternalLink } from "lucide-react";
import type { MeResponse } from "@contract";
import { browser } from "@/lib/browser";
import { APP_URL } from "@/lib/env";
import { SiteAccessList } from "../components/SiteAccess";
import { Avatar, Button, Meta, Section } from "../components/ui";

export function SettingsView({
  me,
  userId,
  outdated,
  onClose,
  onSignIn,
  onTurnedOn,
}: {
  /** What `/me` said about `userId`; null until it has. */
  me: MeResponse | null;
  /** Who is signed in: null is nobody, undefined while the session is still loading. */
  userId: string | null | undefined;
  outdated: boolean;
  onClose: () => void;
  onSignIn: () => void;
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
      <div className="flex h-[34px] shrink-0 items-center gap-2 border-b border-[var(--border)] px-3">
        <button
          autoFocus
          onClick={onClose}
          className="inline-flex items-center gap-1 text-[12px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
        >
          <ArrowLeft size={12} />
          Back
        </button>
      </div>

      {/* The section labels are 10px elsewhere. */}
      <div className="scroll-area flex-1 [&_h2]:text-[11px]">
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
          ) : userId === null ? (
            <>
              <Meta className="mb-2">Not signed in. The extension uses your Orbit session.</Meta>
              <Button size="sm" onClick={onSignIn}>
                Sign in to Orbit
              </Button>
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

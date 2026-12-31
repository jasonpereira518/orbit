import { useEffect, useRef, useState } from "react";
import { CircleAlert, WifiOff } from "lucide-react";
import type { MatchCandidate } from "@contract";
import { browser } from "@/lib/browser";
import { APP_URL } from "@/lib/env";
import { relativeTime } from "@/lib/format";
import { isConnectionsPage, isPersonPage, isScanPage } from "@/lib/page";
import {
  IdentityZone,
  PanelHeader,
  VerdictSkeleton,
  VerdictZone,
} from "./components/chassis";
import { OrbitGlyph } from "./components/orbit";
import { Notice } from "./components/Notice";
import { Button, Meta, Skeleton } from "./components/ui";
import { UpdateBand } from "./components/UpdateBand";
import { AmbiguousView } from "./views/AmbiguousView";
import { CaptureView } from "./views/CaptureView";
import { EventRosterView } from "./views/EventRosterView";
import { HomeView } from "./views/HomeView";
import { LogConnectionsView } from "./views/LogConnectionsView";
import { KnownContactView } from "./views/KnownContactView";
import { ScanPageView } from "./views/ScanPageView";
import { SettingsView } from "./views/SettingsView";
import { emptyScope, pageKey, scopeFor, type PageScope } from "./state/page-scope";
import { deriveRoute, type PageKind } from "./state/route";
import { isOutdated } from "./state/update-status";
import { useDone } from "./state/useDone";
import { usePanel } from "./state/usePanel";

const TIER_WORD = {
  inner: "Inner orbit",
  mid: "Mid orbit",
  outer: "Outer orbit",
} as const;

export function App() {
  const {
    state,
    api,
    userId,
    unreachable,
    unsaved,
    askMe,
    reload,
    refresh,
    setDirty,
    showAdded,
    follow,
    followPending,
  } = usePanel();
  const [signInClicked, setSignInClicked] = useState(false);
  const signIn = () => {
    browser().openTab(`${APP_URL}/sign-in`);
    setSignInClicked(true);
  };
  const [retrying, setRetrying] = useState(false);
  const retry = () => {
    setRetrying(true);
    void reload().finally(() => setRetrying(false));
  };
  const [settingsOpen, setSettingsOpen] = useState(false);
  const gearRef = useRef<HTMLButtonElement>(null);
  const closeSettings = () => {
    setSettingsOpen(false);
    gearRef.current?.focus();
  };
  // The session can load, or change, while Chrome's question about a site is still open.
  const followRef = useRef(follow);
  followRef.current = follow;
  // `state.me` can be the last account's while something typed holds the screen, and missing
  // where Orbit couldn't be reached.
  useEffect(() => {
    if (settingsOpen && userId) askMe();
  }, [settingsOpen, userId, askMe]);
  const meKnown = state.meAccount === userId;
  const signedOut = userId === null || state.phase === "signed-out" || (meKnown && !state.me);
  const me = meKnown && !signedOut ? state.me : null;
  const outdated = isOutdated(state.me?.contractVersion); // about the server, whoever asked
  // What one account decided about a page is nothing to the next one.
  const key = state.page && `${state.account} ${pageKey(state.page)}`;
  const [scope, setScope] = useState(() => emptyScope(key));
  const { forceCreate, sealed } = scopeFor(scope, key);
  /** Decide something about this page. A slow save can finish on the next one, where it has no say. */
  const decide = (choice: Partial<PageScope>) =>
    setScope((now) => (now.key === key ? { ...now, ...choice } : now));
  // "Add to Orbit" ends in the known-contact view rising in under the closed seal (`arrived`).
  // A new page resets both; any ordinary resolve ends the rise, so it plays once.
  const [arrived, setArrived] = useState(false);
  const [seen, setSeen] = useState({ key, settling: state.settling, resolving: state.resolving });
  if (seen.key !== key || seen.settling !== state.settling || seen.resolving !== state.resolving) {
    if (seen.key !== key) {
      setScope(emptyScope(key));
      setArrived(false);
    } else if (state.resolving) {
      setArrived(false);
    } else if (seen.settling && !state.settling) {
      setArrived(true);
    }
    setSeen({ key, settling: state.settling, resolving: state.resolving });
  }

  const contact = state.resolved?.contact ?? null;
  // The seal is for someone in Orbit: an answer that names no one opens it again.
  if (sealed && state.resolved && !contact && !state.settling && !state.resolving) decide({ sealed: false });
  // Offline with prior data for *this same page* (usePanel only keeps
  // `resolved` set in that case — see its own comment) means there's a real
  // record to show, stale, instead of a dead end.
  const offlineError = state.phase === "error" && state.errorCode === "offline";
  const staleOffline = offlineError && Boolean(state.resolved);

  const done = useDone(api, contact?.id ?? null, () => {
    if (contact) void refresh({ inPlace: true });
  });

  let pageKind: PageKind = null;
  if (state.page?.roster) pageKind = "roster";
  else if (state.page && isConnectionsPage(state.page)) pageKind = "connections";
  else if (state.page && isScanPage(state.page)) pageKind = "scan";

  const route = deriveRoute({
    phase: state.phase,
    pageError: state.pageError,
    pageErrorReason: state.pageErrorReason,
    resolving: state.resolving,
    hasPage: Boolean(state.page),
    pageIsPerson: state.page ? isPersonPage(state.page) : false,
    pageKind,
    status: state.resolved?.status ?? null,
    hasContact: Boolean(contact),
    candidateCount: state.resolved?.candidates.length ?? 0,
    forceCreate,
    staleOffline,
  });

  const alreadyAdded = route.name === "new" && Boolean(state.added);
  const discard = () => {
    decide({ forceCreate: false }); // that was for the draft
    followPending();
  };

  const verdict = () => {
    // Once a draft exists the panel is bound to the draft, not to the tab —
    // so navigating away asks rather than discarding what was typed.
    if (alreadyAdded || state.pendingUrl || state.changedInOrbit) {
      return (
        <VerdictZone tone="accent">
          <span className="flex-1 truncate">
            {alreadyAdded ? "Already added to Orbit" : state.pendingUrl ? "You've moved on" : "Changed in Orbit"}{" "}
            — this isn&apos;t saved yet
          </span>
          <button
            onClick={discard}
            className="shrink-0 text-[var(--primary)] hover:underline"
          >
            Discard
          </button>
        </VerdictZone>
      );
    }
    if (state.phase === "signed-out") {
      return <VerdictZone tone="accent">Not signed in</VerdictZone>;
    }
    if (state.phase === "needs-permission") {
      return <VerdictZone tone="accent">Not read yet — click the icon</VerdictZone>;
    }
    if (state.phase === "unsupported") {
      return <VerdictZone>Can&apos;t read this page</VerdictZone>;
    }
    if (state.phase === "error") {
      return (
        <VerdictZone tone="accent">
          {offlineError ? <WifiOff size={11} /> : <CircleAlert size={11} />}
          <span className="flex-1 truncate">
            {offlineError
              ? "Offline — showing what Orbit had"
              : "Orbit couldn't check this one"}
          </span>
          {/* Only render a retry here when it's the sole one on screen — the
              true-failure Notice below carries its own "Try again" button. */}
          {staleOffline ? (
            <button
              onClick={retry}
              disabled={retrying}
              className="shrink-0 text-[var(--primary)] hover:underline disabled:opacity-50"
            >
              {retrying ? "Trying again…" : "Try again"}
            </button>
          ) : null}
        </VerdictZone>
      );
    }
    // An event page is about the room, not a person: no contact verdict to give.
    if (route.name === "roster") return <VerdictZone>Event guest list</VerdictZone>;
    if (route.name === "connections") return <VerdictZone>Your connections</VerdictZone>;
    if (route.name === "home") return <VerdictZone>Not about a person</VerdictZone>;
    if (state.resolving || !state.resolved) return <VerdictSkeleton />;

    if (contact) {
      const spoke = relativeTime(contact.lastInteractionAt);
      return (
        <VerdictZone tone={contact.isFollowUpOverdue ? "alert" : "default"}>
          <OrbitGlyph tier={contact.closenessTier} size={16} />
          <span className="flex-1 truncate">
            {TIER_WORD[contact.closenessTier]}
            {spoke ? ` · last spoke ${spoke}` : " · never spoken"}
          </span>
        </VerdictZone>
      );
    }
    if (state.resolved.status === "ambiguous") {
      return <VerdictZone tone="accent">Might be someone you know</VerdictZone>;
    }
    return <VerdictZone>New to your orbit</VerdictZone>;
  };

  const body = () => {
    if (route.name === "signed-out") {
      return (
        <Notice
          title="Orbit isn't signed in"
          body={
            signInClicked
              ? undefined
              : "Sign in once and the extension picks up your session automatically."
          }
          action={
            signInClicked ? (
              <div className="space-y-2 pt-1">
                <Meta>Waiting for you to finish signing in…</Meta>
                <button
                  onClick={() => void reload()}
                  className="text-[12px] text-[var(--primary)] hover:underline"
                >
                  I&apos;ve signed in
                </button>
              </div>
            ) : (
              <div className="space-y-3 pt-1">
                <Button onClick={signIn}>Sign in to Orbit</Button>
                <Meta>Orbit only reads a page when you click the icon.</Meta>
              </div>
            )
          }
        />
      );
    }

    if (route.name === "home") {
      return (
        <HomeView
          reason={route.reason}
          detail={route.detail}
          lostAccess={route.lostAccess}
          userId={userId}
          api={api}
          done={done}
          onSignIn={signIn}
          onReconnect={unreachable ? retry : undefined}
          onOpenSettings={() => setSettingsOpen(true)}
          onDirtyChange={setDirty}
        />
      );
    }

    // A genuine failure with nothing to fall back on — the true-failure
    // Notice. Offline-with-stale-data is another route: the last-known
    // KnownContactView/CaptureView/AmbiguousView below.
    if (route.name === "error") {
      return (
        <Notice
          icon={offlineError ? <WifiOff size={18} /> : <CircleAlert size={18} />}
          title="Orbit is having a moment"
          body={state.error ?? undefined}
          action={
            <Button variant="outline" onClick={retry} disabled={retrying}>
              {retrying ? "Trying again…" : "Try again"}
            </Button>
          }
        />
      );
    }

    if (route.name === "roster" && state.page) return <EventRosterView page={state.page} api={api} />;
    if (route.name === "connections" && state.page) return <LogConnectionsView page={state.page} api={api} />;
    // The feed has no one to resolve; the Scan card below is the whole panel there.
    if (route.name === "scan") return null;

    if (route.name === "loading" || !state.resolved || !state.page) {
      return (
        <div className="flex-1 space-y-2 px-3 py-3">
          <Skeleton className="h-2.5 w-24" />
          <Skeleton className="h-[86px] w-full" />
          <Skeleton className="h-[86px] w-full" />
        </div>
      );
    }

    if (route.name === "known" && contact) {
      return (
        <KnownContactView
          key={contact.id}
          contact={contact}
          page={state.page}
          state={state}
          api={api}
          done={done}
          onChanged={(options) => void refresh(options)}
          onDirtyChange={setDirty}
          held={Boolean(state.pendingUrl) || state.changedInOrbit || userId === null}
          arrived={arrived}
        />
      );
    }

    if (route.name === "ambiguous") {
      return (
        <AmbiguousView
          candidates={state.resolved.candidates}
          onPick={(candidate: MatchCandidate) =>
            browser().openTab(`${APP_URL}/contacts/${candidate.id}`)
          }
          onCreateNew={() => decide({ forceCreate: true })}
        />
      );
    }

    return (
      <CaptureView
        page={state.page}
        state={state}
        api={api}
        onDirtyChange={setDirty}
        onSaved={(saved) => {
          // The Seal: the ring closes around the avatar while the panel stays
          // put, dimmed, and re-reads the person; then the known-contact view
          // rises in under it. The user should feel they've arrived at knowing
          // this person, not that they received a receipt.
          if (showAdded(saved)) decide({ sealed: true, forceCreate: false });
        }}
      />
    );
  };

  const content = body();
  const main = content ? (
    <div
      className="flex min-h-0 flex-1 flex-col"
      style={{
        opacity: state.settling ? 0.6 : 1,
        transition: "opacity var(--transition-duration-base, 180ms) var(--ease-house, cubic-bezier(0.22, 1, 0.36, 1))",
      }}
    >
      {content}
    </div>
  ) : null;

  return (
    <>
      <PanelHeader
        onSettings={settingsOpen ? closeSettings : () => setSettingsOpen(true)}
        settingsRef={gearRef}
      />
      {settingsOpen ? (
        <SettingsView
          me={me}
          signedOut={signedOut}
          outdated={outdated}
          onClose={closeSettings}
          onSignIn={signIn}
          onTurnedOn={() => void followRef.current()}
        />
      ) : null}
      {/* Hidden, not unmounted: a capture draft or a half-typed note lives in
          this subtree, and opening Settings must not throw it away. */}
      <div hidden={settingsOpen} className="flex min-h-0 flex-1 flex-col">
        <IdentityZone
          page={state.page}
          sealed={sealed}
          stale={staleOffline}
          unread={state.phase === "needs-permission" || state.phase === "unsupported"}
        />
        {verdict()}
        {outdated ? <UpdateBand unsaved={unsaved} /> : null}
        {main}
        {/* "Scan this page for people I know": the feed and a person's activity pages, signed in. */}
        {pageKind === "scan" && me && (
          <ScanPageView api={api} enabled={me.capabilities.radarCaptureLinkedinActivity === true} />
        )}
      </div>
    </>
  );
}

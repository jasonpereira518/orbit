import { useEffect, useState } from "react";
import { CircleAlert, WifiOff } from "lucide-react";
import type { MatchCandidate, ReminderCompletion } from "@contract";
import { ApiError, type OrbitApi } from "@/lib/api";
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
import { AmbiguousView } from "./views/AmbiguousView";
import { CaptureView } from "./views/CaptureView";
import { EventRosterView } from "./views/EventRosterView";
import { HomeView, type Done } from "./views/HomeView";
import { LogConnectionsView } from "./views/LogConnectionsView";
import { KnownContactView } from "./views/KnownContactView";
import { ScanPageView } from "./views/ScanPageView";
import { emptyScope, scopeFor, type PageScope } from "./state/page-scope";
import { deriveRoute, type PageKind } from "./state/route";
import { usePanel } from "./state/usePanel";

const TIER_WORD = {
  inner: "Inner orbit",
  mid: "Mid orbit",
  outer: "Outer orbit",
} as const;

/** How long "Marked done" and its Undo stay up. */
const UNDO_MS = 5000;

/**
 * Marking a reminder done, on Home or beside the person, and taking that back.
 *
 * It lives above both views because reading the page again takes them off the
 * screen for a moment. The Undo must not go with them, nor must the block on a
 * second press: that one's answer can lack what the first one's Undo needs.
 */
function useDone(api: OrbitApi, onChanged: () => void): Done {
  const [busy, setBusy] = useState(false);
  const [changes, setChanges] = useState(0);
  const [last, setLast] = useState<{
    message: string;
    id?: string;
    completion?: ReminderCompletion | null;
  } | null>(null);

  useEffect(() => {
    if (!last) return;
    const timer = window.setTimeout(() => setLast(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [last]);

  const changed = () => {
    setChanges((n) => n + 1);
    onChanged();
  };
  /** The server explains a plan without Reminders better than we can. */
  const why = (error: unknown, otherwise: string) =>
    error instanceof ApiError && error.code === "payment_required" ? error.message : otherwise;

  const complete = async (id: string) => {
    setBusy(true);
    try {
      const { completion } = await api.reminder({ action: "complete", reminderId: id });
      setLast({ message: "Marked done", id, completion });
      changed();
    } catch (error) {
      setLast({ message: why(error, "Couldn't mark that done") });
      // It was removed in Orbit since, so what is on screen is out of date.
      if (error instanceof ApiError && error.code === "not_found") changed();
    } finally {
      setBusy(false);
    }
  };

  const undo = async (completion: ReminderCompletion) => {
    setBusy(true);
    setLast(null);
    try {
      const { restored } = await api.reminder({ action: "reopen", completion });
      if (!restored) setLast({ message: "That reminder has changed since, so it stays done" });
      changed();
    } catch (error) {
      // Still done, so the Undo is offered again.
      setLast({ message: why(error, "Couldn't undo that"), id: completion.reminderId, completion });
    } finally {
      setBusy(false);
    }
  };

  const completion = last?.completion;
  return {
    complete,
    busy,
    id: last?.id ?? null,
    message: last?.message ?? null,
    undo: completion ? () => void undo(completion) : null,
    changes,
  };
}

export function App() {
  const { state, api, signedIn, reload, refresh, setDirty, followPending } = usePanel();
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
  const pageUrl = state.page?.url ?? null;
  const [scope, setScope] = useState(() => emptyScope(pageUrl));
  const { forceCreate, sealed } = scopeFor(scope, pageUrl);
  /** Decide something about this page. A slow save can finish on the next one, where it has no say. */
  const decide = (choice: Partial<PageScope>) =>
    setScope((now) => (now.url === pageUrl ? { ...now, ...choice } : now));
  // "Add to Orbit" ends in the known-contact view rising in under the closed seal (`arrived`).
  // A new page resets both; any ordinary resolve ends the rise, so it plays once.
  const [arrived, setArrived] = useState(false);
  const [seen, setSeen] = useState({ url: pageUrl, settling: state.settling, resolving: state.resolving });
  if (seen.url !== pageUrl || seen.settling !== state.settling || seen.resolving !== state.resolving) {
    if (seen.url !== pageUrl) {
      setScope(emptyScope(pageUrl));
      setArrived(false);
    } else if (state.resolving) {
      setArrived(false);
    } else if (seen.settling && !state.settling) {
      setArrived(true);
    }
    setSeen({ url: pageUrl, settling: state.settling, resolving: state.resolving });
  }

  const contact = state.resolved?.contact ?? null;
  // Offline with prior data for *this same page* (usePanel only keeps
  // `resolved` set in that case — see its own comment) means there's a real
  // record to show, stale, instead of a dead end.
  const offlineError = state.phase === "error" && state.errorCode === "offline";
  const staleOffline = offlineError && Boolean(state.resolved);

  const done = useDone(api, () => {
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

  const verdict = () => {
    // Once a draft exists the panel is bound to the draft, not to the tab —
    // so navigating away asks rather than discarding what was typed.
    if (state.pendingUrl) {
      return (
        <VerdictZone tone="accent">
          <span className="flex-1 truncate">
            You&apos;ve moved on — this isn&apos;t saved yet
          </span>
          <button
            onClick={followPending}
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
          signedIn={signedIn}
          api={api}
          done={done}
          onSignIn={signIn}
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
          held={Boolean(state.pendingUrl) || signedIn === false}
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
        onSaved={() => {
          // The Seal: the ring closes around the avatar while the panel stays
          // put, dimmed, and re-reads the person; then the known-contact view
          // rises in under it. The user should feel they've arrived at knowing
          // this person, not that they received a receipt.
          decide({ sealed: true, forceCreate: false });
          setDirty(false);
          void refresh({ quiet: true });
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
      <PanelHeader />
      <IdentityZone
        page={state.page}
        sealed={sealed}
        stale={staleOffline}
        unread={state.phase === "needs-permission" || state.phase === "unsupported"}
      />
      {verdict()}
      {main}
      {/* "Scan this page for people I know": the feed and a person's activity pages, signed in. */}
      {pageKind === "scan" && state.me && (
        <ScanPageView api={api} enabled={state.me.capabilities.radarCaptureLinkedinActivity === true} />
      )}
    </>
  );
}

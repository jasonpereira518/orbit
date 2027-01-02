import { useEffect, useRef, useState } from "react";
import { CloudOff } from "lucide-react";
import type { ContactSnapshot, MatchCandidate, PageContext } from "@contract";
import { browser } from "@/lib/browser";
import { cn } from "@/lib/cn";
import { APP_URL } from "@/lib/env";
import {
  isConnectionsPage,
  isPersonPage,
  isScanPage,
  pageDisplayName,
  pageSubtitle,
} from "@/lib/page";
import { Strip } from "./components/chassis";
import { Notice } from "./components/Notice";
import { SkyBand } from "./components/SkyBand";
import { Button, Headline, HeadlineSkeleton, Meta, Skeleton } from "./components/ui";
import { UpdateBand } from "./components/UpdateBand";
import { AmbiguousView } from "./views/AmbiguousView";
import { CaptureView } from "./views/CaptureView";
import { EventRosterView } from "./views/EventRosterView";
import { HomeView } from "./views/HomeView";
import { LogConnectionsView } from "./views/LogConnectionsView";
import { KnownContactView } from "./views/KnownContactView";
import { ScanPageView } from "./views/ScanPageView";
import { SettingsView } from "./views/SettingsView";
import { headlineFor, REFUSED, UNCHECKED, UNREACHED, WHEN_IT_READS } from "./state/headline";
import { emptyScope, pageKey, scopeFor, type PageScope } from "./state/page-scope";
import { deriveRoute, type PageKind, type RouteInput } from "./state/route";
import { isOutdated } from "./state/update-status";
import { useDone } from "./state/useDone";
import { usePanel } from "./state/usePanel";

/** Who the band shows: what the page says of them, and what Orbit has where it says nothing. */
function personOn(page: PageContext, contact: ContactSnapshot | null) {
  const { title, company, photoUrl } = page.identity;
  // Both from one place: today's title beside an employer they have left would be neither.
  const role =
    title?.value || company?.value || !contact
      ? { title: title?.value, company: company?.value }
      : contact;
  return {
    name: pageDisplayName(page) ?? contact?.fullName ?? null,
    subtitle: [role.title, role.company].filter(Boolean).join(", ") || pageSubtitle(page),
    photoUrl: photoUrl?.value ?? contact?.photoUrl ?? null,
    company: role.company ?? null,
  };
}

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
  /** "I've signed in". If that isn't so, the sign-in page is offered again. */
  const signedIn = () => void reload().finally(() => setSignInClicked(false));
  const [retrying, setRetrying] = useState(false);
  const retry = () => {
    setRetrying(true);
    void reload().finally(() => setRetrying(false));
  };
  const tryAgain = (
    <Button variant="outline" onClick={retry} disabled={retrying}>
      {retrying ? "Trying again…" : "Try again"}
    </Button>
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const gearRef = useRef<HTMLButtonElement>(null);
  const closeSettings = () => {
    setSettingsOpen(false);
    gearRef.current?.focus();
  };
  // The session can load, or change, while Chrome's question about a site is still open.
  const followRef = useRef(follow);
  followRef.current = follow;
  // Something typed is held here from another account than the one signed in now. It waits for
  // them, mounted but out of sight and reach, with everything Orbit told them around it.
  const othersText = unsaved && Boolean(userId) && state.account !== userId;
  // `state.me` can be the last account's while something typed holds the screen, and missing
  // where Orbit couldn't be reached.
  const meKnown = state.meAccount === userId;
  /** The one who typed is back, after the next account looked at their own Settings. */
  const meLost = unsaved && !othersText && !meKnown;
  useEffect(() => {
    if (userId && (settingsOpen || meLost)) void askMe();
  }, [settingsOpen, meLost, userId, askMe]);
  /** Nobody is signed in, or the server turned whoever is away. */
  const signedOut = userId === null || state.phase === "signed-out" || (meKnown && !state.me);
  /** In the second case, what it said. Signing in again wouldn't change its mind. */
  const refusal = userId && signedOut ? state.refusal : null;
  /** Beside a page, in Settings, and on Home, which is what the panel shows beside the tab `signIn` opens. */
  const signInStep = refusal ? (
    <div className="space-y-2.5">
      <Meta className="max-w-[38ch]">Orbit answered: “{refusal}”</Meta>
      {tryAgain}
    </div>
  ) : signInClicked ? (
    <div className="space-y-2">
      <Meta>Waiting for you to finish signing in…</Meta>
      <button onClick={signedIn} className="text-[12px] text-[var(--primary)] hover:underline">
        I&apos;ve signed in
      </button>
    </div>
  ) : (
    <Button onClick={signIn}>Sign in to Orbit</Button>
  );
  // A click on the icon finds them too. Then it is over until they next sign out.
  useEffect(() => {
    if (userId) setSignInClicked(false);
  }, [userId]);
  const me = meKnown && !signedOut ? state.me : null;
  const outdated = isOutdated(state.contractVersion);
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

  const answered = state.resolved?.contact ?? null;
  const done = useDone(api, `${userId} ${answered?.id}`, () => {
    if (answered) void refresh({ inPlace: true });
  });
  // What Snooze moves and Done finishes: the one reminder exactly on the overdue date. With none,
  // or a tie, Snooze leaves the server to pick by the same rule as the app, and Done isn't offered.
  const onDueDate = answered?.openReminders.filter((r) => r.dueDate === answered.nextFollowUpAt) ?? [];
  const dueReminderId = onDueDate.length === 1 ? onDueDate[0].id : undefined;
  // Just marked done, while an answer from before that is still on screen.
  const justDone =
    dueReminderId !== undefined && done.finishedSince(dueReminderId, state.resolved?.askedAt ?? 0);
  const contact = answered && justDone ? { ...answered, isFollowUpOverdue: false } : answered;
  // The seal is for someone in Orbit: an answer that names no one opens it again.
  if (sealed && state.resolved && !contact && !state.settling && !state.resolving) decide({ sealed: false });
  // Out of reach with prior data for *this same page* (usePanel only keeps
  // `resolved` set in that case — see its own comment) means there's a real
  // record to show, stale, instead of a dead end. So does something typed on
  // that record's screen, whatever went wrong: any other screen would lose it.
  const offlineError = state.phase === "error" && state.errorCode === "offline";
  const stale = state.phase === "error" && Boolean(state.resolved) && (offlineError || unsaved);

  let pageKind: PageKind = null;
  if (state.page?.roster) pageKind = "roster";
  else if (state.page && isConnectionsPage(state.page)) pageKind = "connections";
  else if (state.page && isScanPage(state.page)) pageKind = "scan";

  const input: RouteInput = {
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
    stale,
  };
  const route = deriveRoute(input);

  const alreadyAdded = route.name === "new" && Boolean(state.added);
  const discard = () => {
    decide({ forceCreate: false }); // that was for the draft
    followPending();
  };

  const pageName = state.page && pageDisplayName(state.page);
  const headline =
    route.name === "signed-out" && refusal
      ? REFUSED
      : headlineFor({
          // Something typed keeps the add form up, but whoever was added isn't new any more.
          route: alreadyAdded ? { name: "known" } : route,
          contact: alreadyAdded ? (state.added?.resolved.contact ?? null) : contact,
          pageName,
          offline: offlineError,
        });
  // The band shows what Orbit has on someone only where the screen below is about them. While the
  // same page is asked about again, it keeps to the last answer.
  const told = route.name === "loading" ? deriveRoute({ ...input, resolving: false }).name : route.name;
  /** Null until Orbit has said. */
  const known = alreadyAdded || told === "known" ? true : told === "new" ? false : null;
  // Beside anything else the band is Orbit's own.
  const aboutSomeone =
    known !== null || told === "ambiguous" || (told !== "home" && state.page !== null && isPersonPage(state.page));

  const body = () => {
    // These headlines leave out the name, and it is never only in the band.
    if (route.name === "signed-out" && refusal) {
      return <Notice body={pageName ? `${pageName} wasn't looked up.` : undefined} action={signInStep} />;
    }
    if (route.name === "signed-out") {
      return (
        <Notice
          body={
            [
              pageName && `Then Orbit can tell you if you know ${pageName}.`,
              !signInClicked && "Sign in once, then click the Orbit icon again.",
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          action={
            <div className="space-y-3 pt-1">
              {signInStep}
              {signInClicked ? null : <Meta>{WHEN_IT_READS}</Meta>}
            </div>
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
          userId={othersText ? null : userId} // out of sight, it asks nothing for the next account
          api={api}
          done={done}
          refused={Boolean(refusal)}
          onRefused={askMe}
          signInStep={signInStep}
          onReconnect={unreachable ? retry : undefined}
          onOpenSettings={() => setSettingsOpen(true)}
          onDirtyChange={setDirty}
        />
      );
    }

    // A genuine failure with nothing to fall back on — the true-failure
    // Notice. A stale record is another route: the last-known
    // KnownContactView/CaptureView/AmbiguousView below, or Home above.
    if (route.name === "error") {
      return (
        <Notice
          body={
            [
              pageName && `${pageName} wasn't looked up.`,
              // The headline has said the rest.
              offlineError ? "Check your connection, then try again." : state.error,
            ]
              .filter(Boolean)
              .join(" ")
          }
          action={tryAgain}
        />
      );
    }

    if (route.name === "roster" && state.page) {
      // "Saved" is about one event, and as much of its list as was open.
      return <EventRosterView key={`${key} ${state.page.roster?.guests.length}`} page={state.page} api={api} />;
    }
    if (route.name === "connections" && state.page) return <LogConnectionsView page={state.page} api={api} />;
    // The feed has no one to resolve; the Scan card below is the whole panel there.
    if (route.name === "scan") return null;

    if (route.name === "loading" || !state.resolved || !state.page) {
      return (
        <div className="flex-1 space-y-2 px-4 pb-3">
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
          dueReminderId={dueReminderId}
          page={state.page}
          me={me}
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
          name={pageName}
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
  const main = (
    <div
      hidden={othersText}
      // The Scan card comes right under the feed's headline, not at the foot of the panel.
      className={cn("flex min-h-0 flex-col", content && "flex-1")}
      style={{
        opacity: state.settling ? 0.6 : 1,
        transition: "opacity var(--transition-duration-base, 180ms) var(--ease-house, cubic-bezier(0.22, 1, 0.36, 1))",
      }}
    >
      {headline ? <Headline>{headline}</Headline> : route.name === "loading" ? <HeadlineSkeleton /> : null}
      {content}
    </div>
  );

  return (
    <>
      <SkyBand
        person={
          !settingsOpen && !othersText && aboutSomeone && state.page
            ? { ...personOn(state.page, told === "known" ? contact : null), known }
            : null
        }
        sealed={sealed}
        stale={stale}
        onSettings={settingsOpen ? closeSettings : () => setSettingsOpen(true)}
        settingsRef={gearRef}
      />
      {settingsOpen ? (
        <SettingsView
          me={me}
          signedOut={signedOut}
          refused={Boolean(refusal)}
          outdated={outdated}
          onClose={closeSettings}
          signInStep={signInStep}
          onTurnedOn={() => void followRef.current()}
        />
      ) : null}
      {/* Hidden, not unmounted: a capture draft or a half-typed note lives in
          this subtree, and opening Settings must not throw it away. */}
      <div hidden={settingsOpen} className="flex min-h-0 flex-1 flex-col">
        {/* Once a draft exists the panel is bound to the draft, not to the tab —
            so navigating away asks rather than discarding what was typed. */}
        {othersText || alreadyAdded || state.pendingUrl || state.changedInOrbit ? (
          <Strip>
            <span role="status" className="min-w-0 flex-1">
              {othersText
                ? "Unsaved text from another Orbit account — sign in to that one to save it"
                : `${
                    alreadyAdded
                      ? "Already added to Orbit"
                      : state.pendingUrl
                        ? "Another page is waiting"
                        : "Changed in Orbit"
                  } — this isn't saved yet`}
            </span>
            <button onClick={discard} className="shrink-0 text-[var(--primary)] hover:underline">
              Discard
            </button>
          </Strip>
        ) : null}
        {unsaved && userId === null ? (
          <Strip>
            <span className="min-w-0 flex-1">
              Signed out — sign in, then click the Orbit icon again to save this
            </span>
            <button
              onClick={signInClicked ? signedIn : signIn}
              className="shrink-0 text-[var(--primary)] hover:underline"
            >
              {signInClicked ? "I've signed in" : "Sign in"}
            </button>
          </Strip>
        ) : null}
        {stale && !othersText ? (
          <Strip>
            {offlineError ? <CloudOff size={11} className="shrink-0" /> : null}
            <span className="min-w-0 flex-1">
              {offlineError
                ? `${UNREACHED} — showing what it had`
                : state.errorCode === "unauthorized"
                  ? `${REFUSED}. Orbit answered: “${state.error}”`
                  : `${UNCHECKED}. ${state.error}`}
            </span>
            <button
              onClick={retry}
              disabled={retrying}
              className="shrink-0 text-[var(--primary)] hover:underline disabled:opacity-50"
            >
              {retrying ? "Trying again…" : "Try again"}
            </button>
          </Strip>
        ) : null}
        {outdated ? <UpdateBand unsaved={unsaved} /> : null}
        {main}
        {/* "Scan this page for people I know": the feed and a person's activity pages, signed in. */}
        {pageKind === "scan" && me && !othersText && (
          <ScanPageView api={api} enabled={me.capabilities.radarCaptureLinkedinActivity === true} />
        )}
      </div>
    </>
  );
}

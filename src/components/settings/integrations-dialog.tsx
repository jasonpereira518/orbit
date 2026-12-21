"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LayoutGrid } from "lucide-react";
import type { getSettings } from "@/actions/settings";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { AiSettings } from "@/components/settings/ai-settings";
import { ApiSettings } from "@/components/settings/api-settings";
import { AssistantsSettings } from "@/components/settings/assistants-settings";
import { GranolaSettings } from "@/components/settings/granola-settings";
import { NotionSettings } from "@/components/settings/notion-settings";
import { IntegrationIcon, StatusDot, statusText } from "@/components/settings/integration-ui";
import { IntegrationsOverview } from "@/components/settings/integrations-overview";
import { OutreachSettings } from "@/components/settings/outreach-settings";
import { SettingsSurfaceProvider } from "@/components/settings/settings-section";
import {
  useConnectGoogle,
  useConnectMicrosoft,
} from "@/components/settings/use-provider-connection";
import { WebhookSettings } from "@/components/settings/webhook-settings";
import {
  INTEGRATION_TAB_GROUPS,
  INTEGRATION_TABS,
  OVERVIEW,
  focusTargetId,
  integrationHref,
  type IntegrationFocus,
  type IntegrationTabId,
  type IntegrationView,
  type SettingsSectionId,
} from "@/components/settings/sections";
import { ImportProgress } from "@/components/imports/import-utils";
import {
  cancelImportJob,
  useImportJob,
  type ImportJobKind,
} from "@/lib/import-job-runner";
import type { AccountProvider, IntegrationStatuses } from "@/lib/integration-status";
import { cn } from "@/lib/utils";

type Settings = Awaited<ReturnType<typeof getSettings>>;

/**
 * The page an in-flight import job belongs to. The calendar-file and contacts-file imports
 * live only on /imports, so they have none.
 *
 * Each kind spells out its own `return` even where several agree on the same answer, rather
 * than sharing one via fall-through (`case "connections": case "messages": return
 * "linkedin";`). `smoke-settings-layout.ts` only credits a case that carries its own body, so
 * a kind folded into a neighbour's case — the shape that once let an id go "covered" while
 * answering with someone else's tab — comes up missing instead of silently passing.
 */
export function tabForImportJob(kind: ImportJobKind): IntegrationTabId | null {
  switch (kind) {
    case "connections":
      return "linkedin";
    case "messages":
      return "linkedin";
    case "google_contacts":
      return "google";
    case "outlook_contacts":
      return "microsoft";
    case "contacts_file":
      return null;
    case "chat":
      return null;
    case "calendar":
      return null;
    case "drive_docs":
      return null;
    case "linkedin_export":
      return "linkedin";
  }
}

const PanelSkeleton = () => (
  <div className="space-y-3" aria-busy="true" aria-label="Loading">
    <Skeleton className="h-6 w-44" />
    <Skeleton className="h-4 w-3/4" />
    <Skeleton className="h-28 w-full rounded-xl" />
    <Skeleton className="h-9 w-36 rounded-lg" />
  </div>
);

// The account pages and the importers are the heavy half of this dialog — review tables, CSV
// parsing — and most visits never open them, so they load on first open of their page.
const GoogleAccountPage = dynamic(
  () =>
    import("@/components/settings/google-account-page").then((m) => ({
      default: m.GoogleAccountPage,
    })),
  { loading: () => <PanelSkeleton /> }
);
const MicrosoftAccountPage = dynamic(
  () =>
    import("@/components/settings/microsoft-account-page").then((m) => ({
      default: m.MicrosoftAccountPage,
    })),
  { loading: () => <PanelSkeleton /> }
);
const LinkedInSettings = dynamic(
  () =>
    import("@/components/settings/linkedin-settings").then((m) => ({
      default: m.LinkedInSettings,
    })),
  { loading: () => <PanelSkeleton /> }
);

/**
 * Settings → Integrations: the accounts Orbit works with, one page each, with the developer
 * tools folded into Advanced.
 *
 * Pages mount the first time they open and then stay mounted (hidden) for as long as the
 * dialog is open — the same rule as /imports — so a half-reviewed Google import or an API key
 * still waiting to be copied survives a detour to another page. Import jobs outlive the
 * dialog altogether: the job runner is a module singleton, and the app shell's watcher and
 * progress bar keep reporting after it closes.
 */
export function IntegrationsDialog({
  open,
  onOpenChange,
  view,
  onViewChange,
  advancedOpen,
  onAdvancedOpenChange,
  focus,
  tabs,
  statuses,
  inboxVisible,
  emailInsightsVisible,
  initialSettings,
  canUseRecruiters,
  onLeaveTo,
  finalFocus,
  onCloseComplete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A page's link to a card on the settings page: closes the dialog and lands there. */
  onLeaveTo: (anchor: SettingsSectionId) => void;
  /** Where focus goes on close — `false` while a leave target is waiting to take it. */
  finalFocus: () => boolean;
  /** After the exit animation, once the page under the dialog can scroll again. */
  onCloseComplete: () => void;
  view: IntegrationView;
  onViewChange: (view: IntegrationView) => void;
  /**
   * The Advanced disclosure in the side nav, owned by the caller: arriving at an Advanced
   * page from a link has to open it, and the link is read out there. Collapsing it is the
   * person's own choice and nothing in here undoes that — the selected page stays open behind
   * it, and the main list's first row keeps the nav reachable.
   */
  advancedOpen: boolean;
  onAdvancedOpenChange: (open: boolean) => void;
  /** Where inside `view` to land — set by links like `?integration=gmail`. */
  focus: IntegrationFocus | null;
  /** The pages this viewer may see, in order — already filtered for hidden surfaces. */
  tabs: IntegrationTabId[];
  statuses: IntegrationStatuses | null;
  /** False when /recruiters is hidden: both account pages then leave out their inbox row. */
  inboxVisible: boolean;
  emailInsightsVisible: boolean;
  initialSettings: Settings;
  canUseRecruiters: boolean;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) onCloseComplete();
      }}
    >
      <DialogContent
        finalFocus={finalFocus}
        className={cn(
          "flex h-[min(88dvh,46rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl",
          "md:grid md:grid-cols-[14.5rem_minmax(0,1fr)]"
        )}
      >
        <DialogBody
          active={open}
          view={view}
          onViewChange={onViewChange}
          advancedOpen={advancedOpen}
          onAdvancedOpenChange={onAdvancedOpenChange}
          focus={focus}
          tabs={tabs}
          statuses={statuses}
          inboxVisible={inboxVisible}
          emailInsightsVisible={emailInsightsVisible}
          initialSettings={initialSettings}
          canUseRecruiters={canUseRecruiters}
          onLeaveTo={onLeaveTo}
        />
      </DialogContent>
    </Dialog>
  );
}

function DialogBody({
  active,
  view,
  onViewChange,
  advancedOpen,
  onAdvancedOpenChange,
  focus,
  tabs,
  statuses,
  inboxVisible,
  emailInsightsVisible,
  initialSettings,
  canUseRecruiters,
  onLeaveTo,
}: {
  /**
   * False from the moment the dialog starts closing. Base UI only unmounts the body once
   * its exit animation ends — which a backgrounded tab never finishes — so anything that
   * polls has to stop on this, not on unmount.
   */
  active: boolean;
  view: IntegrationView;
  onViewChange: (view: IntegrationView) => void;
  /**
   * The Advanced disclosure in the side nav, owned by the caller: arriving at an Advanced
   * page from a link has to open it, and the link is read out there. Collapsing it is the
   * person's own choice and nothing in here undoes that — the selected page stays open behind
   * it, and the main list's first row keeps the nav reachable.
   */
  advancedOpen: boolean;
  onAdvancedOpenChange: (open: boolean) => void;
  focus: IntegrationFocus | null;
  tabs: IntegrationTabId[];
  statuses: IntegrationStatuses | null;
  inboxVisible: boolean;
  emailInsightsVisible: boolean;
  initialSettings: Settings;
  canUseRecruiters: boolean;
  onLeaveTo: (anchor: SettingsSectionId) => void;
}) {
  const job = useImportJob();
  // The Overview's "Connect Google" / "Connect Microsoft", which start the consent screen
  // from the card rather than opening the page to press Connect there.
  //
  // The connect primitive alone, never `useGoogleConnection`: that one also OWNS the sign-in
  // return — it toasts, strips `?google=`/`?outlook=` with `history.replaceState` and re-reads
  // the status — and this dialog keeps every page it has opened mounted, so an account page
  // visited once is already that owner. Two owners race each other's `replaceState`, and the
  // loser's queued server action is dropped unsettled (`use-provider-connection.ts`,
  // "## Why one owner"). `useConnectGoogle` reads no status and touches no param, so it can
  // sit here beside them. `returnTo` is that account's own page — the same value `Panel`
  // hands it below — so the consent screen comes back to the page that owns the return, and
  // the person lands on what they just connected rather than back on a card.
  const googleConnect = useConnectGoogle(integrationHref("google"));
  const microsoftConnect = useConnectMicrosoft(integrationHref("microsoft"));
  const connectingProvider: AccountProvider | null = googleConnect.connecting
    ? "google"
    : microsoftConnect.connecting
      ? "microsoft"
      : null;
  const [visited, setVisited] = useState<ReadonlySet<IntegrationView>>(() => new Set([view]));
  const tabRefs = useRef(new Map<IntegrationView, HTMLButtonElement>());
  const panelScroller = useRef<HTMLDivElement>(null);
  // Where focus goes after the next view change, set only by changes that hide or remove the
  // control that made them: an Overview button sends focus into the page it opens, and the
  // phone's Back returns it to the Overview button for the page it leaves. The side nav never
  // sets it, so its tabs keep focus.
  const focusAfterViewChange = useRef<
    { to: "panel" } | { to: "opener"; of: IntegrationTabId } | null
  >(null);

  // Adjusted during render rather than in an effect: a page chosen from outside (a deep
  // link, the card) must be mounted — and its nav row shown — in the same paint it is
  // selected in.
  if (!visited.has(view)) setVisited(new Set(visited).add(view));

  // Each page starts at its own top (or at the spot a link asked for) rather than wherever
  // the last one was scrolled to, and its nav row is brought into view.
  useEffect(() => {
    const scroller = panelScroller.current;
    // Looked up again on every pass rather than captured: the row a link names arrives late.
    // The page behind it is a `dynamic()` chunk, and it renders a skeleton of its own until
    // its connection status lands, so on this first pass the id is usually not in the
    // document at all — and the row that eventually carries it is replaced once more when
    // the page learns where its scan is.
    const findTarget = () =>
      focus ? document.getElementById(focusTargetId(view, focus)) : null;

    const first = findTarget();
    if (first) first.scrollIntoView({ block: "start" });
    else scroller?.scrollTo({ top: 0 });
    tabRefs.current.get(view)?.scrollIntoView({ block: "nearest" });
    if (!focus) return;

    // Two budgets, because the id can be late for two different reasons. Nothing may be in
    // the document yet — the page is still behind its `dynamic()` chunk, or that chunk is
    // still waiting on its own connection-status round trip — so keep looking for up to 10s
    // from here. Once something is found, the rest of the page can still grow around it and
    // push it down, so keep re-scrolling to it for a further 3s from that first find, then
    // leave it alone. Whichever budget runs out first, the person taking over, or the
    // effect's own cleanup stops it immediately. The panel is observed rather than the row,
    // because there may be no row yet — and because it's the panel, not the row
    // `scrollIntoView` just moved, this can't retrigger itself into a loop.
    const panel = document.getElementById(`integration-panel-${view}`);
    let stopped = false;
    let found = false;
    let observer: ResizeObserver | undefined;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;

    function stop() {
      if (stopped) return;
      stopped = true;
      observer?.disconnect();
      clearTimeout(searchTimer);
      clearTimeout(settleTimer);
      scroller?.removeEventListener("wheel", stop);
      scroller?.removeEventListener("touchstart", stop);
      scroller?.removeEventListener("pointerdown", stop);
      scroller?.removeEventListener("keydown", stop);
    }

    // The first successful find closes the 10s search budget and opens the 3s settle one.
    function onFound() {
      if (found) return;
      found = true;
      clearTimeout(searchTimer);
      settleTimer = setTimeout(stop, 3_000);
    }

    scroller?.addEventListener("wheel", stop, { passive: true });
    scroller?.addEventListener("touchstart", stop, { passive: true });
    scroller?.addEventListener("pointerdown", stop);
    scroller?.addEventListener("keydown", stop);
    const searchTimer = setTimeout(stop, 10_000);

    if (first) onFound();

    if (panel && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        if (stopped) return;
        const target = findTarget();
        if (target) {
          target.scrollIntoView({ block: "start" });
          onFound();
        }
      });
      observer.observe(panel);
    }

    return stop;
  }, [view, focus]);

  // After the scroll above, so the page is already where it should be. The panel is named by
  // its nav row. An opener can be out of reach — an Advanced page reached by a link leaves its
  // row in a collapsed block — so the Overview itself takes focus when the opener didn't.
  useEffect(() => {
    const request = focusAfterViewChange.current;
    focusAfterViewChange.current = null;
    if (!request) return;
    const panel = document.getElementById(`integration-panel-${view}`);
    if (request.to === "opener") {
      const opener = panel?.querySelector<HTMLElement>(`[data-integration-card="${request.of}"]`);
      opener?.focus({ preventScroll: true });
      if (opener && document.activeElement === opener) {
        opener.scrollIntoView({ block: "nearest" });
        return;
      }
    }
    panel?.focus({ preventScroll: true });
  }, [view]);

  /**
   * A page opened by a control that the move then hides — an Overview card's button, or a
   * row on an account page sending the reader to Reminders or AI. Focus follows into the
   * page, because what was focused is no longer on screen.
   */
  function openPage(tab: IntegrationTabId) {
    if (tab !== view) focusAfterViewChange.current = { to: "panel" };
    onViewChange(tab);
  }

  function backToOverview() {
    if (view !== OVERVIEW) focusAfterViewChange.current = { to: "opener", of: view };
    onViewChange(OVERVIEW);
  }

  const runningTab = job?.status === "running" ? tabForImportJob(job.kind) : null;
  const runningProgress = job?.status === "running" && job.progress ? job.progress : null;

  const visibleTabs = INTEGRATION_TABS.filter((tab) => tabs.includes(tab.id));
  const mainGroups = INTEGRATION_TAB_GROUPS.filter((group) => group.key !== "advanced")
    .map((group) => ({ ...group, tabs: visibleTabs.filter((tab) => tab.group === group.key) }))
    .filter((group) => group.tabs.length > 0);
  const advancedTabs = visibleTabs.filter((tab) => tab.group === "advanced");
  const mainIds: IntegrationView[] = [OVERVIEW, ...mainGroups.flatMap((g) => g.tabs.map((t) => t.id))];
  const advancedIds: IntegrationView[] = advancedTabs.map((tab) => tab.id);
  const views: IntegrationView[] = [OVERVIEW, ...visibleTabs.map((tab) => tab.id)];

  function onTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>, ids: IntegrationView[]) {
    // Taken from the row that has focus, not from the selected view. A tablist the selection
    // isn't in makes its first row tabbable (see `tabRow`), and reading the index off `view`
    // there gave -1 — so ArrowDown landed back on that same first row instead of moving past
    // it, and the list looked stuck. Falls back to the selection for a key that arrives from
    // somewhere other than a row.
    const focused = ids.findIndex((id) => tabRefs.current.get(id) === event.target);
    const index = focused >= 0 ? focused : ids.indexOf(view);
    let next: number;
    switch (event.key) {
      case "ArrowDown":
        next = index < 0 ? 0 : (index + 1) % ids.length;
        break;
      case "ArrowUp":
        next = index < 0 ? ids.length - 1 : (index - 1 + ids.length) % ids.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = ids.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const id = ids[next];
    onViewChange(id);
    tabRefs.current.get(id)?.focus();
  }

  function tabRow(id: IntegrationView, label: string, ids: IntegrationView[]) {
    const selected = id === view;
    // Roving tabindex per tablist: the selected row, or the first row when the selection
    // is in the other list.
    const tabbable = selected || (!ids.includes(view) && id === ids[0]);
    const status = id === OVERVIEW ? undefined : statuses?.pages[id];
    const iconClass = cn("size-4 shrink-0", selected ? "text-primary" : "opacity-80");
    return (
      <button
        key={id}
        ref={(el) => {
          if (el) tabRefs.current.set(id, el);
          else tabRefs.current.delete(id);
        }}
        type="button"
        role="tab"
        id={`integration-tab-${id}`}
        aria-selected={selected}
        aria-controls={`integration-panel-${id}`}
        tabIndex={tabbable ? 0 : -1}
        onClick={() => onViewChange(id)}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm whitespace-nowrap",
          "outline-none transition-colors duration-fast ease-house focus-visible:ring-2 focus-visible:ring-ring/70",
          selected
            ? "bg-card text-ink shadow-sm ring-1 ring-border/70"
            : "text-muted-foreground hover:bg-card/60 hover:text-foreground"
        )}
      >
        {id === OVERVIEW ? (
          <LayoutGrid aria-hidden className={iconClass} />
        ) : (
          <IntegrationIcon id={id} className={iconClass} />
        )}
        <span className="min-w-0 flex-1 truncate font-medium">
          {label}
          {runningTab === id ? <span className="text-muted-foreground"> · running</span> : null}
        </span>
        {id === OVERVIEW ? null : (
          <>
            <StatusDot status={status} />
            <span className="sr-only">, {statusText(status)}</span>
          </>
        )}
      </button>
    );
  }

  return (
    <>
      <aside className="flex shrink-0 flex-col border-b border-border/60 bg-muted/30 md:min-h-0 md:border-r md:border-b-0">
        <div className="flex items-center gap-1.5 px-4 pt-4 pb-3 pr-12 md:block md:px-5 md:pt-5 md:pr-5">
          {view !== OVERVIEW ? (
            <button
              type="button"
              onClick={backToOverview}
              aria-label="Back to overview"
              className="tap-target -ml-1.5 flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-card/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70 md:hidden"
            >
              <ChevronLeft aria-hidden className="size-5" />
            </button>
          ) : null}
          <div className="min-w-0">
            <DialogTitle className="font-[family-name:var(--font-display)] text-xl text-ink">
              Integrations
            </DialogTitle>
            <DialogDescription className="mt-1.5 hidden text-xs md:block">
              Connect the accounts Orbit works with.
            </DialogDescription>
          </div>
        </div>

        <nav
          aria-label="Integrations"
          className="hidden min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-4 md:flex"
        >
          <div
            role="tablist"
            aria-label="Integrations"
            aria-orientation="vertical"
            onKeyDown={(event) => onTabKeyDown(event, mainIds)}
          >
            {tabRow(OVERVIEW, "Overview", mainIds)}
            {mainGroups.map((group) => (
              <div key={group.key}>
                <p
                  aria-hidden
                  className="px-2.5 pt-3 pb-1.5 text-[0.6875rem] font-semibold tracking-[0.08em] text-muted-foreground-subtle uppercase"
                >
                  {group.label}
                </p>
                {group.tabs.map((tab) => tabRow(tab.id, tab.label, mainIds))}
              </div>
            ))}
          </div>

          {advancedTabs.length > 0 ? (
            <div className="mt-3 border-t border-border/60 pt-2">
              <button
                type="button"
                aria-expanded={advancedOpen}
                aria-controls="integration-advanced-tabs"
                onClick={() => onAdvancedOpenChange(!advancedOpen)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-muted-foreground outline-none hover:bg-card/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                <ChevronRight
                  aria-hidden
                  className={cn(
                    "size-4 shrink-0 transition-transform duration-fast ease-house",
                    advancedOpen && "rotate-90"
                  )}
                />
                Advanced
              </button>
              {/* `hidden` rather than unmounted, the same way the Overview's phone-only
                  Advanced block does it: the button's `aria-controls` names this list, and a
                  list that isn't in the document is a reference to nothing. */}
              <div
                id="integration-advanced-tabs"
                role="tablist"
                aria-label="Advanced"
                aria-orientation="vertical"
                hidden={!advancedOpen}
                onKeyDown={(event) => onTabKeyDown(event, advancedIds)}
              >
                {advancedTabs.map((tab) => tabRow(tab.id, tab.label, advancedIds))}
              </div>
            </div>
          ) : null}
        </nav>
      </aside>

      <div ref={panelScroller} className="min-h-0 flex-1 overflow-y-auto">
        <SettingsSurfaceProvider surface="panel">
          {views.map((id) =>
            visited.has(id) ? (
              <div
                key={id}
                role="tabpanel"
                id={`integration-panel-${id}`}
                aria-labelledby={`integration-tab-${id}`}
                tabIndex={-1}
                hidden={id !== view}
                className="space-y-5 p-5 outline-none md:p-7"
              >
                {id === OVERVIEW ? (
                  <IntegrationsOverview
                    tabs={tabs}
                    statuses={statuses}
                    runningTab={runningTab}
                    onOpen={openPage}
                    onConnect={(provider) =>
                      (provider === "google" ? googleConnect : microsoftConnect).connect()
                    }
                    connecting={connectingProvider}
                  />
                ) : (
                  <>
                    {runningProgress && runningTab === id ? (
                      <ImportProgress
                        {...runningProgress}
                        kind={job?.kind}
                        cancelling={Boolean(job?.cancelling)}
                        onCancel={cancelImportJob}
                      />
                    ) : null}
                    <Panel
                      id={id}
                      active={active}
                      inboxVisible={inboxVisible}
                      emailInsightsVisible={emailInsightsVisible}
                      initialSettings={initialSettings}
                      canUseRecruiters={canUseRecruiters}
                      onOpenPage={openPage}
                      onLeaveTo={onLeaveTo}
                      notionLive={tabs.includes("notion")}
                    />
                  </>
                )}
              </div>
            ) : null
          )}
        </SettingsSurfaceProvider>
      </div>
    </>
  );
}

function Panel({
  id,
  active,
  inboxVisible,
  emailInsightsVisible,
  initialSettings,
  canUseRecruiters,
  onOpenPage,
  onLeaveTo,
  notionLive,
}: {
  id: IntegrationTabId;
  active: boolean;
  inboxVisible: boolean;
  emailInsightsVisible: boolean;
  initialSettings: Settings;
  canUseRecruiters: boolean;
  onOpenPage: (page: IntegrationTabId) => void;
  onLeaveTo: (anchor: SettingsSectionId) => void;
  /** The Notion page is visible to this viewer, so Notion AI joins the assistants. */
  notionLive: boolean;
}) {
  switch (id) {
    // One page per account, not a stack of cards. `returnTo` is the page itself: the page is
    // the sole owner of the sign-in return, so there is one place to come back to whichever
    // row asked. `?integration=gmail` still lands on the inbox row, which carries
    // `focusTargetId("google", "inbox")` itself now that there is no wrapper to hang it on.
    // `hasApiKey` is the AI gate's verdict, not key presence (see `getSettings`).
    case "google":
      return (
        <GoogleAccountPage
          returnTo={integrationHref("google")}
          inboxVisible={inboxVisible}
          canUseRecruiters={canUseRecruiters}
          aiReady={initialSettings.hasApiKey}
          active={active}
          onOpenPage={onOpenPage}
          onLeaveTo={onLeaveTo}
          emailInsights={
            emailInsightsVisible ? { initialEnabled: initialSettings.emailIntelEnabled } : null
          }
        />
      );
    case "microsoft":
      return (
        <MicrosoftAccountPage
          returnTo={integrationHref("microsoft")}
          inboxVisible={inboxVisible}
          canUseRecruiters={canUseRecruiters}
          aiReady={initialSettings.hasApiKey}
          active={active}
          onOpenPage={onOpenPage}
          onLeaveTo={onLeaveTo}
        />
      );
    case "linkedin":
      return <LinkedInSettings />;
    case "granola":
      return <GranolaSettings />;
    case "notion":
      return <NotionSettings />;
    case "ai":
      return <AiSettings initialSettings={initialSettings} onLeaveTo={onLeaveTo} />;
    case "assistants":
      return <AssistantsSettings withNotion={notionLive} />;
    case "api":
      return <ApiSettings />;
    case "webhooks":
      return <WebhookSettings />;
    case "outreach":
      return <OutreachSettings initial={initialSettings.outreach} />;
  }
}

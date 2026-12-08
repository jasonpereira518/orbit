import { Suspense } from "react";
import { getOutreachPerformanceSummary } from "@/actions/outreach";
import { fetchDashboard } from "@/actions/reminders";
import { AgentDraftsCard } from "@/components/dashboard/agent-drafts-card";
import { DashboardHeader } from "@/components/dashboard/dashboard-header";
import {
  EmptyNetworkSection,
  GoalsSection,
  LinkedInExportNudgeSection,
  NetworkSection,
  RadarLineSection,
  SetupChecklistSection,
  TodaySection,
} from "@/components/dashboard/dashboard-sections";
import { DashboardCardSkeleton } from "@/components/loading/page-skeletons";
import { listPendingAgentSends } from "@/lib/agent-sends";
import { requireUserId } from "@/lib/auth";
import { resolveSurfaceVisibility } from "@/lib/surface-visibility";
import { RenderStamp } from "@/components/layout/render-stamp";
import { fetchRadarBriefing } from "@/actions/radar";

export const metadata = { title: "Dashboard" };

async function AgentDraftsSection() {
  const drafts = await listPendingAgentSends(await requireUserId());
  return <AgentDraftsCard drafts={drafts} />;
}

/**
 * The dashboard answers one question — what to do today — and links everything else to its
 * full page: a Radar line, one ranked Today list, and a side column with the network at a
 * glance and your goals. Setup nudges and drafts waiting to send show only when they apply.
 */
export default async function DashboardPage() {
  // Start the bundle BEFORE the visibility await below. That await is free on a full page
  // load (the layouts resolved it on the same request), but a sidebar click skips the
  // shared layouts, so there it is real round trips — and awaiting it first put them in
  // front of the dashboard's own queries. The bundle feeds every card from one network
  // scan (don't split it into per-card fetches); each Suspense section awaits it.
  const bundle = fetchDashboard();
  // Unhandled until a section awaits it; an early rejection must not crash the render.
  bundle.catch(() => {});

  const { hidden, comingSoonMarked } = await resolveSurfaceVisibility(await requireUserId());
  const show = (key: string) => !hidden.has(key);

  // Started only for viewers who can open Radar, and never while it is marked coming soon:
  // an admin previewing unreleased pages can still open /radar itself, but the dashboard
  // doesn't advertise what hasn't shipped. Feeds the Radar line and the Today list's picks.
  const radarBriefing =
    !hidden.has("page.radar") && !comingSoonMarked.has("page.radar") ? fetchRadarBriefing() : null;
  radarBriefing?.catch(() => {});

  // The one query no other card shares; not started at all when the reply rate is hidden.
  const outreachSummary = show("dashboard.outreach-performance") ? getOutreachPerformanceSummary() : null;
  outreachSummary?.catch(() => {});

  const showToday = show("dashboard.today");
  const showSide = show("dashboard.network") || show("dashboard.goals");

  return (
    <div className="space-y-6">
      <RenderStamp />
      <DashboardHeader />

      <Suspense fallback={null}>
        <EmptyNetworkSection bundle={bundle} />
      </Suspense>

      {/* Renders the LinkedIn export card or the arrival nudge, or nothing once a LinkedIn import exists. */}
      <Suspense fallback={null}>
        <LinkedInExportNudgeSection />
      </Suspense>

      {/* What onboarding left open. Nothing while the guided tour is running, nothing once
          every item is done or the person dismissed it on this device. */}
      <Suspense fallback={null}>
        <SetupChecklistSection />
      </Suspense>

      {/* Outside the surface-visibility switches and the ranked list on purpose: this card is
          the human approval for an assistant's send (recipient in full, editable body), it
          needs a decision rather than attention, and it expires. Nothing when there is none. */}
      <Suspense fallback={null}>
        <AgentDraftsSection />
      </Suspense>

      {radarBriefing && (
        <Suspense fallback={null}>
          <RadarLineSection briefing={radarBriefing} />
        </Suspense>
      )}

      {(showToday || showSide) && (
        <div
          className={
            showToday && showSide ? "grid items-start gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]" : "grid gap-6"
          }
        >
          {showToday && (
            <Suspense fallback={<DashboardCardSkeleton className="h-96" />}>
              <TodaySection bundle={bundle} radar={radarBriefing} now={new Date()} />
            </Suspense>
          )}
          {showSide && (
            <div className="space-y-6">
              {show("dashboard.network") && (
                <Suspense fallback={<DashboardCardSkeleton className="h-64" />}>
                  <NetworkSection bundle={bundle} outreach={outreachSummary} />
                </Suspense>
              )}
              {show("dashboard.goals") && (
                <Suspense fallback={<DashboardCardSkeleton className="h-40" />}>
                  <GoalsSection bundle={bundle} />
                </Suspense>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

import { Suspense } from "react";
import { cookies } from "next/headers";
import { after } from "next/server";
import { getOutreachPerformanceSummary } from "@/actions/outreach";
import { fetchRadarBriefing } from "@/actions/radar";
import { fetchDashboard } from "@/actions/reminders";
import { AgentDraftsCard } from "@/components/dashboard/agent-drafts-card";
import {
  GoalsSection,
  LinkedInExportNudgeSection,
  NetworkSection,
  SetupLaterSection,
  TodaySection,
} from "@/components/dashboard/dashboard-sections";
import { NightBand, NightBandDay, NightBandWaiting } from "@/components/dashboard/night-band";
import { QuickActions } from "@/components/dashboard/quick-actions";
import { RenderStamp } from "@/components/layout/render-stamp";
import { DashboardBodySkeleton } from "@/components/loading/page-skeletons";
import { RadarDockProvider } from "@/components/radar/radar-dock";
import { listPendingAgentSends } from "@/lib/agent-sends";
import { requireUserId } from "@/lib/auth";
import { dashboardDay, type DashboardDay } from "@/lib/dashboard-day";
import { captureRadarTimeZone } from "@/lib/radar/digest";
import { isValidTimeZone, TZ_COOKIE } from "@/lib/reminder-due-bucket";
import { resolveSurfaceVisibility } from "@/lib/surface-visibility";
import { loadTodayMeetings } from "@/lib/today-meetings";
import { viewerTimeZone } from "@/lib/viewer-time-zone";

export const metadata = { title: "Dashboard" };

async function AgentDraftsSection() {
  const drafts = await listPendingAgentSends(await requireUserId());
  return <AgentDraftsCard drafts={drafts} />;
}

async function BandDay({ day }: { day: Promise<DashboardDay> }) {
  return <NightBandDay day={await day} />;
}

/** Remembered, because the chat tools and the prep card read the saved zone: "my 3pm" is theirs. */
async function rememberTimeZone(userId: string) {
  const zone = (await cookies()).get(TZ_COOKIE)?.value;
  if (isValidTimeZone(zone)) after(() => captureRadarTimeZone(userId, zone).catch(() => undefined));
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const now = new Date();
  // The morning push opens ?from=morning. A repeated `from` is an array and does not count.
  const fromMorning = (await searchParams).from === "morning";
  // Start the bundle BEFORE the visibility await below. That await is free on a full page
  // load (the layouts resolved it on the same request), but a sidebar click skips the
  // shared layouts, so there it is real round trips — and awaiting it first put them in
  // front of the dashboard's own queries. The bundle feeds every card from one network
  // scan (don't split it into per-card fetches); each section awaits it.
  const bundle = fetchDashboard({ fromMorning });
  // Unhandled until a section awaits it; an early rejection must not crash the render.
  bundle.catch(() => {});

  const userId = await requireUserId();
  const meetings = viewerTimeZone(userId).then((tz) => loadTodayMeetings(userId, tz, now));
  meetings.catch(() => {});
  await rememberTimeZone(userId);

  const { hidden, comingSoonMarked } = await resolveSurfaceVisibility(userId);
  const show = (key: string) => !hidden.has(key);

  // One result for the sentence, its button, the faces and the list, so they cannot disagree.
  const day = Promise.all([bundle, meetings]).then(([{ data }, meetings]) =>
    dashboardDay({ data, meetings, showDue: show("dashboard.reminders"), now })
  );
  day.catch(() => {});

  // Radar takes the place of Worth reaching out to once a viewer's first run exists. Started
  // only for viewers who can open it, so everyone else pays nothing, and never awaited ahead of
  // the bundle. While Radar is marked coming soon the card stays off for everyone: an admin
  // previewing unreleased pages can still open /radar itself, but the dashboard doesn't
  // advertise what hasn't shipped.
  const radar = show("page.radar") && !comingSoonMarked.has("page.radar") ? fetchRadarBriefing() : null;
  radar?.catch(() => {});

  // The one query here that no other card shares, so it is not started when its number is
  // hidden. Like Radar it stays off while Outreach is coming soon: it links to /outreach.
  const outreach =
    show("dashboard.outreach-performance") && !comingSoonMarked.has("page.outreach")
      ? getOutreachPerformanceSummary()
      : null;
  outreach?.catch(() => {});

  return (
    <RadarDockProvider className="space-y-7 sm:space-y-9">
      <RenderStamp />
      <div className="group/top space-y-3 sm:space-y-4">
        <NightBand>
          <Suspense fallback={<NightBandWaiting />}>
            <BandDay day={day} />
          </Suspense>
        </NightBand>
        {/* A new account has one thing to do, and the band's own button does it. */}
        <div className="group-has-data-[sky=empty]/top:hidden">
          <QuickActions />
        </div>
      </div>

      {/* One boundary for everything below. Several cards here depend on data to exist at all,
          and each used to mount late above content that had already painted, pushing it down
          (CLS 0.141, worst for a new account). Holding the body until they settle paints it
          once; the sky and the four buttons are there from the start. */}
      <Suspense fallback={<DashboardBodySkeleton />}>
        <div className="space-y-7 sm:space-y-9">
          {/* First, and outside the visibility switches: a message waiting to go out is the
              only thing on this page that needs a decision, and it expires. */}
          <AgentDraftsSection />
          <TodaySection day={day} bundle={bundle} radar={radar} outreach={outreach} show={show} />
          <SetupLaterSection day={day} />
          <LinkedInExportNudgeSection />
          <NetworkSection bundle={bundle} show={show} />
          {show("dashboard.tail") && <GoalsSection bundle={bundle} />}
        </div>
      </Suspense>
    </RadarDockProvider>
  );
}

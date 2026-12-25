import { Suspense } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { getOutreachPerformanceSummary } from "@/actions/outreach";
import type { fetchDashboard } from "@/actions/reminders";
import { getGmailConnectionStatus } from "@/actions/gmail";
import { getOutlookConnectionStatus } from "@/actions/outlook";
import { DashboardGraphPreview, EmptySky } from "@/components/dashboard/dashboard-graph-preview";
import { GoalsSummary } from "@/components/dashboard/goals-summary";
import { LinkedInExportNudge, LinkedInRefreshNudge } from "@/components/dashboard/linkedin-export-nudge";
import { NetworkDepthChart } from "@/components/dashboard/network-depth-chart";
import { OrbitNumbers } from "@/components/dashboard/orbit-numbers";
import { PeopleToMeet } from "@/components/dashboard/people-to-meet";
import { PlanLaunchCard } from "@/components/dashboard/plan-launch-card";
import { ReachOutCard } from "@/components/dashboard/reach-out-card";
import { RecentCard } from "@/components/dashboard/recent-card";
import { MoreLink, Section } from "@/components/dashboard/section";
import { SetupChecklistCard, type SetupChecklistItem } from "@/components/dashboard/setup-checklist-card";
import { TodayList } from "@/components/dashboard/today-list";
import { LinkedInExportCard } from "@/components/linkedin/linkedin-export-card";
import { MorningBriefing } from "@/components/radar/morning-briefing";
import { RadarDrawer, RadarWidget } from "@/components/radar/radar-dock";
import { integrationHref } from "@/components/settings/sections";
import { aiDenialFromSettings } from "@/lib/ai-access";
import { requireUserId } from "@/lib/auth";
import { contactUsageForUser } from "@/lib/contact-writes";
import { dayPerson, type DashboardDay } from "@/lib/dashboard-day";
import { getEntitlements } from "@/lib/entitlements";
import { CARD_HOVER, PRESS } from "@/lib/interaction";
import { daysSince, linkedInRefreshLevel } from "@/lib/linkedin-export";
import { linkedinCardState } from "@/lib/linkedin-export-card";
import { getLastLinkedInImportAt, getLinkedInNudgeVisible, hasLinkedInImport } from "@/lib/linkedin-reminder";
import type { NetworkStats } from "@/lib/network-stats";
import { countTourExamples, hasOwnInteraction } from "@/lib/onboarding-examples/status";
import { formatReplyRate } from "@/lib/outreach-metrics";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import type { RadarBriefing } from "@/lib/radar/page-data";
import { lastInTouchLabel } from "@/lib/relative-date";
import { remindersViewHref } from "@/lib/reminders-page";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { tourRailVisible, tourResumable } from "@/lib/tour/tour-state";
import { listActiveGoalTextsForUser } from "@/lib/user-goals";
import { ensureUserSettings } from "@/lib/user-settings";
import { cn } from "@/lib/utils";

/**
 * The dashboard below its band, as async server sections. They all await the SAME
 * fetchDashboard() promise (started, un-awaited, in page.tsx): one scan feeds every card. The
 * page holds them behind one Suspense boundary, so the body lands once, in its final shape.
 */

type Bundle = ReturnType<typeof fetchDashboard>;
type BundleData = Awaited<Bundle>["data"];
type Shown = (key: string) => boolean;

/** Today, then who to reach out to next. A brand new account gets its setup steps here instead. */
export async function TodaySection({
  day: dayPromise,
  bundle,
  radar,
  outreach,
  show,
}: {
  day: Promise<DashboardDay>;
  bundle: Bundle;
  /** Started by the page only for viewers who can open Radar. */
  radar: Promise<RadarBriefing> | null;
  outreach: ReturnType<typeof getOutreachPerformanceSummary> | null;
  show: Shown;
}) {
  const [day, { data, networkStats }, briefing] = await Promise.all([dayPromise, bundle, radar?.catch(() => null)]);
  if (day.fresh && !day.rows.length) return <SetupChecklistSection leads />;
  // With what is due switched off and no meetings there is no list to show, and saying
  // "Nothing due today" would be a guess.
  const dueShown = show("dashboard.reminders");
  const list = dueShown || day.rows.length > 0;
  const reach = show("dashboard.suggested-outreach") && !day.fresh;
  if (!list && !briefing?.hasRun && !reach) return null;
  return (
    <Section title="Today" aside={<p className="type-support">{day.date}</p>}>
      {/* Both anchors, because the reminders and the follow-ups are one list here. */}
      {list && (
        <div id="reminders" className="scroll-mt-8" {...tourAnchor("dashboard.reminders")}>
          <div id="due-follow-ups" className="scroll-mt-8" {...tourAnchor("dashboard.follow-ups")}>
            <TodayList day={{ rows: day.rows, more: day.more, next: day.next }} dueShown={dueShown} />
          </div>
        </div>
      )}
      {briefing?.hasRun ? (
        <RadarCard briefing={briefing} networkStats={networkStats} />
      ) : (
        reach && (
          <>
            <ReachOutCard
              items={reachOut(data)}
              dueFollowUps={data.stats.dueFollowUps}
              replyRate={
                outreach && (
                  // Its own boundary: the rate is a separate query, and nothing waits on it.
                  <Suspense fallback={null}>
                    <OutreachReplyRate summary={outreach} />
                  </Suspense>
                )
              }
            />
            <PeopleToMeet />
          </>
        )
      )}
    </Section>
  );
}

/** One line on why, for the suggestions that come without their own. */
const WHY: Record<string, string> = {
  // `JOB_CHANGE_SUGGESTION_TYPE` in lib/job-changes.ts (not imported: it reaches the db).
  job_change_congrats: "A short congratulations lands best in the first few weeks",
  awaiting_reply: "They haven’t replied yet",
  dormant_high_value: "A quick check-in keeps this one warm",
  linkedin_thread_quiet: "Pick the LinkedIn conversation back up",
  post_event: "Follow up while the introduction is still fresh",
  score_bump: "Orbit thinks you two have grown closer",
};

function reachOut(data: BundleData) {
  return data.suggestions.flatMap((s) => {
    const contact = data.contactById.get(s.relatedContactIds?.[0] ?? "");
    if (!contact) return [];
    return {
      id: s.id,
      scoreBump: s.suggestionType === "score_bump",
      person: dayPerson(contact),
      title: contact.title,
      company: contact.company,
      reason:
        s.description?.trim() ||
        WHY[s.suggestionType] ||
        (contact.lastInteractionAt ? lastInTouchLabel(contact.lastInteractionAt, new Date()) : "Worth keeping in touch with"),
    };
  });
}

/**
 * Radar for viewers who can open it, in the place of Worth reaching out to. From `lg` it is a
 * small card that opens the full briefing in place; below that the briefing just shows.
 */
function RadarCard({ briefing: b, networkStats }: { briefing: RadarBriefing; networkStats: NetworkStats }) {
  return (
    // One child of the Today section: the small card and the briefing it opens swap places,
    // and neither should leave the other's gap behind.
    <div>
      <RadarWidget
        today={b.today}
        total={b.total}
        drafts={b.drafts}
        paused={b.paused}
        people={b.top.slice(0, 3).map((r) => ({
          contactId: r.contactId,
          name: r.contactName,
          avatarUrl: r.avatarUrl,
        }))}
        changes={b.changes}
      />
      <RadarDrawer>
        <MorningBriefing
          total={b.total}
          today={b.today}
          lanes={b.lanes}
          drafts={b.drafts}
          changes={b.changes}
          paused={b.paused}
          networkStats={b.networkStats ?? networkStats}
          activeProjectsCount={b.activeProjectsCount}
          topFinds={b.topFinds}
          items={b.top.map((r) => ({
            id: r.id,
            contactId: r.contactId,
            kind: r.kind,
            reasons: r.reasons,
            evidence: r.evidence,
            aiNote: r.aiNote,
            aiAngle: r.aiAngle,
            draft: r.draft,
            contactName: r.contactName,
            title: r.title,
            company: r.company,
            tier: r.tier,
            avatarUrl: r.avatarUrl,
            suggestedCalendarInvite: r.suggestedCalendarInvite,
            playType: r.playType,
            playState: r.playState,
            secondaryContactName: r.secondaryContactName,
          }))}
        />
      </RadarDrawer>
    </div>
  );
}

/**
 * The account's reply rate, as a small link beside the heading. Nothing when nothing has been
 * sent and nothing built: "—" is a hole for the many accounts that never ran a campaign.
 */
async function OutreachReplyRate({ summary }: { summary: ReturnType<typeof getOutreachPerformanceSummary> }) {
  const { accountMetrics } = await summary;
  if (accountMetrics.sentCount === 0 && accountMetrics.campaignCount === 0) return null;
  return (
    <Link
      href="/outreach"
      title={`${accountMetrics.positiveReplyCount} positive replies from ${accountMetrics.sentCount} sent`}
      className="type-support tap-target relative rounded-md underline-offset-4 hover:underline"
    >
      Reply rate{" "}
      <span className="font-medium text-ink tabular-nums">
        {formatReplyRate(accountMetrics.successfulReplyRate)}
      </span>
    </Link>
  );
}

/** What is left of setup, once there is a network to put above it. Shows in Today's place before that. */
export async function SetupLaterSection({ day }: { day: Promise<DashboardDay> }) {
  const { fresh, rows } = await day;
  return fresh && !rows.length ? null : <SetupChecklistSection />;
}

/**
 * "Get set up": what onboarding left open, with live status. Renders nothing while the guided
 * tour's rail is up (the tour is the checklist then), and nothing once every item is done.
 * The card itself handles per-device dismissal.
 */
export async function SetupChecklistSection({ leads = false }: { leads?: boolean }) {
  const userId = await requireUserId();
  const settings = await ensureUserSettings(userId);
  if (!settings.onboardingCompletedAt || tourRailVisible(settings)) return null;

  const [gmail, outlook, usage, examples, logged, goals] = await Promise.all([
    getGmailConnectionStatus(),
    getOutlookConnectionStatus(),
    contactUsageForUser(userId),
    countTourExamples(userId),
    hasOwnInteraction(userId),
    listActiveGoalTextsForUser(userId, { limit: 1 }),
  ]);

  const items: SetupChecklistItem[] = [];
  const aiDenial = aiDenialFromSettings(userId, settings, await getEffectivePlanConfig());
  if (aiDenial) {
    items.push({
      id: "ai-key",
      label: aiDenial === "key_required" ? "Add your AI key" : "Add your own AI key",
      detail:
        aiDenial === "key_required"
          ? "Capture from notes, Chat and profile briefs run on it."
          : "Orbit’s AI isn’t available right now, so capture, Chat and briefs need a key of your own",
      button: "Add key",
      href: integrationHref("ai"),
    });
  }
  if (usage.used === 0) {
    items.push({
      id: "people",
      label: "Add your first people",
      detail: "From notes, by hand, or the LinkedIn ZIP.",
      button: "Start",
      href: "/capture",
    });
  }
  // What onboarding set up, after the first people: Google/Microsoft, a goal, then the
  // things the tour practised. Each item leaves as soon as it is done. LinkedIn has its own card.
  const anyConfigured = gmail.configured || outlook.configured;
  const connected = gmail.connected || outlook.connected;
  if (anyConfigured && !connected) {
    // Free for one account on every plan. Names only what this deployment can offer.
    const which =
      gmail.configured && outlook.configured ? "Google or Microsoft" : gmail.configured ? "Google" : "Microsoft";
    items.push({
      id: "connect",
      label: `Connect ${which}`,
      detail: "Bring in your contacts and keep your meetings in sync.",
      button: "Connect",
      href: gmail.configured ? "/imports#import-google-contacts" : "/imports#import-outlook-contacts",
    });
  }
  // The About you step was skipped, or finished without a goal. Settings, not /onboarding:
  // the stage redirects a finished account straight back to the dashboard.
  if (goals.length === 0 && !settings.careerProfile?.aim) {
    items.push({
      id: "about",
      label: "Tell Orbit what you’re going for",
      detail: "One goal, and Orbit’s suggestions and drafts start pointing at it.",
      button: "Add a goal",
      href: "/settings#settings-goals",
    });
  }
  if (usage.used > 0 && !logged) {
    items.push({
      id: "log",
      label: "Log your first interaction",
      detail: "Open someone and press Log interaction; their timeline and follow-up start there.",
      button: "Open contacts",
      href: "/contacts",
    });
  }
  if (tourResumable(settings)) {
    items.push({
      id: "resume-tour",
      label: "Resume the guided tour",
      detail: "Pick up where you left off; the example people come back for it.",
      button: "Resume",
      action: "resume-tour",
    });
  } else if (!settings.tourStartedAt) {
    items.push({
      id: "tour",
      label: "Take the guided tour",
      detail: "Three minutes across every page, with a few example people in place.",
      button: "Start the tour",
      action: "start-tour",
    });
  }
  if (examples > 0) {
    items.push({
      id: "examples",
      label: "Remove the example people",
      detail: examples === 1 ? "One is still in your orbit from the tour." : `${examples} are still in your orbit from the tour.`,
      button: "Remove",
      action: "remove-examples",
    });
  }
  // The steps everyone has, less the ones still listed; the rest are chores, counted only while open.
  const steps = ["about", "people", "tour", ...(anyConfigured ? ["connect"] : []), ...(usage.used > 0 ? ["log"] : [])];
  const open = new Set(items.map((i) => (i.id === "resume-tour" ? "tour" : i.id)));
  // Rendered even when empty: the card plays "You're set up" once on a device that saw it open.
  return <SetupChecklistCard leads={leads} items={items} done={steps.filter((id) => !open.has(id)).length} />;
}

/**
 * The LinkedIn export card (start it, then "ready about …") or the arrival nudge that follows
 * the full-screen reminder. Once a LinkedIn import exists, only the refresh card: 90+ days
 * after the last upload (`linkedInRefreshLevel`), so it leads the dashboard when it is urgent.
 */
export async function LinkedInExportNudgeSection() {
  const userId = await requireUserId();
  const [lastImportAt, settings] = await Promise.all([getLastLinkedInImportAt(userId), ensureUserSettings(userId)]);
  if (lastImportAt) {
    const now = new Date();
    if (linkedInRefreshLevel(lastImportAt, now, settings.linkedinRefreshIntervalDays) !== "urgent") return null;
    return <LinkedInRefreshNudge days={daysSince(lastImportAt, now)} />;
  }
  if (await getLinkedInNudgeVisible(userId, settings)) return <LinkedInExportNudge email={settings.email ?? null} />;
  const state = linkedinCardState({
    imported: await hasLinkedInImport(userId),
    requestedAt: settings.linkedinExportRequestedAt ?? null,
    onboardingDone: Boolean(settings.onboardingCompletedAt),
  });
  if (!state.show) return null;
  return <LinkedInExportCard where="dashboard" requestedAt={settings.linkedinExportRequestedAt?.toISOString() ?? null} />;
}

export async function NetworkSection({ bundle, show }: { bundle: Bundle; show: Shown }) {
  const { data } = await bundle;
  const { stats } = data;
  const charts = show("dashboard.charts");
  if (stats.totalContacts === 0) {
    // Counts of nothing say nothing. One empty sky, and what fills it.
    return charts ? (
      <Section title="Your network">
        <EmptySky title="Your sky is empty" line="Each person you add becomes a star here." />
      </Section>
    ) : null;
  }
  const recent = show("dashboard.recently-updated") && data.recentContacts.length > 0;
  if (!charts && !recent && !show("dashboard.stats")) return null;
  return (
    <Section title="Your network">
      {show("dashboard.stats") && (
        <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4" {...tourAnchor("dashboard.stats")}>
          <Stat label="Contacts" value={stats.totalContacts} href="/contacts" />
          {/* Counted by score, like the card below: close and warm together. */}
          <Stat label="Strong ties" value={stats.strongConnections} href="/graph" />
          <Stat label="Due follow-ups" value={stats.dueFollowUps} href="/contacts?followUp=due" />
          <Stat label="Due reminders" value={stats.dueReminders} href={remindersViewHref("today")} />
        </div>
      )}
      {charts && (
        <div className="grid gap-3 sm:gap-5 lg:grid-cols-2">
          <NetworkDepthChart metrics={data.networkMetrics} />
          <DashboardGraphPreview graphPreview={data.graphPreview} />
        </div>
      )}
      {recent && <RecentCard contacts={data.recentContacts} />}
    </Section>
  );
}

function Stat({ label, value, href }: { label: string; value: number; href: string }) {
  return (
    <Link
      href={href}
      className={cn(
        "panel relative flex min-w-0 flex-col gap-0.5 px-4 py-3.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:px-5.5 sm:pt-4.5 sm:pb-5",
        CARD_HOVER,
        PRESS
      )}
    >
      <span className="font-heading text-[2rem] leading-9.5 text-ink tabular-nums sm:text-[2.375rem] sm:leading-11">
        {value.toLocaleString()}
      </span>
      <span className="type-support">{label}</span>
      <ArrowRight aria-hidden className="absolute top-4 right-3.5 size-4 text-muted-foreground sm:top-5 sm:right-4.5" />
    </Link>
  );
}

export async function GoalsSection({ bundle }: { bundle: Bundle }) {
  const { data, networkStats } = await bundle;
  // Both are request-cached, and the layout has already resolved them for the sidebar.
  const { plan } = await getEntitlements(await requireUserId());
  const planCard = <PlanLaunchCard plan={plan} freeContactLimit={(await getEffectivePlanConfig()).free.contactLimit} />;
  if (data.stats.totalContacts === 0) return planCard;
  return (
    <Section title="Goals" aside={<MoreLink href="/settings#settings-goals">Edit goals</MoreLink>}>
      <GoalsSummary goals={data.goals} goalAlignedContacts={data.goalAlignedContacts} />
      <div className="grid items-start gap-3 sm:gap-5 lg:grid-cols-2">
        <OrbitNumbers stats={networkStats} />
        {planCard}
      </div>
    </Section>
  );
}

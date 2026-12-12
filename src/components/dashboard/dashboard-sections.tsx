import { tourAnchor } from "@/lib/tour/tour-anchors";
import { viewerTimeZone } from "@/lib/viewer-time-zone";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { Suspense } from "react";
import Link from "next/link";
import { IntentLink } from "@/components/ui/intent-link";
import { longRelativeLabel } from "@/lib/relative-date";
import { Bell, Sparkles, Users } from "lucide-react";
import type { getOutreachPerformanceSummary } from "@/actions/outreach";
import type { fetchDashboard } from "@/actions/reminders";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ClosenessTierBadge } from "@/components/dashboard/closeness-tier-badge";
import { DashboardGraphPreview } from "@/components/dashboard/dashboard-graph-preview";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { DueFollowUpRow } from "@/components/dashboard/due-follow-up-row";
import { GenerateFollowUpsButton } from "@/components/dashboard/generate-follow-ups-button";
import { GoalsSummary } from "@/components/dashboard/goals-summary";
import { SmartOpportunitiesCard } from "@/components/opportunities/smart-opportunities-card";
import { listSmartOpportunitiesForUser } from "@/lib/smart-opportunities-engine";
import { LinkedInExportNudge, LinkedInRefreshNudge } from "@/components/dashboard/linkedin-export-nudge";
import { LinkedInExportCard } from "@/components/linkedin/linkedin-export-card";
import { linkedinCardState } from "@/lib/linkedin-export-card";
import { NetworkDepthChart } from "@/components/dashboard/network-depth-chart";
import { NetworkStatsCard } from "@/components/dashboard/network-stats-card";
import { PlanLaunchCard } from "@/components/dashboard/plan-launch-card";
import { RemindersDashboardCard } from "@/components/dashboard/reminders-dashboard-card";
import { SuggestedOutreachCard } from "@/components/dashboard/suggested-outreach-card";
import { formatReplyRate } from "@/lib/outreach-metrics";
import { buttonVariants } from "@/components/ui/button";
import { CARD_HOVER, PRESS, ROW_HOVER_INSET } from "@/lib/interaction";
import { companyBrandText } from "@/lib/company-brand";
import { cn } from "@/lib/utils";
import { requireUserId } from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { getLastLinkedInImportAt, getLinkedInNudgeVisible, hasLinkedInImport } from "@/lib/linkedin-reminder";
import { daysSince, linkedInRefreshLevel } from "@/lib/linkedin-export";
import { ensureUserSettings } from "@/lib/user-settings";
import { getGmailConnectionStatus } from "@/actions/gmail";
import { getOutlookConnectionStatus } from "@/actions/outlook";
import { SetupChecklistCard, type SetupChecklistItem } from "@/components/dashboard/setup-checklist-card";
import { integrationHref } from "@/components/settings/sections";
import { aiDenialFromSettings } from "@/lib/ai-access";
import { contactUsageForUser } from "@/lib/contact-writes";
import { countTourExamples, hasOwnInteraction } from "@/lib/onboarding-examples/status";
import { tourRailVisible, tourResumable } from "@/lib/tour/tour-state";
import { listActiveGoalTextsForUser } from "@/lib/user-goals";
import { MorningBriefing } from "@/components/radar/morning-briefing";
import { RadarDrawer, RadarWidget } from "@/components/radar/radar-dock";
import type { RadarBriefing } from "@/lib/radar/page-data";

/**
 * Async server sections for the streamed dashboard. Every bundle section
 * awaits the SAME fetchDashboard() promise (started, un-awaited, in
 * page.tsx) — one scan feeds all cards; the win is the instant shell.
 * Each section's root carries .reveal-mount so streamed arrival plays a rise
 * (pure CSS — swaps happen pre-hydration). The rise is per-boundary, not a
 * page-wide cascade; see `revealDelay` below for why.
 */

type DashboardBundle = ReturnType<typeof fetchDashboard>;
type OutreachSummary = ReturnType<typeof getOutreachPerformanceSummary>;

type BundleData = Awaited<DashboardBundle>["data"];

function tierForContact(data: BundleData, id: string) {
  return data.closenessById.get(id)?.tier;
}

function contactMeta(data: BundleData, contactId: string | null | undefined) {
  if (!contactId) {
    return {
      name: "Unknown contact",
      title: null as string | null,
      company: null as string | null,
      avatarUrl: null as string | null,
      lastInteractionAt: null as Date | null,
    };
  }
  const c = data.contactById.get(contactId);
  return {
    name: data.contactNameById.get(contactId) || c?.fullName || "Contact",
    title: c?.title ?? null,
    company: c?.company ?? null,
    avatarUrl: c?.avatarUrl ?? null,
    lastInteractionAt: c?.lastInteractionAt ?? null,
  };
}

/**
 * Stagger for elements that share ONE Suspense boundary.
 *
 * `--reveal-delay` is an `animation-delay`, and `.reveal-mount` plays on
 * insertion — so the clock starts when THAT boundary's content lands, not when
 * the page did. These delays used to run 60/120/160/180/240 ACROSS the seven
 * boundaries below, which encoded a cascade that never happens: each boundary
 * arrives when its own data does, so the number was pure added latency on
 * whatever was already slowest, and it stacked worst on the card that arrived
 * last. Outreach performance was the clearest case — it awaits a different
 * promise from its row partner and could never have been in step with it.
 *
 * So every boundary now restarts at 0. A delay is only correct BETWEEN siblings
 * that land in the same commit, where it produces a real cascade — that is the
 * 40ms below, inside the three sections that render two cards each.
 */
const revealDelay = (ms: number) =>
  ({ "--reveal-delay": `${ms}ms` }) as React.CSSProperties;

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

/**
 * "Finish setting up": what onboarding left open, with live status. Renders nothing while
 * the guided tour's rail is up (the tour is the checklist then), and nothing once every
 * item is done. The card itself handles per-device dismissal.
 */
export async function SetupChecklistSection() {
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
      href: integrationHref("ai"),
    });
  }
  // The About you step was skipped, or finished without a goal. Settings, not /onboarding:
  // the stage redirects a finished account straight back to the dashboard.
  if (goals.length === 0 && !settings.careerProfile?.aim) {
    items.push({
      id: "about",
      label: "Tell Orbit what you’re going for",
      detail: "One goal, and Orbit’s suggestions and drafts start pointing at it.",
      href: "/settings#settings-goals",
    });
  }
  // What onboarding set up, in its order: the AI key, Google/Microsoft, then the things the
  // tour practised. Each item leaves as soon as it is done. LinkedIn has its own card.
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
      href: gmail.configured ? "/imports#import-google-contacts" : "/imports#import-outlook-contacts",
    });
  }
  if (usage.used === 0) {
    items.push({
      id: "people",
      label: "Add your first people",
      detail: "From notes, by hand, or the LinkedIn ZIP.",
      href: "/capture",
    });
  }
  if (usage.used > 0 && !logged) {
    items.push({
      id: "log",
      label: "Log your first interaction",
      detail: "Open someone and press Log interaction; their timeline and follow-up start there.",
      href: "/contacts",
    });
  }
  if (tourResumable(settings)) {
    items.push({
      id: "resume-tour",
      label: "Resume the guided tour",
      detail: "Pick up where you left off; the example people come back for it.",
      action: "resume-tour",
    });
  } else if (!settings.tourStartedAt) {
    items.push({
      id: "tour",
      label: "Take the guided tour",
      detail: "Three minutes across every page, with a few example people in place.",
      action: "start-tour",
    });
  }
  if (examples > 0) {
    items.push({
      id: "examples",
      label: "Remove the example people",
      detail: examples === 1 ? "One is still in your orbit from the tour." : `${examples} are still in your orbit from the tour.`,
      action: "remove-examples",
    });
  }
  // Rendered even when empty: the card plays "You're set up" once on a device that saw it open.
  return <SetupChecklistCard items={items} />;
}

export async function StatsSection({ bundle }: { bundle: DashboardBundle }) {
  const { data } = await bundle;
  const isEmptyNetwork = data.stats.totalContacts === 0;

  return (
    <>
      {isEmptyNetwork && (
        <div
          className="reveal-mount rounded-2xl border border-dashed border-border/70 px-6 py-10 text-center"
          style={revealDelay(0)}
        >
          <h2 className="font-[family-name:var(--font-display)] text-2xl text-ink">
            Your orbit is empty
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
            Import LinkedIn connections, capture notes from a meeting, or add
            someone by hand — then Orbit can remind you who to reach out to.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Link
              href="/imports"
              className={cn(buttonVariants(), "bg-primary text-primary-foreground")}
            >
              Import LinkedIn
            </Link>
            <Link
              href="/capture"
              className={cn(buttonVariants({ variant: "outline" }))}
            >
              Capture notes
            </Link>
            <Link
              href="/contacts/new"
              className={cn(buttonVariants({ variant: "ghost" }))}
            >
              Add a contact
            </Link>
          </div>
        </div>
      )}

      <div
        // Two across on a phone. One-per-row pushed the four cards to roughly three
        // screens of scrolling before the first thing you can act on, which is the
        // wrong trade on the surface that is supposed to answer "what should I do
        // today" — the cards are four short numbers and fit side by side fine.
        className="reveal-mount grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4"
        style={revealDelay(40)}
        {...tourAnchor("dashboard.stats")}
      >
        <StatCard
          label="Contacts"
          value={data.stats.totalContacts}
          icon={<Users className="h-4 w-4" />}
          href="/contacts"
        />
        <StatCard
          label="Due follow-ups"
          value={data.stats.dueFollowUps}
          icon={<Bell className="h-4 w-4" />}
          href="/contacts?followUp=due"
          subtitle={data.stats.dueFollowUps > 0 ? "Needs attention" : undefined}
        />
        <StatCard
          label="Strong ties"
          value={data.stats.strongConnections}
          icon={<Sparkles className="h-4 w-4" />}
          href="/graph"
          // Counted from the absolute tiers, like the Network depth card — so it uses
          // that card's words, not the cohort-ranked orbit badges'.
          subtitle="Close + warm"
        />
        <StatCard
          label="Due reminders"
          value={data.stats.dueReminders}
          icon={<Bell className="h-4 w-4" />}
          href="/reminders"
        />
      </div>
    </>
  );
}

export async function ChartsSection({ bundle }: { bundle: DashboardBundle }) {
  const { data } = await bundle;
  // On an empty account this card is six zero rows, a zero-width bar and a paragraph
  // explaining how a measurement of nothing is computed — the only thing on the
  // first-run dashboard that neither says anything nor offers anything to do. Every
  // other card here has a real empty state with a call to action; this one earns its
  // place as soon as there is a single contact to measure.
  const showDepth = data.stats.totalContacts > 0;
  return (
    <>
      {showDepth && (
        <div
          className="reveal-mount min-w-0 lg:flex-1 [&>*]:h-full"
          style={revealDelay(0)}
        >
          <NetworkDepthChart metrics={data.networkMetrics} />
        </div>
      )}
      <div
        className="reveal-mount min-w-0 lg:flex-1 [&>*]:h-full"
        style={revealDelay(40)}
      >
        <DashboardGraphPreview graphPreview={data.graphPreview} />
      </div>
    </>
  );
}

/**
 * Radar's morning briefing, the dashboard's hero for viewers who can open Radar. Renders
 * nothing until their first run: that account keeps the legacy suggestions card below.
 */
export async function MorningBriefingSection({
  briefing,
  bundle,
}: {
  briefing: Promise<RadarBriefing>;
  bundle?: DashboardBundle;
}) {
  const [b, bundleResult] = await Promise.all([
    briefing.catch(() => null),
    bundle ? bundle.catch(() => null) : Promise.resolve(null),
  ]);
  if (!b?.hasRun) return null;
  return (
    <RadarDrawer>
      <div className="reveal-mount min-w-0 w-full" style={revealDelay(0)}>
        <MorningBriefing
          total={b.total}
          today={b.today}
          lanes={b.lanes}
          drafts={b.drafts}
          changes={b.changes}
          paused={b.paused}
          networkStats={b.networkStats ?? bundleResult?.networkStats}
          activeProjectsCount={b.activeProjectsCount}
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
          }))}
        />
      </div>
    </RadarDrawer>
  );
}

/**
 * The small Radar card beside the dashboard header: the same briefing, collapsed. Awaits the
 * same promise as {@link MorningBriefingSection}, so it costs no second query, and renders
 * nothing in the same case (no first run yet), leaving the header as it always was.
 */
export async function RadarWidgetSection({ briefing }: { briefing: Promise<RadarBriefing> }) {
  const b = await briefing.catch(() => null);
  if (!b?.hasRun) return null;
  return (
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
  );
}

export async function SuggestedOutreachSection({
  bundle,
  radar,
  outreach,
}: {
  bundle: DashboardBundle;
  /** Streams on its own; when it is absent (or the account has never sent) there is no rate to show. */
  outreach?: OutreachSummary | null;
  /**
   * Started by the page only for viewers who can see Radar. Once Radar has run for them, the
   * morning briefing above replaces this card; until then, and for everyone else, it stays.
   */
  radar?: Promise<RadarBriefing> | null;
}) {
  const briefing = radar ? await radar.catch(() => null) : null;
  if (briefing?.hasRun) return null;
  const { data } = await bundle;
  return (
    <div
      className="reveal-mount h-full min-w-0 lg:flex-1 [&>*]:h-full"
      style={revealDelay(0)}
    >
      <SuggestedOutreachCard
        replyRate={
          outreach ? (
            // Its own boundary: the rate is a separate query, and the suggestions must not
            // wait on it.
            <Suspense fallback={null}>
              <OutreachReplyRate summary={outreach} />
            </Suspense>
          ) : null
        }
        networkIsEmpty={data.stats.totalContacts === 0}
        dueFollowUpCount={data.stats.dueFollowUps}
        items={data.suggestions.map((s) => {
          const contactId = s.relatedContactIds?.[0] ?? null;
          const meta = contactMeta(data, contactId);
          return {
            id: s.id,
            suggestionType: s.suggestionType,
            description: s.description,
            contactId,
            contactName: meta.name,
            contactTitle: meta.title,
            contactCompany: meta.company,
            contactAvatarUrl: meta.avatarUrl,
            lastInteractionAt: meta.lastInteractionAt,
            tier: contactId ? tierForContact(data, contactId) : undefined,
          };
        })}
      />
    </div>
  );
}

/**
 * The account's reply rate, as a small link beside the Suggested outreach heading.
 *
 * It used to be a card of its own beside that one, which halved the suggestions for the
 * accounts that had ever sent anything. Renders nothing when nothing has been sent and nothing
 * built: "—" and "0 / 0" is a hole for the many accounts that have never run a campaign.
 */
async function OutreachReplyRate({ summary }: { summary: OutreachSummary }) {
  const { accountMetrics } = await summary;
  if (accountMetrics.sentCount === 0 && accountMetrics.campaignCount === 0) return null;
  return (
    <Link
      href="/outreach"
      title={`${accountMetrics.positiveReplyCount} positive replies from ${accountMetrics.sentCount} sent`}
      className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted"
    >
      Reply rate
      <span className="font-semibold text-ink">
        {formatReplyRate(accountMetrics.successfulReplyRate)}
      </span>
    </Link>
  );
}

/** Rows shown in the Due follow-ups card; the rest sit behind "See more". */
const DUE_FOLLOW_UPS_PREVIEW = 3;

export async function RemindersAndFollowUpsSection({
  bundle,
}: {
  bundle: DashboardBundle;
}) {
  const [{ data }, timeZone] = await Promise.all([bundle, viewerTimeZone()]);
  return (
    <>
      <div {...tourAnchor("dashboard.reminders")} className="reveal-mount min-w-0 [&>*]:h-full" style={revealDelay(0)}>
        <RemindersDashboardCard
          items={data.reminders.map((r) => ({
            id: r.id,
            title: r.title,
            description: r.description,
            dueDate: r.dueDate,
            reminderType: r.reminderType,
            actionKind: r.actionKind,
            contactId: r.contactId,
            contactName: r.contactId
              ? data.contactNameById.get(r.contactId) ?? null
              : null,
            noteBatchId: r.noteBatchId,
            priority: r.priority,
            category: r.category,
            timingRationale: r.timingRationale,
            importanceReason: r.importanceReason,
          }))}
        />
      </div>

      <div className="reveal-mount min-w-0" style={revealDelay(40)}>
        <Card
          {...tourAnchor("dashboard.follow-ups")}
          id="due-follow-ups"
          className="h-full border-border/70 shadow-none scroll-mt-8"
        >
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle as="h2" className="text-base">Due follow-ups</CardTitle>
            {data.dueFollowUps.length > 0 && (
              <div className="flex items-center gap-1.5">
                <GenerateFollowUpsButton limit={8} />
                <Link
                  href="/contacts?followUp=due"
                  className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}
                >
                  View all
                </Link>
              </div>
            )}
          </CardHeader>
          <CardContent className="space-y-2">
            {data.dueFollowUps.length === 0 ? (
              <div className="space-y-3">
                <Empty hint="You're caught up." />
                <GenerateFollowUpsButton limit={8} label="Generate follow-ups" />
              </div>
            ) : (
              data.dueFollowUps.slice(0, DUE_FOLLOW_UPS_PREVIEW).map((c) => (
                <DueFollowUpRow
                  key={c.id}
                  id={c.id}
                  fullName={c.fullName}
                  title={c.title}
                  company={c.company}
                  profileImageUrl={c.profileImageUrl}
                  tier={tierForContact(data, c.id)}
                  nextFollowUpAt={c.nextFollowUpAt}
                  lastInteractionAt={c.lastInteractionAt}
                  timeZone={timeZone}
                />
              ))
            )}
            {Math.max(data.stats.dueFollowUps, data.dueFollowUps.length) >
              DUE_FOLLOW_UPS_PREVIEW && (
              <Link
                href="/contacts?followUp=due"
                className={cn(
                  buttonVariants({ variant: "ghost", size: "sm" }),
                  "w-full text-muted-foreground"
                )}
              >
                {`See more (${
                  Math.max(data.stats.dueFollowUps, data.dueFollowUps.length) -
                  DUE_FOLLOW_UPS_PREVIEW
                })`}
              </Link>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}

export async function RecentlyUpdatedSection({
  bundle,
}: {
  bundle: DashboardBundle;
}) {
  const { data } = await bundle;
  return (
    <div className="reveal-mount min-w-0" style={revealDelay(0)}>
      <Card className="border-border/70 shadow-none">
        <CardHeader>
          <CardTitle as="h2" className="text-base">Recently updated</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {data.recentContacts.length === 0 ? (
            <div className="space-y-3">
              <Empty hint="No contacts yet." />
              <div className="flex flex-wrap gap-2">
                <Link
                  href="/imports"
                  className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                >
                  Import
                </Link>
                <Link
                  href="/capture"
                  className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                >
                  Capture
                </Link>
                <Link
                  href="/contacts/new"
                  className={cn(buttonVariants({ size: "sm" }))}
                >
                  Add contact
                </Link>
              </div>
            </div>
          ) : (
            // Two columns from lg. This card owns a full-width row (see page.tsx),
            // and six rows stretched across it would put each name a thousand
            // pixels from its own timestamp. Splitting the same six into 3x2 fills
            // the width with content instead of with gap.
            <div className="grid gap-x-8 gap-y-1 lg:grid-cols-2">
            {data.recentContacts.map((c) => {
              const tier = tierForContact(data, c.id);
              return (
                <IntentLink
                  key={c.id}
                  href={`/contacts/${c.id}`}
                  className={cn(
                    "flex items-center justify-between px-2 py-2",
                    ROW_HOVER_INSET,
                    PRESS
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <ContactAvatar
                      contactId={c.id}
                      fullName={c.fullName}
                      profileImageUrl={c.avatarUrl}
                      size="sm"
                    />
                    {tier && <ClosenessTierBadge tier={tier} dotOnly />}
                    <div className="min-w-0">
                      <p className="font-medium">{c.fullName}</p>
                      <p className="text-xs text-muted-foreground">
                        {c.company ? (
                          <span
                            className={cn("font-medium", companyBrandText(c.company)?.className)}
                            style={companyBrandText(c.company)?.style}
                          >
                            {c.company}
                          </span>
                        ) : (
                          "No company"
                        )}
                        {c.title ? ` · ${c.title}` : ""}
                      </p>
                      <p className="mt-0.5 text-xs text-ink/70">{describeUpdate(c)}</p>
                    </div>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {longRelativeLabel(new Date(c.updatedAt))}
                  </span>
                </IntentLink>
              );
            })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * What a recent update was, as far as the row itself can tell. Orbit keeps no per-field edit
 * history, so this reads the timestamps the contact does carry: created and updated within a
 * minute of each other is a new contact; a last-interaction stamp that lands with the update is
 * a logged interaction; anything else is an edit to the details. It names the kind of change,
 * never a field it cannot know.
 */
function describeUpdate(c: {
  createdAt: Date | string;
  updatedAt: Date | string;
  lastInteractionAt: Date | string | null;
}): string {
  const updated = new Date(c.updatedAt).getTime();
  if (updated - new Date(c.createdAt).getTime() < 60_000) return "Added to your orbit";
  if (
    c.lastInteractionAt &&
    Math.abs(updated - new Date(c.lastInteractionAt).getTime()) < 120_000
  ) {
    return "Interaction logged";
  }
  return "Details updated";
}

export async function TailSection({ bundle }: { bundle: DashboardBundle }) {
  const { data, networkStats } = await bundle;
  const userId = await requireUserId();
  // Both are request-cached (`cache()`), and the layout above has already
  // resolved them for the sidebar's tier ring — so this costs nothing extra.
  const [{ plan }, smartOpportunities] = await Promise.all([
    getEntitlements(userId),
    listSmartOpportunitiesForUser(userId).catch(() => []),
  ]);
  const freeContactLimit = (await getEffectivePlanConfig()).free.contactLimit;
  return (
    // space-y-6, not the page's space-y-8: these three are a group at the foot of
    // the dashboard, and giving them the same gap as the major section breaks made
    // them read as three more top-level sections rather than one block.
    <div className="reveal-mount space-y-6" style={revealDelay(0)}>
      <GoalsSummary
        goals={data.goals}
        goalAlignedContacts={data.goalAlignedContacts.map((c) => ({
          id: c.id,
          fullName: c.fullName,
          preferredName: c.preferredName,
          company: c.company,
          title: c.title,
          profileImageUrl: c.profileImageUrl,
          goalRelevance: c.goalRelevance,
          reason: c.reason,
          companyName: c.companyName,
        }))}
      />

      <SmartOpportunitiesCard initialOpportunities={smartOpportunities} />

      <NetworkStatsCard stats={networkStats} />

      {/* Foot of the dashboard on purpose: prominent enough to find, far
          enough down that it isn't the first thing between you and your
          follow-ups. */}
      <PlanLaunchCard plan={plan} freeContactLimit={freeContactLimit} />
    </div>
  );
}

function StatCard({
  label,
  value,
  icon,
  href,
  subtitle,
}: {
  label: string;
  value: number;
  icon: React.ReactNode;
  href?: string;
  subtitle?: string;
}) {
  const inner = (
    <>
      <div className="flex items-center justify-between text-muted-foreground">
        <span className="text-xs font-medium uppercase tracking-wide">{label}</span>
        {icon}
      </div>
      <p className="mt-3 font-[family-name:var(--font-display)] text-3xl text-ink">
        {value}
      </p>
      {subtitle && (
        <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p>
      )}
    </>
  );

  if (href) {
    return (
      <Link
        href={href}
        className={cn(
          "block rounded-2xl border border-border/70 bg-card/80 p-4 backdrop-blur hover:bg-card",
          CARD_HOVER,
          PRESS
        )}
      >
        {inner}
      </Link>
    );
  }

  return (
    <div className="rounded-2xl border border-border/70 bg-card/80 p-4 backdrop-blur">
      {inner}
    </div>
  );
}

function Empty({ hint }: { hint: string }) {
  return <p className="text-sm text-muted-foreground">{hint}</p>;
}

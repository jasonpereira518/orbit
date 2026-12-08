import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import Link from "next/link";
import { Radar } from "lucide-react";
import type { getOutreachPerformanceSummary } from "@/actions/outreach";
import type { fetchDashboard } from "@/actions/reminders";
import { GoalsCard, NetworkCard } from "@/components/dashboard/dashboard-side-cards";
import { TodayList, type TodayRow } from "@/components/dashboard/today-list";
import { loadTodayMeetings, dashboardTimeZone } from "@/components/dashboard/today-meetings";
import { LinkedInExportNudge, LinkedInRefreshNudge } from "@/components/dashboard/linkedin-export-nudge";
import { LinkedInExportCard } from "@/components/linkedin/linkedin-export-card";
import { linkedinCardState } from "@/lib/linkedin-export-card";
import { formatReplyRate } from "@/lib/outreach-metrics";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { requireUserId } from "@/lib/auth";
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
import { rankToday } from "@/lib/dashboard-today";
import { daysBetweenYmd, dueDayOf, ymdInZone } from "@/lib/reminder-due-bucket";
import { cardLine } from "@/lib/radar/briefing";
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

  const [gmail, outlook, usage, examples, logged] = await Promise.all([
    getGmailConnectionStatus(),
    getOutlookConnectionStatus(),
    contactUsageForUser(userId),
    countTourExamples(userId),
    hasOwnInteraction(userId),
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
  if (items.length === 0) return null;
  return <SetupChecklistCard items={items} />;
}


/**
 * The first-run state: nothing to rank and nothing to draw yet, so the page says how to start.
 * Renders nothing once the network has anyone in it.
 */
export async function EmptyNetworkSection({ bundle }: { bundle: DashboardBundle }) {
  const { data } = await bundle;
  if (data.stats.totalContacts > 0) return null;
  return (
    <div
      className="reveal-mount rounded-2xl border border-dashed border-border/70 px-6 py-8 text-center"
      style={revealDelay(0)}
    >
      <h2 className="font-[family-name:var(--font-display)] text-2xl text-ink">Your orbit is empty</h2>
      <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
        Import LinkedIn connections, capture notes from a meeting, or add someone by hand — then Orbit can
        remind you who to reach out to.
      </p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <Link href="/imports" className={cn(buttonVariants(), "bg-primary text-primary-foreground")}>
          Import LinkedIn
        </Link>
        <Link href="/capture" className={cn(buttonVariants({ variant: "outline" }))}>
          Capture notes
        </Link>
        <Link href="/contacts/new" className={cn(buttonVariants({ variant: "ghost" }))}>
          Add a contact
        </Link>
      </div>
    </div>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Radar's morning briefing as one line, for viewers who can open Radar. Nothing until their
 * first run. The people it names are already in the Today list below.
 */
export async function RadarLineSection({ briefing }: { briefing: Promise<RadarBriefing> }) {
  const b = await briefing.catch(() => null);
  if (!b?.hasRun) return null;
  const line = [
    b.today > 0 ? `${plural(b.today, "person", "people")} worth a message today` : "All clear today",
    b.drafts > 0 ? `${plural(b.drafts, "draft", "drafts")} ready to review` : null,
    b.total > b.today ? `${b.total - b.today} more this week` : null,
    b.paused ? "Radar is paused" : null,
  ].filter(Boolean);
  return (
    <div
      className="reveal-mount flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-muted/50 px-4 py-2.5 text-sm"
      style={revealDelay(0)}
    >
      <Radar className="size-4 shrink-0 text-primary" aria-hidden />
      <p className="min-w-0 flex-1 text-ink">
        <span className="font-medium">Radar:</span> {line.join(" · ")}
      </p>
      <Link href="/radar" className="shrink-0 text-xs font-medium text-primary underline-offset-2 hover:underline">
        Full briefing
      </Link>
    </div>
  );
}

/**
 * The ranked Today list: today's meetings, due follow-ups and reminders, and a suggestion or
 * two (Radar's picks once Radar has run, the classic suggestions before). Ranking is
 * `rankToday`; this shapes each source into a row.
 */
export async function TodaySection({
  bundle,
  radar,
  now,
}: {
  bundle: DashboardBundle;
  radar: Promise<RadarBriefing> | null;
  now: Date;
}) {
  const userId = await requireUserId();
  const tz = await dashboardTimeZone(userId);
  const [{ data }, meetings, briefing] = await Promise.all([
    bundle,
    loadTodayMeetings(userId, now, tz).catch(() => []),
    radar ? radar.catch(() => null) : null,
  ]);
  const today = ymdInZone(now, tz);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  // Short, so a phone row keeps room for the name: "33d late".
  const lateBadge = (due: Date | string | null) => {
    const day = dueDayOf(due, tz);
    return day && day < today ? `${daysBetweenYmd(day, today)}d late` : null;
  };
  const avatarFor = (contactId: string | null, fullName?: string | null) => {
    if (!contactId) return null;
    const c = data.contactById.get(contactId);
    return { contactId, fullName: fullName || c?.fullName || "Contact", firstName: null, url: c?.avatarUrl ?? null };
  };

  const rows: TodayRow[] = [
    ...meetings.map(
      (m): TodayRow => ({
        kind: "meeting",
        key: m.key,
        contactId: m.contactId,
        at: m.at,
        title: m.title,
        href: m.contactId ? `/contacts/${m.contactId}` : null,
        sub: m.sub,
        badge: null,
        time: time.format(m.at),
        avatar: m.contactId
          ? { contactId: m.contactId, fullName: m.name ?? m.title, firstName: m.firstName, url: m.photo }
          : null,
        action: m.prep || m.join ? { type: "prep", prep: m.prep, join: m.join } : { type: "open" },
      })
    ),
    ...data.dueFollowUps.map(
      (c): TodayRow => ({
        kind: "follow-up",
        key: `fu:${c.id}`,
        contactId: c.id,
        at: c.nextFollowUpAt ? new Date(c.nextFollowUpAt) : null,
        title: c.preferredName || c.fullName,
        href: `/contacts/${c.id}`,
        sub: ["Follow-up", [c.title, c.company].filter(Boolean).join(" · ")].filter(Boolean).join(" · "),
        badge: lateBadge(c.nextFollowUpAt),
        time: null,
        avatar: { contactId: c.id, fullName: c.fullName, firstName: null, url: c.profileImageUrl },
        action: { type: "draft", contactId: c.id, contactName: c.preferredName || c.fullName },
      })
    ),
    // `meet` reminders are meetings, and show as such above.
    ...data.reminders
      .filter((r) => r.actionKind !== "meet")
      .map(
        (r): TodayRow => ({
          kind: "reminder",
          key: `rem:${r.id}`,
          contactId: r.contactId,
          at: r.dueDate,
          title: r.title,
          href: r.contactId ? `/contacts/${r.contactId}` : "/reminders",
          sub: r.contactId ? data.contactNameById.get(r.contactId) ?? null : null,
          badge: lateBadge(r.dueDate),
          time: null,
          avatar: avatarFor(r.contactId),
          action: { type: "done", reminderId: r.id },
        })
      ),
    ...(briefing?.hasRun
      ? briefing.top.map(
          (r): TodayRow => ({
            kind: "suggestion",
            key: `radar:${r.id}`,
            contactId: r.contactId,
            at: null,
            title: r.contactName,
            href: `/contacts/${r.contactId}`,
            sub: cardLine(r),
            badge: null,
            time: null,
            avatar: { contactId: r.contactId, fullName: r.contactName, firstName: null, url: r.avatarUrl },
            action: { type: "draft", contactId: r.contactId, contactName: r.contactName },
          })
        )
      : data.suggestions.flatMap((s): TodayRow[] => {
          const contactId = s.relatedContactIds?.[0];
          if (!contactId) return [];
          const name = data.contactNameById.get(contactId) || data.contactById.get(contactId)?.fullName || "Contact";
          return [
            {
              kind: "suggestion",
              key: `sug:${s.id}`,
              contactId,
              at: null,
              title: name,
              href: `/contacts/${contactId}`,
              sub: s.description || s.title,
              badge: null,
              time: null,
              avatar: avatarFor(contactId, name),
              action: { type: "draft", contactId, contactName: name },
            },
          ];
        })),
  ];

  const { items, moreThisWeek } = rankToday(rows, now, tz);
  return (
    <div className="reveal-mount min-w-0" style={revealDelay(0)}>
      <TodayList rows={items} moreThisWeek={moreThisWeek} />
    </div>
  );
}

/** Small constellation plus three numbers. The reply rate streams on its own query. */
export async function NetworkSection({
  bundle,
  outreach,
}: {
  bundle: DashboardBundle;
  outreach: OutreachSummary | null;
}) {
  const [{ data }, summary] = await Promise.all([bundle, outreach ? outreach.catch(() => null) : null]);
  const m = summary?.accountMetrics;
  // No rate for an account that has never sent: "—" is a hole, so due follow-ups take the slot.
  const third =
    m && (m.sentCount > 0 || m.campaignCount > 0)
      ? { label: "Reply rate", value: formatReplyRate(m.successfulReplyRate), href: "/outreach" }
      : { label: "Due follow-ups", value: String(data.stats.dueFollowUps), href: "/contacts?followUp=due" };
  return (
    <div className="reveal-mount min-w-0" style={revealDelay(0)}>
      <NetworkCard
        contacts={data.graphPreview.contacts}
        userName={data.graphPreview.summary.userName}
        stats={[
          { label: "Contacts", value: data.stats.totalContacts.toLocaleString(), href: "/contacts" },
          { label: "Strong ties", value: data.stats.strongConnections.toLocaleString(), href: "/graph" },
          third,
        ]}
      />
    </div>
  );
}

export async function GoalsSection({ bundle }: { bundle: DashboardBundle }) {
  const { data } = await bundle;
  return (
    <div className="reveal-mount min-w-0" style={revealDelay(40)}>
      <GoalsCard
        goals={data.goals}
        people={data.goalAlignedContacts.map((c) => ({ id: c.id, name: c.preferredName || c.fullName }))}
      />
    </div>
  );
}

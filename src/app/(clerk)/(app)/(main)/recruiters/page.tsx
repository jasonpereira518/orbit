import { tourAnchor } from "@/lib/tour/tour-anchors";
import { pageVisibilityGate } from "@/components/coming-soon/page-gate";
import Link from "next/link";
import { PenLine, Plus } from "lucide-react";
import {
  getRecruiterSharing,
  listDiscoverRecruiters,
  listMyRecruiters,
} from "@/actions/recruiters";
import { getGmailConnectionStatus, getGmailScanStatus } from "@/actions/gmail";
import { getOutlookConnectionStatus, getOutlookScanStatus } from "@/actions/outlook";
import { requireUserId } from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { RecruitersLocked } from "@/components/locked-feature";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { PeopleListShell } from "@/components/contacts/people-list-shell";
import {
  RecruiterList,
  RecruiterSearch,
} from "@/components/recruiters/recruiter-list";
import { GmailImportPanel } from "@/components/recruiters/gmail-import-panel";
import { OutlookImportPanel } from "@/components/recruiters/outlook-import-panel";
import { RecruiterSharingToggle } from "@/components/recruiters/sharing-toggle";
import { CompaniesBoard } from "@/components/recruiters/companies-board";
import { RecruitingSetup } from "@/components/recruiters/recruiting-setup";
import { getInsightsStatus, loadRecruitingBoard } from "@/lib/recruiting-companies";
import { isSurfaceLive } from "@/lib/surface-visibility";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { RenderStamp } from "@/components/layout/render-stamp";
import { RememberBackHref } from "@/components/layout/back-link";

export const metadata = { title: "Recruiters" };

export default async function RecruitersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; tab?: string }>;
}) {
  const gate = await pageVisibilityGate("page.recruiters");
  if (gate) return gate;

  const params = await searchParams;
  const userId = await requireUserId();
  const { canUseRecruiters } = await getEntitlements(userId);

  if (!canUseRecruiters) {
    return <RecruitersLocked config={await getEffectivePlanConfig()} />;
  }

  // The Companies tab is a view over Email insights, which is released with Radar (Settings
  // shows its switch under the same condition) — until then the page is what it always was.
  const companiesLive = await isSurfaceLive(userId, "page.radar");

  // "Discover" replaced the old "Directory" tab. Directory used to mean "every recruiter
  // anyone had ever logged"; under the sharing model a private user's directory is
  // identical to their own list, so the tab was showing the same rows twice.
  const tab =
    params.tab === "discover"
      ? "discover"
      : params.tab === "mine"
        ? "mine"
        : companiesLive
          ? "companies"
          : "mine";
  const q = params.q || "";

  const [board, insights] =
    tab === "companies"
      ? await Promise.all([loadRecruitingBoard(userId), getInsightsStatus(userId)])
      : [null, null];

  const [{ enabled: sharing, recruiterCount, minRequired }, mine, gmail, scan, outlook, outlookScan, discover] = await Promise.all([
    getRecruiterSharing(),
    listMyRecruiters(),
    getGmailConnectionStatus(),
    // Seeds the panel so a scan already running on the server shows progress on load,
    // rather than looking idle until the first poll returns.
    getGmailScanStatus(),
    getOutlookConnectionStatus(),
    getOutlookScanStatus(),
    // Alongside the rest rather than after it: it depends on none of them. Returns [] for a
    // private viewer, so this is safe to call unconditionally.
    tab === "discover" ? listDiscoverRecruiters(q || undefined) : Promise.resolve([]),
  ]);

  const filteredMine =
    q && tab === "mine"
      ? mine.filter((r) => {
          const hay =
            `${r.fullName} ${r.firm || ""} ${r.specialty.join(" ")}`.toLowerCase();
          return hay.includes(q.toLowerCase());
        })
      : mine;

  return (
    <PeopleListShell
      active="recruiters"
      title="Recruiters"
      subtitle="Every recruiter you've talked to — and, if you share, the ones everyone else has."
      actions={
        <>
          {mine.length > 0 && (
            <Link
              href="/recruiters/compose"
              className={cn(buttonVariants({ variant: "outline" }))}
            >
              <PenLine className="mr-1 h-4 w-4" />
              Compose
            </Link>
          )}
        <Link
          {...tourAnchor("recruiters.log")}
          href="/recruiters/new"
          className={cn(
            buttonVariants(),
            "bg-primary text-primary-foreground hover:bg-primary/90"
          )}
        >
          <Plus className="mr-1 h-4 w-4" />
          Log recruiter
        </Link>
        </>
      }
    >
      <RenderStamp />
      {/* So a recruiter's back link can return to this list as it was left. */}
      <RememberBackHref />
      <div className="space-y-6">
        {tab !== "companies" ? (
          <>
            <RecruiterSharingToggle
              enabled={sharing}
              recruiterCount={recruiterCount}
              minRequired={minRequired}
            />
            <GmailImportPanel connection={gmail} initialScan={scan} />
            {/* The Outlook callback defaults to /imports (the contacts import lives there), so the
                scan panel says where it wants to land. */}
            <OutlookImportPanel connection={outlook} initialScan={outlookScan} returnTo="/recruiters" />
          </>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex rounded-lg border border-border/70 bg-card p-0.5 text-sm">
            {companiesLive ? (
              <Link
                {...tourAnchor("recruiters.companies")}
                href="/recruiters?tab=companies"
                className={cn(
                  "rounded-md px-3 py-1.5",
                  tab === "companies"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                Companies
              </Link>
            ) : null}
            <Link
              href={`/recruiters${companiesLive ? "?tab=mine" : ""}${q ? `${companiesLive ? "&" : "?"}q=${encodeURIComponent(q)}` : ""}`}
              className={cn(
                "rounded-md px-3 py-1.5",
                tab === "mine"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              My recruiters ({mine.length})
            </Link>
            <Link
              href={`/recruiters?tab=discover${q ? `&q=${encodeURIComponent(q)}` : ""}`}
              className={cn(
                "rounded-md px-3 py-1.5",
                tab === "discover"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              Discover
            </Link>
          </div>
          {tab !== "companies" ? <RecruiterSearch key={q} initialQ={q} className="min-w-[16rem] flex-1" /> : null}
        </div>

        {tab === "companies" && board && insights ? (
          <div className="space-y-4">
            <RecruitingSetup
              canRead={gmail.connected && gmail.canRead}
              enabled={insights.enabled}
              lastSweepAt={insights.lastSweepAt ? insights.lastSweepAt.toISOString() : null}
              companies={board.companies.length}
            />
            <CompaniesBoard companies={board.companies} hidden={board.hidden} />
          </div>
        ) : tab === "discover" && !sharing ? (
          // The empty Discover tab is the incentive made visible. Hiding it entirely
          // would also hide the offer, so it renders the reason instead of a list.
          <div className="rounded-2xl border border-dashed border-border/70 bg-card px-5 py-12 text-center">
            <p className="font-medium text-ink">
              {recruiterCount < minRequired
                ? `Log at least ${minRequired} recruiters to unlock Discover`
                : "Join the shared recruiter pool"}
            </p>
            <p className="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
              {recruiterCount < minRequired
                ? `Discover shows recruiters other candidates have interviewed with. You've logged ${recruiterCount} of the ${minRequired} recruiters needed to unlock community access. Scan your emails from this recruiting cycle to reach 5!`
                : "Discover lets you access recruiters other job seekers have added. Turn on sharing above to contribute yours and get access to the whole community pool."}
            </p>
          </div>
        ) : (
          <div className="rounded-2xl border border-border/70 bg-card">
            <RecruiterList
              recruiters={tab === "mine" ? filteredMine : discover}
              emptyMessage={
                tab === "mine"
                  ? "You haven’t logged any recruiters yet."
                  : "No recruiters in the pool match yet."
              }
              clearHref={q ? `/recruiters?tab=${tab}` : undefined}
            />
          </div>
        )}
      </div>
    </PeopleListShell>
  );
}

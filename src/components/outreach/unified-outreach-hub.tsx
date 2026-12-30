"use client";

import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useId, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Compass,
  Layers,
  Plus,
  Send,
  Mail,
  Gauge,
  CheckCircle2,
  Clock,
  Search,
  type LucideIcon,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { SegmentedTabs, replaceSearchParam } from "@/components/ui/segmented-control";
import { RememberBackHref } from "@/components/layout/back-link";
import { PageHeader } from "@/components/layout/page-header";
import { FindProspectsSearch } from "@/components/outreach/find-prospects-search";
import { OutreachCampaignCard } from "@/components/outreach/outreach-campaign-card";
import { formatReplyRate } from "@/lib/outreach-metrics";
import { cn } from "@/lib/utils";
import { integrationHref } from "@/components/settings/sections";
import { formatTime } from "@/lib/dates";
import { useHydrated } from "@/lib/use-hydrated";
import type { FiveHourQuota } from "@/lib/outreach-types";
import { BrightDataIntegrationGuide } from "@/components/outreach/brightdata-integration-guide";

type Tab = "discover" | "campaigns" | "integrations";

const TABS: Array<{ id: Tab; label: string; icon: LucideIcon }> = [
  { id: "discover", label: "Find people", icon: Compass },
  { id: "campaigns", label: "Campaigns", icon: Layers },
  { id: "integrations", label: "Sending", icon: Send },
];

export function UnifiedOutreachHub({
  campaigns,
  accountRate,
  totals,
  isBrightDataLive,
  quotaData,
}: {
  campaigns: Array<React.ComponentProps<typeof OutreachCampaignCard>["campaign"]>;
  accountRate: number | null;
  totals: { sent: number; bounced: number; positive: number };
  isBrightDataLive: boolean;
  quotaData?: {
    quota: FiveHourQuota;
    providers: {
      gmail: { connected: boolean; email: string | null };
      outlook: { connected: boolean; email: string | null };
    };
  } | null;
}) {
  const searchParams = useSearchParams();
  const asked = searchParams?.get("tab");
  const [activeTab, setActiveTab] = useState<Tab>(TABS.find((t) => t.id === asked)?.id ?? "discover");
  const hydrated = useHydrated();
  const id = useId();

  // Kept in the address, so a reload, or Back from a campaign, opens the same tab.
  function chooseTab(next: Tab) {
    setActiveTab(next);
    replaceSearchParam("tab", next);
  }

  const quota = quotaData?.quota;

  return (
    <div className="space-y-6">
      <RememberBackHref />
      <PageHeader
        title="Outreach"
        description="Find matching people, build research campaigns, and send personal outreach."
        actions={
          <>
            {quota && (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <Gauge className="size-3.5 text-primary" aria-hidden />
                <span className="tabular-nums">
                  {quota.remaining} of {quota.limit} sends left
                </span>
              </span>
            )}
            <Link {...tourAnchor("outreach.new")} href="/outreach/new" className={buttonVariants()}>
              <Plus aria-hidden />
              New campaign
            </Link>
          </>
        }
      />

      <SegmentedTabs
        label="Outreach"
        value={activeTab}
        onChange={chooseTab}
        tabs={TABS.map(({ id: key, label, icon: Icon }) => ({
          key,
          label,
          icon: <Icon className="relative hidden size-3.5 sm:block" aria-hidden />,
          count: key === "campaigns" && campaigns.length > 0 ? campaigns.length : undefined,
          id: `${id}-tab-${key}`,
          controls: `${id}-panel`,
          attrs: key === "campaigns" ? tourAnchor("outreach.campaigns") : undefined,
        }))}
      />

      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${activeTab}`}>
        {/* Tab 1: Find people */}
        {activeTab === "discover" && (
          <div className="reveal-mount">
            <FindProspectsSearch
              campaigns={campaigns.map((c) => ({ id: c.id, name: c.name }))}
              isBrightDataLive={isBrightDataLive}
              onProspectsAdded={() => {
                chooseTab("campaigns");
              }}
            />
          </div>
        )}

        {/* Tab 2: Campaigns */}
        {activeTab === "campaigns" && (
          <div className="space-y-6 reveal-mount">
            {campaigns.length > 0 && (
              <div className="panel p-5">
                <span className="text-xs font-medium text-muted-foreground">Overall performance</span>
                <div className="mt-1 flex flex-wrap items-baseline gap-4">
                  <span className="font-heading text-3xl text-ink">
                    {formatReplyRate(accountRate)}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    positive reply rate
                  </span>
                  <span className="text-xs text-muted-foreground-subtle">
                    ({totals.positive} positive · {totals.sent} sent)
                  </span>
                </div>
              </div>
            )}

            {campaigns.length === 0 ? (
              <EmptyState
                art="rocket"
                title="No campaigns yet"
                description="A campaign finds people who match, then drafts a note to each one."
                action={
                  <>
                    <Link href="/outreach/new" className={buttonVariants()}>
                      <Plus aria-hidden />
                      New campaign
                    </Link>
                    <Button variant="outline" onClick={() => chooseTab("discover")}>
                      <Compass aria-hidden />
                      Find people first
                    </Button>
                  </>
                }
              />
            ) : (
              <div className="grid gap-3.5">
                {campaigns.map((campaign) => (
                  <OutreachCampaignCard
                    key={campaign.id}
                    campaign={{
                      id: campaign.id,
                      name: campaign.name,
                      audienceQuery: campaign.audienceQuery,
                      messageIntent: campaign.messageIntent,
                      tone: campaign.tone,
                      defaultChannel: campaign.defaultChannel,
                      status: campaign.status,
                      updatedAt: campaign.updatedAt,
                      metrics: campaign.metrics,
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Sending */}
        {activeTab === "integrations" && (
          <div className="space-y-6 reveal-mount">
            {/* Email Accounts Card */}
            <div className="panel p-5 space-y-4">
              <div>
                <h2 className="font-medium text-ink flex items-center gap-2">
                  <Mail className="h-4 w-4 text-primary" />
                  Connected inboxes
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Send notes and mail merges from your own Google or Microsoft address.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {/* Gmail Box */}
                <div className="rounded-xl border border-border/70 p-4 space-y-2.5 bg-background/50">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-sm text-ink flex items-center gap-2">
                      Gmail
                    </span>
                    {quotaData?.providers.gmail.connected ? (
                      <Badge variant="outline" className="border-success/40 bg-success/10 text-success">
                        Connected
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-muted-foreground">
                        Not connected
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground min-h-[1.5rem]">
                    {quotaData?.providers.gmail.email || "Send from your Gmail or Google Workspace account."}
                  </p>
                  <div className="pt-1">
                    <Link
                      href={integrationHref("google")}
                      className={cn(buttonVariants({ variant: "outline", size: "sm" }), "w-full")}
                    >
                      Manage Google
                    </Link>
                  </div>
                </div>

                {/* Outlook Box */}
                <div className="rounded-xl border border-border/70 p-4 space-y-2.5 bg-background/50">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-sm text-ink flex items-center gap-2">
                      Outlook
                    </span>
                    {quotaData?.providers.outlook.connected ? (
                      <Badge variant="outline" className="border-success/40 bg-success/10 text-success">
                        Connected
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-muted-foreground">
                        Not connected
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground min-h-[1.5rem]">
                    {quotaData?.providers.outlook.email || "Send from your Outlook or Microsoft 365 account."}
                  </p>
                  <div className="pt-1">
                    <Link
                      href={integrationHref("microsoft")}
                      className={cn(buttonVariants({ variant: "outline", size: "sm" }), "w-full")}
                    >
                      Manage Microsoft
                    </Link>
                  </div>
                </div>
              </div>
            </div>

            {/* 5-Hour Plan Quota Limits */}
            {quota && (
              <div className="panel p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-medium text-ink flex items-center gap-2">
                      <Gauge className="h-4 w-4 text-primary" />
                      Sending limit
                    </h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Sends are limited in 5-hour windows, so your messages are less likely to be marked as spam.
                    </p>
                  </div>
                  <Badge variant="outline" className="capitalize text-xs">
                    {quota.plan} plan · {quota.remaining} / {quota.limit} available
                  </Badge>
                </div>

                {/* Progress bar */}
                <div className="space-y-1.5 pt-1">
                  <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all duration-300",
                        quota.remaining === 0 ? "bg-destructive" : quota.remaining * 5 < quota.limit ? "bg-warning" : "bg-primary"
                      )}
                      style={{ width: `${Math.min(100, Math.max(4, (quota.used / quota.limit) * 100))}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-2xs text-muted-foreground">
                    <span>{quota.used} sent in current 5-hour window</span>
                    <span className="flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {hydrated ? `Resets ${formatTime(quota.resetsAt)}` : "\u00a0"}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2">
                  {[
                    { plan: "Free", limit: "5 / 5 hrs", current: quota.plan === "free" },
                    { plan: "Orbit Pro", limit: "50 / 5 hrs", current: quota.plan === "orbit" },
                    { plan: "Orbit Max", limit: "250 / 5 hrs", current: quota.plan === "max" },
                    { plan: "Lifetime", limit: "250 / 5 hrs", current: quota.plan === "lifetime" },
                  ].map((tier) => (
                    <div
                      key={tier.plan}
                      className={cn(
                        "rounded-xl border p-3 text-xs transition",
                        tier.current
                          ? "border-primary bg-primary/5 shadow-xs"
                          : "border-border/60 bg-muted/20 text-muted-foreground"
                      )}
                    >
                      <span className="font-semibold text-ink block">{tier.plan}</span>
                      <p className="mt-0.5 font-medium">{tier.limit}</p>
                      {tier.current && (
                        <span className="inline-block mt-1.5 text-3xs font-semibold text-primary">
                          Your plan
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Web Scraping & Profile Search Card */}
            <div className="panel p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-medium text-ink flex items-center gap-2">
                    <Search className="h-4 w-4 text-primary" />
                    People search
                  </h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Searches LinkedIn and the web. Results are kept for 14 days, so repeating a search is free.
                  </p>
                </div>
                <BrightDataIntegrationGuide isConfigured={isBrightDataLive} />
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  {isBrightDataLive ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                      <span className="text-ink font-medium">Bright Data connected</span>
                    </>
                  ) : (
                    <>
                      <span className="h-2 w-2 rounded-full bg-warning" />
                      <span>Bright Data not connected: searching with AI web research</span>
                    </>
                  )}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

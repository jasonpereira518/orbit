"use client";

import { useMemo, useState, useEffect, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  BulkActionBar,
} from "@/components/outreach/bulk-action-bar";
import { AudienceFiltersEditor, MATCH_FILTERS, type MatchFilter } from "@/components/outreach/audience-filters-editor";
import type { WarmPath } from "@/lib/warm-paths";
import { CampaignInsights } from "@/components/outreach/campaign-insights";
import { CampaignKpiStrip } from "@/components/outreach/campaign-kpi-strip";
import { PipelineFilters } from "@/components/outreach/pipeline-filters";
import {
  ProspectTable,
  useSelectedProspectIds,
  type ProspectRow,
} from "@/components/outreach/prospect-table";
import { Button } from "@/components/ui/button";
import {
  generateDueFollowUps,
  generateOutreachDrafts,
  getCampaignBackgroundStatusAction,
  searchProspects,
  triggerCampaignBackgroundSearchAction,
  updateCampaign,
} from "@/actions/outreach";
import { Check, CheckCircle2, Circle, CircleDot, Download, Loader2, Sparkles, X } from "lucide-react";
import { CampaignExportDialog } from "@/components/outreach/campaign-export-dialog";
import { toast } from "@/lib/toast";
import { isDeliveredMessage, prospectPipelineBucket } from "@/lib/outreach-metrics";
import type {
  AudienceFilters,
  CampaignMetrics,
  OutreachChannel,
  PipelineFilter,
  SequenceStep,
} from "@/lib/outreach-types";
import type { CampaignBackgroundJob } from "@/db/schema";
import { friendlyError } from "@/lib/errors";
import { formatDayTime } from "@/lib/dates";
import { useHydrated } from "@/lib/use-hydrated";
import { cn } from "@/lib/utils";

/** The background search's stages, in the order `runCampaignDeepSearch` reports them. */
const SCOUT_STEPS = [
  { phase: "news_scan", label: "Reading the campaign" },
  { phase: "people_discovery", label: "Finding people and company news" },
  { phase: "drafting", label: "Writing drafts" },
] as const;

export function CampaignWorkspace({
  campaign,
}: {
  campaign: {
    id: string;
    /** Normalised company key -> people the user already knows there; see `getCampaign`. */
    warmPaths?: Record<string, WarmPath[]>;
    name: string;
    audienceQuery: string | null;
    messageIntent: string | null;
    replyCta?: string | null;
    tone: string | null;
    defaultChannel: string | null;
    status: string;
    lastSearchSource?: string | null;
    backgroundJob?: CampaignBackgroundJob | null;
    audienceFilters?: AudienceFilters | null;
    sequenceSteps?: SequenceStep[] | null;
    metrics: CampaignMetrics;
    channelBreakdown: Array<{
      channel: string;
      sent: number;
      positiveReplies: number;
      successfulReplyRate: number | null;
    }>;
    stepBreakdown: Array<{
      stepIndex: number;
      label: string;
      sent: number;
      positiveReplies: number;
      successfulReplyRate: number | null;
    }>;
    prospects: Array<{
      id: string;
      fullName: string;
      title: string | null;
      company: string | null;
      email: string | null;
      phone: string | null;
      linkedinUrl: string | null;
      status: string;
      contactId: string | null;
      enrichment?: Record<string, unknown> | null;
      messages: Array<{
        id: string;
        channel: string;
        subject: string | null;
        body: string;
        status: string;
        stepIndex?: number | null;
        outcome?: string | null;
        scheduledFor?: Date | string | null;
        sentAt?: Date | string | null;
      }>;
    }>;
  };
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [pipeline, setPipeline] = useState<PipelineFilter>("all");
  const [priorityFilter, setPriorityFilter] = useState<MatchFilter>("all");
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState<AudienceFilters>(
    (campaign.audienceFilters as AudienceFilters) || {}
  );
  const [bgJob, setBgJob] = useState<CampaignBackgroundJob | null>(campaign.backgroundJob || null);
  const [showDismissedBgAlert, setShowDismissedBgAlert] = useState(false);
  const hydrated = useHydrated();
  const [exportOpen, setExportOpen] = useState(false);

  // Poll background job when active
  useEffect(() => {
    if (bgJob?.status !== "running") return;

    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- the callback is async by design; failures are handled inside it
    const interval = setInterval(async () => {
      try {
        const latest = await getCampaignBackgroundStatusAction(campaign.id);
        if (latest) {
          setBgJob(latest);
          if (latest.status === "completed") {
            toast.success(latest.message || "Background search finished");
            router.refresh();
          } else if (latest.status === "failed") {
            toast.error(latest.message || "The background search didn’t finish");
          }
        }
      } catch {
        // Retry silently on next tick
      }
    }, 2500);

    return () => clearInterval(interval);
  }, [bgJob?.status, campaign.id, router]);

  const defaultChannel = (campaign.defaultChannel || "email") as OutreachChannel;
  const isDemo =
    campaign.lastSearchSource === "demo" ||
    campaign.prospects.some((p) => Boolean(p.enrichment?.demo));

  const prospects: ProspectRow[] = campaign.prospects.map((p) => {
    const sorted = [...p.messages].sort((a, b) => {
      const aStep = a.stepIndex ?? 0;
      const bStep = b.stepIndex ?? 0;
      if (bStep !== aStep) return bStep - aStep;
      return 0;
    });
    const active =
      sorted.find(
        (m) =>
          m.status === "generated" ||
          m.status === "draft" ||
          m.status === "copied" ||
          m.status === "scheduled"
      ) ||
      sorted.find((m) => !m.outcome) ||
      sorted[0];

    return {
      id: p.id,
      fullName: p.fullName,
      title: p.title,
      company: p.company,
      email: p.email,
      phone: p.phone,
      linkedinUrl: p.linkedinUrl,
      status: p.status,
      contactId: p.contactId,
      isDemo: Boolean(p.enrichment?.demo),
      companyMismatch: Boolean(p.enrichment?.companyMismatch),
      avatarUrl: typeof (p.enrichment as Record<string, unknown> | null)?.avatarUrl === "string"
        ? ((p.enrichment as Record<string, unknown>).avatarUrl as string)
        : null,
      enrichment: p.enrichment,
      pipeline: prospectPipelineBucket({
        id: p.id,
        status: p.status,
        messages: p.messages.map((m) => ({
          id: m.id,
          status: m.status,
          outcome: m.outcome ?? null,
          stepIndex: m.stepIndex ?? 0,
          channel: m.channel,
          sentAt: m.sentAt ?? null,
          scheduledFor: m.scheduledFor ?? null,
        })),
      }),
      message: active
        ? {
            id: active.id,
            channel: active.channel as OutreachChannel,
            subject: active.subject,
            body: active.body,
            status: active.status,
            stepIndex: active.stepIndex ?? 0,
            outcome: active.outcome ?? null,
            scheduledFor: active.scheduledFor ?? null,
            sentAt: active.sentAt ?? null,
          }
        : null,
      messages: p.messages,
    };
  });

  const counts = useMemo(() => {
    const next: Partial<Record<PipelineFilter, number>> = { all: prospects.length };
    for (const prospect of prospects) {
      const bucket = prospect.pipeline || "all";
      next[bucket] = (next[bucket] || 0) + 1;
    }
    return next;
  }, [prospects]);

  const filtered = useMemo(() => {
    let result = pipeline === "all" ? prospects : prospects.filter((p) => p.pipeline === pipeline);
    if (priorityFilter === "high") {
      result = result.filter((p) => (p.enrichment as Record<string, unknown> | null)?.priorityTier === "high");
    } else if (priorityFilter === "strong") {
      result = result.filter(
        (p) => {
          const tier = (p.enrichment as Record<string, unknown> | null)?.priorityTier;
          return tier === "high" || tier === "strong";
        }
      );
    }
    // Sort highest effectiveness first
    return [...result].sort((a, b) => {
      const aScore = (typeof (a.enrichment as Record<string, unknown> | null)?.effectivenessScore === "number"
        ? (a.enrichment as Record<string, unknown>).effectivenessScore as number
        : 0);
      const bScore = (typeof (b.enrichment as Record<string, unknown> | null)?.effectivenessScore === "number"
        ? (b.enrichment as Record<string, unknown>).effectivenessScore as number
        : 0);
      return bScore - aScore;
    });
  }, [pipeline, priorityFilter, prospects]);

  const selectedIds = useSelectedProspectIds(filtered);

  const bulkRows = filtered
    .filter((p) => p.message && !isDeliveredMessage({ ...p.message, outcome: p.message.outcome ?? null }))
    .map((p) => ({
      prospectId: p.id,
      prospectName: p.fullName,
      messageId: p.message!.id,
      channel: p.message!.channel,
      subject: p.message!.subject,
      body: p.message!.body,
      email: p.email,
      phone: p.phone,
      linkedinUrl: p.linkedinUrl,
    }));

  function refresh() {
    router.refresh();
  }

  function rerunSearch() {
    start(async () => {
      try {
        await updateCampaign(campaign.id, {
          audienceFilters: filters,
          reparseAudience: false,
        });
        const res = await searchProspects(campaign.id);
        if (!res.ok) {
          toast.failure(res);
          return;
        }
        const result = res.value;
        if (result.total === 0) {
          const message = result.message ?? "No matching people found";
          if (result.ref) toast.failure({ error: message, ref: result.ref });
          else toast.message(message);
          return;
        }
        toast.success(
          `Imported ${result.matched} matching prospects` +
            (result.mismatched ? ` (${result.mismatched} excluded)` : "")
        );
        setShowFilters(false);
        refresh();
      } catch (err) {
        toast.error(friendlyError(err, "That search didn’t work — try again?"));
      }
    });
  }

  function regenerateSelected() {
    start(async () => {
      try {
        await generateOutreachDrafts({
          campaignId: campaign.id,
          prospectIds: selectedIds,
          channel: defaultChannel,
          excludeLowSignal: true,
        });
        toast.success("Drafts regenerated");
        refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t regenerate that draft — try again?"));
      }
    });
  }

  function generateFollowUps() {
    start(async () => {
      try {
        const result = await generateDueFollowUps(campaign.id);
        toast.success(
          result.generated
            ? `Generated ${result.generated} follow-up drafts`
            : "No follow-ups are due"
        );
        refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t write those follow-ups — try again?"));
      }
    });
  }

  function handleDeepSearch() {
    start(async () => {
      try {
        setBgJob({
          status: "running",
          phase: "news_scan",
          startedAt: new Date().toISOString(),
          message: "Starting the background search…",
        });
        setShowDismissedBgAlert(false);

        await triggerCampaignBackgroundSearchAction(campaign.id);
        toast.message("Searching in the background — you can keep working");
      } catch {
        setBgJob({
          status: "failed",
          message: "Couldn’t start the background search. Try again in a moment.",
        });
        toast.error("Couldn’t start the background search — try again in a moment");
      }
    });
  }

  return (
    <div className="space-y-4">
      {bgJob?.status === "running" && (
        <div role="status" className="rounded-xl border border-primary/30 bg-primary/5 p-4 text-sm">
          <p className="flex items-center gap-2 font-medium text-ink">
            <Loader2 className="size-4 shrink-0 animate-spin text-primary" aria-hidden />
            {bgJob.message || "Looking for new people…"}
          </p>
          <ol className="mt-3 space-y-1.5 text-xs text-muted-foreground">
            {SCOUT_STEPS.map(({ phase, label }, i) => {
              const at = SCOUT_STEPS.findIndex((s) => s.phase === bgJob.phase);
              const Icon = i < at ? Check : i === at ? CircleDot : Circle;
              return (
                <li key={phase} className={cn("flex items-center gap-2", i === at && "text-ink")}>
                  <Icon className={cn("size-3.5 shrink-0", i < at && "text-success", i === at && "text-primary")} aria-hidden />
                  {label}
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {bgJob?.status === "completed" && !showDismissedBgAlert && bgJob.prospectsAdded !== undefined && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-success/30 bg-success/10 px-4 py-3 text-sm text-ink">
          <p className="flex items-center gap-2">
            <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
            <span>
              {bgJob.message}
              {hydrated && bgJob.completedAt && (
                <span className="text-muted-foreground"> {formatDayTime(bgJob.completedAt)}</span>
              )}
            </span>
          </p>
          <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={() => setShowDismissedBgAlert(true)}>
            <X aria-hidden />
          </Button>
        </div>
      )}

      {isDemo && (
        <div className="rounded-xl border border-warning-border bg-warning-surface px-4 py-3 text-sm">
          <strong>Sample prospects.</strong> Some people here came from an older preview search and
          are not real. They can&rsquo;t be emailed; remove them, or connect Bright Data in{" "}
          <Link href="/settings" className="underline underline-offset-2">
            Settings
          </Link>{" "}
          and re-run the search.
        </div>
      )}

      <CampaignKpiStrip metrics={campaign.metrics} />

      <CampaignInsights
        channelBreakdown={campaign.channelBreakdown}
        stepBreakdown={campaign.stepBreakdown}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowFilters((v) => !v)}
            disabled={pending}
          >
            {showFilters ? "Hide filters" : "Edit filters & re-run search"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={regenerateSelected}
            disabled={pending || !selectedIds.length}
          >
            Regenerate selected drafts
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={generateFollowUps}
            disabled={pending}
          >
            Generate due follow-ups
            {campaign.metrics.pendingFollowUpCount
              ? ` (${campaign.metrics.pendingFollowUpCount})`
              : ""}
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setExportOpen(true)}
          >
            <Download aria-hidden />
            Export
          </Button>

          <Button
            size="sm"
            onClick={handleDeepSearch}
            disabled={pending || bgJob?.status === "running"}
          >
            {bgJob?.status === "running" ? (
              <>
                <Loader2 className="animate-spin" aria-hidden />
                Searching…
              </>
            ) : (
              <>
                <Sparkles aria-hidden />
                Find more people
              </>
            )}
          </Button>
        </div>
      </div>

      {showFilters && (
        <div className="space-y-3">
          <AudienceFiltersEditor filters={filters} onChange={setFilters} />
          <Button size="sm" onClick={rerunSearch} disabled={pending}>
            Re-run search with these filters
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <PipelineFilters value={pipeline} counts={counts} onChange={setPipeline} />

        <div className="flex items-center gap-1 rounded-full border border-border/60 bg-card p-1 text-xs">
          <span className="px-2 text-muted-foreground font-medium text-2xs">Match:</span>
          {MATCH_FILTERS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={priorityFilter === value}
              onClick={() => setPriorityFilter(value)}
              className={cn(
                "rounded-full px-3 py-1 text-xs font-medium transition-colors",
                priorityFilter === value
                  ? "bg-primary text-primary-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <BulkActionBar
        campaignId={campaign.id}
        rows={bulkRows}
        selectedProspectIds={selectedIds}
        onUpdated={refresh}
      />

      <ProspectTable
        campaignId={campaign.id}
        prospects={filtered}
        warmPaths={campaign.warmPaths}
        defaultChannel={defaultChannel}
        onUpdated={refresh}
      />

      <CampaignExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        campaignName={campaign.name}
        prospects={filtered}
      />
    </div>
  );
}

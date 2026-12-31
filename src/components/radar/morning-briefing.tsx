"use client";

import { formatDay } from "@/lib/dates";
import Link from "next/link";
import { ArrowRight, CalendarPlus, PenLine, Radar, X } from "lucide-react";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { preloadComposer } from "@/components/email/compose-host";
import { useComposeLive } from "@/components/email/use-compose-live";
import { openRecommendationDraft, type RecommendationCardData } from "@/components/radar/recommendation-card";
import { useRecommendationActions } from "@/components/radar/use-recommendation-actions";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IntentLink } from "@/components/ui/intent-link";
import type { ChangeLine, BriefingLanes } from "@/lib/radar/briefing";
import { briefingHeadline, briefingSubline, cardLine } from "@/lib/radar/briefing";
import type { OpportunityView } from "@/lib/radar/opportunity-actions";
import { RadarCollapseButton } from "@/components/radar/radar-dock";
import { KIND_LABELS } from "@/lib/radar/types";
import { cn } from "@/lib/utils";
import type { NetworkStats } from "@/lib/network-stats";

export type MorningBriefingProps = {
  items: RecommendationCardData[];
  /** High-scoring web / graph finds to highlight alongside people cards. */
  topFinds?: OpportunityView[];
  /** Everyone on Radar's list. */
  total: number;
  /** Today's moments: the things that won't keep. */
  today: number;
  lanes?: BriefingLanes;
  drafts: number;
  changes: ChangeLine[];
  paused: boolean;
  networkStats?: NetworkStats | null;
  activeProjectsCount?: number;
};

/**
 * The dashboard's hero for viewers who can open Radar: today's first few people with the
 * three actions that settle most of them (draft, schedule, dismiss), how many drafts are
 * waiting, and what changed overnight. Everything else is one click away on `/radar`.
 */
export function MorningBriefing({
  items,
  topFinds = [],
  total,
  today,
  lanes,
  drafts,
  changes,
  paused,
  networkStats,
  activeProjectsCount,
}: MorningBriefingProps) {
  const headline = briefingHeadline(today, total);
  const sub = briefingSubline({ drafts, total, today, paused, lanes });

  return (
    <section aria-labelledby="radar-briefing-title">
      <Card className="border-border/70 shadow-none">
        <CardContent className="space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-primary uppercase">
                <Radar className="size-3.5 text-primary" aria-hidden />
                Flagship Radar
              </p>
              <h2 id="radar-briefing-title" className="mt-1 font-[family-name:var(--font-display)] text-xl text-ink sm:text-2xl">
                {headline}
              </h2>
              {sub && <p className="mt-0.5 text-sm text-muted-foreground">{sub}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Link href="/radar" className={cn(buttonVariants({ variant: "default", size: "sm" }), "shrink-0 gap-1.5")}>
                <Radar className="size-3.5" aria-hidden />
                <span>Open Radar</span>
                {total > 0 && (
                  <span className="ml-1 rounded-full bg-primary-foreground/20 px-1.5 py-0.2 text-2xs font-semibold">
                    {total}
                  </span>
                )}
                <ArrowRight className="size-3.5" aria-hidden />
              </Link>
              <RadarCollapseButton />
            </div>
          </div>

          {/* Network Pulse strip */}
          {networkStats?.items && networkStats.items.length > 0 && (
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-border/50 bg-muted/30 p-2.5 sm:grid-cols-4 sm:gap-3 sm:p-3">
              {networkStats.items.slice(0, 3).map((stat) => (
                <div key={stat.label} className="min-w-0">
                  <p className="truncate text-2xs font-medium text-muted-foreground uppercase">{stat.label}</p>
                  <p className="mt-0.5 font-[family-name:var(--font-display)] text-base font-semibold text-ink sm:text-lg">
                    {stat.empty ? "—" : stat.value.toLocaleString()}
                    {stat.suffix ?? ""}
                  </p>
                </div>
              ))}
              <div className="min-w-0">
                <p className="truncate text-2xs font-medium text-muted-foreground uppercase">Active Projects</p>
                <p className="mt-0.5 font-[family-name:var(--font-display)] text-base font-semibold text-ink sm:text-lg">
                  {activeProjectsCount ?? 0}
                </p>
              </div>
            </div>
          )}

          {(items.length > 0 || topFinds.length > 0 || changes.length > 0) && (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              {(items.length > 0 || topFinds.length > 0) && (
                <div className="space-y-2.5">
                  {items.length > 0 && (
                    <ul
                      className={cn("space-y-2", today > 0 && "rounded-xl border border-warning/25 bg-warning/5 p-2")}
                      aria-label={today > 0 ? "Won’t keep today" : "This week’s first people"}
                    >
                      {items.map((rec) => (
                        <BriefingRow key={rec.id} rec={rec} />
                      ))}
                    </ul>
                  )}
                  {topFinds.length > 0 && (
                    <ul className="space-y-1.5" aria-label="Top opportunities">
                      {topFinds.slice(0, 2).map((find) => (
                        <li key={find.id}>
                          <Link
                            href={`/radar?focus=${encodeURIComponent(find.id)}`}
                            className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-card px-3 py-2 text-sm transition-colors hover:bg-muted/40"
                          >
                            <div className="min-w-0">
                              <span className="font-medium text-ink">{find.title}</span>
                              {find.why && <p className="truncate text-xs text-muted-foreground">{find.why}</p>}
                            </div>
                            <span className="shrink-0 rounded-full bg-success/15 px-2 py-0.5 text-3xs font-medium uppercase text-success">
                              {find.kind}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {changes.length > 0 && (
                <section aria-labelledby="radar-briefing-changed" className="min-w-0 rounded-xl bg-muted/40 p-3">
                  <h3 id="radar-briefing-changed" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    What changed overnight
                  </h3>
                  <ul className="mt-1.5 space-y-1.5">
                    {changes.map((c) => (
                      <li key={c.id} className="min-w-0 text-sm">
                        <Link href={`/radar?focus=${encodeURIComponent(c.id)}`} className="line-clamp-2 text-ink/90 hover:text-ink hover:underline">
                          <span className="font-medium text-ink">{c.contactName}</span>
                          <span className="text-muted-foreground"> · </span>
                          {c.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

const iconButton =
  "tap-target inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-ink disabled:opacity-50";

/** One person, compact: who, the one line of why, and draft / schedule / dismiss. */
function BriefingRow({ rec }: { rec: RecommendationCardData }) {
  const actions = useRecommendationActions(rec);
  const composeLive = useComposeLive();
  const line = cardLine(rec);
  return (
    <li
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-slow ease-house motion-reduce:transition-none",
        actions.collapsed ? "pointer-events-none grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100"
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="flex items-center gap-2 rounded-xl border border-border/60 bg-card px-2.5 py-2.5 sm:gap-3 sm:px-3">
          <ContactAvatar contactId={rec.contactId} fullName={rec.contactName} profileImageUrl={rec.avatarUrl} size="sm" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <IntentLink href={`/contacts/${rec.contactId}`} className="truncate text-sm font-medium text-primary hover:underline">
                {rec.contactName}
              </IntentLink>
              <span className="hidden shrink-0 text-2xs text-muted-foreground sm:inline">{KIND_LABELS[rec.kind]}</span>
            </div>
            {/* On a phone the kind moves down here, so the name gets the row's width. */}
            <p className={cn("truncate text-xs text-muted-foreground", !line && "sm:hidden")}>
              <span className="sm:hidden">
                {KIND_LABELS[rec.kind]}
                {line ? " · " : ""}
              </span>
              {line}
            </p>
          </div>
          {rec.suggestedCalendarInvite && (
            <Button
              type="button"
              size="sm"
              variant="default"
              className="h-8 shrink-0"
              disabled={actions.pending}
              onClick={() => actions.confirmInvite()}
              title={`Puts ${formatDay(rec.suggestedCalendarInvite.proposedStartTime)} on your calendar. ${rec.contactName} isn’t emailed.`}
            >
              <CalendarPlus className="size-3.5" aria-hidden />
              <span className="max-sm:sr-only">Add to calendar</span>
            </Button>
          )}
          {composeLive && (
            <Button
              type="button"
              size="sm"
              variant={rec.draft ? "default" : "outline"}
              className="h-8 shrink-0"
              disabled={actions.pending}
              onPointerEnter={preloadComposer}
              onFocus={preloadComposer}
              onClick={() => openRecommendationDraft(rec, actions)}
              aria-label={rec.draft ? `Review draft for ${rec.contactName}` : `Draft a message to ${rec.contactName}`}
            >
              <PenLine className="size-3.5" aria-hidden />
              <span className="max-sm:sr-only">{rec.draft ? "Review draft" : "Draft"}</span>
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger className={iconButton} disabled={actions.pending} aria-label={`Schedule a follow-up with ${rec.contactName}`}>
              <CalendarPlus className="size-4" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuLabel>Follow up in</DropdownMenuLabel>
              <DropdownMenuItem onClick={() => actions.schedule(3)}>3 days</DropdownMenuItem>
              <DropdownMenuItem onClick={() => actions.schedule(7)}>1 week</DropdownMenuItem>
              <DropdownMenuItem onClick={() => actions.schedule(14)}>2 weeks</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type="button"
            className={iconButton}
            disabled={actions.pending}
            aria-label={`Dismiss the suggestion about ${rec.contactName}`}
            onClick={() => actions.dismiss()}
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
      </div>
    </li>
  );
}

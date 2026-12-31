"use client";

import { Clock, Compass, Layers, MessageCircle, Users } from "lucide-react";
import { NetworkStatsCard } from "@/components/dashboard/network-stats-card";
import { PRESS } from "@/lib/interaction";
import type { NetworkStats } from "@/lib/network-stats";
import { LANE_TITLES, type RadarLane } from "@/lib/radar/types";
import { cn } from "@/lib/utils";

export type RadarRailFace = {
  contactId: string;
  contactName: string;
  avatarUrl: string | null;
};

export type RadarRailFilter = "all" | "today" | RadarLane;

export type RadarRailProps = {
  mode: "focus" | "list";
  activeFilter: RadarRailFilter;
  onSelectFilter: (filter: RadarRailFilter) => void;
  todayCount: number;
  draftsCount: number;
  followUpCount: number;
  connectCount: number;
  opportunitiesCount: number;
  faces: RadarRailFace[];
  networkStats: NetworkStats | null;
};

/**
 * Calm borderless right rail for `/radar` (`lg+`), matching Reminders' sidebar navigation:
 * lane links sit directly on the page background with a quiet `bg-muted` active pill, followed
 * by Orbit's flat `NetworkStatsCard`.
 */
export function RadarRail({
  mode,
  activeFilter,
  onSelectFilter,
  todayCount,
  draftsCount,
  followUpCount,
  connectCount,
  opportunitiesCount,
  networkStats,
}: RadarRailProps) {
  const total = todayCount + followUpCount + connectCount + opportunitiesCount;

  const items: Array<{
    key: RadarRailFilter;
    label: string;
    count: number;
    icon: typeof Clock;
  }> = [
    { key: "all", label: "All open", count: total, icon: Layers },
    { key: "today", label: "Today", count: todayCount, icon: Clock },
    { key: "follow_up", label: LANE_TITLES.follow_up, count: followUpCount, icon: MessageCircle },
    { key: "connect", label: LANE_TITLES.connect, count: connectCount, icon: Users },
    { key: "opportunities", label: LANE_TITLES.opportunities, count: opportunitiesCount, icon: Compass },
  ];

  return (
    <aside className="hidden min-w-0 lg:sticky lg:top-16 lg:flex lg:flex-col lg:gap-5" aria-label="Radar overview">
      {total > 0 && (
        <section>
          <div className="mb-2 flex items-baseline justify-between gap-2 px-2.5">
            <h2 className="eyebrow text-muted-foreground">Briefing</h2>
            {draftsCount > 0 && (
              <span className="text-xs text-muted-foreground tabular-nums">
                {draftsCount} {draftsCount === 1 ? "draft" : "drafts"}
              </span>
            )}
          </div>

          <nav aria-label="Filter Radar lanes" className="space-y-0.5">
            {items.map((item) => {
              const Icon = item.icon;
              const active = mode === "list" && activeFilter === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  disabled={item.count === 0 && item.key !== "all"}
                  aria-current={active ? "true" : undefined}
                  onClick={() => onSelectFilter(item.key)}
                  className={cn(
                    "flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm transition-[background-color,color,translate] duration-fast ease-house disabled:cursor-default disabled:opacity-40",
                    PRESS,
                    active
                      ? "bg-muted font-medium text-ink"
                      : "text-muted-foreground [@media(hover:hover)]:hover:bg-muted/55 [@media(hover:hover)]:hover:text-ink"
                  )}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="size-4 shrink-0" aria-hidden />
                    {item.label}
                  </span>
                  <span className={cn("text-xs tabular-nums", active ? "font-medium text-ink" : "text-muted-foreground")}>
                    {item.count}
                  </span>
                </button>
              );
            })}
          </nav>
        </section>
      )}

      {networkStats && <NetworkStatsCard stats={networkStats} variant="rail" defaultOpen />}
    </aside>
  );
}

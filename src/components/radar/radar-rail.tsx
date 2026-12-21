"use client";

import { Clock, Compass, Layers, MessageCircle, Users } from "lucide-react";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { NetworkStatsCard } from "@/components/dashboard/network-stats-card";
import { PRESS, ROW_HOVER_INSET } from "@/lib/interaction";
import type { NetworkStats } from "@/lib/network-stats";
import { RADAR_SHORTCUTS } from "@/lib/radar/focus-keys";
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

function sentenceCase(label: string): string {
  if (!label) return label;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * Sticky right-hand command rail for `/radar` (`lg+`). Single source of lane navigation on
 * desktop (no duplicate tab bar above the cards), Today facepile, sentence-case Focus shortcut
 * legend, and a theme-matched 2-column Orbit numbers card.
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
  faces,
  networkStats,
}: RadarRailProps) {
  const total = todayCount + followUpCount + connectCount + opportunitiesCount;
  const denom = Math.max(1, total);

  const items: Array<{
    key: RadarRailFilter;
    label: string;
    count: number;
    icon: typeof Clock;
    iconClass: string;
    barClass: string;
    showBar: boolean;
  }> = [
    { key: "all", label: "All open", count: total, icon: Layers, iconClass: "text-primary", barClass: "bg-primary", showBar: false },
    { key: "today", label: "Today", count: todayCount, icon: Clock, iconClass: "text-warning dark:text-gold", barClass: "bg-warning dark:bg-gold", showBar: true },
    { key: "follow_up", label: LANE_TITLES.follow_up, count: followUpCount, icon: MessageCircle, iconClass: "text-chart-1", barClass: "bg-chart-1", showBar: true },
    { key: "connect", label: LANE_TITLES.connect, count: connectCount, icon: Users, iconClass: "text-chart-3", barClass: "bg-chart-3", showBar: true },
    { key: "opportunities", label: LANE_TITLES.opportunities, count: opportunitiesCount, icon: Compass, iconClass: "text-chart-2", barClass: "bg-chart-2", showBar: true },
  ];

  return (
    <aside className="hidden min-w-0 lg:sticky lg:top-16 lg:flex lg:flex-col lg:gap-4" aria-label="Radar overview">
      {total > 0 && (
        <section className="panel p-4">
          <div className="flex items-center justify-between gap-2 px-1">
            <h2 className="font-heading text-base leading-snug font-medium text-ink">This week</h2>
            {faces.length > 0 && (
              <div className="flex -space-x-2" aria-label="People in this week’s plan">
                {faces.slice(0, 4).map((person) => (
                  <ContactAvatar
                    key={person.contactId}
                    contactId={person.contactId}
                    fullName={person.contactName}
                    profileImageUrl={person.avatarUrl}
                    size="sm"
                    className="size-6 ring-2 ring-card"
                  />
                ))}
              </div>
            )}
          </div>
          {draftsCount > 0 && (
            <p className="mt-1 px-1 text-xs text-muted-foreground tabular-nums">
              <span className="font-semibold text-primary">{draftsCount}</span> {draftsCount === 1 ? "draft" : "drafts"} ready
            </p>
          )}

          <nav aria-label="Filter Radar lanes" className="mt-2.5 space-y-0.5">
            {items.map((item) => {
              const Icon = item.icon;
              const active = mode === "list" && activeFilter === item.key;
              const scale = item.count / denom;
              return (
                <button
                  key={item.key}
                  type="button"
                  disabled={item.count === 0 && item.key !== "all"}
                  aria-current={active ? "true" : undefined}
                  onClick={() => onSelectFilter(item.key)}
                  className={cn(
                    "group w-full px-2.5 py-2 text-left disabled:cursor-default disabled:opacity-40",
                    ROW_HOVER_INSET,
                    PRESS,
                    active ? "bg-muted/85 text-ink" : "text-ink/85"
                  )}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className={cn("flex items-center gap-2", active ? "font-semibold" : "font-medium")}>
                      <Icon className={cn("size-3.5 shrink-0", item.iconClass)} aria-hidden />
                      {item.label}
                    </span>
                    <span className={cn("tabular-nums", active ? "font-semibold text-ink" : "text-muted-foreground group-hover:text-ink")}>
                      {item.count}
                    </span>
                  </div>
                  {item.showBar && (
                    <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn(
                          "h-full origin-left rounded-full transition-transform duration-slow ease-house motion-reduce:transition-none",
                          item.barClass
                        )}
                        style={{ transform: `scaleX(${scale})` }}
                      />
                    </div>
                  )}
                </button>
              );
            })}
          </nav>
        </section>
      )}

      {mode === "focus" && (
        <section className="panel hidden p-4 pointer-fine:block">
          <h2 className="px-1 font-heading text-base leading-snug font-medium text-ink">Shortcuts</h2>
          <dl className="mt-2.5 space-y-1.5 px-1 text-xs">
            {RADAR_SHORTCUTS.map((s) => (
              <div key={s.label} className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">{sentenceCase(s.label)}</dt>
                <dd className="flex shrink-0 items-center gap-1">
                  {s.keys.map((k) => (
                    <kbd
                      key={k}
                      className="inline-flex items-center rounded-md bg-muted px-1.5 py-[3px] font-sans text-2xs leading-none font-medium text-ink/75"
                    >
                      {k}
                    </kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {networkStats && <NetworkStatsCard stats={networkStats} variant="rail" defaultOpen />}
    </aside>
  );
}

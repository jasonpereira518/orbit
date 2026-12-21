"use client";

import { Clock, Compass, Mail, MessageCircle, TrendingUp, Users, Wand2 } from "lucide-react";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { NetworkStatsCard } from "@/components/dashboard/network-stats-card";
import type { NetworkStats } from "@/lib/network-stats";
import { RADAR_SHORTCUTS } from "@/lib/radar/focus-keys";
import { LANE_TITLES, type RadarLane } from "@/lib/radar/types";
import { cn } from "@/lib/utils";

export type RadarRailFace = {
  contactId: string;
  contactName: string;
  avatarUrl: string | null;
};

export type RadarRailProps = {
  mode: "focus" | "list";
  todayCount: number;
  draftsCount: number;
  followUpCount: number;
  connectCount: number;
  opportunitiesCount: number;
  changesCount: number;
  autopilotCount: number;
  inboxCount: number;
  faces: RadarRailFace[];
  onJumpLane: (target: "today" | RadarLane) => void;
  onJumpSection: (id: string) => void;
  networkStats: NetworkStats | null;
};

/**
 * Sticky right-hand command rail for `/radar` (`lg+`). Gives the user an immediate human
 * facepile, proportional lane counts with one-click jumps, briefing pulse links, keyboard
 * shortcut legend in Focus mode, and a readable 2-column Orbit numbers card.
 */
export function RadarRail({
  mode,
  todayCount,
  draftsCount,
  followUpCount,
  connectCount,
  opportunitiesCount,
  changesCount,
  autopilotCount,
  inboxCount,
  faces,
  onJumpLane,
  onJumpSection,
  networkStats,
}: RadarRailProps) {
  const total = todayCount + followUpCount + connectCount + opportunitiesCount;
  const denom = Math.max(1, total);
  const pulseCount = changesCount + autopilotCount + inboxCount;

  const lanes: Array<{
    key: "today" | RadarLane;
    label: string;
    count: number;
    icon: typeof Clock;
    iconClass: string;
    barClass: string;
  }> = [
    { key: "today", label: "Today", count: todayCount, icon: Clock, iconClass: "text-warning", barClass: "bg-warning" },
    { key: "follow_up", label: LANE_TITLES.follow_up, count: followUpCount, icon: MessageCircle, iconClass: "text-chart-1", barClass: "bg-chart-1" },
    { key: "connect", label: LANE_TITLES.connect, count: connectCount, icon: Users, iconClass: "text-chart-3", barClass: "bg-chart-3" },
    { key: "opportunities", label: LANE_TITLES.opportunities, count: opportunitiesCount, icon: Compass, iconClass: "text-chart-2", barClass: "bg-chart-2" },
  ];

  return (
    <aside className="hidden min-w-0 lg:sticky lg:top-16 lg:flex lg:flex-col lg:gap-4" aria-label="Radar overview">
      {total > 0 && (
        <section className="rounded-2xl border border-border/60 bg-card p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">This week</h2>
            {faces.length > 0 && (
              <div className="flex -space-x-2" aria-label="People in this week’s plan">
                {faces.slice(0, 4).map((person) => (
                  <ContactAvatar
                    key={person.contactId}
                    contactId={person.contactId}
                    fullName={person.contactName}
                    profileImageUrl={person.avatarUrl}
                    size="sm"
                    className="size-6.5 ring-2 ring-card"
                  />
                ))}
              </div>
            )}
          </div>
          <p className="mt-1.5 text-xs text-muted-foreground tabular-nums">
            {draftsCount > 0 ? (
              <>
                <span className="font-semibold text-primary">{draftsCount}</span> {draftsCount === 1 ? "draft" : "drafts"} ready to review
              </>
            ) : (
              `${total} open across your plan`
            )}
          </p>

          <div className="mt-3 space-y-1.5">
            {lanes.map((lane) => {
              const Icon = lane.icon;
              const scale = lane.count / denom;
              return (
                <button
                  key={lane.key}
                  type="button"
                  disabled={lane.count === 0}
                  onClick={() => onJumpLane(lane.key)}
                  className={cn(
                    "group w-full rounded-lg px-2 py-1.5 text-left transition-[background-color,transform] duration-fast ease-house active:scale-[0.98] disabled:cursor-default disabled:opacity-45",
                    "[@media(hover:hover)]:hover:bg-muted/70"
                  )}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 font-medium text-ink">
                      <Icon className={cn("size-3.5 shrink-0", lane.iconClass)} aria-hidden />
                      {lane.label}
                    </span>
                    <span className="tabular-nums text-muted-foreground group-hover:text-ink">{lane.count}</span>
                  </div>
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        "h-full origin-left rounded-full transition-transform duration-slow ease-house motion-reduce:transition-none",
                        lane.barClass
                      )}
                      style={{ transform: `scaleX(${scale})` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {pulseCount > 0 && (
        <section className="rounded-2xl border border-border/60 bg-card p-4">
          <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Briefing pulse</h2>
          <div className="mt-2.5 space-y-1 text-xs">
            {changesCount > 0 && (
              <button
                type="button"
                onClick={() => onJumpSection("radar-changed")}
                className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-ink transition-[background-color,transform] duration-fast ease-house active:scale-[0.98] [@media(hover:hover)]:hover:bg-muted/70"
              >
                <span className="flex items-center gap-2">
                  <TrendingUp className="size-3.5 text-primary" aria-hidden />
                  What changed
                </span>
                <span className="tabular-nums text-muted-foreground">{changesCount}</span>
              </button>
            )}
            {autopilotCount > 0 && (
              <button
                type="button"
                onClick={() => onJumpSection("radar-autopilot")}
                className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-ink transition-[background-color,transform] duration-fast ease-house active:scale-[0.98] [@media(hover:hover)]:hover:bg-muted/70"
              >
                <span className="flex items-center gap-2">
                  <Wand2 className="size-3.5 text-primary" aria-hidden />
                  Autopilot scheduled
                </span>
                <span className="tabular-nums text-muted-foreground">{autopilotCount}</span>
              </button>
            )}
            {inboxCount > 0 && (
              <button
                type="button"
                onClick={() => onJumpSection("radar-inbox")}
                className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-ink transition-[background-color,transform] duration-fast ease-house active:scale-[0.98] [@media(hover:hover)]:hover:bg-muted/70"
              >
                <span className="flex items-center gap-2">
                  <Mail className="size-3.5 text-primary" aria-hidden />
                  From your inbox
                </span>
                <span className="tabular-nums text-muted-foreground">{inboxCount}</span>
              </button>
            )}
          </div>
        </section>
      )}

      {mode === "focus" && (
        <section className="hidden rounded-2xl border border-border/60 bg-card p-4 pointer-fine:block">
          <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Shortcuts</h2>
          <dl className="mt-2.5 space-y-1.5 text-xs">
            {RADAR_SHORTCUTS.map((s) => (
              <div key={s.label} className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground capitalize">{s.label}</dt>
                <dd className="flex shrink-0 items-center gap-1">
                  {s.keys.map((k) => (
                    <kbd key={k} className="rounded border border-border/70 bg-muted px-1.5 py-0.5 font-mono text-2xs text-ink">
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

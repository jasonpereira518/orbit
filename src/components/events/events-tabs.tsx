"use client";

/**
 * Upcoming | Past | Recommended on the events page.
 *
 * All lists are rendered on the server and arrive together; this only chooses which one
 * shows. Switching is therefore instant and needs no round trip, and the inactive panel keeps
 * its place rather than being thrown away. The choice is kept in `?tab=`, so a reload, or
 * Back from an event, opens the same list.
 */
import { tourAnchor } from "@/lib/tour/tour-anchors";
import { useId, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Sparkles } from "lucide-react";
import { SegmentedTabs, replaceSearchParam } from "@/components/ui/segmented-control";

type TabKey = "upcoming" | "past" | "recommended";

export function EventsTabs({
  upcomingCount,
  pastCount,
  recommendedCount = 0,
  upcoming,
  past,
  recommended,
}: {
  upcomingCount: number;
  pastCount: number;
  recommendedCount?: number;
  upcoming: React.ReactNode;
  past: React.ReactNode;
  recommended?: React.ReactNode;
}) {
  const asked = useSearchParams()?.get("tab");
  const [tab, setTab] = useState<TabKey>(() =>
    asked === "upcoming" || asked === "past" || (asked === "recommended" && recommended)
      ? asked
      : upcomingCount > 0 || pastCount === 0
        ? "upcoming"
        : "past"
  );
  const id = useId();

  const tabs: { key: TabKey; label: string; count?: number; icon?: boolean }[] = [
    { key: "upcoming", label: "Upcoming", count: upcomingCount },
    { key: "past", label: "Past", count: pastCount },
    ...(recommended
      ? [{ key: "recommended" as const, label: "Recommended", count: recommendedCount, icon: true }]
      : []),
  ];

  return (
    <div className="space-y-4">
      <SegmentedTabs
        label="Events"
        value={tab}
        onChange={(next) => {
          setTab(next);
          replaceSearchParam("tab", next);
        }}
        tabs={tabs.map((t) => ({
          key: t.key,
          label: t.label,
          count: t.count,
          icon: t.icon ? <Sparkles className="relative size-3.5 text-gold" aria-hidden /> : undefined,
          id: `${id}-tab-${t.key}`,
          controls: `${id}-panel-${t.key}`,
          attrs: t.key === "past" ? tourAnchor("events.past") : undefined,
        }))}
      />

      {tabs.map((t) => (
        <div
          key={t.key}
          role="tabpanel"
          id={`${id}-panel-${t.key}`}
          aria-labelledby={`${id}-tab-${t.key}`}
          hidden={tab !== t.key}
        >
          {t.key === "upcoming" ? upcoming : t.key === "past" ? past : recommended}
        </div>
      ))}
    </div>
  );
}

import { CardHead, DashCard, MoreLink } from "@/components/dashboard/section";
import { ABSOLUTE_TIER_CUTOFFS } from "@/lib/closeness";
import type { NetworkMetrics } from "@/lib/network-metrics";
import { cn } from "@/lib/utils";

/**
 * Labels here are deliberately NOT "Inner / Mid / Outer".
 *
 * A contact's orbit badge is its rank inside your network: the top slice is Inner however
 * warm or cold the whole network is. This card counts by absolute score instead (see
 * `network-metrics.ts`), which is the more useful measure: it moves when relationships warm
 * up. Sharing the badge's words made the product contradict itself: three people badged
 * INNER ORBIT on /contacts while this card read "Inner 0".
 */
const TIERS = [
  { key: "inner", label: "close", color: "bg-tie-close" },
  { key: "mid", label: "warm", color: "bg-tie-warm" },
  { key: "outer", label: "cool", color: "bg-tie-cool" },
] as const;

const LINKS = [
  { key: "none", label: "No links" },
  { key: "oneToTwo", label: "1 or 2 links" },
  { key: "threePlus", label: "3 or more" },
] as const;

const percent = (n: number) => Math.round(n * 100);

export function NetworkDepthChart({ metrics }: { metrics: NetworkMetrics }) {
  const { tierCounts, totalContacts, totalPeerEdges, degreeBuckets, metricsSampleSize } = metrics;
  // Links compare every pair, so past a few hundred contacts they are counted among the
  // closest ones only. Say so: the closeness bar above still covers everyone.
  const sampled = metricsSampleSize > 0 && metricsSampleSize < totalContacts;
  const linked = degreeBuckets.none + degreeBuckets.oneToTwo + degreeBuckets.threePlus || 1;
  const { inner, mid } = ABSOLUTE_TIER_CUTOFFS;

  return (
    <DashCard className="flex flex-col justify-between gap-6">
      <div>
        <CardHead title="How close people are">
          <MoreLink href="/contacts?sort=closeness">See who</MoreLink>
        </CardHead>
        <ul className="flex gap-1.5 pt-1">
          {TIERS.map((t) => (
            // `flex-grow` by count, so the bar is honest; the floor keeps a small group's label readable.
            <li key={t.key} className="flex min-w-16 basis-0 flex-col gap-2" style={{ flexGrow: tierCounts[t.key] }}>
              <span aria-hidden className={cn("h-2.5 rounded-full", tierCounts[t.key] ? t.color : "bg-muted")} />
              <span className="type-support whitespace-nowrap">
                <span className="font-semibold text-ink tabular-nums">{tierCounts[t.key].toLocaleString()}</span> {t.label}
              </span>
            </li>
          ))}
        </ul>
        <p className="type-meta pt-2">
          Close is a score of {percent(inner)}% or more, warm is {percent(mid)}% to {percent(inner) - 1}%.
        </p>
      </div>
      <div>
        <CardHead title="How people connect to each other">
          <span className="type-support tabular-nums">
            {totalPeerEdges.toLocaleString()} {totalPeerEdges === 1 ? "link" : "links"}
          </span>
        </CardHead>
        <ul className="space-y-2.5 pt-1">
          {LINKS.map(({ key, label }) => (
            <li key={key} className="grid grid-cols-[5.25rem_minmax(0,1fr)_2rem] items-center gap-3">
              <span className="type-support">{label}</span>
              <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
                <span
                  className="block h-full rounded-full bg-tie-cool"
                  style={{ width: `${degreeBuckets[key] ? Math.max(3, (degreeBuckets[key] / linked) * 100) : 0}%` }}
                />
              </span>
              <span className="text-right text-sm font-medium tabular-nums">{degreeBuckets[key]}</span>
            </li>
          ))}
        </ul>
        <p className="type-meta pt-2.5">
          A shared company, school, tag or mention counts as a link
          {sampled ? `, counted among your closest ${metricsSampleSize.toLocaleString()}` : ""}.
        </p>
      </div>
    </DashCard>
  );
}

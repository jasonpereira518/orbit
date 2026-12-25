import { ChevronDown } from "lucide-react";
import type { NetworkStats } from "@/lib/network-stats";

/** Your orbit in numbers: one line until it is opened, then all of them across the page. */
export function OrbitNumbers({ stats }: { stats: NetworkStats }) {
  return (
    <details className="group panel min-w-0 lg:open:col-span-2">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-2xl px-4 py-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:px-6 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="type-row block">Your orbit in numbers</span>
          <span className="type-support block">{stats.subheadline}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-sm font-medium text-primary">
          <span className="group-open:hidden">See your numbers</span>
          <span className="hidden group-open:inline">Hide them</span>
          <ChevronDown aria-hidden className="size-4 transition-transform duration-base ease-house group-open:rotate-180 motion-reduce:transition-none" />
        </span>
      </summary>
      <dl className="mx-4 grid grid-cols-2 gap-x-6 gap-y-5 border-t border-border/70 py-5 sm:mx-6 sm:grid-cols-3 lg:grid-cols-4">
        {stats.items.map((item) => (
          <div key={item.label} className="flex flex-col">
            <dt className="type-support">{item.label}</dt>
            <dd className="order-first font-heading text-2xl leading-8 text-ink tabular-nums">
              {item.empty ? "None yet" : `${item.value.toLocaleString()}${item.suffix ?? ""}`}
            </dd>
            {item.detail && !item.empty && <dd className="type-meta">{item.detail}</dd>}
          </div>
        ))}
      </dl>
    </details>
  );
}

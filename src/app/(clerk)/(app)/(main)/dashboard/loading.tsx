import { DashboardHeader } from "@/components/dashboard/dashboard-header";
import { DashboardCardSkeleton } from "@/components/loading/page-skeletons";

/**
 * The route-level fallback, shown on a client navigation into /dashboard before the page's
 * own streamed shell takes over. Same shape as `page.tsx` — the Today list beside the
 * network and goals column — so the handoff moves nothing in the default case. It cannot
 * know which cards an account has hidden, and does not try.
 */
export default function DashboardLoading() {
  return (
    <div className="space-y-6">
      <DashboardHeader />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <DashboardCardSkeleton className="h-96" />
        <div className="space-y-6">
          <DashboardCardSkeleton className="h-64" />
          <DashboardCardSkeleton className="h-40" />
        </div>
      </div>
    </div>
  );
}

import { NightBand, NightBandWaiting } from "@/components/dashboard/night-band";
import { QuickActions } from "@/components/dashboard/quick-actions";
import { DashboardBodySkeleton } from "@/components/loading/page-skeletons";

/**
 * Shown on a client navigation into /dashboard until the page's own shell takes over. The same
 * band, buttons and skeleton that shell draws, in the same spacing, so the handoff moves nothing.
 */
export default function DashboardLoading() {
  return (
    <div className="space-y-7 sm:space-y-9">
      <div className="space-y-3 sm:space-y-4">
        <NightBand>
          <NightBandWaiting />
        </NightBand>
        <QuickActions />
      </div>
      <DashboardBodySkeleton />
    </div>
  );
}

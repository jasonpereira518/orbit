import { ArrowRight } from "lucide-react";
import { MORE_LINK } from "@/components/dashboard/section";
import { WarpLink } from "@/components/warp/warp-link";
import { planCopy } from "@/lib/plan-copy";
import { FREE_CONTACT_LIMIT, PLAN_LABELS, type Plan } from "@/lib/plans/plan-config";

/** Which plan the account is on, in one line at the foot of the dashboard. */
export function PlanLaunchCard({
  plan,
  freeContactLimit = FREE_CONTACT_LIMIT,
}: {
  plan: Plan;
  /** The Free Plan's contact limit under the effective plan table (null = none). */
  freeContactLimit?: number | null;
}) {
  const free = plan === "free";
  return (
    <section className="panel flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-4 sm:px-6">
      <div className="min-w-0">
        <h3 className="type-row">{free ? "Free plan" : PLAN_LABELS[plan]}</h3>
        <p className="type-support">
          {!free
            ? planCopy(plan).tagline
            : freeContactLimit === null
              ? "Orbit is on us."
              : `Your first ${freeContactLimit.toLocaleString()} contacts are on us.`}
        </p>
      </div>
      <WarpLink href="/pricing" className={MORE_LINK}>
        {free ? "Compare plans" : "See all plans"}
        <ArrowRight aria-hidden className="size-4" />
      </WarpLink>
    </section>
  );
}

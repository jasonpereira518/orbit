import { pageVisibilityGate } from "@/components/coming-soon/page-gate";
import { RecruiterLogForm } from "@/components/recruiters/recruiter-log-form";
import { requireUserId } from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { RecruitersLocked } from "@/components/locked-feature";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { RenderStamp } from "@/components/layout/render-stamp";
import { PageHeader } from "@/components/layout/page-header";

export const metadata = { title: "Log recruiter" };

export default async function NewRecruiterPage() {
  const gate = await pageVisibilityGate("page.recruiters");
  if (gate) return gate;

  const { canUseRecruiters } = await getEntitlements(await requireUserId());
  if (!canUseRecruiters) return <RecruitersLocked config={await getEffectivePlanConfig()} />;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <RenderStamp />
      <PageHeader
        back={{ fallbackHref: "/recruiters", label: "Recruiters" }}
        title="Log recruiter"
        description="Adds them to the shared directory. Your notes and rating stay private."
      />
      <div className="rounded-2xl border border-border/70 bg-card p-5">
        <RecruiterLogForm />
      </div>
    </div>
  );
}

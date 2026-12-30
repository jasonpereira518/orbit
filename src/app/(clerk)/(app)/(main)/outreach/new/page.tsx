import { OutreachWizard } from "@/components/outreach/outreach-wizard";
import { requireUserId } from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { pageVisibilityGate } from "@/components/coming-soon/page-gate";
import { OutreachLocked } from "@/components/locked-feature";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { PageHeader } from "@/components/layout/page-header";
import { RenderStamp } from "@/components/layout/render-stamp";

export const metadata = { title: "New campaign" };

export default async function NewOutreachPage() {
  // See `OutreachPage` for why this comes before the paywall, and `pageVisibilityGate`'s
  // doc comment for why the layout-level check alone is not enough.
  const gate = await pageVisibilityGate("page.outreach");
  if (gate) return gate;

  const { canUseOutreach } = await getEntitlements(await requireUserId());
  if (!canUseOutreach) return <OutreachLocked config={await getEffectivePlanConfig()} />;

  return (
    <div className="space-y-6">
      <RenderStamp />
      <PageHeader
        back={{ fallbackHref: "/outreach", label: "Outreach" }}
        title="New campaign"
        description="Reach alumni, recruiters, engineers and business leaders for coffee chats, internships and referrals."
      />
      <OutreachWizard />
    </div>
  );
}

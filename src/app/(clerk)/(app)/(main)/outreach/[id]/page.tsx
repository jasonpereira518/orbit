import Link from "next/link";
import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { Plus } from "lucide-react";
import { getCampaign } from "@/actions/outreach";
import { requireUserId } from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { isUuid } from "@/lib/ids";
import { pageVisibilityGate } from "@/components/coming-soon/page-gate";
import { OutreachLocked } from "@/components/locked-feature";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { reportUnlessQuiet } from "@/lib/report-error";
import { CampaignEditor } from "@/components/outreach/campaign-editor";
import { CampaignWorkspace } from "@/components/outreach/campaign-workspace";
import { buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatReplyRate } from "@/lib/outreach-metrics";
import { REPLY_CTA_LABELS } from "@/lib/outreach-types";
import { PageHeader } from "@/components/layout/page-header";
import { RenderStamp } from "@/components/layout/render-stamp";

const CHANNEL_LABEL: Record<string, string> = { email: "Email", linkedin: "LinkedIn", sms: "SMS" };

/** Request-memoized so `generateMetadata` and the page share one read. */
const loadCampaign = cache((id: string) => getCampaign(id));

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const campaign = await loadCampaign(id).catch(() => null);
  return { title: campaign?.name || "Campaign" };
}

export default async function OutreachCampaignPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  // See `OutreachPage` for why this comes before the paywall, and `pageVisibilityGate`'s
  // doc comment for why the layout-level check alone is not enough.
  const gate = await pageVisibilityGate("page.outreach");
  if (gate) return gate;

  const { id } = await params;
  const userId = await requireUserId();
  const { canUseOutreach } = await getEntitlements(userId);
  if (!canUseOutreach) return <OutreachLocked config={await getEffectivePlanConfig()} />;

  // A mistyped link. Stopped here, so the read below only fails when something broke.
  if (!isUuid(id)) notFound();
  let campaign;
  try {
    campaign = await loadCampaign(id);
  } catch (err) {
    // The page for a campaign that isn't there is what anyone sees, so say when it is there.
    reportUnlessQuiet(err, { where: "page.campaign", userId });
    notFound();
  }

  const editorCampaign = {
    id: campaign.id,
    name: campaign.name,
    audienceQuery: campaign.audienceQuery,
    messageIntent: campaign.messageIntent,
    tone: campaign.tone,
    defaultChannel: campaign.defaultChannel,
    status: campaign.status,
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <RenderStamp />
      <PageHeader
        back={{ fallbackHref: "/outreach", label: "Outreach" }}
        title={campaign.name}
        description={campaign.audienceQuery}
        actions={
          <>
            <CampaignEditor campaign={editorCampaign} />
            <Link href="/outreach/new" className={buttonVariants()}>
              <Plus aria-hidden />
              New campaign
            </Link>
          </>
        }
      >
        <div className="mt-2 flex flex-wrap gap-2">
          <Badge variant="outline" className="capitalize">{campaign.status}</Badge>
          <Badge variant="outline">{CHANNEL_LABEL[campaign.defaultChannel || "email"] ?? campaign.defaultChannel}</Badge>
          <Badge variant="outline" className="capitalize">{campaign.tone || "professional"}</Badge>
          {campaign.replyCta && (
            <Badge variant="outline">{REPLY_CTA_LABELS[campaign.replyCta as keyof typeof REPLY_CTA_LABELS] ?? campaign.replyCta}</Badge>
          )}
          {campaign.lastSearchSource === "demo" && <Badge variant="outline">Demo search</Badge>}
          <Badge variant="outline">Reply rate {formatReplyRate(campaign.metrics.successfulReplyRate)}</Badge>
        </div>
      </PageHeader>

      <CampaignWorkspace
        campaign={{
          ...campaign,
          sequenceSteps: (campaign.sequenceSteps ?? []),
        }}
      />
    </div>
  );
}

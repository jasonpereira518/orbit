import { pageVisibilityGate } from "@/components/coming-soon/page-gate";
import {
  getGmailConnectionStatus,
  getGmailSendIdentity,
} from "@/actions/gmail";
import {
  getRecruiterSendQuota,
  listRecruiterDrafts,
} from "@/actions/recruiter-messages";
import { RECRUITER_INTENT_OPTIONS } from "@/lib/recruiter-message-types";
import { listMyRecruiters } from "@/actions/recruiters";
import { requireUserId } from "@/lib/auth";
import { getEntitlements } from "@/lib/entitlements";
import { availableOn } from "@/lib/plans/plan-config";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { LockedFeature } from "@/components/locked-feature";
import { ComposeWorkspace } from "@/components/recruiters/compose-workspace";
import { RenderStamp } from "@/components/layout/render-stamp";
import { PageHeader } from "@/components/layout/page-header";

export const metadata = { title: "Compose · Recruiters" };

export default async function RecruiterComposePage() {
  const gate = await pageVisibilityGate("page.recruiters");
  if (gate) return gate;

  const { canUseRecruiters } = await getEntitlements(await requireUserId());
  if (!canUseRecruiters) {
    const config = await getEffectivePlanConfig();
    return (
      <LockedFeature
        feature="recruiters"
        config={config}
        title="Recruiter outreach"
        description="Draft and send emails to the recruiters you already know, written from your actual history with them."
        highlights={[
          "Pick an intent — a chat, a referral, upcoming roles, interview prep",
          "Drafts are written from your own conversation history",
          "Review every message before anything sends",
          "Sends from your Gmail, threaded into the original conversation",
        ]}
        note={`Included in ${availableOn("recruiters", config)}.`}
      />
    );
  }

  const [mine, drafts, quota, gmail, identity] = await Promise.all([
    listMyRecruiters(),
    listRecruiterDrafts(),
    getRecruiterSendQuota(),
    getGmailConnectionStatus(),
    getGmailSendIdentity(),
  ]);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <RenderStamp />
      <PageHeader
        back={{ fallbackHref: "/recruiters", label: "Recruiters" }}
        title="Compose"
        description="Draft emails to recruiters you’ve logged, then review and send them from your own Gmail."
      />

      <ComposeWorkspace
        recruiters={mine.map((r) => ({
          id: r.id,
          fullName: r.fullName,
          firm: r.firm,
          email: r.email,
          hasHistory: Boolean(r.myLink?.aiSummary),
        }))}
        initialDrafts={drafts}
        intents={[...RECRUITER_INTENT_OPTIONS]}
        quota={quota}
        canSend={gmail.canSend}
        identity={identity}
      />
    </div>
  );
}

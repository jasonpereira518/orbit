"use client";

import { RefreshBrief } from "@/components/contacts/contact-brief-card";
import { ProfileSection } from "@/components/contacts/profile-section";
import { FreshText } from "@/components/motion/fresh-text";
import { TOAST_COPY } from "@/lib/toast-copy";

/** Who someone is, in a paragraph Orbit writes from what you have on them. */
export function ContactAbout({
  contactId,
  first,
  aiSummary,
  industry,
}: {
  contactId: string;
  first: string;
  aiSummary: string | null;
  industry: string | null;
}) {
  return (
    <ProfileSection
      title={`About ${first}`}
      action={
        <RefreshBrief
          contactId={contactId}
          label={aiSummary ? `Refresh about ${first}` : `Write about ${first}`}
          done="Summary updated"
          failed={TOAST_COPY.summaryFailed}
        />
      }
      className="fresh-scope"
    >
      {aiSummary?.trim() ? (
        <FreshText text={aiSummary} className="max-w-prose text-base/6.5" />
      ) : (
        <p className="max-w-prose text-base text-muted-foreground">
          No summary yet. Add how you met or log an interaction, then generate one.
        </p>
      )}
      {industry?.trim() ? <p className="type-support mt-2.5">Industry: {industry}</p> : null}
    </ProfileSection>
  );
}

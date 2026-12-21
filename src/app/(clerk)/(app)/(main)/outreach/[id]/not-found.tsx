import { InAppNotFound } from "@/components/layout/in-app-not-found";

export default function CampaignNotFound() {
  return (
    <InAppNotFound
      title="We couldn’t find that campaign"
      body="It may have been deleted, or the link may be out of date."
      back={{ href: "/outreach", label: "Outreach" }}
    />
  );
}

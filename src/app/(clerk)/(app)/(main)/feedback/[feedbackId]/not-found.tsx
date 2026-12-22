import { InAppNotFound } from "@/components/layout/in-app-not-found";

export default function FeedbackNotFound() {
  return (
    <InAppNotFound
      title="We couldn’t find that conversation"
      body="It may have been deleted, or the link may be out of date."
      back={{ href: "/settings#your-feedback", label: "your feedback" }}
    />
  );
}

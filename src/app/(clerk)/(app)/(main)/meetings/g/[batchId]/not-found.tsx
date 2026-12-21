import { InAppNotFound } from "@/components/layout/in-app-not-found";

export default function GranolaMeetingNotFound() {
  return (
    <InAppNotFound
      title="We couldn’t find that meeting"
      body="It may have been deleted, or the link may be out of date."
      back={{ href: "/meetings", label: "Meetings" }}
    />
  );
}

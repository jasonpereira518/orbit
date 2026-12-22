import { InAppNotFound } from "@/components/layout/in-app-not-found";

export default function EventNotFound() {
  return (
    <InAppNotFound
      title="We couldn’t find that event"
      body="It may have been deleted, or the link may be out of date."
      back={{ href: "/events", label: "Events" }}
    />
  );
}

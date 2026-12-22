import { InAppNotFound } from "@/components/layout/in-app-not-found";

export default function CaptureNotFound() {
  return (
    <InAppNotFound
      title="We couldn’t find that capture"
      body="It may have been deleted, or the link may be out of date."
      back={{ href: "/capture", label: "Capture" }}
    />
  );
}

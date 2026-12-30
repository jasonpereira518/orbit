import { InAppNotFound } from "@/components/layout/in-app-not-found";

export default function RecruiterNotFound() {
  return (
    <InAppNotFound
      title="We couldn’t find that recruiter"
      body="It may have been deleted, or the link may be out of date."
      back={{ href: "/recruiters", label: "Recruiters" }}
    />
  );
}

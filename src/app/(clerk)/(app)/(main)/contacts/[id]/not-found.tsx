import { InAppNotFound } from "@/components/layout/in-app-not-found";

/** A contact link that leads nowhere: a mistyped or cut-off address, or someone since deleted. */
export default function ContactNotFound() {
  return (
    <InAppNotFound
      title="We couldn’t find that person"
      body="They may have been merged or deleted."
      back={{ href: "/contacts", label: "Contacts" }}
    />
  );
}

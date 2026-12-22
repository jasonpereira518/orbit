import { PageHeader } from "@/components/layout/page-header";
import { RememberBackHref } from "@/components/layout/back-link";

/**
 * Static events header, rendered by BOTH page.tsx and loading.tsx so client navigation shows
 * identical pixels before and after data arrives. Must not fetch.
 */
export function EventsHeader() {
  return (
    <>
      {/* So an event's back link can return to this list. */}
      <RememberBackHref />
      <PageHeader className="reveal-mount" title="Events" description="Conferences, meetups and parties you went to — and the people you met there." />
    </>
  );
}

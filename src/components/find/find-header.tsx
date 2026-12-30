import { PageHeader } from "@/components/layout/page-header";

/**
 * Static Find people header, rendered by BOTH page.tsx and loading.tsx so client navigation
 * shows identical pixels before and after data arrives. Must not fetch.
 */
export function FindHeader() {
  return (
    <PageHeader className="reveal-mount" title="Find people" description="Research someone outside your network from the public web, then save them to Orbit." />
  );
}

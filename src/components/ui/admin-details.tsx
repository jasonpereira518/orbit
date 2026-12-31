"use client";

import { lazy, Suspense, type ComponentProps } from "react";
import { useAdminViewer } from "@/lib/admin-viewer";

type Details = typeof import("@/components/admin/error-details").ErrorDetails;

// Only an admin downloads it. If it doesn't come, the error is what everyone else sees.
const ErrorDetails = lazy(() =>
  import("@/components/admin/error-details").then(
    (m) => ({ default: m.ErrorDetails }),
    () => ({ default: (() => null) as unknown as Details }),
  ),
);

/**
 * The Details line under an error, which only an admin has. Every error is drawn with this, on
 * every page, so what the line does is in `components/admin/error-details.tsx`.
 */
export function AdminDetails({
  admin = false,
  className,
  ...error
}: ComponentProps<Details> & {
  /** The server said so with the failure, on a page where nothing else knows who is looking. */
  admin?: boolean;
  className: string;
}) {
  const viewer = useAdminViewer();
  if (!viewer && !admin) return null;
  return (
    <Suspense>
      {/* Pop-ups sit in a live region, and an error is read out without this. */}
      <div data-slot="error-details" aria-live="off" className={`flex min-h-0 flex-col empty:hidden ${className}`}>
        <ErrorDetails {...error} />
      </div>
    </Suspense>
  );
}

"use client";

import { ErrorFallback } from "@/components/error-fallback";

export default function GroupError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <ErrorFallback
      error={error}
      retry={retry}
      where="boundary.app"
      home={{ href: "/dashboard", label: "Go to dashboard" }}
      reassure
    />
  );
}

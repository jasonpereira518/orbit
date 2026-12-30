"use client";

import { ErrorFallback } from "@/components/error-fallback";

export default function GroupError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  return (
    <div className="w-full max-w-lg rounded-xl border border-border bg-card">
      <ErrorFallback
        error={error}
        retry={unstable_retry}
        where="boundary.auth"
        home={{ href: "/sign-in", label: "Back to sign in" }}
      />
    </div>
  );
}

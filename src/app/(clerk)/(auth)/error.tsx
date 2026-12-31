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
    <div className="w-full max-w-lg rounded-xl border border-border bg-card">
      <ErrorFallback
        error={error}
        retry={retry}
        where="boundary.auth"
        home={{ href: "/sign-in", label: "Back to sign in" }}
      />
    </div>
  );
}

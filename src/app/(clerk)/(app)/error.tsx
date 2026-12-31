"use client";

import { useMeetingFlow } from "@/components/capture/meeting-session";
import { ErrorFallback } from "@/components/error-fallback";
import { useVoiceDock } from "@/lib/voice/dock-store";

export default function GroupError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  // Trying again can load the whole page anew, which would end either of these.
  const meeting = useMeetingFlow()?.busy ?? false;
  const call = useVoiceDock().call !== null;

  return (
    <ErrorFallback
      error={error}
      retry={retry}
      where="boundary.app"
      home={{ href: "/dashboard", label: "Go to dashboard" }}
      reassure
      busy={meeting || call}
    />
  );
}

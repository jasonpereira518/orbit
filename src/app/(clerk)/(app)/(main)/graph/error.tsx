"use client";

import { useMeetingFlow } from "@/components/capture/meeting-session";
import { ErrorFallback } from "@/components/error-fallback";
import { resetConstellationModules } from "@/components/graph/constellation-modules";
import { useVoiceDock } from "@/lib/voice/dock-store";

/**
 * The constellation's own error boundary, so its retry can do what the group's cannot.
 *
 * The chart's code chunks remember a failed download (see `constellation-modules.ts`); retrying
 * the route alone re-rendered into the same stored error, and "Try again" never recovered. The
 * modules are reset first so the retry actually asks for the chunks again.
 */
export default function GraphError({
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
      where="boundary.graph"
      retry={() => {
        resetConstellationModules();
        retry();
      }}
      home={{ href: "/dashboard", label: "Go to dashboard" }}
      reassure
      busy={meeting || call}
    />
  );
}

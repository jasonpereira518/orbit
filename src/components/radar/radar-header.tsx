import { Radar } from "lucide-react";

/**
 * Static Radar header, rendered by BOTH page.tsx and loading.tsx so client navigation shows
 * identical pixels before and after data arrives. Must not fetch.
 */
export function RadarHeader() {
  return (
    <div className="reveal-mount">
      <p className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-primary uppercase">
        <Radar className="size-3.5" aria-hidden />
        Weekly briefing
      </p>
      <h1 className="mt-1 font-[family-name:var(--font-display)] text-3xl leading-[1.08] tracking-[-0.025em] text-ink sm:text-4xl">
        Radar
      </h1>
      <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">
        Who to reach out to this week, and why. Orbit checks your network every night.
      </p>
    </div>
  );
}

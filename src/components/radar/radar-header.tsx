/**
 * Static Radar header, rendered by BOTH page.tsx and loading.tsx so client navigation shows
 * identical pixels before and after data arrives. Matches `DashboardHeader` typography and
 * rhythm. Must not fetch.
 */
export function RadarHeader() {
  return (
    <header className="reveal-mount space-y-1.5">
      <p className="text-sm font-medium text-ink">Weekly briefing</p>
      <h1 className="font-[family-name:var(--font-display)] text-4xl tracking-tight text-ink">
        Radar
      </h1>
      <p className="max-w-xl text-sm text-muted-foreground sm:text-base">
        Who to reach out to this week, and why. Orbit checks your network every night.
      </p>
    </header>
  );
}

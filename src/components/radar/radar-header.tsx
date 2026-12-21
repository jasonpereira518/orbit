const KBD =
  "mx-0.5 inline-flex items-center rounded-md bg-muted px-1.5 py-[3px] align-baseline font-sans text-2xs font-medium leading-none text-ink/75";

/**
 * Static Radar header, rendered by BOTH page.tsx and loading.tsx so client navigation shows
 * identical pixels before and after data arrives. Matches `DashboardHeader` typography and
 * rhythm. Must not fetch.
 */
export function RadarHeader() {
  return (
    <header className="reveal-mount space-y-2">
      <p className="text-sm font-medium text-ink">Weekly briefing</p>
      <h1 className="font-[family-name:var(--font-display)] text-4xl tracking-tight text-ink">
        Radar
      </h1>
      <p className="max-w-xl text-muted-foreground">
        Who to reach out to this week, and why. Orbit checks your network every night.
        <span className="hidden [@media(hover:hover)]:inline">
          {" "}
          Press <kbd className={KBD}>j</kbd> / <kbd className={KBD}>k</kbd> to step through Focus.
        </span>
      </p>
    </header>
  );
}

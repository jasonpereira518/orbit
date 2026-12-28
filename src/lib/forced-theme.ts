/** Pages that ignore the person's own theme, and the one each is always drawn in. */
const FORCED: ReadonlyArray<readonly [prefix: string, theme: "light" | "dark"]> = [
  // The operator console is always light.
  ["/admin", "light"],
  // Sign-in and sign-up are part of the night sky (docs/brand.md, "First impressions").
  ["/sign-in", "dark"],
  ["/sign-up", "dark"],
];

/** The theme a path is always drawn in, or nothing when the person's own theme applies. */
export function forcedThemeFor(pathname: string | null): "light" | "dark" | undefined {
  if (!pathname) return undefined;
  return FORCED.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))?.[1];
}

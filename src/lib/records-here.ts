/**
 * Whether what happens on this deployment belongs in the tables Jason reads: page views, and the
 * errors people were shown.
 *
 * PREVIEWS NEVER RECORD. A preview that shares production's database (the guard in
 * `env.ts` is unarmed without PRODUCTION_DB_HOST) would otherwise write reviewers' clicks
 * into the real numbers. `next dev` records only into local PGlite: with `.env.local`
 * pointing DATABASE_URL at Neon, a developer's StrictMode double-mounts landed there too.
 * Anything else — production, `next start`, the smoke suite — records as before.
 */
export function recordsHere(env = process.env): boolean {
  if (env.VERCEL_ENV && env.VERCEL_ENV !== "production") return false;
  if (env.NODE_ENV === "development" && env.DATABASE_URL?.trim()) return false;
  return true;
}

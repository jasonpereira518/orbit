const rawAppUrl = import.meta.env.VITE_ORBIT_APP_URL ?? "http://localhost:3000";

export const APP_URL = rawAppUrl.replace(/\/$/, "");
export const API_BASE = `${APP_URL}/api/extension`;
export const CLERK_PUBLISHABLE_KEY =
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ?? "";

/**
 * The address whose cookie holds the session the panel shares. With a live key Clerk keeps it
 * at its own Frontend API, and in development at the app's.
 */
export const CLERK_SYNC_HOST = CLERK_PUBLISHABLE_KEY.startsWith("pk_live_")
  ? import.meta.env.VITE_CLERK_FRONTEND_API
  : APP_URL;

/**
 * Local-dev only. Lets the panel talk to a dev server that has no Clerk
 * session; the server ignores it unless NODE_ENV=development. Gated on DEV
 * here too, so a production bundle cannot carry the secret even when a dev
 * .env/.env.local sits next to .env.production at build time.
 */
export const DEV_SECRET = import.meta.env.DEV
  ? (import.meta.env.VITE_ORBIT_DEV_SECRET ?? "")
  : "";

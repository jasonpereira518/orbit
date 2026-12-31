import { requireAuthenticatedUser, requireUserId } from "@/lib/auth";
import { entitlementsFromSettings, requireEntitlement, type DeniableFeature } from "@/lib/entitlements";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { requirePlanForSurface, requireReleasedSurface, requireVisibleSurface } from "@/lib/surface-visibility";

/**
 * Auth plus "this account's plan has `feature`", from the one row the auth gate reads: in a
 * Server Action `cache()` is a pass-through, so `requireEntitlement` would read it again.
 *
 * The row in hand can only say yes. Anything else goes to `requireEntitlement`, which still makes
 * every refusal: its own read of the plan, the gate event, the wording, the `PaywallError`.
 */
async function requireUserWithFeature(feature: DeniableFeature, route: string): Promise<string> {
  const { userId, settings } = await requireAuthenticatedUser();
  const { features } = entitlementsFromSettings(userId, settings, await getEffectivePlanConfig());
  if (features[feature] !== true) await requireEntitlement(userId, feature, { route });
  return userId;
}

/**
 * Auth + plan + surface visibility in one call, so gated server actions keep the same
 * one-line preamble the ungated ones have (`const userId = await requireUserId()`).
 *
 * Server Functions are reachable by direct POST, not only through Orbit's own UI, so these
 * — not the hidden nav items — are the real boundary for both the paywall and for a
 * surface an operator has switched off.
 *
 * WHICH ACTION MODULES ARE GATED ON A SURFACE, AND WHY NOT THE REST.
 *
 * Only modules whose every export belongs to exactly one hideable page are gated:
 * knowledge, graph, chat, recruiters, meetings (`page.capture`, via `requireMeetingsUser` —
 * note this is `meetings.ts`, not `capture.ts` itself; see below) use the visibility-only
 * guard (hidden refuses). Radar, events and outreach ship closed, so their actions use
 * `requireUserForReleasedSurface` / `requireReleasedSurface`, which refuse a coming-soon
 * page as well as a hidden one.
 * The rest were examined and deliberately left alone, because their actions are
 * load-bearing for surfaces that stay visible:
 *
 *   - `reminders.ts` — `fetchDashboard` builds the dashboard, and `listNotificationPanel`
 *     / `listDueNotificationItems` feed the notification bell that sits in the shell on
 *     every route. Gating the module on `page.reminders` would take out both.
 *   - `imports.ts` — `import-job-runner.ts` drives job continuation from the background
 *     watcher mounted in `AppShell`, so a running import would stall the moment the
 *     Imports page was hidden.
 *   - `capture.ts` — reached through `BulkNotesPanel`, which onboarding’s quick setup uses.
 *     A hidden Capture page would break first-run for new accounts. `meetings.ts` is a
 *     separate module that also serves the Capture page and IS gated on `page.capture`:
 *     unlike notes/voice/scan capture, a meeting is a paid feature with a per-minute
 *     transcription bill (see `requireMeetingsUser`), so hiding Capture must take meeting
 *     recording down with it even though the rest of Capture stays reachable.
 *   - `suggested-reminders.ts` — the notification panel calls it.
 *
 * That asymmetry is fine, and is the difference between this and the paywall. The paywall
 * protects something a user has not paid for; hiding takes a surface off the product for
 * everyone. The user's own data is not at stake either way, so the boundary that matters
 * is the route — which `(app)/(main)/layout.tsx` closes for every page unconditionally.
 *
 * A TIER LOCK on those pages is a paywall, though, so it does close their actions:
 * `requirePageUser` checks the tier rule ONLY (`requirePlanForSurface`), never hidden or
 * coming soon, and only on the actions that start new use — creating, editing, importing,
 * capturing. Everything listed above stays open: reads (the dashboard, the bell, the import
 * watcher), deletes and undo (a user's own data), and every path while an account is in
 * first-run setup (onboarding, quick setup, the tour — see `surfaceTierLock`). Contact
 * creation is also refused in `createContactForUser` itself, the path MCP, the REST API, the
 * extension, imports and capture all share.
 */
export async function requireOutreachUser(route = "action.outreach") {
  const userId = await requireUserWithFeature("outreach", route);
  await requireReleasedSurface(userId, "page.outreach");
  return userId;
}

export async function requireRecruitersUser(route = "action.recruiters") {
  const userId = await requireUserWithFeature("recruiters", route);
  await requireVisibleSurface(userId, "page.recruiters");
  return userId;
}

export async function requireSyncUser(route = "action.sync") {
  return requireUserWithFeature("sync", route);
}

/** Meetings has its own page (`/meetings`) now: hiding or tier-locking it takes recording down. */
export async function requireMeetingsUser(route = "action.meetings") {
  const userId = await requireUserWithFeature("meetings", route);
  await requireVisibleSurface(userId, "page.meetings");
  return userId;
}

/**
 * Auth plus "this viewer's plan may use `surfaceKey`" — tier rule only (see above), for the
 * actions of Contacts, Imports, Reminders, Capture and Meetings that start new use.
 */
export async function requirePageUser(surfaceKey: string) {
  const userId = await requireUserId();
  await requirePlanForSurface(userId, surfaceKey);
  return userId;
}

/** Auth plus "this surface is switched on", for pages with no plan gate of their own. */
export async function requireUserForSurface(surfaceKey: string) {
  const userId = await requireUserId();
  await requireVisibleSurface(userId, surfaceKey);
  return userId;
}

/** `requireUserForSurface`, but a coming-soon page refuses too: for the actions of a page that ships closed. */
export async function requireUserForReleasedSurface(surfaceKey: string) {
  const userId = await requireUserId();
  await requireReleasedSurface(userId, surfaceKey);
  return userId;
}

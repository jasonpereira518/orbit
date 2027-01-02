import { entitlementsFromSettings } from "@/lib/entitlements";
import { getEffectivePlanConfig } from "@/lib/plans/plan-rules";
import { desktopNotificationItems, loadNotificationPanel } from "@/lib/notification-panel";
import type { AccountHealthContext } from "@/lib/account-health";
import { ensureUserSettings } from "@/lib/user-settings";
import { isAdminUser } from "@/lib/admin";
import { resolveSurfaceVisibility, isViewingAsUser } from "@/lib/surface-visibility";
import { CLOUD_NOTES_SURFACE_KEY } from "@/lib/surfaces";
import type { Plan } from "@/lib/plan-limits";
import { lastUnloggedEvent, lastUnloggedMeeting, nextKnownMeeting } from "@/lib/meeting-context";
import { radarIsOn } from "@/lib/radar/run";
import { countNewRadarSuggestions } from "@/lib/radar/store";
import { radarReadyUnseen } from "@/lib/radar/unlock";

/**
 * The one periodic read every authenticated tab makes.
 *
 * Three client pollers used to run side by side — the notifications panel (120 s), the
 * desktop-notification watcher (90 s, which re-fetched the whole panel to find the due
 * items), and the plan-celebration watcher (75 s) — each its own server-action round trip,
 * four times a minute per tab in aggregate. One pulse answers all three from one request;
 * `src/lib/app-pulse-store.ts` shares the result across every component that cares.
 *
 * Plain function of `userId` so the smoke test can drive it without a session.
 *
 * `settings` is the row the action's `requireAuthenticatedUser()` already read. This runs as
 * a Server Action, where `cache()` is a pass-through, so every `ensureUserSettings` /
 * `getEntitlements` below it used to be its own read of that one row — about seven per pulse,
 * three of them one after another. With the row passed, the panel's reads and the alerts'
 * combined select are the pulse's only statements. Omitted, it is read once here.
 */

export type AppPulse = {
  panel: Awaited<ReturnType<typeof loadNotificationPanel>> & {
    /** Whether to offer the operator console in the panel footer — see listNotificationPanel. */
    canOpenAdmin: boolean;
  };
  /** Due items not yet shown as a desktop notification, in the shape the OS notification needs. */
  dueItems: Array<{ id: string; title: string; body?: string; url: string }>;
  plan: Plan;
  /**
   * The account's desktop-notification preference; null if it has never been recorded.
   * Carried here so every open tab converges on it within one pulse — see
   * `syncDesktopNotificationsPreference`.
   */
  desktopNotificationsEnabled: boolean | null;
  /** The next meeting with someone the user knows, starting within 20 minutes — the prep card. */
  nextMeeting: Awaited<ReturnType<typeof nextKnownMeeting>>;
  /** A meeting that just ended with someone known and left no note — "How did it go?". */
  unloggedMeeting: Awaited<ReturnType<typeof lastUnloggedMeeting>>;
  /** An event that ended in the last 36 hours with nobody logged — "How was it?". */
  unloggedEvent: Awaited<ReturnType<typeof lastUnloggedEvent>>;
  /** Radar suggestions created since /radar was last opened: the nav icon pulses while > 0. */
  radarNew: number;
  /** Radar can now be turned on and the person has not seen that yet: a bell row and the nav icon. */
  radarReady: boolean;
};

/** Far enough ahead that the prep card (15 minutes out) never waits a whole pulse for it. */
const NEXT_MEETING_WITHIN_MS = 20 * 60_000;

const DESKTOP_BATCH = 12;

export async function loadAppPulse(
  userId: string,
  now: Date,
  loadedSettings?: AccountHealthContext["settings"]
): Promise<AppPulse> {
  const settings = loadedSettings ?? (await ensureUserSettings(userId));
  const entitlements = entitlementsFromSettings(userId, settings, await getEffectivePlanConfig());
  // One visibility read for every gated row (what `isSurfaceLive` checks, per key).
  const visibilityPromise = resolveSurfaceVisibility(userId);
  const livePromise = visibilityPromise.then(
    ({ hidden, comingSoon }) =>
      (key: string) =>
        !hidden.has(key) && !comingSoon.has(key)
  );
  const [rawPanel, canOpenAdmin, nextMeeting, rawUnloggedMeeting, rawUnloggedEvent, live, radarNew] = await Promise.all([
    livePromise.then((live) => {
      return loadNotificationPanel(userId, now, {
        withAlerts: true,
        settings,
        entitlements,
        radar: live("page.radar"),
        cloudNotes: live(CLOUD_NOTES_SURFACE_KEY),
      });
    }),
    isAdminUser(userId) ? isViewingAsUser(userId).then((v) => !v) : Promise.resolve(false),
    // Best-effort: a calendar read must never cost the panel its pulse.
    nextKnownMeeting(userId, now, NEXT_MEETING_WITHIN_MS).catch(() => null),
    lastUnloggedMeeting(userId, now).catch(() => null),
    // Only once Events is open to this user: the card links into it.
    livePromise
      .then((live) => (live("page.events") ? lastUnloggedEvent(userId, now) : null))
      .catch(() => null),
    livePromise,
    // One count, and only for an account that has Radar on. Only someone who could open the
    // page can have turned it on, so "coming soon" (operators previewing) still counts; a
    // hidden page does not.
    visibilityPromise
      .then(({ hidden }) =>
        !hidden.has("page.radar") && radarIsOn(settings.radarEnabledAt, settings.radarPaused)
          ? countNewRadarSuggestions(userId, settings.radarOpenedAt ?? null, now)
          : 0
      )
      .catch(() => 0),
  ]);
  const eventsLive = live("page.events");
  // A meeting that IS an event is one thing to log, not two cards: the meeting card opens the
  // event's debrief, and the event card stands down.
  const unloggedMeeting = rawUnloggedMeeting && {
    ...rawUnloggedMeeting,
    debriefEventId: eventsLive ? rawUnloggedMeeting.debriefEventId : null,
  };
  const unloggedEvent =
    rawUnloggedEvent && rawUnloggedEvent.eventId !== unloggedMeeting?.debriefEventId ? rawUnloggedEvent : null;
  const panel = { ...rawPanel, canOpenAdmin };
  const notified = new Set(settings.desktopNotifiedIds ?? []);
  const dueItems = desktopNotificationItems(panel.items, now, notified, DESKTOP_BATCH);
  return {
    panel,
    dueItems,
    plan: entitlements.plan,
    desktopNotificationsEnabled: settings.desktopNotificationsEnabled ?? null,
    nextMeeting,
    unloggedMeeting,
    unloggedEvent,
    radarNew,
    // Read off the settings row already in hand, so it costs the pulse nothing.
    radarReady: live("page.radar") && radarReadyUnseen(settings),
  };
}

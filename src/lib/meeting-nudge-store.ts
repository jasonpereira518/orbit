/**
 * The calendar nudge's client state: this device's on/off, which offers were dismissed, and
 * the shared poll that keeps the upcoming list fresh. The same shape as `app-pulse-store.ts` —
 * module state, `subscribe`, `useSyncExternalStore` — and for the same reason: one poll per
 * tab however many components read it.
 *
 * Cheap by construction. The network is touched once every ten minutes at most (and not at
 * all for someone with no calendar connected or no meetings plan: the first non-`ok` answer
 * stops it for the session); the 15-second tick only compares clocks locally.
 *
 * The calendar READ is paused while the tab is hidden (each one is a live Google call from a
 * function), but the local 15-second tick is not. The case this exists for is Orbit sitting
 * in a background tab while the call is in another one: the list read when the tab was last
 * visible (refreshed again on return after 5 minutes) is what the tick works from, and a
 * hidden tab's timers slow to about one a minute, which still lands inside the
 * five-minutes-before window. That is when the desktop alert — not the in-app card, which
 * nobody is looking at — does the work. A meeting added to the calendar while the tab is
 * hidden is not seen until it is shown again.
 */

import { useSyncExternalStore } from "react";
import { createExternalStore, listen } from "@/lib/create-external-store";
import type { MeetingCandidatesResult } from "@/actions/meetings";
import { showDesktopNotification } from "@/lib/browser-notifications";
import { isIdle, onResume } from "@/lib/idle-gate";
import type { MeetingCandidate } from "@/lib/meeting-calendar";
import { nudgeKey, nudgeTiming, pickNudge } from "@/lib/meeting-nudge";

const PREF_KEY = "orbit:meeting-nudge:v1";
const DISMISSED_KEY = "orbit:meeting-nudge-dismissed:v1";
const SKIPPED_SERIES_KEY = "orbit:meeting-nudge-skipped-series:v1";
const MAX_DISMISSED = 50;

const REFRESH_MS = 10 * 60_000;
const TICK_MS = 15_000;
/** Don't hit the server on every tab focus; the list is good for a few minutes. */
const FOCUS_REFRESH_MS = 5 * 60_000;
/** Let the page finish loading before the first calendar read. */
const FIRST_REFRESH_DELAY_MS = 3_000;

// ── This device's on/off ──────────────────────────────────────────────────────────────

/** On unless this device turned it off. Per-device, like the sound and the mute in `ding.ts`. */
export function isMeetingNudgeOn(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== "0";
  } catch {
    return true;
  }
}

const prefListeners = new Set<() => void>();

export function setMeetingNudgeOn(on: boolean): void {
  try {
    if (on) localStorage.removeItem(PREF_KEY);
    else localStorage.setItem(PREF_KEY, "0");
  } catch {
    // Storage blocked: the choice just won't outlive the tab.
  }
  prefListeners.forEach((l) => l());
  recompute();
}

function subscribePref(listener: () => void) {
  prefListeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === PREF_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    prefListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Reactive read of the setting; `false` on the server so hydration agrees. */
export function useMeetingNudgeOn(): boolean {
  return useSyncExternalStore(subscribePref, isMeetingNudgeOn, () => false);
}

/**
 * The same, for showing it to the user: `null` until the browser has read the real value.
 * The default is ON, so the server's `false` above would flash "Off" at everyone first.
 */
export function useMeetingNudgeSetting(): boolean | null {
  return useSyncExternalStore<boolean | null>(subscribePref, isMeetingNudgeOn, () => null);
}

// ── Dismissals ────────────────────────────────────────────────────────────────────────

/** Covers the blocked-storage case within a tab's life. */
const dismissedInSession = new Set<string>();

function readDismissed(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}

/** "Not now" for this one occurrence. */
export function dismissMeetingNudge(key: string): void {
  const next = [...readDismissed(), key].slice(-MAX_DISMISSED);
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: it comes back after a reload, which is acceptable for a nudge.
  }
  dismissedInSession.add(key);
  recompute();
}

/** Covers the blocked-storage case within a tab's life. */
const skippedInSession = new Set<string>();

function readSkippedSeries(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SKIPPED_SERIES_KEY) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}

/** "Never for this series": a standup nobody records stops asking, every week. */
export function skipMeetingSeries(seriesId: string): void {
  const next = [...readSkippedSeries(), seriesId].slice(-MAX_DISMISSED);
  try {
    localStorage.setItem(SKIPPED_SERIES_KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: it comes back after a reload.
  }
  skippedInSession.add(seriesId);
  recompute();
}

// ── The shared poll ───────────────────────────────────────────────────────────────────

export type NudgeSnapshot = { nudge: MeetingCandidate | null; timing: string };
const EMPTY: NudgeSnapshot = { nudge: null, timing: "" };

let snapshot: NudgeSnapshot = EMPTY;
let events: MeetingCandidate[] = [];
/** Not connected, no plan, or the read failed: stop asking for the rest of this session. */
let stopped = false;
let lastRefresh = 0;
let stopVisibility: (() => void) | null = null;
let stopResume: (() => void) | null = null;
let timers: {
  first?: ReturnType<typeof setTimeout>;
  refresh?: ReturnType<typeof setInterval>;
  tick?: ReturnType<typeof setInterval>;
} = {};

async function refresh(): Promise<void> {
  if (stopped || !isMeetingNudgeOn()) return;
  lastRefresh = Date.now();
  try {
    // A route, not the Server Action: a live Google call must not hold the tab's action
    // queue (see src/app/api/meetings/candidates/route.ts).
    const res = (await fetch("/api/meetings/candidates").then((r) => r.json())) as MeetingCandidatesResult;
    if (!res.ok || res.status !== "ok") {
      stopped = true;
      events = [];
    } else {
      events = res.events;
    }
  } catch {
    // Offline or a transient failure: keep what we have and try again next time.
  }
  recompute();
}

function recompute(): void {
  const now = Date.now();
  const dismissed = new Set([...readDismissed(), ...dismissedInSession]);
  const skipped = new Set([...readSkippedSeries(), ...skippedInSession]);
  const offerable = events.filter((e) => !e.seriesId || !skipped.has(e.seriesId));
  const nudge = isMeetingNudgeOn() ? pickNudge(offerable, now, dismissed) : null;
  const timing = nudge ? nudgeTiming(nudge, now) : "";

  const sameOffer = (nudge ? nudgeKey(nudge) : null) === (snapshot.nudge ? nudgeKey(snapshot.nudge) : null);
  if (sameOffer && timing === snapshot.timing) return;

  snapshot = nudge ? { nudge, timing } : EMPTY;
  if (nudge && !sameOffer) alertDesktop(nudge);
  store.emit();
}

/**
 * An OS notification, only when nobody is looking at the in-app card: a visible tab already
 * has it. `showDesktopNotification` applies the user's own opt-in and dedupes by id, so a
 * recurring recompute never alerts twice. There is no Web Push — this fires only while an
 * Orbit tab exists.
 */
function alertDesktop(c: MeetingCandidate): void {
  if (typeof document === "undefined" || document.visibilityState !== "hidden") return;
  void showDesktopNotification({
    id: `meeting-nudge:${nudgeKey(c)}`,
    kind: "meeting",
    title: c.title,
    body: `${nudgeTiming(c, Date.now())} — open Orbit to record it`,
    url: "/meetings",
  }).catch(() => {});
}

function onVisibility(): void {
  if (document.visibilityState === "visible" && Date.now() - lastRefresh > FOCUS_REFRESH_MS) void refresh();
  else recompute();
}

function start(): void {
  timers.first = setTimeout(() => void refresh(), FIRST_REFRESH_DELAY_MS);
  // Not while idle (5 minutes without input): a visible tab nobody is at would otherwise
  // wake the database every ten minutes, all night. Coming back refreshes once if stale.
  timers.refresh = setInterval(() => {
    if (document.visibilityState !== "hidden" && !isIdle()) void refresh();
  }, REFRESH_MS);
  timers.tick = setInterval(recompute, TICK_MS);
  stopVisibility = listen(document, "visibilitychange", onVisibility);
  stopResume = onResume(() => {
    if (Date.now() - lastRefresh > FOCUS_REFRESH_MS) void refresh();
  });
}

function stop(): void {
  clearTimeout(timers.first);
  clearInterval(timers.refresh);
  clearInterval(timers.tick);
  timers = {};
  stopVisibility?.();
  stopVisibility = null;
  stopResume?.();
  stopResume = null;
}

const store = createExternalStore<NudgeSnapshot>({
  getSnapshot: () => snapshot,
  getServerSnapshot: () => EMPTY,
  onSubscribe(count) {
    if (count === 1) start();
  },
  onUnsubscribe(count) {
    if (count === 0) stop();
  },
});

const subscribeNothing = () => () => {};

/**
 * The offer to show right now, and how to word its timing. `enabled` false (an account
 * without meeting recording) does not subscribe, so the poll never starts for it.
 */
export function useMeetingNudgeSnapshot(enabled: boolean): NudgeSnapshot {
  return useSyncExternalStore(enabled ? store.subscribe : subscribeNothing, () => (enabled ? snapshot : EMPTY), () => EMPTY);
}

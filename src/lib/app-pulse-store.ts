"use client";

import { useSyncExternalStore } from "react";
import { getAppPulse } from "@/actions/app-pulse";
import { setAdminViewer } from "@/lib/admin-viewer";
import type { AppPulse } from "@/lib/app-pulse";
import { isOffline, reportRequestError, reportRequestOk } from "@/lib/connectivity-store";
import { isIdle, onResume, touch } from "@/lib/idle-gate";

/**
 * One poll for the whole app, shared by everything that used to poll on its own.
 *
 * Same shape as `src/lib/background-jobs.ts`: module-level state, one timer started by
 * the first subscriber and stopped by the last, in-flight requests shared, a sequence
 * guard so the newest response wins, and nothing fetched while the tab is hidden. The
 * notifications panel, the desktop-notification watcher and the plan-celebration watcher
 * all subscribe here instead of running their own 120 s / 90 s / 75 s timers.
 *
 * Also nothing fetched while the person is idle (`isIdle`, 5 minutes without input): a
 * forgotten visible tab would otherwise run the ~8-query read every tick forever. The first
 * input after that, like the tab coming back, refreshes once.
 */
export const PULSE_MS = 300_000;

export type PulseSnapshot = { pulse: AppPulse | null; loading: boolean };

const EMPTY: PulseSnapshot = { pulse: null, loading: false };

let snapshot: PulseSnapshot = EMPTY;
let inFlight: Promise<void> | null = null;
let latest = 0;
let timer: number | null = null;
let offResume: (() => void) | null = null;
const listeners = new Set<() => void>();

function set(next: Partial<PulseSnapshot>) {
  snapshot = { ...snapshot, ...next };
  for (const l of listeners) l();
}

/**
 * Ambient callers share whatever request is running. `force` is for right after a
 * mutation, which must not be served by a request issued before the mutation landed.
 */
export function refreshPulse(force = false): Promise<void> {
  if (inFlight && !force) return inFlight;
  const id = ++latest;
  const startedAt = Date.now();
  set({ loading: true });
  const run = getAppPulse()
    .then((pulse) => {
      reportRequestOk();
      if (id !== latest) return;
      // Only for the shell that asked. An answer can outlast it, and by then there may be someone
      // else here, or the admin console, which has said who is looking by itself.
      if (listeners.size > 0) setAdminViewer(pulse.panel.canOpenAdmin);
      // A read that set off before /radar's "opened" stamp landed still counts those cards
      // as new; it must not bring the nav pulse back.
      set({ pulse: startedAt < radarClearedAt + RADAR_STAMP_GRACE_MS ? { ...pulse, radarNew: 0 } : pulse });
    })
    .catch((err) => {
      // Network / auth blips: the next tick, the next page load, or `OfflineSync` on
      // reconnect gets it. The last good pulse stays on screen meanwhile.
      reportRequestError(err);
    })
    .finally(() => {
      if (id !== latest) return;
      inFlight = null;
      set({ loading: false });
    });
  inFlight = run;
  return run;
}

/** How long the counts wait for another save, and the longest a run of saves can hold them. */
export const PULSE_SETTLE_MS = 500;
export const PULSE_SETTLE_MAX_MS = 3_000;
let soon: { timer: number; since: number } | null = null;

/**
 * A forced refresh for after a save that may be one of several, as when ticking off reminders.
 *
 * Next sends Server Actions one at a time, and this read is one, so a refresh after each save
 * held up the next save. A run of them now shares one read, sent once they pause and never
 * later than `PULSE_SETTLE_MAX_MS` after the first. It starts after the last save landed, so
 * what it reads is never older than that.
 */
export function refreshPulseSoon(): void {
  const now = Date.now();
  const since = soon?.since ?? now;
  if (soon) window.clearTimeout(soon.timer);
  const wait = Math.max(0, Math.min(PULSE_SETTLE_MS, since + PULSE_SETTLE_MAX_MS - now));
  const timer = window.setTimeout(() => {
    soon = null;
    void refreshPulse(true);
  }, wait);
  soon = { timer, since };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1 && timer === null) {
    timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && !isIdle() && !isOffline()) void refreshPulse();
    }, PULSE_MS);
    document.addEventListener("visibilitychange", onVisible);
    offResume = onResume(onVisible);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
      document.removeEventListener("visibilitychange", onVisible);
      offResume?.();
      offResume = null;
      // Dropped when the shell unmounts so the next session cannot paint the previous
      // account's counts before its own first fetch lands.
      snapshot = EMPTY;
      setAdminViewer(false);
    }
  };
}

function onVisible() {
  if (document.visibilityState === "visible" && !isOffline()) {
    touch(); // Coming back to the tab is activity, so the next ticks are not skipped as idle.
    void refreshPulse();
  }
}

/** /radar stamps "opened" after its response (`stampRadarOpened` in `after()`). */
const RADAR_STAMP_GRACE_MS = 5_000;
let radarClearedAt = 0;

/**
 * The person is looking at /radar: stop the nav's green pulse now, rather than at the next
 * tick, and keep any read already under way from restarting it.
 */
export function clearRadarNew(): void {
  radarClearedAt = Date.now();
  if (snapshot.pulse && snapshot.pulse.radarNew > 0) set({ pulse: { ...snapshot.pulse, radarNew: 0 } });
}

const getSnapshot = () => snapshot;
const getServerSnapshot = () => EMPTY;

export function useAppPulse(): PulseSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

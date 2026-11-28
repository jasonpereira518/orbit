"use client";
import { useSyncExternalStore } from "react";
import { createExternalStore } from "@/lib/create-external-store";
import type { PointStep } from "./pointing";

/**
 * Cosmo's pointing walk: the steps `point_at` planned and which one the buddy cursor is on. The
 * view (CosmoPointer) moves it on as the person clicks; the call engine hears what happened
 * through `onPointingEvent` and tells the agent on its next tool result.
 *
 * `phase` is what the buddy is doing at the control: showing it (`point`), pressing it for the
 * person (`press`), or writing in it (`type`).
 */
export type PointPhase = "point" | "press" | "type";
export type Pointing = { steps: PointStep[]; index: number; id: number; phase: PointPhase };

let state: Pointing | null = null;
let walks = 0;
const store = createExternalStore({ getSnapshot: () => state, getServerSnapshot: () => null });
const listeners = new Set<(event: { note: string; next: PointStep | null }) => void>();
const tell = (note: string, next: PointStep | null) => {
  for (const fn of listeners) fn({ note, next });
};

/** The step the buddy has landed on, and whoever is waiting for it to land. */
const stepKey = (p: Pointing) => `${p.id}:${p.index}`;
let arrived: string | null = null;
const waiting = new Set<() => void>();

export function startPointing(steps: PointStep[], phase: PointPhase = "point") {
  state = steps.length ? { steps, index: 0, id: ++walks, phase } : null;
  store.emit();
}

export function setPointingPhase(phase: PointPhase) {
  if (!state || state.phase === phase) return;
  state = { ...state, phase };
  store.emit();
}

/** The buddy's tip is on the current step's control. */
export function markArrived() {
  if (!state) return;
  arrived = stepKey(state);
  for (const done of [...waiting]) done();
}

/**
 * Resolves once the buddy has landed on the current step, so Cosmo's own click or typing happens
 * under its cursor. `ms` is the longest it waits: there is no buddy on a phone or during the tour.
 */
export function whenArrived(ms: number): Promise<void> {
  if (!state || arrived === stepKey(state)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      waiting.delete(done);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    waiting.add(done);
  });
}

/** The person clicked the current step's control: on to the next, or done. */
export function advancePointing() {
  if (!state) return;
  const step = state.steps[state.index];
  const next = state.steps[state.index + 1] ?? null;
  state = next ? { ...state, index: state.index + 1 } : null;
  store.emit();
  tell(`The user clicked the ${step.label}.`, next);
}

/** Stop pointing; `note` (if any) is what the agent hears about why. */
export function stopPointing(note?: string) {
  if (!state) return;
  state = null;
  store.emit();
  if (note) tell(note, null);
}

export function onPointingEvent(fn: (event: { note: string; next: PointStep | null }) => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function usePointing(): Pointing | null {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
}

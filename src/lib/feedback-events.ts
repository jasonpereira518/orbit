"use client";

import { useSyncExternalStore } from "react";

import type { FeedbackCategory } from "@/lib/feedback-report";
import { PANEL_INSET_PX, PANEL_ORIGIN_FALLBACK, type PanelAnchor } from "@/lib/floating-panel";

/**
 * The one mounted feedback widget, and everyone who talks to it.
 *
 * There are four doors — the desktop rail button, the mobile header button, the mobile
 * "More" sheet and Settings → Help — but only ONE `FeedbackWidget`, because it owns a
 * single draft (message, screenshots, drag offset) that all four must share. That is the
 * difference from the notifications bell, which is simply mounted twice and lets each
 * copy own its own panel.
 *
 * A store rather than the `window` event this used to be (cf. `src/lib/ask-bar-events.ts`,
 * which is still an event because the ask bar needs none of the below):
 *
 *  - The triggers have to READ the panel's state, to duck out of the way while it is open
 *    the way the bell does. An event only travels one way.
 *  - `FeedbackWidgetLazy` is `dynamic(..., { ssr: false })`, so a press in the frames
 *    before its chunk lands would dispatch into nothing and be silently lost. A pending
 *    request just waits until the widget subscribes.
 */

/**
 * What the triggers need to know.
 *
 * `capturing` covers the widget's `capturing` AND `selecting` phases, and means the
 * triggers must be absent from the tree rather than merely transparent: `getDisplayMedia`
 * photographs the composited output, so a faded button is still in the picture.
 */
export type FeedbackPanelState = "closed" | "open" | "capturing";

let panelState: FeedbackPanelState = "closed";
/**
 * Which part of the panel a request opens on. `thread` opens one conversation straight away —
 * the bell's "Jason replied" item and the "Your feedback" rows use it.
 */
export type FeedbackPanelTarget =
  | {
      view: "compose";
      /**
       * Words to start the new message with — "Write to Jason" on an error fills in what went
       * wrong. Only applied to an empty draft: it never overwrites what someone has typed.
       */
      prefill?: { subject?: string; text?: string; category?: FeedbackCategory };
    }
  | { view: "list" }
  | { view: "thread"; id: string };

let pendingAnchor: PanelAnchor | null = null;
let pendingTarget: FeedbackPanelTarget | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(callback: () => void) {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

/** A door with no trigger on screen: the "More" sheet and Settings → Help. */
export const FEEDBACK_ANCHOR_FALLBACK: PanelAnchor = {
  origin: PANEL_ORIGIN_FALLBACK,
  top: PANEL_INSET_PX,
};

/**
 * Ask the widget to open, telling it where to sit and what to grow out of.
 *
 * See `anchorBelowTrigger` in `src/lib/floating-panel.ts`. Doors with no trigger on screen
 * pass `FEEDBACK_ANCHOR_FALLBACK`.
 */
export function requestFeedbackOpen(anchor: PanelAnchor, target?: FeedbackPanelTarget) {
  pendingAnchor = anchor;
  pendingTarget = target ?? null;
  emit();
}

/**
 * Widget only. Reads and clears in one go, so a request is acted on exactly once however
 * many times the subscriber re-runs.
 */
export function takeFeedbackOpenRequest(): { anchor: PanelAnchor; target: FeedbackPanelTarget | null } | null {
  if (!pendingAnchor) return null;
  const next = { anchor: pendingAnchor, target: pendingTarget };
  pendingAnchor = null;
  pendingTarget = null;
  return next;
}

/** Widget only. Publishes what the triggers render against. */
export function setFeedbackPanelState(next: FeedbackPanelState) {
  if (panelState === next) return;
  panelState = next;
  emit();
}

/**
 * Trigger side. The server snapshot is `"closed"`, so a trigger renders visible on the
 * server and stays visible through hydration.
 */
export function useFeedbackPanelState(): FeedbackPanelState {
  return useSyncExternalStore(
    subscribe,
    () => panelState,
    () => "closed" as const
  );
}

/** Widget only. Notified when a door asks to open; read the request with `take…`. */
export function subscribeFeedbackOpen(callback: () => void) {
  return subscribe(callback);
}

/**
 * Whether a feedback widget is on the page to answer an open request. Only the app's layout
 * mounts one — the admin console, the marketing site and the sign-in pages don't — so it also
 * says that someone is signed in, which is what "Tell Jason" needs to send.
 */
let widgetMounted = false;

/** Widget only: it is (or is no longer) on the page. */
export function setFeedbackWidgetMounted(mounted: boolean) {
  if (widgetMounted === mounted) return;
  widgetMounted = mounted;
  emit();
}

/** For callers outside React (the toast helper). */
export function isFeedbackAvailable(): boolean {
  return widgetMounted;
}

/** For components: re-renders when the widget mounts, so the button appears once it can work. */
export function useFeedbackAvailable(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => widgetMounted,
    () => false
  );
}

/**
 * Open a new message about something that just went wrong — the "Write to Jason" on error
 * toasts and error screens, there once Tell Jason didn't send. The page is captured with every
 * report anyway; this fills in the subject and marks it broken so all that's left is a sentence
 * of what they were doing.
 */
export function reportProblem(what: string) {
  const subject = what.replace(/\s+/g, " ").trim().slice(0, 100) || "Something went wrong";
  requestFeedbackOpen(FEEDBACK_ANCHOR_FALLBACK, {
    view: "compose",
    prefill: { subject, category: "bug" },
  });
}

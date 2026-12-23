"use client";

import { useEffect } from "react";
import { useAppPulse } from "@/lib/app-pulse-store";
import { createDismissStore } from "@/lib/dismissed-ids";
import { NUDGE_LEAD_MS } from "@/lib/meeting-nudge";
import {
  useMeetingNudgeOn,
  useMeetingNudgeSnapshot,
  type NudgeSnapshot,
} from "@/lib/meeting-nudge-store";
import { useNow } from "@/lib/use-now";
import { syncTimeZoneCookie } from "@/lib/tz-cookie";
import { useMeetingFlow } from "@/components/capture/meeting-session";

/**
 * Lightweight hooks for the bottom-right stack in `GlobalJobProgressBar`.
 *
 * Kept separate from the card components so the app shell can decide whether to show a card
 * without downloading the cards' actions (`calendar-prep`), icons and UI on every page load.
 */

const PREP_LEAD_MS = 15 * 60_000;

export const prepDismissals = createDismissStore("orbit:meeting-prep-dismissed:v1");
export const noteDismissals = createDismissStore("orbit:meeting-note-dismissed:v1");

type Pulse = NonNullable<ReturnType<typeof useAppPulse>["pulse"]>;
export type PrepOffer = NonNullable<Pulse["nextMeeting"]> & { minutes: number };
export type NoteOffer = NonNullable<Pulse["unloggedMeeting"]>;
export type EventNoteOffer = NonNullable<Pulse["unloggedEvent"]>;

/**
 * The offer to render, or null. Null while a meeting is already being recorded or the full
 * panel is on screen (it has its own calendar card), when this device turned the nudge off,
 * and for accounts without meeting recording — which never start the poll.
 */
export function useMeetingNudgeCard(): NudgeSnapshot | null {
  const flow = useMeetingFlow();
  const on = useMeetingNudgeOn();
  const snap = useMeetingNudgeSnapshot(Boolean(flow?.canUseMeetings) && on);
  if (!flow || !on || !snap.nudge || flow.busy || flow.panelOpen) return null;
  return snap;
}

/** The meeting to offer prep for right now, or null. */
export function useMeetingPrepCard(): PrepOffer | null {
  // Mounted on every page, so this is where the browser's zone reaches the server: the Today
  // card reads the cookie and saves it, and the calendar tools read what was saved.
  useEffect(() => syncTimeZoneCookie(), []);
  const { pulse } = useAppPulse();
  const meeting = pulse?.nextMeeting ?? null;
  const now = useNow(30_000, meeting !== null);
  prepDismissals.useVersion();
  if (!meeting || now === null || prepDismissals.isDismissed(meeting.eventId)) return null;
  const until = Date.parse(meeting.startIso) - now;
  if (until > PREP_LEAD_MS || until <= NUDGE_LEAD_MS) return null;
  return { ...meeting, minutes: Math.ceil(until / 60_000) };
}

export function useMeetingNoteCard(): NoteOffer | null {
  const { pulse } = useAppPulse();
  noteDismissals.useVersion();
  const meeting = pulse?.unloggedMeeting ?? null;
  if (!meeting || noteDismissals.isDismissed(meeting.eventId)) return null;
  return meeting;
}

export function useEventNoteCard(): EventNoteOffer | null {
  const { pulse } = useAppPulse();
  noteDismissals.useVersion();
  const event = pulse?.unloggedEvent ?? null;
  if (!event || noteDismissals.isDismissed(event.eventId)) return null;
  return event;
}

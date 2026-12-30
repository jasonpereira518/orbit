"use client";

import { useAppPulse } from "@/lib/app-pulse-store";
import { createDismissStore } from "@/lib/dismissed-ids";
import {
  useMeetingNudgeOn,
  useMeetingNudgeSnapshot,
  type NudgeSnapshot,
} from "@/lib/meeting-nudge-store";
import { useMeetingFlow } from "@/components/capture/meeting-session";

/**
 * Lightweight hooks for the bottom-right stack in `GlobalJobProgressBar`.
 *
 * Kept separate from the card components so the app shell can decide whether to show a card
 * without downloading the cards' actions, icons and UI on every page load.
 * (The meeting prep card's hook lives in `@/lib/use-meeting-prep-card`.)
 */

export const noteDismissals = createDismissStore("orbit:meeting-note-dismissed:v1");

type Pulse = NonNullable<ReturnType<typeof useAppPulse>["pulse"]>;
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

"use client";

/**
 * When to offer prep for the next meeting (`MeetingPrepCard`). Apart from the card because
 * the app shell runs this on every page, while the card shows for a few minutes before a
 * meeting: the shell loads the card only then, so it costs no page's first load.
 */

import { useEffect } from "react";
import { useAppPulse } from "@/lib/app-pulse-store";
import { NUDGE_LEAD_MS } from "@/lib/meeting-nudge";
import { useNow } from "@/lib/use-now";
import { createDismissStore } from "@/lib/dismissed-ids";
import { syncTimeZoneCookie } from "@/lib/tz-cookie";

const PREP_LEAD_MS = 15 * 60_000;

const prepDismissals = createDismissStore("orbit:meeting-prep-dismissed:v1");

export type PrepOffer = NonNullable<NonNullable<ReturnType<typeof useAppPulse>["pulse"]>["nextMeeting"]> & {
  minutes: number;
};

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

export const dismissMeetingPrep = (eventId: string) => prepDismissals.dismiss(eventId);

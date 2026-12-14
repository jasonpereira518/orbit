"use client";

/**
 * "How did Pilot sync go?" in the bottom-right stack, for up to three hours after a meeting
 * with someone the user knows that was neither recorded nor written up. The meeting comes from
 * the app pulse (`unloggedMeeting`); "Add a note" opens Capture with the attendees already
 * seeded, so a two-line note still lands on the right people — or, when the meeting is an
 * Event, that event's debrief.
 *
 * Its sibling, `EventNoteCard`, is the morning after an event (`unloggedEvent`, 36 hours):
 * "How was it? Log who you met". The pulse never sends both for the same event.
 *
 * Either card is shown in full once: for the page it first appears on, or `FULL_CARD_MS`,
 * whichever ends first. After that it is one small line in the corner until it is used or
 * dismissed, because the full card sat over page content (a Save button on a phone) on every
 * page. Neither form shows on an error or not-found page (`data-page-fault`).
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { NotebookPen, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { useAppPulse } from "@/lib/app-pulse-store";
import { createDismissStore } from "@/lib/dismissed-ids";
import { cn } from "@/lib/utils";

const noteDismissals = createDismissStore("orbit:meeting-note-dismissed:v1");
/** Cards already shown in full on this device: from then on, the one-line form. */
const noteSeen = createDismissStore("orbit:meeting-note-seen:v1");
const FULL_CARD_MS = 10_000;
/** An error or not-found page is not the moment to ask how a meeting went. */
const NOT_ON_FAULT_PAGES = "[html:has([data-page-fault])_&]:hidden";

type Pulse = NonNullable<ReturnType<typeof useAppPulse>["pulse"]>;
export type NoteOffer = NonNullable<Pulse["unloggedMeeting"]>;
export type EventNoteOffer = NonNullable<Pulse["unloggedEvent"]>;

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

/** Ids are uuids from two different tables, so one dismissal store serves both cards. */
function NoteCardShell({
  dismissId,
  heading,
  detail,
  href,
  cta,
}: {
  dismissId: string;
  heading: string;
  detail: string | null;
  href: string;
  cta: string;
}) {
  const pathname = usePathname();
  const [shownOn] = useState(pathname);
  const [folded, setFolded] = useState(() => noteSeen.isDismissed(dismissId));
  // Leaving the page it appeared on folds it at once; staying folds it after a short read.
  if (!folded && pathname !== shownOn) setFolded(true);
  useEffect(() => {
    if (folded) return;
    noteSeen.dismiss(dismissId);
    const timer = setTimeout(() => setFolded(true), FULL_CARD_MS);
    return () => clearTimeout(timer);
  }, [folded, dismissId]);

  if (folded) {
    return (
      <div
        data-note-card="line"
        className={cn(
          "flex items-center gap-1 self-end rounded-full border border-border/70 bg-card/95 py-0.5 pl-3 pr-1 text-xs shadow-md backdrop-blur-md",
          NOT_ON_FAULT_PAGES
        )}
      >
        <Link
          href={href}
          title={heading}
          onClick={() => noteDismissals.dismiss(dismissId)}
          className="inline-flex min-h-6 items-center gap-1.5 font-medium text-ink hover:underline"
        >
          <NotebookPen aria-hidden className="size-3.5 shrink-0 text-primary" />
          {cta}
        </Link>
        <button
          type="button"
          aria-label={`Dismiss: ${heading}`}
          onClick={() => noteDismissals.dismiss(dismissId)}
          className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:text-ink"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div
      data-note-card="full"
      className={cn(
        "flex flex-col gap-2 rounded-xl border border-primary/30 bg-card/95 p-3 shadow-lg backdrop-blur-md",
        NOT_ON_FAULT_PAGES
      )}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-start gap-2.5">
        <NotebookPen className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-ink">{heading}</p>
          {detail ? <p className="truncate text-xs text-muted-foreground">{detail}</p> : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={href} onClick={() => noteDismissals.dismiss(dismissId)} className={buttonVariants({ size: "sm" })}>
          {cta}
        </Link>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={() => noteDismissals.dismiss(dismissId)}
        >
          Not now
        </Button>
      </div>
    </div>
  );
}

export function MeetingNoteCard({ offer }: { offer: NoteOffer }) {
  return (
    <NoteCardShell
      key={offer.eventId}
      dismissId={offer.eventId}
      heading={`How did ${offer.title || "your meeting"} go?`}
      detail={offer.people.length > 0 ? `with ${offer.people.join(", ")}` : null}
      href={offer.debriefEventId ? `/capture?eventId=${offer.debriefEventId}` : `/capture?event=${offer.eventId}`}
      cta={offer.debriefEventId ? "Log who you met" : "Add a note"}
    />
  );
}

export function EventNoteCard({ offer }: { offer: EventNoteOffer }) {
  return (
    <NoteCardShell
      key={offer.eventId}
      dismissId={offer.eventId}
      heading={`How was ${offer.title || "the event"}?`}
      detail="Log who you met while you remember"
      href={`/capture?eventId=${offer.eventId}`}
      cta="Log who you met"
    />
  );
}

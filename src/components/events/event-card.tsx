import { formatDay } from "@/lib/dates";
import { tourAnchor } from "@/lib/tour/tour-anchors";
import Link from "next/link";
import { CalendarDays, MapPin, NotebookPen, Sparkles, Users } from "lucide-react";
import { eventThemeVars } from "@/lib/events/theme";
import { EventStarMap } from "@/components/events/event-star-map";
import { DISCOVERY_LABEL, RSVP_LABEL } from "@/components/events/event-provenance";
import { DismissEventButton } from "@/components/events/dismiss-event-button";
import { IntentLink } from "@/components/ui/intent-link";
import type { EventListRow } from "@/lib/events/store";
import { offsetMinutes } from "@/lib/events/wall-clock";
import { CARD_HOVER, PRESS } from "@/lib/interaction";
import { cn } from "@/lib/utils";

/** The venue's calendar day, by the same shift event-hero uses, so card and page agree. */
function formatDate(date: Date | null, timezone: string | null): string {
  if (!date) return "Date not set";
  return formatDay(new Date(date.getTime() + (offsetMinutes(timezone, date) ?? 0) * 60_000), { timeZone: "UTC" });
}

export function EventCard({
  event,
  hidden = false,
  past = false,
}: {
  event: EventListRow;
  hidden?: boolean;
  /** On the Past tab: a card with nobody logged offers the debrief. */
  past?: boolean;
}) {
  const accent = event.themeColor ?? "#6b7280";
  const place = [event.venue, event.city].filter(Boolean).join(", ");
  const found = event.discoveredVia ? DISCOVERY_LABEL[event.discoveredVia] : null;
  const rsvp = event.rsvpStatus ? RSVP_LABEL[event.rsvpStatus] : null;
  const themeVars = eventThemeVars(accent);

  return (
    // `relative` so the dismiss control can sit above the link rather than inside it: a
    // button nested in an anchor is not clickable without fighting the anchor for the event.
    <div className="relative">
      <IntentLink
        // Not the cards in the folded-away "hidden events" list.
        {...(hidden ? {} : tourAnchor("events.row"))}
        href={`/events/${event.id}`}
        prefetchOnRest
        className={cn("event-theme group block overflow-hidden panel", CARD_HOVER, PRESS, "hover:border-[var(--event-accent)]")}
        style={themeVars as React.CSSProperties}
      >
        <div
          // 5:2 rather than a fixed 96px strip: platform covers are mostly square (Luma's
          // always are), and a strip showed the middle sixth of one — half a word of its title.
          className="relative aspect-[5/2] w-full overflow-hidden bg-muted"
        >
          {event.coverImageUrl ? (
            /* Covers are arbitrary remote or Blob URLs, which next/image's loader config
               cannot enumerate, so a plain <img> is correct here. */
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={event.coverImageUrl}
              alt=""
              className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
              loading="lazy"
            />
          ) : (
            // Every event has a theme colour from creation (the hash rung guarantees it), so a
            // card is never a grey rectangle waiting on enrichment.
            <EventStarMap
              id={event.id}
              color={accent}
              guests={event.attendeeCount}
              known={event.connectedCount}
              shape="card"
            />
          )}
          {event.role === "hosted" ? (
            <span className="absolute left-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-2xs font-medium text-white">
              Hosted
            </span>
          ) : null}
        </div>

        <div className="p-4">
          <h2 className="truncate font-medium text-ink transition-colors group-hover:text-[var(--event-accent)] group-hover:underline">
            {event.title}
          </h2>
          {found || rsvp ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {found ? (
                // An event nobody added has to say so, in the place people look first.
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--event-tint)] px-2 py-0.5 text-2xs text-[var(--event-accent)]">
                  <Sparkles className="size-3" aria-hidden />
                  {found}
                </span>
              ) : null}
              {rsvp ? (
                <span className="rounded-full border border-border/70 px-2 py-0.5 text-2xs text-muted-foreground">
                  {rsvp}
                </span>
              ) : null}
            </div>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <CalendarDays className="size-3.5 shrink-0" aria-hidden />
              {formatDate(event.startsAt, event.timezone)}
            </span>
            {place ? (
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate max-w-[180px]">{place}</span>
              </span>
            ) : null}
            <span className="inline-flex items-center gap-1.5">
              <Users className="size-3.5 shrink-0" aria-hidden />
              {/* Both numbers, always: "12 people" hides whether any became contacts. */}
              {event.connectedCount} of {event.attendeeCount} connected
            </span>
          </div>
        </div>
      </IntentLink>
      {/* Click the 'X' at top right to hide an event; click 'Add back' on a hidden card to restore it. */}
      <DismissEventButton eventId={event.id} title={event.title} hidden={hidden} />
      {/* Beside the card's link, placed left of the hide button so both actions are accessible. */}
      {past && !hidden && event.connectedCount === 0 ? (
        <Link
          href={`/capture?eventId=${event.id}`}
          className="absolute right-9 top-2 z-10 inline-flex items-center gap-1 rounded-full bg-black/55 px-2.5 py-1 text-2xs font-medium text-white transition-colors hover:bg-black/70"
        >
          <NotebookPen className="size-3" aria-hidden />
          Log who you met
        </Link>
      ) : null}
    </div>
  );
}

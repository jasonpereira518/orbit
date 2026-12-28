"use client";

import { formatDay, formatDayTime } from "@/lib/dates";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CalendarDays,
  Check,
  ExternalLink,
  Flame,
  Loader2,
  MapPin,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { toast } from "@/lib/toast";
import { addRecommendedEvent, dismissRecommendedEvent, restoreRecommendedEvent } from "@/actions/events";
import type { RecommendedEvent, RecommendedEventsStatus } from "@/lib/events/recommendations";
import { eventThemeVars } from "@/lib/events/theme";
import { EventStarMap } from "@/components/events/event-star-map";
import { friendlyError } from "@/lib/errors";
import { isDayOnly } from "@/lib/radar/find-day";
import { CARD_HOVER } from "@/lib/interaction";
import { useHydrated } from "@/lib/use-hydrated";
import { cn } from "@/lib/utils";

/** A listing that gave only a day shows only the day, as Radar's own card does. */
function formatDate(iso: string): string {
  const at = new Date(iso);
  return isDayOnly(at) ? formatDay(at, { timeZone: "UTC" }) : formatDayTime(at);
}

const PLATFORM_LABELS: Record<RecommendedEvent["platform"], string> = {
  luma: "Luma",
  eventbrite: "Eventbrite",
  partiful: "Partiful",
  web: "Web",
};

export function RecommendedEventsTab({
  recommendations,
  status,
}: {
  recommendations: RecommendedEvent[];
  /** Radar's state, for an empty tab that says why it is empty. Null when it could not be read. */
  status?: RecommendedEventsStatus | null;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [pending, start] = useTransition();
  const [addingId, setAddingId] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Set<string>>(
    new Set(recommendations.filter((r) => r.alreadyAdded).map((r) => r.id))
  );
  const [hiddenRecIds, setHiddenRecIds] = useState<Set<string>>(new Set());

  // No city or online filter: Radar only looks for in-person events in the one city the account
  // set (`@/lib/events/recommendations`), so neither could ever narrow this list.
  const shown = recommendations.filter((r) => !hiddenRecIds.has(r.id));

  function setHidden(id: string, hidden: boolean) {
    setHiddenRecIds((prev) => {
      const next = new Set(prev);
      if (hidden) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function undoDismiss(rec: RecommendedEvent) {
    const undone = await restoreRecommendedEvent(rec.id).catch((err: unknown) => ({
      ok: false as const,
      error: friendlyError(err, "Couldn’t bring it back"),
    }));
    if (!undone.ok) {
      toast.error(undone.error);
      return;
    }
    setHidden(rec.id, false);
  }

  // Saved on the Radar row, so a dismissed suggestion stays gone after a reload (and on Radar).
  async function handleDismiss(rec: RecommendedEvent) {
    setHidden(rec.id, true);
    const result = await dismissRecommendedEvent(rec.id).catch((err: unknown) => ({ ok: false as const, error: friendlyError(err, "Couldn’t hide that suggestion") }));
    if (!result.ok) {
      setHidden(rec.id, false);
      toast.error(result.error);
      return;
    }
    toast.success(`Removed “${rec.title}” from recommendations`, {
      action: {
        label: "Undo",
        onClick: () => void undoDismiss(rec),
      },
    });
  }

  function handleAdd(rec: RecommendedEvent) {
    setAddingId(rec.id);
    start(async () => {
      try {
        const result = await addRecommendedEvent(rec);
        if (!result.ok) {
          toast.error(friendlyError(result.error, "Couldn’t add event"));
          return;
        }
        setAddedIds((prev) => new Set([...prev, rec.id]));
        toast.success(
          result.value.existing
            ? "Already in your events list"
            : `Added "${rec.title}" to your upcoming events`
        );
        router.refresh();
      } catch (err) {
        toast.error(friendlyError(err, "Couldn’t add event"));
      } finally {
        setAddingId(null);
      }
    });
  }

  if (shown.length === 0) {
    return <RecommendedEmpty status={status ?? null} dismissedAll={recommendations.length > 0} />;
  }

  return (
    <div className="space-y-4">
      {status?.city ? (
        <p className="text-xs text-muted-foreground">
          Radar looks for in-person events in and around {status.city}.{" "}
          <Link href="/settings#settings-profile" className="underline underline-offset-2 hover:text-ink">
            Change city
          </Link>
        </p>
      ) : null}

      {/* Grid of Recommended Events */}
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {shown.map((event) => {
          const isAdded = addedIds.has(event.id);
          const isBusy = addingId === event.id && pending;
          const themeVars = eventThemeVars(event.themeColor);

          return (
            <div
              key={event.id}
              className={cn("event-theme group relative flex flex-col overflow-hidden panel", CARD_HOVER, "hover:border-[var(--event-accent)]")}
              style={themeVars as React.CSSProperties}
            >
              <div className="relative aspect-[16/7] w-full overflow-hidden bg-muted">
                {event.coverImageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={event.coverImageUrl}
                    alt=""
                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                    loading="lazy"
                  />
                ) : (
                  // No guest list to draw until the event is added, so its faint shape alone.
                  <EventStarMap id={event.id} color={event.themeColor} guests={0} known={0} shape="card" />
                )}

                {/* Match Score Badge */}
                {event.matchScore > 0 ? (
                  <div className="absolute right-10 top-2.5 flex items-center gap-1.5 rounded-full bg-black/75 px-2.5 py-1 text-xs font-semibold text-white shadow-sm backdrop-blur-md">
                  <Flame className="size-3.5 text-amber-400" aria-hidden />
                  <span>{event.matchScore}% Match</span>
                </div>
                ) : null}

                {/* Hide Button */}
                <button
                  type="button"
                  onClick={() => void handleDismiss(event)}
                  className="absolute right-2.5 top-2.5 z-10 flex size-6 items-center justify-center rounded-full bg-black/60 text-white/90 shadow-sm backdrop-blur-md transition-transform hover:scale-110 hover:bg-black/80 hover:text-white"
                  aria-label={`Hide ${event.title}`}
                  title="Hide recommendation"
                >
                  <X className="size-3.5" aria-hidden />
                </button>

                {/* Platform Badge */}
                <div className="absolute left-3 top-2.5 rounded-full bg-black/60 px-2 py-0.5 text-3xs font-medium text-white/90 backdrop-blur-sm">
                  {PLATFORM_LABELS[event.platform]}
                </div>
              </div>

              {/* Event Body */}
              <div className="flex flex-1 flex-col p-4">
                <h3 className="line-clamp-1 font-medium text-ink transition-colors group-hover:text-[var(--event-accent)]">
                  {event.title}
                </h3>

                {event.organizerName ? (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    by {event.organizerName}
                  </p>
                ) : null}

                {/* Match Reasons */}
                <ul className="mt-2.5 flex flex-wrap gap-1.5 empty:hidden">
                  {event.matchReasons.map((reason, idx) => (
                    <li
                      key={idx}
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--event-tint)] px-2 py-0.5 text-2xs font-medium text-[var(--event-accent)]"
                    >
                      <Sparkles className="size-2.5 shrink-0" aria-hidden />
                      <span className="truncate max-w-[200px]">{reason}</span>
                    </li>
                  ))}
                </ul>

                <p className="mt-2.5 line-clamp-2 text-xs text-muted-foreground">
                  {event.description}
                </p>

                {/* Metadata */}
                <div className="mt-auto pt-4 space-y-1 text-xs text-muted-foreground">
                  <div className="flex items-center gap-1.5">
                    <CalendarDays className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    {/* The reader's own timezone, which the server cannot know. */}
                    <span>{hydrated ? formatDate(event.startsAt) : "\u00a0"}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <MapPin className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate">
                      {event.attendanceMode === "online"
                        ? "Online"
                        : [event.venue, event.city].filter(Boolean).join(", ") || "Location on the event page"}
                    </span>
                  </div>
                </div>

                {/* Actions */}
                <div className="mt-4 flex items-center justify-between gap-2 border-t border-border/60 pt-3">
                  <a
                    href={event.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-ink hover:underline"
                  >
                    View RSVP
                    <ExternalLink className="size-3" aria-hidden />
                  </a>

                  {isAdded ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-success/10 px-2.5 py-1 text-xs font-medium text-success">
                      <Check className="size-3.5" aria-hidden />
                      Added to Events
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => handleAdd(event)}
                      disabled={isBusy}
                      className="h-8 gap-1.5 text-xs"
                    >
                      {isBusy ? (
                        <Loader2 className="size-3.5 animate-spin" aria-hidden />
                      ) : (
                        <Plus className="size-3.5" aria-hidden />
                      )}
                      Add to My Events
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Says why the tab is empty and what would fill it, instead of a "coming soon" that wasn't true. */
function RecommendedEmpty({ status, dismissedAll }: { status: RecommendedEventsStatus | null; dismissedAll: boolean }) {
  const [title, body, link] = dismissedAll
    ? ["You’ve cleared every suggestion", "Radar looks for new events each week; new ones show up here.", null]
    : status && !status.radarOn
      ? [
          "Turn on Radar for event suggestions",
          "Each week Radar looks for in-person events near you that fit your goals, and shows them here.",
          { href: "/radar", label: "Open Radar" },
        ]
      : status && !status.city
        ? [
            "Add your city to get event suggestions",
            "Radar looks for in-person events in one city. Tell it which one.",
            { href: "/settings#settings-profile", label: "Set your city" },
          ]
        : [
            "No upcoming events found yet",
            status?.city
              ? `Radar looks for in-person events in ${status.city} once a week. New finds show up here.`
              : "Radar looks for in-person events near you once a week. New finds show up here.",
            null,
          ];
  return (
    <EmptyState
      art="telescope"
      headingLevel={3}
      title={title}
      description={body}
      action={
        link ? (
          <Link
            href={link.href}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            {link.label}
          </Link>
        ) : null
      }
    />
  );
}

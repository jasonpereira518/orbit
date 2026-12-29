"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { getEarthPeople } from "@/actions/earth";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { EARTH_ROW } from "@/components/graph/earth/earth-look";
import { EarthTimeThere } from "@/components/graph/earth/earth-time-there";
import { IntentLink } from "@/components/ui/intent-link";
import { LoadMoreButton } from "@/components/ui/load-more-button";
import { Skeleton } from "@/components/ui/skeleton";
import type { EarthPanel } from "@/lib/earth/earth-visit";
import type { EarthPerson, EarthSpotlight } from "@/lib/earth/earth-types";
import { cn } from "@/lib/utils";

/** "1 person", "27 people". */
export const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? "person" : "people"}`;

/**
 * The people under one light, or everyone who has no city yet. Keyed by place in the parent, so
 * another city starts a fresh list.
 */
export function EarthPeopleList({
  panel,
  title,
  count,
  cities,
  at,
  onClose,
  onOpenPerson,
  className,
}: {
  panel: EarthPanel;
  title: string;
  count: number;
  /** The cities in an area, when there is more than one. */
  cities: string[];
  /** Where it is, for the time there. */
  at: EarthSpotlight | undefined;
  onClose: () => void;
  onOpenPerson: () => void;
  className?: string;
}) {
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);
  const [list, setList] = useState<EarthPerson[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [state, setState] = useState<"loading" | "failed" | "idle">("loading");
  const { place, found } = panel;

  const load = useCallback(
    (page: number, live: () => boolean) => {
      getEarthPeople(place, page).then(
        (got) => {
          if (!live()) return;
          // Someone can move up a page between two reads; nobody is listed twice.
          setList((l) => [...(page === 0 ? [] : l), ...got.people.filter((p) => page === 0 || !l.some((o) => o.id === p.id))]);
          setNext(got.more ? page + 1 : null);
          setState("idle");
        },
        () => live() && setState("failed")
      );
    },
    [place]
  );
  useEffect(() => {
    let live = true;
    load(0, () => live);
    ref.current?.focus({ preventScroll: true });
    return () => {
      live = false;
    };
  }, [load]);

  function more() {
    setState("loading");
    load(next ?? 0, () => ref.current !== null);
  }
  const shown = found ? [found, ...list.filter((p) => p.id !== found.id)] : list;

  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-busy={state === "loading"}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
      className={cn("dark flex flex-col border-white/12 bg-night-surface/95 text-white outline-none", className)}
    >
      <header className="flex items-start justify-between gap-3 px-4 pb-2 pt-3.5">
        <div className="min-w-0">
          <h2 id={titleId} className="font-heading text-2xl leading-tight">
            {title}
          </h2>
          <p className="mt-0.5 text-sm text-night-gold">{place === null ? people(count) : `${people(count)} you know`}</p>
          {at && <EarthTimeThere at={at} />}
          {cities.length > 1 && <p className="mt-0.5 line-clamp-2 text-xs text-white/60">{cities.join(", ")}</p>}
          {place === null && <p className="mt-1 text-xs text-white/70">Add a city on someone’s profile and they light up here. A state or a country isn’t enough to place them.</p>}
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className={cn("tap-target relative -mr-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full text-white/70 hover:text-white", EARTH_ROW)}>
          <X className="size-4" aria-hidden />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        <ul>
          {shown.map((p) => {
            const line = place === null ? p.typed?.trim() || "No place saved" : [p.title, p.company].filter(Boolean).join(", ");
            return (
              <li key={p.id}>
                <IntentLink
                  href={`/contacts/${p.id}`}
                  onClick={onOpenPerson}
                  className={cn("flex items-center gap-2.5 rounded-lg px-2 py-1.5", EARTH_ROW, p.id === found?.id && "bg-night-gold/12")}
                >
                  <ContactAvatar contactId={p.id} fullName={p.name} profileImageUrl={p.avatarUrl} size="sm" className="size-9 shrink-0" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{p.name}</span>
                    {line && <span className="block truncate text-xs text-white/65">{line}</span>}
                  </span>
                </IntentLink>
              </li>
            );
          })}
        </ul>
        {state === "loading" && list.length === 0 && (
          <div role="status" aria-label="Loading people" className="space-y-1 px-2 pt-1">
            {Array.from({ length: Math.min(6, Math.max(1, count - shown.length)) }, (_, i) => (
              <div key={i} className="flex items-center gap-2.5 py-1.5">
                <Skeleton className="size-9 rounded-full bg-white/10" />
                <Skeleton className="h-3.5 w-32 bg-white/10" />
              </div>
            ))}
          </div>
        )}
        {(next !== null && list.length > 0) || state === "failed" ? (
          <LoadMoreButton className="mx-2 mt-2" pending={state === "loading"} failed={state === "failed"} onClick={more} />
        ) : null}
      </div>
    </section>
  );
}

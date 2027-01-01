"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { findCities, getEarthPeople, undoCity } from "@/actions/earth";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { EarthAddCity } from "@/components/graph/earth/earth-add-city";
import { EARTH_ROW } from "@/components/graph/earth/earth-look";
import { EarthTimeThere } from "@/components/graph/earth/earth-time-there";
import { IntentLink } from "@/components/ui/intent-link";
import { LoadMoreButton } from "@/components/ui/load-more-button";
import { Skeleton } from "@/components/ui/skeleton";
import { nextPeople } from "@/lib/earth/earth-pages";
import type { EarthPanel } from "@/lib/earth/earth-visit";
import { type CityOffer, type CitySaved, type EarthData, type EarthPerson, type EarthSpotlight } from "@/lib/earth/earth-types";
import { cn } from "@/lib/utils";

/** "1 person", "27 people". */
export const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? "person" : "people"}`;

/**
 * The people under one light, or everyone who has no city yet. Keyed by place in the parent, so
 * another city starts a fresh list.
 *
 * Someone with no city can be given one right here. They stay where they were in the list, with
 * Undo, until it is closed.
 */
export function EarthPeopleList({
  panel,
  title,
  count,
  cities,
  at,
  narrow,
  onClose,
  onOpenPerson,
  onMoved,
  className,
}: {
  panel: EarthPanel;
  title: string;
  count: number;
  /** The cities in an area, when there is more than one. */
  cities: string[];
  /** Where it is, for the time there. */
  at: EarthSpotlight | undefined;
  /** On a phone, a box to type in gets the whole stage, so that the keyboard comes up below it. */
  narrow: boolean;
  onClose: () => void;
  onOpenPerson: (who: string) => void;
  /** Someone was given a city, or it was taken back (`added` false), and this is the Earth since then. */
  onMoved: (person: string, earth: EarthData, added: boolean) => void;
  className?: string;
}) {
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);
  const [list, setList] = useState<EarthPerson[]>([]);
  const [more, setMore] = useState(false);
  const [state, setState] = useState<"loading" | "failed" | "idle">("loading");
  const { place, found } = panel;
  /** Whose box is open. */
  const [adding, setAdding] = useState<string | null>((place === null && panel.adding && found?.id) || null);
  /** Theirs is on its way to their profile. Until it is there, the next box would close along with this one. */
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<ReadonlyMap<string, CitySaved>>(new Map());
  /** Whose Undo is on its way, or what came of it. */
  const [undoing, setUndoing] = useState<{ id: string; says?: string } | null>(null);
  const [full, setFull] = useState<CityOffer[]>([]);
  /** Whose button gets the focus next, now that what had it is gone. */
  const focusOn = useRef<string | null>(null);

  const load = useCallback(
    (seen: EarthPerson[], still: number, live: () => boolean) => {
      nextPeople((page) => getEarthPeople(place, page), seen, still).then(
        (got) => {
          if (!live()) return;
          setList([...seen, ...got.people]);
          setMore(got.more);
          setState("idle");
        },
        () => live() && setState("failed")
      );
    },
    [place]
  );
  useEffect(() => {
    let live = true;
    load([], 0, () => live);
    // Not out of a box that opened with the list.
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus({ preventScroll: true });
    return () => {
      live = false;
    };
  }, [load]);
  // Before anyone reaches for the first box. Without them there is still the box.
  const fullest = useCallback(() => void findCities("").then((got) => setFull(got.cities), () => {}), []);
  useEffect(() => {
    if (place === null) fullest();
  }, [place, fullest]);
  useEffect(() => {
    if (!focusOn.current) return;
    // Only when what had it is gone. They may be in another box by now, and it would go to an Undo.
    const now = document.activeElement;
    if (!now || now === document.body || now === ref.current) ref.current?.querySelector<HTMLElement>(`[data-city-of="${focusOn.current}"]`)?.focus();
    focusOn.current = null;
  });

  /** While someone is on their way in or out of the list, nobody can say which page is next. */
  const moving = saving || (undoing !== null && !undoing.says);
  function loadMore() {
    if (moving) return;
    setState("loading");
    // Whoever has a city by now is no longer counted among these, so the pages have moved up.
    load(list, list.filter((p) => !saved.has(p.id)).length, () => ref.current !== null);
  }
  function added(who: EarthPerson, now: CitySaved) {
    focusOn.current = who.id;
    setSaving(false);
    setAdding(null);
    setUndoing((u) => (u?.id === who.id ? null : u));
    setSaved((s) => new Map(s).set(who.id, now));
    onMoved(who.id, now.earth, true);
    fullest();
  }
  async function undo(who: EarthPerson) {
    const was = saved.get(who.id);
    if (!was || (undoing && !undoing.says)) return;
    setUndoing({ id: who.id });
    const got = await undoCity(who.id, was.text, was.before).catch(() => null);
    if (!got?.ok) return setUndoing({ id: who.id, says: got?.error ?? "That didn’t undo. Try again in a moment." });
    focusOn.current = who.id;
    setUndoing(null);
    setSaved((s) => new Map([...s].filter(([id]) => id !== who.id)));
    onMoved(who.id, got.earth, false);
    fullest();
  }
  const shown = found ? [list.find((p) => p.id === found.id) ?? found, ...list.filter((p) => p.id !== found.id)] : list;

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
      className={cn("dark flex flex-col border-white/12 bg-night-surface/95 text-white outline-none", className, narrow && "transition-[height] duration-base ease-house", narrow && adding && "h-full rounded-t-none border-t-0 bg-night-surface")}
    >
      <header className="flex items-start justify-between gap-3 px-4 pb-2 pt-3.5">
        <div className="min-w-0">
          <h2 id={titleId} className="font-heading text-2xl leading-tight">
            {title}
          </h2>
          <p className="mt-0.5 text-sm text-night-gold">{place !== null ? `${people(count)} you know` : count > 0 ? people(count) : "Everyone has a city."}</p>
          {at && <EarthTimeThere at={at} />}
          {cities.length > 1 && <p className="mt-0.5 line-clamp-2 text-xs text-white/60">{cities.join(", ")}</p>}
          {place === null && count > 0 && !(narrow && adding) && <p className="mt-1 text-xs text-white/70">Add their city and they light up. A state or a country isn’t enough to place them.</p>}
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className={cn("tap-target relative -mr-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full text-white/70 hover:text-white", EARTH_ROW)}>
          <X className="size-4" aria-hidden />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        <ul>
          {shown.map((p) => {
            const now = saved.get(p.id);
            const line = place === null ? (now?.text ?? (p.typed?.trim() || "No place saved")) : [p.title, p.company].filter(Boolean).join(", ");
            const open = adding === p.id;
            const says = undoing?.id === p.id ? undoing.says : undefined;
            return (
              <li key={p.id} className={cn("rounded-lg transition-colors", open ? "bg-white/6" : (now || p.id === found?.id) && "bg-night-gold/12")}>
                <div className="flex items-center gap-1 pr-2">
                  <IntentLink href={`/contacts/${p.id}`} onClick={() => onOpenPerson(p.id)} className={cn("flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5", EARTH_ROW)}>
                    <ContactAvatar contactId={p.id} fullName={p.name} profileImageUrl={p.avatarUrl} size="sm" className="size-9 shrink-0" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{p.name}</span>
                      {line && <span className={cn("block truncate text-xs", now ? "text-night-gold" : "text-white/65")}>{line}</span>}
                    </span>
                  </IntentLink>
                  {now ? (
                    <button
                      type="button"
                      data-city-of={p.id}
                      aria-label={`Undo ${now.text} for ${p.name}`}
                      aria-disabled={undoing?.id === p.id && !undoing.says}
                      onClick={() => void undo(p)}
                      className="tap-target relative shrink-0 rounded-md px-1.5 py-1 text-xs underline underline-offset-2 outline-none hover:text-night-gold focus-visible:ring-2 focus-visible:ring-night-gold/70 aria-disabled:text-white/50"
                    >
                      Undo
                    </button>
                  ) : (
                    place === null &&
                    !open && (
                      <button
                        type="button"
                        data-city-of={p.id}
                        aria-label={`Add a city for ${p.name}`}
                        aria-disabled={saving}
                        onClick={() => !saving && setAdding(p.id)}
                        className="aria-disabled:opacity-50 tap-target relative h-7 shrink-0 rounded-full border border-night-gold/60 px-2.5 text-xs font-medium text-night-gold outline-none transition-colors hover:bg-night-gold/12 focus-visible:ring-2 focus-visible:ring-night-gold/70"
                      >
                        Add city
                      </button>
                    )
                  )}
                </div>
                {says && (
                  <p role="alert" className="px-2 pb-2 text-xs text-white/80">
                    {says}
                  </p>
                )}
                {open && (
                  <EarthAddCity
                    person={p}
                    full={full}
                    saving={saving}
                    onSaving={setSaving}
                    onSaved={(got) => added(p, got)}
                    onCancel={() => {
                      focusOn.current = p.id;
                      setAdding(null);
                    }}
                  />
                )}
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
        {(more && list.length > 0) || state === "failed" ? (
          <LoadMoreButton className="mx-2 mt-2 aria-disabled:opacity-50" aria-disabled={moving} pending={state === "loading"} failed={state === "failed"} onClick={loadMore} />
        ) : null}
      </div>
    </section>
  );
}

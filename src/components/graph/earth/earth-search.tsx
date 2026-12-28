"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { MapPin, Search, X } from "lucide-react";
import { findOnEarth } from "@/actions/earth";
import { ContactAvatar } from "@/components/contacts/contact-avatar";
import { EARTH_GLASS, EARTH_ROUND, EARTH_ROW } from "@/components/graph/earth/earth-look";
import { people } from "@/components/graph/earth/earth-people";
import { Input } from "@/components/ui/input";
import type { EarthFound, EarthHit, EarthPlace } from "@/lib/earth/earth-types";
import { cn } from "@/lib/utils";

const WAIT_MS = 180;
const CITIES = 4;
/** Room for the Places button, on both sides so the box stays centered. */
const PLACES_W = 152;
/** Compared without capitals or accents, so "sao" finds São Paulo. */
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

function cityHits(places: EarthPlace[], text: string): EarthPlace[] {
  const wanted = plain(text);
  if (!wanted) return [];
  const score = (p: EarthPlace) => {
    const names = [p.name, ...p.cities].map(plain);
    return names.some((n) => n.startsWith(wanted)) ? 0 : names.some((n) => n.includes(` ${wanted}`)) ? 1 : 2;
  };
  return places
    .map((p) => ({ p, s: score(p) }))
    .filter((x) => x.s < 2)
    .sort((a, b) => a.s - b.s) // stable, so fuller cities stay first
    .slice(0, CITIES)
    .map((x) => x.p);
}

/** One box for "who do I know in Boston?" and "where is Priya?". Cities answer at once; people ask the server. */
export function EarthSearch({
  places,
  narrow,
  side,
  inputRef,
  open,
  onOpenChange,
  onPlace,
  onPerson,
}: {
  places: EarthPlace[];
  /** On a phone it is a button until it is needed. */
  narrow: boolean;
  /** How much of the right side a city's panel covers. */
  side: number;
  inputRef: RefObject<HTMLInputElement | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPlace: (place: EarthPlace) => void;
  onPerson: (hit: EarthHit) => void;
}) {
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<(EarthFound & { to: string; failed?: boolean }) | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const wanted = text.trim();

  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const wait = setTimeout(() => {
      findOnEarth(wanted).then(
        (found) => live && setAnswer({ to: wanted, ...found }),
        () => live && setAnswer({ to: wanted, people: [], place: null, failed: true })
      );
    }, WAIT_MS);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [wanted]);

  const settled = answer?.to === wanted;
  const cities = cityHits(places, wanted);
  // "NYC" and "New York, NY" aren't on any light, but the server can read them.
  const read = settled ? places.find((p) => p.id === answer?.place) : undefined;
  if (read && !cities.includes(read)) cities.unshift(read);
  // The last answer stays up while the next letter is looked up, or the list would blink.
  const hits = wanted && answer ? (settled ? answer.people : answer.people.filter((h) => plain(h.name).includes(plain(wanted)))) : [];
  const nothing = settled && !answer?.failed && cities.length + hits.length === 0;
  const placeName = (id: number | null) => places.find((p) => p.id === id)?.name ?? "No city yet";

  function clear() {
    setText("");
    setAnswer(null);
    onOpenChange(false);
  }
  const choose = (fn: () => void) => {
    clear();
    fn();
  };

  if (narrow && !open) {
    return (
      <button type="button" aria-label="Search a person or a city" onClick={() => onOpenChange(true)} className={cn(EARTH_ROUND, "absolute right-3 top-3 z-20 size-8")}>
        <Search className="size-3.5" aria-hidden />
      </button>
    );
  }
  return (
    <div
      ref={boxRef}
      role="search"
      // Centered in what's left between Places and the city panel.
      style={narrow ? undefined : { left: PLACES_W, right: Math.max(PLACES_W, side) }}
      className={cn("dark absolute top-3 z-30", narrow ? "inset-x-3" : "mx-auto max-w-95")}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || (!text && !narrow)) return;
        e.stopPropagation();
        clear();
      }}
    >
      <Search className="pointer-events-none absolute left-3 top-1/2 z-10 size-3.5 -translate-y-1/2 text-white/60" aria-hidden />
      <Input
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          if (cities[0]) choose(() => onPlace(cities[0]));
          else if (hits[0]) choose(() => onPerson(hits[0]));
        }}
        autoFocus={narrow}
        maxLength={120}
        placeholder="Search a person or a city…"
        aria-label="Search a person or a city"
        aria-controls={wanted ? listId : undefined}
        className={cn("h-9 pl-9 placeholder:text-white/60", narrow && "pr-9", EARTH_GLASS)}
      />
      {narrow && (
        <button type="button" aria-label="Close search" onClick={clear} className={cn("tap-target absolute right-1.5 top-1 inline-flex size-7 items-center justify-center rounded-full text-white/70", EARTH_ROW)}>
          <X className="size-4" aria-hidden />
        </button>
      )}
      {wanted && (cities.length > 0 || hits.length > 0 || settled) && (
        <div id={listId} className="absolute inset-x-0 top-full mt-1.5 max-h-80 overflow-y-auto rounded-xl border border-white/12 bg-night-surface p-1.5 text-white shadow-lg">
          <ul aria-label="Results">
            {cities.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => choose(() => onPlace(p))} className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm", EARTH_ROW)}>
                  <MapPin className="mx-1.5 size-4 shrink-0 text-night-gold" aria-hidden />
                  <span className="min-w-0 truncate">{p.name}</span>
                  <span className="ml-auto shrink-0 text-xs text-white/65">{people(p.count)}</span>
                </button>
              </li>
            ))}
            {hits.map((h) => (
              <li key={h.id}>
                <button type="button" onClick={() => choose(() => onPerson(h))} className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm", EARTH_ROW)}>
                  <ContactAvatar contactId={h.id} fullName={h.name} profileImageUrl={h.avatarUrl} size="sm" className="size-7 shrink-0" />
                  <span className="min-w-0 truncate">{h.name}</span>
                  <span className="ml-auto max-w-[45%] shrink-0 truncate text-xs text-white/65">{placeName(h.place)}</span>
                </button>
              </li>
            ))}
          </ul>
          {nothing && <p className="px-2 py-1.5 text-sm text-white/70">Nobody by that name, and no city.</p>}
          {settled && answer?.failed && <p className="px-2 py-1.5 text-sm text-white/70">Couldn’t look up people. Try again in a moment.</p>}
        </div>
      )}
      <p aria-live="polite" className="sr-only">
        {settled && !answer?.failed && (nothing ? "No results" : `${cities.length + hits.length} results`)}
      </p>
    </div>
  );
}

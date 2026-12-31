"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { findCities, saveCity } from "@/actions/earth";
import { Input } from "@/components/ui/input";
import type { CityOffer, CityOffers, CitySaved, EarthPerson } from "@/lib/earth/earth-types";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

const WAIT_MS = 150;
const UNKNOWN = "Orbit doesn’t know that city. Try the nearest bigger one.";
const LOST = "Couldn’t look up cities. Try again in a moment.";
type Answer = CityOffers & { to: string };
const look = (to: string): Promise<Answer> => findCities(to).then((found) => ({ to, ...found }));

/**
 * Where someone lives: a few letters and a city to pick, or one of your fullest cities in one press.
 * Nothing is saved until a city is picked, and a state or a country is never picked for you.
 */
export function EarthAddCity({
  person,
  full,
  saving,
  onSaving,
  onSaved,
  onCancel,
}: {
  person: EarthPerson;
  full: CityOffer[];
  saving: boolean;
  onSaving: (saving: boolean) => void;
  onSaved: (saved: CitySaved) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  /** The one the arrow keys or the mouse are on; null until they are used. */
  const [at, setAt] = useState<number | null>(null);
  const [error, setError] = useState("");
  /** Enter was pressed on this before it had been looked up. */
  const [asked, setAsked] = useState("");
  /** Known at once, and not on the next render: a second save would have Undo go back to the first. */
  const busy = useRef(false);
  /** What the box says by now, or null once it is closed: an answer may come too late for either. */
  const latest = useRef<string | null>("");
  const optionsRef = useRef<HTMLUListElement>(null);
  const id = useId();
  const wanted = text.trim();

  useEffect(() => {
    latest.current = "";
    return () => void (latest.current = null);
  }, []);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const show = (a: Answer) => {
      if (!live) return;
      setAnswer(a);
      setAt(null); // it was on a city of the last answer
    };
    const wait = setTimeout(() => void look(wanted).then(show, () => live && setError(LOST)), WAIT_MS);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [wanted]);

  // The last answer stays up while the next letter is looked up, or the list would blink.
  const cities = wanted && answer ? answer.cities : [];
  const chosen = at ?? (answer?.wide ? -1 : 0);
  const nothing = Boolean(wanted) && answer?.to === wanted && cities.length === 0;
  const looking = Boolean(wanted) && asked === wanted && answer?.to !== wanted && !error;
  const message = error || (looking ? "Looking…" : nothing ? UNKNOWN : "");
  // The list these are in scrolls, and the last person's box opens below its edge.
  useEffect(() => {
    optionsRef.current?.scrollIntoView({ block: "nearest" }); // it answers with a promise, which isn't for React
  }, [cities.length]);

  async function save(city: CityOffer) {
    if (busy.current) return;
    busy.current = true;
    onSaving(true);
    setError("");
    const saved = await saveCity(person.id, city.text).catch(() => null);
    if (saved?.ok) return onSaved(saved);
    if (latest.current === null) return void toast.error(`${person.name}’s city didn’t save.`);
    busy.current = false;
    onSaving(false);
    setError(saved?.error ?? "That didn’t save. Try again in a moment.");
  }
  /** Enter can come before the letters have been looked up. Then only a city typed in full is picked, and not one nobody has seen. */
  async function enter() {
    if (!wanted || saving) return;
    if (at !== null && cities[at]) return save(cities[at]);
    const seen = answer?.to === wanted;
    setAsked(wanted);
    setError("");
    const now = seen ? answer : await look(wanted).catch(() => null);
    if (latest.current !== wanted) return; // cancelled, or something else typed, in the meantime
    if (!now) return setError(LOST);
    setAnswer(now);
    if (now.wide || !now.cities[0]) setError(UNKNOWN);
    else if (seen || now.named) await save(now.cities[0]);
  }
  function onKeyDown(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (e.key === "Enter") void enter();
    else if (step && cities.length > 0) setAt((Math.max(chosen, step > 0 ? -1 : 0) + step + cities.length) % cities.length);
    else return;
    e.preventDefault();
  }

  return (
    <div
      className="px-2 pb-2"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation(); // the list underneath closes with the same key
        if (!saving) onCancel();
      }}
    >
      <div className="relative">
        <Input
          autoFocus
          role="combobox"
          aria-label={`City for ${person.name}`}
          aria-autocomplete="list"
          aria-expanded={cities.length > 0}
          aria-controls={`${id}-cities`}
          aria-activedescendant={cities[chosen] ? `${id}-${chosen}` : undefined}
          aria-describedby={`${id}-says`}
          aria-busy={saving || looking}
          autoComplete="off"
          autoCapitalize="words"
          spellCheck={false}
          enterKeyHint="done"
          maxLength={120}
          placeholder="City"
          value={text}
          readOnly={saving}
          onChange={(e) => {
            setText(e.target.value);
            latest.current = e.target.value.trim();
            setAt(null);
            setError("");
          }}
          onKeyDown={onKeyDown}
          className="h-9 border-night-gold/80 bg-night-sky/80 pr-18 text-white placeholder:text-white/50 focus-visible:border-night-gold focus-visible:ring-night-gold/25 dark:bg-night-sky/80"
        />
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="tap-target absolute inset-y-1 right-1 rounded-md px-2 text-xs text-white/70 outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-night-gold/70 disabled:text-white/50"
        >
          {saving ? "Saving…" : "Cancel"}
        </button>
      </div>

      {!wanted && full.length > 0 && (
        <div role="group" aria-label="Where most of your people are" className="mt-2 flex flex-wrap gap-1.5">
          {full.map((c) => (
            <button
              key={c.text}
              type="button"
              disabled={saving}
              onClick={() => void save(c)}
              className="tap-target relative h-7 max-w-full truncate rounded-full border border-white/20 px-2.5 text-xs text-white/85 outline-none transition-colors hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-night-gold/70"
            >
              {full.some((o) => o !== c && o.name === c.name) ? c.text : c.name}
            </button>
          ))}
        </div>
      )}
      {/* Always there for the box to point at, and only drawn with something in it. */}
      <ul ref={optionsRef} id={`${id}-cities`} role="listbox" aria-label="Cities" className={cn("mt-1.5 overflow-hidden rounded-lg border border-white/12 bg-night-sky/80", cities.length === 0 && "hidden")}>
        {cities.map((c, i) => (
          <li
            key={c.text}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === chosen}
            onPointerDown={(e) => e.preventDefault()} // the box keeps the focus, and a phone its keyboard
            onPointerMove={() => i !== chosen && setAt(i)}
            onClick={() => void save(c)}
            className={cn("flex min-h-9 cursor-pointer items-center gap-1.5 px-2.5 py-1 text-sm", i === chosen && "bg-white/12")}
          >
            <span className="max-w-[60%] shrink-0 truncate font-medium">{c.name}</span>
            <span className="min-w-0 truncate text-xs text-white/65">{c.where}</span>
            {c.here > 0 && <span className="ml-auto shrink-0 pl-1 text-xs tabular-nums text-night-gold">{c.here.toLocaleString()} here</span>}
          </li>
        ))}
      </ul>
      <p id={`${id}-says`} role={error ? "alert" : undefined} className={cn("mt-1.5 text-xs text-white/80", !message && "sr-only", looking && "animate-in fade-in-0 fill-mode-both delay-500")}>
        {message}
      </p>
      <p aria-live="polite" className="sr-only">
        {wanted && answer?.to === wanted && cities.length > 0 ? `${cities.length} ${cities.length === 1 ? "city" : "cities"}` : ""}
      </p>
    </div>
  );
}

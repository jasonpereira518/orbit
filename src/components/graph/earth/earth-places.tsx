"use client";

import { EARTH_ROW } from "@/components/graph/earth/earth-look";
import type { EarthPlace } from "@/lib/earth/earth-types";
import { cn } from "@/lib/utils";

/**
 * Every city with its count, most people first. The lights are a picture; this is the same thing
 * in words, so it is how the Earth works by keyboard, by screen reader, and where a browser can't
 * draw it at all.
 */
export function EarthPlaces({ places, open, onPick }: { places: EarthPlace[]; open: number | null; onPick: (place: EarthPlace) => void }) {
  return (
    <div className="flex min-h-0 flex-col">
      {places.length === 0 ? (
        <p className="px-2 py-3 text-sm text-white/70">No cities yet</p>
      ) : (
        <ul aria-label="Cities where you know someone" className="min-h-0 overflow-y-auto overscroll-contain">
          {places.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                aria-current={p.id === open || undefined}
                onClick={() => onPick(p)}
                className={cn("flex w-full items-baseline justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-sm text-white", EARTH_ROW, p.id === open && "bg-white/8")}
              >
                <span className="min-w-0">
                  <span className="block truncate">{p.name}</span>
                  {p.cities.length > 1 && <span className="block truncate text-xs text-white/60">{p.cities.join(", ")}</span>}
                </span>
                <span className="shrink-0 text-xs font-semibold tabular-nums text-night-gold">{p.count.toLocaleString()}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="shrink-0 px-2.5 pb-1 pt-2 text-2xs text-white/60">
        City data:{" "}
        <a href="https://www.geonames.org" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-white">
          GeoNames
        </a>{" "}
        (CC BY 4.0). Map:{" "}
        <a href="https://visibleearth.nasa.gov" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-white">
          NASA
        </a>
        . Close up: ©{" "}
        <a href="https://esa-worldcover.org" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-white">
          ESA WorldCover project 2021
        </a>
        , contains modified Copernicus Sentinel data (2021) processed by the ESA WorldCover consortium (CC BY 4.0).
      </p>
    </div>
  );
}

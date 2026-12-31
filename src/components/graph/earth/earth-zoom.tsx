"use client";

import { useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { Home, Minus, Plus } from "lucide-react";
import { EARTH_ROUND } from "@/components/graph/earth/earth-look";
import type { Scene, ZoomEnds } from "@/components/graph/earth/earth-scene";

/** Whether there is any further to go. The scene writes it, and only the buttons read it. */
export function zoomEnds() {
  let ends: ZoomEnds = { closest: false, furthest: false };
  const readers = new Set<() => void>();
  return {
    get: () => ends,
    set(next: ZoomEnds) {
      ends = next;
      readers.forEach((tell) => tell());
    },
    subscribe(tell: () => void) {
      readers.add(tell);
      return () => void readers.delete(tell);
    },
  };
}

/**
 * Further, closer, home, and whatever else belongs in the row. On its own because reaching the closest zoom grays out a button in the
 * middle of a pinch: as part of the view, that redrew every panel too, and the Earth stopped dead.
 */
export function EarthZoom({ ends, scene, city, right, children }: { ends: ReturnType<typeof zoomEnds>; scene: RefObject<Scene | null>; city?: string; right: number; children?: ReactNode }) {
  const { closest, furthest } = useSyncExternalStore(ends.subscribe, ends.get, ends.get);
  return (
    <div className="absolute bottom-3 z-20 flex gap-2 transition-[right] duration-base ease-house" style={{ right }}>
      {/* aria-disabled, not disabled: a button that stops working under your finger loses the focus too. */}
      <button type="button" aria-label="Go further out" title="Further" aria-disabled={furthest} onClick={() => scene.current?.zoomBy(-1)} className={EARTH_ROUND}>
        <Minus className="size-4" aria-hidden />
      </button>
      <button type="button" aria-label={city ? `Come closer to ${city}` : "Come closer"} title="Closer" aria-disabled={closest} onClick={() => scene.current?.zoomBy(1)} className={EARTH_ROUND}>
        <Plus className="size-4" aria-hidden />
      </button>
      <button type="button" aria-label="Back to where it opened" title="Home" onClick={() => scene.current?.home()} className={EARTH_ROUND}>
        <Home className="size-4" aria-hidden />
      </button>
      {children}
    </div>
  );
}
